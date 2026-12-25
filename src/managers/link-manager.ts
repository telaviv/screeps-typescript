import * as Logger from 'utils/logger'
import { getOldStorage } from 'old-storage'
import { Position } from 'types'
import { getCalculatedLinks } from 'construction-features'
import { isAboveStorageFloor, isAboveStorageTarget } from 'storage-pacing'
import { LINK_COUNTS, getLinks } from 'utils/room'
import { hasBoostedUpgrader } from 'utils/boosted-upgrader'
import sortBy from 'lodash/sortBy'

/** The storage tops up the controller link when it holds less than this */
const CONTROLLER_LINK_REFILL = LINK_CAPACITY / 2

declare global {
    namespace NodeJS {
        interface Global {
            /** Creates a link manager for a room (console utility) */
            createLinkManager(room: Room): LinkManager | null
        }
    }
}

global.createLinkManager = (room: Room): LinkManager | null => {
    return LinkManager.createFromRoom(room)
}

/**
 * Finds a link structure at a specific position.
 * @param room - The room to search in
 * @param pos - The position to check
 * @returns The link at the position, or null if none exists
 */
const getLinkFromPosition = (room: Room, pos: Position): StructureLink | null => {
    const rp = new RoomPosition(pos.x, pos.y, room.name)
    return (
        room
            .find<StructureLink>(FIND_MY_STRUCTURES, {
                filter: { structureType: STRUCTURE_LINK },
            })
            .filter((link) => link.pos.isEqualTo(rp))[0] || null
    )
}

/**
 * Whether a container stands at a source whose harvester fills a built link instead: its energy
 * reaches the storage through the link, so no creep needs to carry it there.
 * @param room - The room the container is in
 * @param pos - The container's position
 */
export function isLinkedSourceContainer(room: Room, pos: Position): boolean {
    const links = getCalculatedLinks(room)
    if (!links) {
        return false
    }
    return links.sourceContainers.some(
        ({ container, link }) =>
            container.x === pos.x &&
            container.y === pos.y &&
            getLinkFromPosition(room, link) !== null,
    )
}

/**
 * Whether a container or pile is where the harvester of a linked source stands. The harvester puts
 * that energy in the link itself, so it is not for others to carry.
 * @param target - The container or pile
 * @param roomName - The base
 */
export function isAtLinkedSource(target: { pos: RoomPosition }, roomName: string): boolean {
    const room = Game.rooms[roomName]
    return !!room && target.pos.roomName === roomName && isLinkedSourceContainer(room, target.pos)
}

/** Whether every source of a room has its link built, so no creep needs to carry their energy */
export function areSourcesLinked(room: Room): boolean {
    const links = getCalculatedLinks(room)
    return (
        links !== null &&
        links.sourceContainers.every(({ container }) => isLinkedSourceContainer(room, container))
    )
}

/** Whether at least one source of a room has its link built */
export function hasLinkedSource(room: Room): boolean {
    const links = getCalculatedLinks(room)
    return (
        links !== null &&
        links.sourceContainers.some(({ container }) => isLinkedSourceContainer(room, container))
    )
}

/**
 * The order a room's links are built in: the storage's, as every other link works with it, then
 * the ones farthest from the storage, as each saves creeps the walk. Links already built stay
 * ahead of the missing ones, so that none has to move. Until its link is built, a source is served
 * by a rebalancer and the controller by a controller hauler.
 */
export function getLinkBuildOrder(room: Room): Position[] {
    const links = getCalculatedLinks(room)
    if (!links) {
        return []
    }
    const { storage, controller } = links
    const others = sortBy(
        [controller, ...links.sourceContainers.map(({ link }) => link)],
        [
            (link) => (getLinkFromPosition(room, link) ? 0 : 1),
            (link) => -Math.max(Math.abs(link.x - storage.x), Math.abs(link.y - storage.y)),
        ],
    )
    return [storage, ...others]
}

/** The positions, in build order, of the links the controller level allows */
function getAllowedLinks(room: Room): Position[] {
    return getLinkBuildOrder(room).slice(0, LINK_COUNTS[room.controller?.level ?? 0])
}

