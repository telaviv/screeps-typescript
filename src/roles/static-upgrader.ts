import { SpawnManager } from 'managers/spawn-manager'
import * as Logger from 'utils/logger'
import {
    getCalculatedLinks,
    isStationaryBase,
    getStationaryPoints,
    getStationaryPointsBase,
} from 'construction-features'
import { Position } from 'types'
import { createCreepName } from 'utils/creep-name'
import { findStorageOverflow } from 'utils/storage-drop'
import { fromBodyPlanSafe } from 'utils/parts'
import { findBoostLab } from 'managers/lab-manager'
import { getUpgraderSpots } from 'utils/upgrader-spots'
import { getVirtualControllerLink } from 'utils/virtual-storage'
import { hasNoEnergy } from 'utils/energy-harvesting'
import { isBoosted } from 'utils/boosted-upgrader'
import {
    forecastUpgradeEnergy,
    isAboveStorageTarget,
    isWorkTick,
    storageTarget,
} from 'storage-pacing'
import { getCreeps, moveToStationaryPoint } from 'utils/creep'
import { moveWithinRoom } from 'utils/travel'
import { PRESPAWN_MARGIN } from 'roles/energy-hauler'
import partition from 'lodash/partition'
import times from 'lodash/times'
import { wrap } from 'utils/profiling'

const ROLE = 'static-upgrader'

export interface StaticUpgrader extends Creep {
    memory: StaticUpgraderMemory
}

interface StaticUpgraderMemory extends CreepMemory {
    role: 'static-upgrader'
    pos: Position
    sourceId: Id<StructureLink | StructureContainer>
    sinkId: Id<StructureController>
    /** Ticks it took to reach a spot, so its replacement can set out that much earlier */
    tripTicks?: number
}

export class StaticUpgraderCreep {
    readonly creep: StaticUpgrader

    constructor(creep: StaticUpgrader) {
        this.creep = creep
    }

    /** The room's spots with those other creeps stand on, the deepest first */
    getSpots(): { pos: Position; isTaken: boolean }[] {
        const { room, memory, name } = this.creep
        const spots = getUpgraderSpots(room)
        return (spots.length > 0 ? spots : [memory.pos]).map((pos) => ({
            pos,
            isTaken: room.lookForAt(LOOK_CREEPS, pos.x, pos.y).some((creep) => creep.name !== name),
        }))
    }

    run(): void {
        if (this.creep.spawning) {
            return
        }
        const spots = this.getSpots()
        // Without a free spot it waits at the one nearest to the storage for an old upgrader to die
        const target = spots.find(({ isTaken }) => !isTaken) ?? spots[spots.length - 1]
        this.recordTrip(target.pos)
        const isInSpot = spots.some(({ pos }) => this.creep.pos.isEqualTo(pos.x, pos.y))
        if (!isInSpot && this.getBoosted()) {
            return
        }
        // It moves on when a deeper spot is free, so that new upgraders can reach the ones behind it
        if (!this.creep.pos.inRangeTo(target.pos.x, target.pos.y, target.isTaken ? 1 : 0)) {
            this.moveTo(target.pos, spots)
        }
        if (!isInSpot) {
            return
        }

        // Both work in one tick, so it refills before it runs out and never stops upgrading
        const work = this.creep.getActiveBodyparts(WORK)
        if (this.creep.store.getUsedCapacity(RESOURCE_ENERGY) < 2 * work) {
            this.getEnergy()
        }
        const mayWork = isBoosted(this.creep) || isWorkTick(this.creep.room)
        if (!hasNoEnergy(this.creep) && mayWork) {
            this.upgradeController()
        }
    }

    /** A new upgrader stops at a lab with boosts on its way. Returns true while it does. */
    getBoosted(): boolean {
        const lab = findBoostLab(this.creep)
        if (!lab) {
            return false
        }
        const err = lab.boostCreep(this.creep)
        if (err === ERR_NOT_IN_RANGE) {
            moveWithinRoom(this.creep, { pos: lab.pos, range: 1 })
        } else if (err !== OK) {
            Logger.error('static-upgrader:boost:failed', this.creep.name, err)
            return false
        }
        return true
    }

    /**
     * Notes how long the walk took, once. It ends next to the spot, not on it, so that waiting for
     * the old upgrader to die does not count.
     */
    recordTrip(spot: Position): void {
        if (
            this.creep.memory.tripTicks === undefined &&
            this.creep.ticksToLive !== undefined &&
            this.creep.pos.inRangeTo(spot.x, spot.y, 1)
        ) {
            this.creep.memory.tripTicks = CREEP_LIFE_TIME - this.creep.ticksToLive
        }
    }

