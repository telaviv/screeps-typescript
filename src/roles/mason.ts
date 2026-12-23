import { SpawnManager } from 'managers/spawn-manager'
import * as Logger from 'utils/logger'
import * as TaskRunner from 'tasks/runner'
import * as TransferTask from 'tasks/transfer'
import { ResourceCreep, ResourceCreepMemory } from 'tasks/types'
import {
    getConstructionSites,
    getSpawnSites,
    getWallSites,
    getWeakestWall,
    hasFragileWall,
    hasWallSite,
    hasWeakWall,
} from 'utils/room'
import { getEnergy, hasNoEnergy } from 'utils/energy-harvesting'
import { moveToRoom, moveToParkingSpot } from 'utils/travel'
import { stepOffRoad } from 'utils/parking'
import { profile, wrap } from 'utils/profiling'
import autoIncrement from 'utils/autoincrement'
import { getWorkInterval } from 'storage-pacing'
import { fromBodyPlan } from 'utils/parts'
import RoomQuery from 'spawn/room-query'
import { recycle } from 'utils/creep'
import EnergySinkManager from 'managers/energy-sink-manager'

const ROLE = 'mason'

/** Modulo divisor for throttling repair actions based on WORK parts */
const WORK_MODULO = 3
/** Repairs are throttled to save energy while storage holds less than this */
const LOW_STORAGE_ENERGY = 50000

/** Mason creep with typed memory */
export interface Mason extends ResourceCreep {
    memory: MasonMemory
}

/** Memory structure for mason creeps */
interface MasonMemory extends ResourceCreepMemory {
    role: 'mason'
    home: string
    /** The wall or other structure being repaired, kept until it is full or energy runs out */
    repairTarget: Id<Structure> | null
}

/**
 * Dedicated wall and rampart repair creep.
 * Focuses on building and repairing defensive structures, and repairs the room's other
 * structures (see EnergySinkManager) once no wall is fragile.
 */
export class MasonCreep {
    readonly creep: Mason

    constructor(creep: Mason) {
        this.creep = creep
    }

    /**
     * Checks if a mason should be created for a room.
     * @param room - The room to check
     */
    static shouldCreate(room: Room): boolean {
        return hasWeakWall(room) || hasWallSite(room)
    }

    get memory(): MasonMemory {
        return this.creep.memory
    }

    get repairTarget(): Id<Structure> | null {
        return this.memory.repairTarget
    }

    set repairTarget(target: Id<Structure> | null) {
        this.memory.repairTarget = target
    }

    get room(): Room {
        return this.creep.room
    }

    get home(): string {
        return this.memory.home
    }

    /**
     * Main mason behavior loop.
     * Collects energy, builds wall sites, and repairs weak walls.
     */
    @profile
    run(): void {
        if (this.creep.spawning) {
            return
        }

        if (this.creep.memory.tasks.length > 0) {
            const task = this.creep.memory.tasks[0]
            this.creep.say('🧱⚡')
            TaskRunner.run(task, this.creep)
            return
        }

        if (!this.isAtHome()) {
            this.goHome()
            return
        }

        if (this.hasNoEnergy()) {
            this.repairTarget = null
            getEnergy(this.creep)
        } else if (this.creep.room.memory.collapsed === true) {
            this.transferEnergy()
        } else if (this.hasSpawnSite()) {
            this.build(true)
        } else if (
            hasFragileWall(this.room) ||
            this.repairTarget ||
            EnergySinkManager.canRepairNonWalls(this.room)
        ) {
            this.repair()
        } else if (hasWallSite(this.room)) {
            this.repairTarget = null
            this.build()
        } else if (hasWeakWall(this.room)) {
            this.repair()
        } else {
            recycle(this.creep)
        }
    }

    private hasNoEnergy(): boolean {
        return hasNoEnergy(this.creep)
    }

    private hasSpawnSite(): boolean {
        return getSpawnSites(this.creep.room).length > 0
    }