/** The position of the link to build next, or undefined if all that are allowed are built */
export function getNextLink(room: Room): Position | undefined {
    return getAllowedLinks(room).find((pos) => !getLinkFromPosition(room, pos))
}

function isControllerLink(room: Room, pos: Position): boolean {
    const controller = getCalculatedLinks(room)?.controller
    return controller?.x === pos.x && controller.y === pos.y
}

/** Whether the controller's link is among those the controller level allows */
export function isControllerLinkAllowed(room: Room): boolean {
    return getAllowedLinks(room).some((pos) => isControllerLink(room, pos))
}

/** Whether the controller's link is the one to build next. No link is, until we have our own storage */
export function isControllerLinkNext(room: Room): boolean {
    if (getOldStorage(room)) {
        return false
    }
    const next = getNextLink(room)
    return next !== undefined && isControllerLink(room, next)
}

/**
 * With every link the controller level allows built, but one that comes first still missing: the
 * built link whose turn has not come yet, and the missing one's position. Null if there is none.
 */
export function findLinkAheadOfTurn(
    room: Room,
    allowed: number,
): { link: StructureLink; missing: Position } | null {
    if (getLinks(room).length < allowed) {
        return null
    }
    const order = getLinkBuildOrder(room)
    const missing = order.slice(0, allowed).find((pos) => !getLinkFromPosition(room, pos))
    const link = order
        .slice(allowed)
        .map((pos) => getLinkFromPosition(room, pos))
        .find((built) => built !== null)
    return missing && link ? { link, missing } : null
}

/**
 * Manages link energy transfer networks within a room.
 * Transfers energy from source links to storage and controller links.
 */
export default class LinkManager {
    /** Cache of link managers by room name */
    public static cache = new Map<string, LinkManager>()

    /** Link near storage for receiving energy */
    public readonly storageLink: StructureLink | null
    /** Link near controller for upgrading */
    public readonly controllerLink: StructureLink | null
    /** Links near energy sources */
    public readonly sourceLinks: StructureLink[]

    /**
     * Creates a new LinkManager.
     * @param storageLink - Link near storage
     * @param containerLink - Link near controller
     * @param sourceLinks - Array of links near sources
     */
    public constructor(
        storageLink: StructureLink | null,
        containerLink: StructureLink | null,
        sourceLinks: StructureLink[],
    ) {
        this.storageLink = storageLink
        this.controllerLink = containerLink
        this.sourceLinks = sourceLinks
    }

    /**
     * Creates a LinkManager from a room's calculated link positions.
     * @param room - The room to create the manager for
     * @returns LinkManager instance or null if no links configured
     */
    public static createFromRoom(room: Room): LinkManager | null {
        const storedLinks = getCalculatedLinks(room)
        if (storedLinks === null) {
            Logger.warning('link-manager:create-from-room:no-links', room.name)
            return null
        }
        const storageLink = getLinkFromPosition(room, storedLinks.storage)
        const controllerLink = getLinkFromPosition(room, storedLinks.controller)
        const sourceLinks = storedLinks.sourceContainers
            .map(({ link }) => getLinkFromPosition(room, link))
            .reduce((acc, link) => {
                if (link === null || acc.some((l) => l.id === link.id)) {
                    return acc
                }
                return acc.concat(link)
            }, [] as StructureLink[])
        return new LinkManager(storageLink, controllerLink, sourceLinks)
    }

    /**
     * Checks if a room has a controller link configured.
     * @param room - The room to check
     */
    public static hasControllerLink(room: Room): boolean {
        const linkManager = LinkManager.createFromRoom(room)
        return Boolean(linkManager && linkManager.controllerLink !== null)
    }

    /** Gets the source links (energy producers) */
    get sources(): StructureLink[] {
        return this.sourceLinks
    }

    /** Gets the sink links (energy consumers) */
    get sinks(): StructureLink[] {
        return [this.controllerLink, this.storageLink].filter((link) => link !== null)
    }

