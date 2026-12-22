import * as Logger from 'utils/logger'
import {
    isStationaryBase,
    getStationaryPoints,
    getStationaryPointsBase,
} from 'construction-features'
import { Position } from 'types'
import autoIncrement from 'utils/autoincrement'
import { fromBodyPlanSafe } from 'utils/parts'
import { getTotalWithdrawableResources } from 'tasks/withdraw'
import { findBoostLab } from 'managers/lab-manager'
import { getVirtualControllerLink } from 'utils/virtual-storage'
import { hasNoEnergy } from 'utils/energy-harvesting'
import { isAboveStorageTarget } from 'storage-pacing'
import { getCreeps, moveToStationaryPoint } from 'utils/creep'
import { moveWithinRoom } from 'utils/travel'
import { PRESPAWN_MARGIN } from 'roles/energy-hauler'
import times from 'lodash/times'
import { wrap } from 'utils/profiling'

const ROLE = 'static-upgrader'
const FULL_ENERGY_THRESHOLD = 20000

export interface StaticUpgrader extends Creep {
    memory: StaticUpgraderMemory
}

interface StaticUpgraderMemory extends CreepMemory {
    role: 'static-upgrader'
    pos: Position
    sourceId: Id<StructureLink | StructureContainer>
    sinkId: Id<StructureController>
    /** Ticks it took to reach its spot, so its replacement can set out that much earlier */
    tripTicks?: number
}

export class StaticUpgraderCreep {
    readonly creep: StaticUpgrader

    constructor(creep: StaticUpgrader) {
        this.creep = creep
    }

    get pos(): RoomPosition {
        // god help us if the creep is in the wrong room
        return new RoomPosition(
            this.creep.memory.pos.x,
            this.creep.memory.pos.y,
            this.creep.room.name,
        )
    }

    run(): void {
        if (this.creep.spawning) {
            return
        }
        this.recordTrip()
        if (!this.isAtPosition()) {
            if (!this.getBoosted() && !this.isWaitingForSpot()) {
                this.moveToPosition()
            }
            return
        }

        // Both work in one tick, so it refills before it runs out and never stops upgrading
        const work = this.creep.getActiveBodyparts(WORK)
        if (this.creep.store.getUsedCapacity(RESOURCE_ENERGY) < 2 * work) {
            this.getEnergy()
        }
        if (!hasNoEnergy(this.creep)) {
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
    recordTrip(): void {
        if (
            this.creep.memory.tripTicks === undefined &&
            this.creep.ticksToLive !== undefined &&
            this.creep.pos.inRangeTo(this.pos, 1)
        ) {
            this.creep.memory.tripTicks = CREEP_LIFE_TIME - this.creep.ticksToLive
        }
    }

    /** Whether it is next to its spot while the upgrader it replaces still stands there */
    isWaitingForSpot(): boolean {
        return (
            this.creep.pos.inRangeTo(this.pos, 1) &&
            this.pos
                .lookFor(LOOK_CREEPS)
                .some((creep) => creep.my && creep.memory.role === this.creep.memory.role)
        )
    }

    isAtPosition(): boolean {
        return this.creep.pos.isEqualTo(this.pos)
    }

    moveToPosition(): void {
        const err = moveToStationaryPoint(this.pos, this.creep)
        if (err !== OK && err !== ERR_TIRED) {
            Logger.error('harvester:moveToHarvestPos:failure', this.creep.name, this.pos, err)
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

    shouldUpgradeThisTick(): boolean {
        // so that all resources aren't spent on upgrading we throttle the upgrade rate
        const mod = this.getUpgradeMod(this.creep.room)
        return Game.time % mod === 0
    }

    getUpgradeMod(room: Room): number {
        const withdrawEnergy = getTotalWithdrawableResources(room)
        if (withdrawEnergy > FULL_ENERGY_THRESHOLD) {
            return 1
        }

        const total = room.energyCapacityAvailable - SPAWN_ENERGY_CAPACITY
        const available = room.energyAvailable
        if (available < total / 2) {
            return 4
        }
        if (available < total) {
            return 2
        }
        return 1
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

    canCreate(spawn: StructureSpawn, capacity: number): boolean {
        const parts = calculateParts(capacity, spawn.room)
        const memory = this.getMemory(spawn.room)
        const pos = this.getPosition(spawn.room)
        return parts !== null && memory !== null && pos !== null
    },

    create(spawn: StructureSpawn, roomName: string, capacity: number): number {
        const parts = calculateParts(capacity, spawn.room)
        const memory = this.getMemory(spawn.room)
        const pos = this.getPosition(spawn.room)
        if (parts === null || parts.length === 0 || memory === null || pos === null) {
            Logger.error('static-upgrader:create:failed', spawn.room.name, parts, capacity, pos)
            throw new Error(`failed to create static-upgrader room ${roomName}`)
        }
        const err = spawn.spawnCreep(parts, `${ROLE}:${spawn.room.name}:${autoIncrement()}`, {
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