    /** Repairs the current target until it is full, then picks the next one */
    private repair() {
        this.creep.say('🧱🧱')

        let structure: Structure | null = null
        if (this.repairTarget) {
            structure = Game.getObjectById(this.repairTarget)
            if (structure === null) {
                Logger.warning('mason:repair:target:failure', this.creep.name, this.repairTarget)
            }
        }

        if (structure !== null && structure.hits >= structure.hitsMax) {
            structure = null
        }
        if (structure === null) {
            this.repairTarget = null
            structure = this.findRepairTarget()
        }

        if (structure === null) {
            Logger.warning('mason:repair:cant-repair', this.creep.name)
            return
        }

        if (!this.creep.pos.inRangeTo(structure, 3)) {
            moveToParkingSpot(this.creep, { pos: structure.pos, range: 3 })
            return
        }

        this.repairTarget = structure.id
        if (!this.isRepairTick()) {
            Logger.debug('mason:repair:skip', this.creep.name, structure.id)
            return
        }

        const err = this.creep.repair(structure)
        if (err === ERR_NOT_IN_RANGE) {
            moveToParkingSpot(this.creep, { pos: structure.pos, range: 3 })
        } else if (err === OK) {
            stepOffRoad(this.creep, { pos: structure.pos, range: 3 })
        } else if (err !== ERR_TIRED) {
            Logger.warning('logistics:repair-wall:failure', this.creep.name, err)
        }
    }

    /** Fragile walls first, then other damaged structures, then the weakest wall */
    private findRepairTarget(): Structure | null {
        if (hasFragileWall(this.room)) {
            return getWeakestWall(this.room)
        }
        return EnergySinkManager.findRepairTarget(this.creep) ?? getWeakestWall(this.room)
    }

    /**
     * Checks if the mason may repair now: every tick, or only some ticks when energy is low, and
     * fewer still below half the storage floor
     */
    private isRepairTick(): boolean {
        const stored = this.room.storage?.store.getUsedCapacity(RESOURCE_ENERGY) ?? 0
        if (stored >= LOW_STORAGE_ENERGY) {
            return true
        }
        const interval = Math.floor(this.creep.getActiveBodyparts(WORK) / WORK_MODULO) + 1
        return Game.time % (interval * getWorkInterval(this.room)) === 0
    }

    /**
     * Builds wall construction sites.
     * @param includeNonWallSites - If true, also builds non-wall sites
     */
    private build(includeNonWallSites = false) {
        this.creep.say('🧱🏗️')
        const targets = includeNonWallSites
            ? getConstructionSites(this.creep.room)
            : getWallSites(this.creep.room)
        if (targets.length) {
            const err = this.creep.build(targets[0])
            if (err === ERR_NOT_IN_RANGE) {
                const nerr = moveToParkingSpot(this.creep, { pos: targets[0].pos, range: 3 })
                // A tired mason moves next tick
                if (nerr !== OK && nerr !== ERR_TIRED) {
                    Logger.warning('mason:build:moveTo:failure', nerr, this.creep.name)
                }
            } else if (err === OK) {
                stepOffRoad(this.creep, { pos: targets[0].pos, range: 3 })
            } else {
                Logger.warning('mason:build:failure', err, this.creep.name)
            }
        } else {
            Logger.warning('mason:build', 'nothing to build', this.creep.room.name)
        }
    }

    /** Transfers energy to spawns during collapse recovery */
    private transferEnergy() {
        this.creep.say('🧱🚚')
        TransferTask.makeRequest(this.creep)
    }

    /** Moves to home room */
    private goHome() {
        moveToRoom(this.creep, this.home)
    }

    /** Checks if in home room */
    private isAtHome() {
        return this.creep.room.name === this.home
    }
}

/** Role module for mason wall/rampart repair creeps */
export default {
    /**
     * Runs the mason behavior for a creep.
     * @param creep - The mason creep
     */
    run: wrap((creep: Mason) => {
        const mason = new MasonCreep(creep)
        mason.run()
    }, `mason:run`),

    /**
     * Creates a mason creep.
     * @param spawnManager - The spawn to create from
     * @param capacity - Energy capacity override
     */
    create(spawnManager: SpawnManager, capacity?: number): number {
        if (!capacity) {
            capacity = spawnManager.room.energyAvailable
        }
        // With every road built, one MOVE for each CARRY and WORK is enough
        const plan = new RoomQuery(spawnManager.room).allRoadsBuilt()
            ? [CARRY, WORK, MOVE]
            : [CARRY, WORK, MOVE, MOVE]
        const parts = fromBodyPlan(capacity, plan)
        return spawnManager.spawnCreep(
            parts,
            `${ROLE}:${spawnManager.room.name}:${autoIncrement()}`,
            {
                memory: {
                    role: ROLE,
                    home: spawnManager.room.name,
                    tasks: [],
                    idleTimestamp: null,
                    repairTarget: null,
                } as MasonMemory,
            },
        )
    },
}