    /**
     * Checks if a room can use link-based harvesting (2 source links + storage link).
     * @param room - The room to check
     */
    public static canLinkHarvest(room: Room): boolean {
        const linkManager = LinkManager.createFromRoom(room)
        if (linkManager === null) {
            return false
        }
        return linkManager.sources.length === 2 && linkManager.storageLink !== null
    }

    /**
     * Whether the storage should send energy to the controller link: the link runs low while the
     * storage is above its target. Below the target, upgrading gets only what the sources send. If
     * no source has a link to send with, the storage feeds it down to its floor. A boosted upgrader
     * is fed for as long as the storage has any energy.
     */
    public get isFeedingController(): boolean {
        if (
            this.storageLink === null ||
            this.controllerLink === null ||
            this.controllerLink.store.getUsedCapacity(RESOURCE_ENERGY) >= CONTROLLER_LINK_REFILL
        ) {
            return false
        }
        const { room } = this.storageLink
        return (
            isAboveStorageTarget(room) ||
            (this.sourceLinks.length === 0 && isAboveStorageFloor(room)) ||
            ((room.storage?.store.getUsedCapacity(RESOURCE_ENERGY) ?? 0) > 0 &&
                hasBoostedUpgrader(room))
        )
    }

    /** Sends what the storage link holds to the controller link, as far as it fits */
    private feedController(free: number): void {
        if (!this.storageLink || !this.controllerLink || this.storageLink.cooldown > 0) {
            return
        }
        const amount = Math.min(this.storageLink.store.getUsedCapacity(RESOURCE_ENERGY), free)
        if (amount === 0) {
            return
        }
        const err = this.storageLink.transferEnergy(this.controllerLink, amount)
        if (err !== OK) {
            Logger.error(
                'link-manager:feed-controller:failed',
                this.storageLink.room.name,
                amount,
                err,
            )
        }
    }

    /** Runs link transfer logic, moving energy from sources to sinks */
    public run(): void {
        const sinkTracker = this.sinks.map((link) => ({
            amount: link.store.getFreeCapacity(RESOURCE_ENERGY),
            link,
        }))
        for (const source of this.sources) {
            const amount = source.store.getUsedCapacity(RESOURCE_ENERGY)
            if (amount === 0 || source.cooldown > 0) {
                continue
            }
            const emptySinks = sinkTracker.filter((sink) => sink.amount >= amount)
            if (emptySinks.length > 0) {
                const emptySink = emptySinks[0]
                const err = source.transferEnergy(emptySink.link)
                if (err === OK) {
                    emptySink.amount -= amount
                    Logger.info(
                        'link-manager:run:transfer',
                        source.id,
                        emptySink.link.id,
                        emptySink.link.room.name,
                        amount,
                    )
                    continue
                } else {
                    Logger.error(
                        'link-manager:run:transfer:failed',
                        source.id,
                        emptySink.link.id,
                        emptySink.link.room.name,
                        amount,
                        emptySink.link.store.getFreeCapacity(RESOURCE_ENERGY),
                        JSON.stringify(emptySink),
                        err,
                    )
                }
            }
            const fillableSinks = sinkTracker.filter((sink) => sink.amount > 0)
            if (fillableSinks.length > 0) {
                const fillableSink = fillableSinks[0]
                const err = source.transferEnergy(fillableSink.link)
                if (err === OK) {
                    fillableSink.amount = 0
                    Logger.info(
                        'link-manager:run:transfer:fill',
                        source.id,
                        fillableSink.link.id,
                        fillableSink.amount,
                        fillableSink.link.room.name,
                    )
                    continue
                } else {
                    Logger.error(
                        'link-manager:run:transfer:fill:failed',
                        source.id,
                        fillableSink.link.id,
                        fillableSink.link.room.name,
                        amount,
                        fillableSink.link.store.getFreeCapacity(RESOURCE_ENERGY),
                        JSON.stringify(fillableSink),
                        err,
                    )
                }
            }
        }
        if (this.isFeedingController) {
            const controller = sinkTracker.find(({ link }) => link === this.controllerLink)
            this.feedController(controller?.amount ?? 0)
        }
    }
}
