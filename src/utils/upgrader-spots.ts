import {
    getCalculatedLinks,
    getConstructionFeatures,
    getStationaryPointsBase,
} from 'construction-features'
import { Position, isObstacle } from 'types'
import { findReachable, getRange, toKey } from 'stamps/tiles'
import { UPGRADE_RANGE } from 'stamps/links'
import { getVirtualControllerLink } from 'utils/virtual-storage'
import range from 'lodash/range'

/** The spots only change with the plan or the structures, so they are kept this many ticks */
const SPOTS_TTL = 500
/** Upgraders at a container that stands in for the controller link, each fed by its own hauler */
export const MAX_CONTAINER_UPGRADERS = 3

const cached = new Map<string, { time: number; linkId: string; spots: Position[] }>()

/** Forgets the spots of all rooms */
export function clearUpgraderSpots(): void {
    cached.clear()
}

/**
 * Where static upgraders stand, the spot with the longest way from the storage first. Filled in
 * that order, no upgrader stands in the way of the next, even where the only way to a spot leads
 * over another one. A container that stands in for the controller link has only the first
 * MAX_CONTAINER_UPGRADERS of them. Its haulers come over the road, which is never a spot.
 */
export function getUpgraderSpots(room: Room): Position[] {
    const points = getStationaryPointsBase(room)
    if (!points) {
        return []
    }
    const link = getVirtualControllerLink(room.name)
    if (!link) {
        return [points.controllerLink]
    }
    const known = cached.get(room.name)
    if (known && known.linkId === link.id && Game.time - known.time < SPOTS_TTL) {
        return known.spots
    }
    const isContainer = link.structureType === STRUCTURE_CONTAINER
    const all = findSpots(room, link.pos, isContainer)
    const spots = isContainer ? all.slice(0, MAX_CONTAINER_UPGRADERS) : all
    cached.set(room.name, { time: Game.time, linkId: link.id, spots })
    return spots
}

/** The tiles an attacker can get to from the exits without breaking a wall or rampart */
function findExposed(room: Room, isPassable: (pos: Position) => boolean): Set<string> {
    const walls = new Set(
        room
            .find(FIND_STRUCTURES)
            .filter(
                ({ structureType }) =>
                    structureType === STRUCTURE_WALL || structureType === STRUCTURE_RAMPART,
            )
            .map(({ pos }) => toKey(pos)),
    )
    const isOpen = (pos: Position) => isPassable(pos) && !walls.has(toKey(pos))
    const edges = range(50).flatMap((i) => [
        { x: i, y: 0 },
        { x: i, y: 49 },
        { x: 0, y: i },
        { x: 49, y: i },
    ])
    return new Set(findReachable(edges.filter(isOpen), isOpen).map(toKey))
}

/**
 * The tiles next to the link that a creep can reach and upgrade from. Leaves out roads, tiles
 * outside the walls and the tiles other creeps work from, but always has the planned spot. A base
 * young enough to have a container instead of the link may not have closed its walls yet: with the
 * planned spot outside them too, the other tiles are no worse.
 */
function findSpots(room: Room, link: Position, isContainer: boolean): Position[] {
    const points = getStationaryPointsBase(room)
    const controller = room.controller
    if (!points || !controller) {
        return []
    }
    const { blocked, roads } = findPlannedAndBuilt(room)
    ;[...Object.values(points.sources), points.mineral, controller.pos].forEach((pos) =>
        blocked.add(toKey(pos)),
    )
    const terrain = room.getTerrain()
    const isPassable = ({ x, y }: Position) =>
        x >= 0 && x <= 49 && y >= 0 && y <= 49 && terrain.get(x, y) !== TERRAIN_MASK_WALL
    const exposed = findExposed(room, isPassable)
    const planned = toKey(points.controllerLink)
    const isUnwalled = isContainer && exposed.has(planned)
    const spots = findReachable(
        [points.storageLink],
        (pos) => isPassable(pos) && !blocked.has(toKey(pos)),
    ).filter(
        (pos) =>
            toKey(pos) === planned ||
            (getRange(pos, link) <= 1 &&
                getRange(pos, controller.pos) <= UPGRADE_RANGE &&
                toKey(pos) !== toKey(points.storageLink) &&
                !roads.has(toKey(pos)) &&
                (isUnwalled || !exposed.has(toKey(pos)))),
    )
    return spots.length > 0 ? spots.reverse() : [points.controllerLink]
}

/** The tiles of a room that structures block, or will once they are built, and those with roads */
function findPlannedAndBuilt(room: Room): { blocked: Set<string>; roads: Set<string> } {
    const blocked = new Set<string>()
    const roads = new Set<string>()
    const add = (structureType: StructureConstant, pos: Position) => {
        if (structureType === STRUCTURE_ROAD) {
            roads.add(toKey(pos))
        } else if (isObstacle(structureType)) {
            blocked.add(toKey(pos))
        }
    }
    for (const [structureType, tiles] of Object.entries(getConstructionFeatures(room) ?? {})) {
        for (const pos of tiles ?? []) {
            add(structureType as StructureConstant, pos)
        }
    }
    for (const { structureType, pos } of room.find(FIND_STRUCTURES)) {
        add(structureType, pos)
    }
    const links = getCalculatedLinks(room)
    if (links) {
        const all = [links.controller, links.storage, ...links.sourceContainers.map((s) => s.link)]
        all.forEach((pos) => blocked.add(toKey(pos)))
    }
    return { blocked, roads }
}