    moveTo(spot: Position, spots: { pos: Position; isTaken: boolean }[]): void {
        const [taken, open] = partition(spots, ({ isTaken }) => isTaken)
        const err = moveToStationaryPoint(
            new RoomPosition(spot.x, spot.y, this.creep.room.name),
            this.creep,
            open.map(({ pos }) => pos),
            taken.map(({ pos }) => pos),
        )
        // There is no path for a moment while the upgrader in front moves up
        if (err !== OK && err !== ERR_TIRED) {
            Logger.warning('static-upgrader:move:failed', this.creep.name, spot.x, spot.y, err)
        }
    }

    getEnergy(): void {
        // The container it was spawned for may have made way for the link since
        const source =
            Game.getObjectById<StructureLink | StructureContainer>(this.creep.memory.sourceId) ??
            getVirtualControllerLink(this.creep.room.name)
        if (!source) {
            Logger.warning(
                'static-upgrader:get-energy:source-not-found',
                this.creep.name,
                this.creep.memory.sourceId,
            )
            return
        }
        if (source.store.getUsedCapacity(RESOURCE_ENERGY) === 0) {
            return
        }
        const err = this.creep.withdraw(source, RESOURCE_ENERGY)
        if (err !== OK) {
            Logger.warning('static-upgrader:get-energy:failed', this.creep.name, err)
        }
    }

    upgradeController(): void {
        const controller = Game.getObjectById<StructureController>(this.creep.memory.sinkId)
        if (!controller) {
            Logger.error(
                'static-upgrader:transfer-energy:sink-not-found',
                this.creep.name,
                this.creep.memory.sinkId,
            )
            return
        }
        const err = this.creep.upgradeController(controller)
        if (err !== OK) {
            Logger.warning('static-upgrader:transfer-energy:failed', this.creep.name, err)
        }
    }
}

const roleStaticUpgrader = {
    run: wrap((creep: StaticUpgrader) => {
        const runner = new StaticUpgraderCreep(creep)
        runner.run()
    }, 'runStaticUpgrader'),

    /**
     * Whether an upgrader dies before a replacement started now could be spawned and walk to the
     * spot, with PRESPAWN_MARGIN ticks to spare. A spawning one has no ticksToLive and is not dying.
     */
    isDying(creep: Creep): boolean {
        const { tripTicks = 0 } = (creep as StaticUpgrader).memory
        return (
            creep.ticksToLive !== undefined &&
            creep.ticksToLive < creep.body.length * CREEP_SPAWN_TIME + tripTicks + PRESPAWN_MARGIN
        )
    },

    /** Whether the room has no upgrader that will outlive the arrival of a replacement */
    isNeeded(room: Room): boolean {
        return getCreeps(ROLE, room).every((creep) => this.isDying(creep))
    },

    /** Upgraders that will outlive the arrival of a replacement */
    countLasting(room: Room): number {
        return getCreeps(ROLE, room).filter((creep) => !this.isDying(creep)).length
    },

    /** Whether the room has fewer lasting upgraders than it has the energy for */
    isExtraNeeded(room: Room): boolean {
        return this.countLasting(room) < countWantedUpgraders(room)
    },

    canCreate(spawnManager: SpawnManager, capacity: number): boolean {
        const parts = calculateParts(capacity, spawnManager.room)
        const memory = this.getMemory(spawnManager.room)
        const pos = this.getPosition(spawnManager.room)
        return parts !== null && memory !== null && pos !== null
    },

    create(spawnManager: SpawnManager, roomName: string, capacity: number): number {
        const parts = calculateParts(capacity, spawnManager.room)
        const memory = this.getMemory(spawnManager.room)
        const pos = this.getPosition(spawnManager.room)
        if (parts === null || parts.length === 0 || memory === null || pos === null) {
            Logger.error(
                'static-upgrader:create:failed',
                spawnManager.room.name,
                parts,
                capacity,
                pos,
            )
            throw new Error(`failed to create static-upgrader room ${roomName}`)
        }
        const err = spawnManager.spawnCreep(parts, createCreepName(ROLE, spawnManager.room.name), {
            memory,
        })
        return err
    },

    getMemory(room: Room): StaticUpgraderMemory | null {
        const points = getStationaryPoints(room)
        if (!points) {
            return null
        }
        const storage = room.controller
        const virtualLink = getVirtualControllerLink(room.name)
        if (!storage || !virtualLink) {
            return null
        }
        if (!isStationaryBase(points)) {
            throw new Error('static-upgrader: not a stationary base ' + room.name)
        }
        const pos = points.controllerLink
        // Plans from before 1.0.29 may have the upgrader on the link's own tile
        if (pos.x === virtualLink.pos.x && pos.y === virtualLink.pos.y) {
            return null
        }
        return {
            role: ROLE,
            home: room.name,
            pos,
            sourceId: virtualLink.id,
            sinkId: storage.id,
            tasks: [],
        }
    },

    getPosition(room: Room): Position | null {
        const points = getStationaryPointsBase(room)
        if (points === null) {
            return null
        }
        return points.storageLink
    },
}

/** Share of the controller's container that has to be full before another upgrader shares it */
const MIN_SHARED_CONTAINER_FILL = 0.25
/** Upgraders at such a container, until the storage holds enough for one more */
const CONTAINER_UPGRADERS = 2
/** How many times its target the storage has to hold for one more upgrader at the container */
const EXTRA_UPGRADER_TARGETS = 2

/**
 * How many upgraders a room keeps:
 * - with a controller link one for each time the storage holds its target, as far as there are
 *   spots and the storage's link can feed them. At RCL 8 the controller takes no more than one
 *   gives it.
 * - with a container in the link's place two, and three once the storage holds twice its target. But
 *   no more than the room is expected to have energy for as long as they live, and one while the
 *   container runs low with those there now. Before there is a storage it is two, and one more for
 *   each time the energy that piles up in its place decays as fast as an upgrader uses it.
 * - otherwise one
 */
export function countWantedUpgraders(room: Room): number {
    const controllerLink = getVirtualControllerLink(room.name)
    if (controllerLink?.structureType === STRUCTURE_CONTAINER) {
        const { store } = controllerLink
        const isFilled =
            store.getUsedCapacity(RESOURCE_ENERGY) >=
            store.getCapacity(RESOURCE_ENERGY) * MIN_SHARED_CONTAINER_FILL
        if (!isFilled) {
            return 1
        }
        const extra = room.storage
            ? Number(hasPlentyStored(room, room.storage))
            : countOverflowUpgraders(room)
        const affordable = room.storage
            ? Math.floor(forecastUpgradeEnergy(room) / getUpgraderUse(room))
            : Infinity
        const wanted = Math.min(
            getUpgraderSpots(room).length,
            CONTAINER_UPGRADERS + extra,
            affordable,
        )
        return Math.max(wanted, 1)
    }
    const links = getCalculatedLinks(room)
    if (
        !room.storage ||
        !links ||
        controllerLink?.structureType !== STRUCTURE_LINK ||
        room.controller?.level === 8 ||
        !isAboveStorageTarget(room)
    ) {
        return 1
    }
    const { storage, controller } = links
    const distance = Math.max(
        Math.abs(storage.x - controller.x),
        Math.abs(storage.y - controller.y),
    )
    const sentPerTick = (LINK_CAPACITY * (1 - LINK_LOSS_RATIO)) / (LINK_COOLDOWN * distance)
    const usedPerTick = getUpgraderUse(room)
    const stored = room.storage.store.getUsedCapacity(RESOURCE_ENERGY)
    const count = Math.min(
        Math.floor(stored / storageTarget(room)),
        getUpgraderSpots(room).length,
        Math.floor(sentPerTick / usedPerTick),
    )
    return Math.max(count, 1)
}

/** Whether the storage holds enough for one more upgrader at the container */
function hasPlentyStored(room: Room, { store }: StructureStorage): boolean {
    return (
        isAboveStorageTarget(room) &&
        store.getUsedCapacity(RESOURCE_ENERGY) >= EXTRA_UPGRADER_TARGETS * storageTarget(room)
    )
}

/** Upgraders that would use what now decays next to the storage's tile. A pile loses 0.1% a tick */
function countOverflowUpgraders(room: Room): number {
    const energy = findStorageOverflow(room).reduce((total, { amount }) => total + amount, 0)
    return Math.floor(energy / ENERGY_DECAY / getUpgraderUse(room))
}

/** Energy a tick that a new upgrader of the room would use */
function getUpgraderUse(room: Room): number {
    const body = calculateParts(room.energyCapacityAvailable, room) ?? []
    return body.filter((part) => part === WORK).length * UPGRADE_CONTROLLER_POWER
}

/** WORK parts in one copy of the body plan */
const WORK_PER_COPY = 5
/** Energy a source gives a tick, which that many WORK parts use up */
const SOURCE_ENERGY_PER_TICK = SOURCE_ENERGY_CAPACITY / ENERGY_REGEN_TIME

/**
 * Mostly WORK, as it stands next to its link: 2 CARRY hold several ticks of energy, and 1 MOVE for
 * every 5 WORK gets it there. While the storage is below its target the controller link gets only
 * what a source sends, so the upgrader is no bigger than one source can feed. At RCL 8 the
 * controller takes no more than CONTROLLER_MAX_UPGRADE_PER_TICK.
 */
export function calculateParts(capacity: number, room: Room): BodyPartConstant[] | null {
    const maxWork = Math.min(
        isAboveStorageTarget(room) ? Infinity : SOURCE_ENERGY_PER_TICK,
        room.controller?.level === 8 ? CONTROLLER_MAX_UPGRADE_PER_TICK : Infinity,
    )
    const plan = [...times(WORK_PER_COPY, () => WORK), MOVE]
    const parts = fromBodyPlanSafe(capacity, plan, {
        fixed: [CARRY, CARRY],
        maxCopies: maxWork / WORK_PER_COPY,
    })
    return parts?.includes(WORK) ? parts : null
}

export default roleStaticUpgrader
