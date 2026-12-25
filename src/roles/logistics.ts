import { SpawnManager } from 'managers/spawn-manager'
import filter from 'lodash/filter'

import * as Logger from 'utils/logger'
import * as SignTask from 'tasks/sign'
import * as TaskRunner from 'tasks/runner'
import * as TransferTask from 'tasks/transfer'
import {
    LogisticsCreep,
    LogisticsMemory,
    LogisticsPreference,
    NO_TASK,
    PREFERENCE_BASE_REPAIRER,
    PREFERENCE_WORKER,
    TASK_BASE_DEFENSE,
    TASK_BUILDING,
    TASK_COLLECTING,
    TASK_DISMANTLING,
    TASK_HAULING,
    TASK_MINING,
    TASK_REPAIRING,
    TASK_STORE,
    TASK_TRAVELING,
    TASK_UPGRADING,
    TASK_WALL_REPAIRS,
    MAX_TICKS_TO_DOWNGRADE,
} from './logistics-constants'
import { fromBodyPlan, fromBodyPlanSafe } from 'utils/parts'
import {
    findMyRooms,
    getConstructionSites,
    hasHostileCreeps,
    hasNoSpawns,
    hasOwnFragileWall,
    isFragileWall,
    isSiteComing,
} from 'utils/room'
import { hasNoEnergy, isFullOfEnergy } from 'utils/energy-harvesting'
import {
    isMinePair,
    moveToRoom,
    moveToRoomForMineTravel,
    moveToParkingSpot,
    moveWithinRoom,
} from 'utils/travel'
import { mprofile, profile } from 'utils/profiling'
import EnergySinkManager from 'managers/energy-sink-manager'
import RoomQuery from 'spawn/room-query'
import { addEnergyTask } from 'tasks/usage-utils'
import { findTaskByType } from 'tasks/utils'
import { getBuildManager } from 'managers/build-manager'
import { pruneStaleMoveFromPositions } from 'construction-movement'
import { getConstructionFeaturesV3, getMinePaths } from 'construction-features'
import { isMiningTask } from 'tasks/mining/utils'
import { hasBoostedUpgrader } from 'utils/boosted-upgrader'
import { getWorkInterval, isWorkTick } from 'storage-pacing'
import { spawnCreep } from 'utils/spawn'
import { clearSite, stepAside } from 'utils/parking'
import { moveOffExitTile, recycle, wander } from 'utils/creep'
import { followMinePath } from 'utils/mine-travel'

export const ROLE = 'logistics'
/** What a room needs to recover from a low storage: these are built at full speed even then */
const RECOVERY_STRUCTURES: StructureConstant[] = [
    STRUCTURE_SPAWN,
    STRUCTURE_EXTENSION,
    STRUCTURE_TOWER,
    STRUCTURE_STORAGE,
]
/** Ticks of idle time before a worker logistics creep suicides */
const SUICIDE_TIME = 40
/** Maximum idle time before preventing new creep spawns */
const RESPAWN_IDLE_LIMIT = 0
/** Ticks idle before showing sleep emoji */
const SLEEP_SAY_TIME = 10
/**
 * A mine's repairer is done once nothing there is worn below this. Something always is a little, so
 * waiting for full health would keep it there for life.
 */
const REPAIRED_THRESHOLD = 0.9
/** Controller downgrade threshold that triggers upgrading priority */

/** Emoji display for each task type */
const TASK_EMOJIS = {
    [TASK_HAULING]: '🚚',
    [TASK_BUILDING]: '🏗️',
    [TASK_REPAIRING]: '🛠️',
    [TASK_COLLECTING]: '⚡',
    [TASK_UPGRADING]: '🌃',
    [TASK_MINING]: '⛏️',
    [TASK_STORE]: '🏪',
    [TASK_WALL_REPAIRS]: '🧱',
    [TASK_BASE_DEFENSE]: '🛡️',
    [TASK_TRAVELING]: '🚎',
    [TASK_DISMANTLING]: '🚜',
    [NO_TASK]: '🤔',
}

/** Emoji display for each preference type */
const PREFERENCE_EMOJIS = {
    [TASK_HAULING]: '🚚',
    [TASK_BUILDING]: '🏗️',
    [TASK_REPAIRING]: '🛠️',
    [TASK_COLLECTING]: '⚡',
    [TASK_UPGRADING]: '🌃',
    [TASK_WALL_REPAIRS]: '🧱',
    [PREFERENCE_WORKER]: '👷',
    [PREFERENCE_BASE_REPAIRER]: '🛡️',
}

/** Base body unit for logistics creeps: 1 WORK, 1 CARRY, 2 MOVE */
const BODY_PLAN_UNIT = [WORK, CARRY, MOVE, MOVE]
/**
 * One MOVE for each WORK and CARRY: full speed on roads, and one tick more for each plain tile off
 * them when full, whatever the body's size. More WORK for the energy and the spawn time.
 */
export const ROAD_BODY_PLAN_UNIT = [WORK, CARRY, MOVE]

/** Options for creating a logistics creep */
interface CreateOpts {
    home?: string
    rescue?: boolean
    capacity?: number
    noSuicide?: boolean
    noRepairLimit?: boolean
}

/**
 * General-purpose worker creep that dynamically switches between tasks.
 * Tasks include collecting, hauling, building, upgrading, repairing, and wall repairs.
 */
class RoleLogistics {
    private creep: LogisticsCreep

    constructor(creep: LogisticsCreep) {
        this.creep = creep
    }

    /**
     * Main logistics behavior loop.
     * Manages task switching, idle detection, and task execution.
     */
    @profile
    public run(): void {
        if (this.creep.spawning) {
            return
        }
        // Escape room exit tiles before running any task logic.  Any code path that does not
        // issue a move will leave the creep on the exit tile, causing the engine to teleport it
        // back to the previous room on the next tick and creating an infinite oscillation loop.
        if (moveOffExitTile(this.creep)) {
            return
        }
        if (this.creep.memory.recycling) {
            this.recycleAtBase()
            return
        }
        if (this.creep.memory.tasks.length > 0 || this.creep.memory.currentTask !== NO_TASK) {
            this.unidle()
        } else {
            this.idle()
        }

        this.say()
        this.updateMemory()
        if (
            !this.creep.memory.noSuicide &&
            this.idleTime() > SUICIDE_TIME &&
            this.creep.memory.preference === PREFERENCE_WORKER
        ) {
            this.creep.suicide()
            return
        }

        const currentTask = this.creep.memory.currentTask
        const tasks = this.creep.memory.tasks

        if (tasks.length > 0) {
            this.runTask()
            return
        } else if (this.canSign()) {
            SignTask.makeRequest(this.creep)
        } else if (currentTask === TASK_COLLECTING) {
            this.getResources()
        } else if (currentTask === TASK_HAULING) {
            this.haulEnergy()
        } else if (currentTask === TASK_DISMANTLING) {
            this.dismantle()
        } else if (currentTask === TASK_BUILDING) {
            this.build()
        } else if (currentTask === TASK_UPGRADING) {
            this.upgrade()
        } else if (currentTask === TASK_REPAIRING) {
            this.repair()
        } else if (currentTask === TASK_WALL_REPAIRS) {
            this.repairWalls()
        } else if (currentTask === TASK_BASE_DEFENSE) {
            this.baseDefense()
        } else if (currentTask === TASK_TRAVELING) {
            this.travel()
        } else if (currentTask === NO_TASK) {
            this.assignWorkerPreference()
        }
        if (tasks.length > 0) {
            this.runTask()
            return
        }
    }

    /**
     * Checks if the creep can sign the controller. Only in its home room: a worker sent to a new
     * base far away would spend the sign task's whole timeout on the trip, and a timed-out sign is
     * not tried again for SIGN_RETRY_TIME ticks
     */
    @profile
    private canSign(): boolean {
        if (this.creep.room.name !== this.creep.memory.home) {
            return false
        }
        const home = Game.rooms[this.creep.memory.home]
        if (!home || !SignTask.needsSign(home)) {
            return false
        }
        const task = findTaskByType('sign')
        return task === undefined
    }

    /**
     * Static entry point for running logistics creep behavior.
     * @param creep - The logistics creep to run
     */
    public static staticRun(creep: LogisticsCreep): void {
        return new RoleLogistics(creep).run()
    }

    /** Attempts to find and collect energy from available sources */
    @profile
    private getResources(): void {
        if (this.isMineRepaired()) {
            this.recycleAtBase()
            return
        }
        const energyTask = addEnergyTask(this.creep, { includeMining: true })
        if (!energyTask && this.creep.room.name !== this.creep.memory.home) {
            // Nothing to collect on the way: keep going home. Falling back to no task would not
            // move it, as an empty creep is set back to collecting at the start of each tick
            this.travel()
            return
        }
        if (!energyTask) {
            // No energy available - try dismantling as fallback (doesn't need energy)
            if (this.needsDismantling()) {
                this.creep.memory.currentTask = TASK_DISMANTLING
            } else {
                this.setToNoTask('no tasks could be made')
            }
        }
    }

    /**
     * Sets the creep to idle state with no task.
     * @param reason - Debug reason for the state change
     */
    @profile
    private setToNoTask(reason: string): void {
        if (this.creep.memory.tasks.length > 0) {
            Logger.warning('logistics:setToNoTask:failure:hasTasks', this.creep.name, reason)
            return
        }
        this.creep.memory.currentTask = NO_TASK
    }

    /** Updates task state based on energy levels and room conditions */
    @profile
    private updateMemory() {
        const memory = this.creep.memory
        const currentTask = memory.currentTask
        const rq = new RoomQuery(this.creep.room)
        const homeRoom = Game.rooms[memory.home]

        if (
            currentTask === TASK_COLLECTING &&
            (isFullOfEnergy(this.creep) || (this.creep.ticksToLive ?? 0) < 50)
        ) {
            if (
                !rq.getCreepCount('energy-hauler') &&
                this.creep.room.energyAvailable < this.creep.room.energyCapacityAvailable
            ) {
                memory.currentTask = TASK_HAULING
            } else if (
                homeRoom?.controller?.my &&
                homeRoom.controller.ticksToDowngrade < MAX_TICKS_TO_DOWNGRADE
            ) {
                memory.currentTask = TASK_UPGRADING
            } else if (
                memory.preference === PREFERENCE_WORKER ||
                memory.preference === PREFERENCE_BASE_REPAIRER
            ) {
                this.assignWorkerPreference()
            } else {
                memory.currentTask = memory.preference
            }
        } else if (currentTask !== TASK_COLLECTING && hasNoEnergy(this.creep)) {
            memory.currentTask = TASK_COLLECTING
        }
    }

    /** Assigns the next task based on room priorities for worker-preference creeps */
    @profile
    private assignWorkerPreference() {
        this.creep.memory.currentTarget = undefined
        const memory = this.creep.memory
        const buildManager = getBuildManager(this.creep.room)
        const rq = new RoomQuery(this.creep.room)
        const hasSafeMode = this.creep.room.controller?.safeMode
        const homeRoom = Game.rooms[memory.home]
        const homeController = homeRoom?.controller

        if (this.creep.room.name !== memory.home) {
            Logger.info('logistics:assignWorkerPreference:traveling', this.creep.name)
            memory.currentTask = TASK_TRAVELING
        } else if (homeController?.my && homeController.ticksToDowngrade < MAX_TICKS_TO_DOWNGRADE) {
            Logger.info('logistics:assignWorkerPreference:upgrading-downgrade', this.creep.name)
            memory.currentTask = TASK_UPGRADING
            return
        } else if (this.creep.room.controller?.my && hasNoSpawns(this.creep.room)) {
            Logger.info('logistics:assignWorkerPreference:building-no-spawns', this.creep.name)
            memory.currentTask = TASK_BUILDING
        } else if (!rq.getCreepCount('energy-hauler') && TransferTask.makeRequest(this.creep)) {
            Logger.info('logistics:assignWorkerPreference:hauling', this.creep.name)
            memory.currentTask = TASK_HAULING
        } else if (memory.preference === PREFERENCE_BASE_REPAIRER) {
            // Base repairer focuses on base defense (wall repairs even if not fragile)
            Logger.info('logistics:assignWorkerPreference:base-defense', this.creep.name)
            memory.currentTask = TASK_BASE_DEFENSE
        } else {
            // Prioritize wall repairs when needed
            if (!hasSafeMode && hasOwnFragileWall(this.creep.room)) {
                Logger.info(
                    'logistics:assignWorkerPreference:wall-repairs-no-safemode',
                    this.creep.name,
                )
                memory.currentTask = TASK_WALL_REPAIRS
            } else if (buildManager && buildManager.hasNonWallConstructionSites()) {
                Logger.info('logistics:assignWorkerPreference:building', this.creep.name)
                memory.currentTask = TASK_BUILDING
            } else if (homeController?.level === 2) {
                Logger.info(
                    'logistics:assignWorkerPreference:upgrading-rcl2-safemode',
                    this.creep.name,
                )
                memory.currentTask = TASK_UPGRADING
            } else if (
                hasSafeMode &&
                hasOwnFragileWall(this.creep.room) &&
                (homeController?.level ?? 0) > 2
            ) {
                Logger.info(
                    'logistics:assignWorkerPreference:wall-repairs-safemode',
                    this.creep.name,
                )
                memory.currentTask = TASK_WALL_REPAIRS
            } else if (EnergySinkManager.canRepairNonWalls(this.creep.room)) {
                Logger.info('logistics:assignWorkerPreference:repairing', this.creep.name)
                memory.currentTask = TASK_REPAIRING
            } else if (homeController?.my) {
                Logger.info('logistics:assignWorkerPreference:upgrading-owned', this.creep.name)
                // Only upgrade if we own the controller
                memory.currentTask = TASK_UPGRADING
            } else if (this.needsDismantling()) {
                Logger.info('logistics:assignWorkerPreference:dismantling', this.creep.name)
                // Dismantling is lowest priority - only when no other work is available
                memory.currentTask = TASK_DISMANTLING
            } else {
                Logger.info('logistics:assignWorkerPreference:no-task', this.creep.name)
                // No work available
                memory.currentTask = NO_TASK
            }
        }
    }

    /** Checks if the room needs dismantling of misplaced structures */
    @profile
    say(): void {
        if (this.idleTime() > SLEEP_SAY_TIME) {
            this.creep.say('😴')
            this.wander()
            return
        }
        const memory = this.creep.memory
        const preference = PREFERENCE_EMOJIS[memory.preference]
        const currentTask = TASK_EMOJIS[memory.currentTask]
        const tasks = this.creep.memory.tasks
        if (tasks.length > 0 && tasks[0] === undefined) {
            throw new Error(
                `undefined task: ${this.creep.name}: ${JSON.stringify(tasks)} $${tasks.length}`,
            )
        }
        if (tasks.length > 0 && isMiningTask(tasks[0])) {
            this.creep.say(`${preference} ⛏️`)
        } else if (currentTask === NO_TASK) {
            this.creep.say('🤔')
            this.wander()
        } else {
            this.creep.say(`${preference} ${currentTask}`)
        }
    }

    /** Returns ticks the creep has been idle */
    private idleTime(): number {
        return Game.time - (this.creep.memory.idleTimestamp || Game.time)
    }

    /** Marks the creep as idle, recording the timestamp */
    private idle(): void {
        if (this.creep.memory.idleTimestamp === null) {
            this.creep.memory.idleTimestamp = Game.time
        }
    }

    /** Clears the idle timestamp */
    private unidle(): void {
        this.creep.memory.idleTimestamp = null
    }

    /**
     * Builds construction sites (non-wall/rampart). While the room's storage is low it skips ticks,
     * except for what the room needs to recover, which it then builds first.
     */
    @profile
    private build(): void {
        const { room, pos } = this.creep
        const sites = this.getNonWallSites(room)
        const urgent =
            getWorkInterval(room) > 1
                ? sites.filter((site) => RECOVERY_STRUCTURES.includes(site.structureType))
                : []
        const target = pos.findClosestByRange(urgent.length > 0 ? urgent : sites)
        if (target) {
            if (urgent.length === 0 && this.isPausing(room, target.pos)) {
                return
            }
            const err = this.creep.build(target)
            if (err === ERR_NOT_IN_RANGE) {
                moveToParkingSpot(this.creep, { pos: target.pos, range: 3 })
            } else {
                if (err === ERR_INVALID_TARGET) {
                    clearSite(target)
                }
                stepAside(this.creep, { pos: target.pos, range: 3 })
            }
        } else if (isSiteComing(room)) {
            // One site is finished and the next shows up next tick: keep the energy for it
            return
        } else if (isFullOfEnergy(this.creep)) {
            Logger.info(
                'logistics:build:no-targets:calling-assignWorkerPreference',
                this.creep.name,
                this.creep.memory.preference,
            )
            this.assignWorkerPreference()
        } else {
            this.creep.memory.currentTask = TASK_COLLECTING
        }
    }

    /**
     * Gets construction sites excluding walls and ramparts.
     * @param room - The room to search
     */
    @profile
    getNonWallSites(room: Room): ConstructionSite[] {
        return getConstructionSites(room, {
            filter: (site: ConstructionSite) =>
                site.structureType !== STRUCTURE_WALL && site.structureType !== STRUCTURE_RAMPART,
        })
    }

    /**
     * Whether the creep is in reach of what it builds, repairs or upgrades, but skips this tick
     * because the room's storage is low
     */
    private isPausing(room: Room, pos: RoomPosition): boolean {
        return !isWorkTick(room) && this.creep.pos.inRangeTo(pos, 3)
    }

    /** Repairs fragile walls and ramparts */
    @profile
    repairWalls(): void {
        const buildManager = getBuildManager(this.creep.room)
        if (
            buildManager &&
            buildManager.hasNonWallConstructionSites() &&
            this.creep.memory.preference !== TASK_WALL_REPAIRS
        ) {
            this.creep.memory.currentTask = TASK_BUILDING
            return
        }

        let structure = null
        if (this.creep.memory.currentTarget) {
            structure = Game.getObjectById<Structure>(this.creep.memory.currentTarget)
            // Only clear target if structure doesn't exist or is fully repaired
            // Continue repairing even if it's no longer "fragile" until we run out of energy
            if (structure === null || structure.hits === structure.hitsMax) {
                Logger.warning(
                    'repair:target:complete',
                    this.creep.name,
                    this.creep.memory.currentTarget,
                )
                this.creep.memory.currentTarget = undefined
                structure = null
            }
        }

        if (structure === null) {
            structure = this.creep.pos.findClosestByRange(
                this.creep.room.find(FIND_STRUCTURES, { filter: (s) => isFragileWall(s) }),
            )
            if (structure === null) {
                // No fragile walls exist, reassign worker
                this.assignWorkerPreference()
                return
            }
            this.creep.memory.currentTarget = structure.id
        }

        if (this.isPausing(this.creep.room, structure.pos)) {
            return
        }
        const err = this.creep.repair(structure)
        if (err === ERR_NOT_IN_RANGE) {
            moveToParkingSpot(
                this.creep,
                { pos: structure.pos, range: 3 },
                { visualizePathStyle: { stroke: '#ffffff' } },
            )
        } else if (err === OK) {
            stepAside(this.creep, { pos: structure.pos, range: 3 })
        } else {
            Logger.warning('logistics:repair-wall:failure', this.creep.name, err)
        }
    }

    /** Performs base defense repairs (walls even if not fragile) */
    @profile
    baseDefense(): void {
        let structure = null
        if (this.creep.memory.currentTarget) {
            structure = Game.getObjectById<Structure>(this.creep.memory.currentTarget)
            // Only clear target if structure doesn't exist or is fully repaired
            if (structure === null || structure.hits === structure.hitsMax) {
                Logger.warning(
                    'base-defense:target:complete',
                    this.creep.name,
                    this.creep.memory.currentTarget,
                )
                this.creep.memory.currentTarget = undefined
                structure = null
            }
        }

        if (structure === null) {
            // Find any wall or rampart that needs repair (not just fragile)
            structure = this.creep.pos.findClosestByRange(
                this.creep.room.find(FIND_STRUCTURES, {
                    filter: (s) =>
                        (s.structureType === STRUCTURE_WALL ||
                            s.structureType === STRUCTURE_RAMPART) &&
                        s.hits < s.hitsMax,
                }),
            )
            if (structure === null) {
                // No walls need repair, reassign worker
                this.assignWorkerPreference()
                return
            }
            this.creep.memory.currentTarget = structure.id
        }

        const err = this.creep.repair(structure)
        if (err === ERR_NOT_IN_RANGE) {
            moveToParkingSpot(
                this.creep,
                { pos: structure.pos, range: 3 },
                { visualizePathStyle: { stroke: '#ffffff' } },
            )
        } else if (err === OK) {
            stepAside(this.creep, { pos: structure.pos, range: 3 })
        } else {
            Logger.warning('logistics:base-defense:failure', this.creep.name, err)
            this.creep.memory.currentTarget = undefined
        }
    }

    /** Checks if the room needs dismantling of misplaced structures */
    @profile
    private needsDismantling(): boolean {
        if (this.creep.room.controller?.my) {
            return false
        }
        const features = getConstructionFeaturesV3(this.creep.room)
        if (!features || features.type === 'none' || !features.movement) {
            return false
        }

        // Check if there are any structures to dismantle
        const movement = features.movement
        for (const structureType of Object.keys(movement)) {
            const arrays = movement[structureType as BuildableStructureConstant]
            if (arrays && arrays.moveFrom && arrays.moveFrom.length > 0) {
                return true
            }
        }

        return false
    }

    /** Dismantles misplaced structures based on movement diff */
    @profile
    private dismantle(): void {
        const features = getConstructionFeaturesV3(this.creep.room)
        if (!features || features.type === 'none' || !features.movement) {
            Logger.warning('logistics:dismantle:no-features', this.creep.name)
            this.assignWorkerPreference()
            return
        }

        // Find weakest structure to dismantle (lowest hits)
        let weakestStructure: Structure | null = null
        let lowestHits = Infinity

        for (const [structureType, { moveFrom }] of Object.entries(features.movement)) {
            for (const pos of moveFrom) {
                // Skip structures on map edges - they cannot be destroyed
                if (pos.x === 0 || pos.x === 49 || pos.y === 0 || pos.y === 49) {
                    continue
                }

                const structures = this.creep.room.lookForAt(LOOK_STRUCTURES, pos.x, pos.y)

                for (const structure of structures) {
                    if (structure.structureType === structureType) {
                        if (structure.hits < lowestHits) {
                            lowestHits = structure.hits
                            weakestStructure = structure
                        }
                    }
                }
            }
        }

        if (!weakestStructure) {
            pruneStaleMoveFromPositions(this.creep.room)
            this.assignWorkerPreference()
            return
        }

        const err = this.creep.dismantle(weakestStructure)
        if (err === ERR_NOT_IN_RANGE) {
            moveWithinRoom(this.creep, { pos: weakestStructure.pos, range: 1 })
        } else if (err === OK) {
            Logger.info(
                'logistics:dismantle:success',
                this.creep.name,
                weakestStructure.structureType,
                weakestStructure.pos,
            )
            // Continue dismantling - don't change task
            // The next tick will check if there are more structures to dismantle
        } else if (err === ERR_INVALID_TARGET) {
            // Structure was already destroyed or doesn't exist
            Logger.warning(
                'logistics:dismantle:invalid-target',
                this.creep.name,
                weakestStructure.pos,
            )
            // Don't change task - let next tick find another structure or reassign
        } else {
            Logger.warning('logistics:dismantle:failed', err, this.creep.name, weakestStructure.pos)
        }
    }

    /** Repairs damaged non-wall structures */
    @mprofile('logistics:repair')
    repair(): void {
        const repairThreshold = this.creep.memory.noRepairLimit ? 1 : undefined
        const structure = EnergySinkManager.findRepairTarget(this.creep, repairThreshold)
        if (structure === null) {
            if (this.isMineRepaired()) {
                this.recycleAtBase()
            } else {
                this.assignWorkerPreference()
            }
            return
        }

        const err = this.creep.repair(structure)
        if (err === ERR_NOT_IN_RANGE) {
            moveToParkingSpot(
                this.creep,
                { pos: structure.pos, range: 3 },
                { visualizePathStyle: { stroke: '#ffffff' } },
            )
        } else if (err === OK) {
            stepAside(this.creep, { pos: structure.pos, range: 3 })
        } else {
            Logger.warning('logistics:repair:failure', this.creep.name, err)
        }
    }

    /** Whether this is the repairer of the mine it is in, and has nothing left to do there */
    private isMineRepaired(): boolean {
        const { memory, room } = this.creep
        return (
            memory.preference === TASK_REPAIRING &&
            room.name === memory.home &&
            !room.controller?.my &&
            !EnergySinkManager.canRepairNonWalls(room, REPAIRED_THRESHOLD)
        )
    }

    /** Goes from its mine to the base to be recycled, which returns part of its energy */
    private recycleAtBase(): void {
        const { memory, room } = this.creep
        memory.recycling = true
        const base = findMyRooms().find((myRoom) =>
            myRoom.memory.mines?.some(({ name }) => name === memory.home),
        )
        if (!base) {
            // The mine was given up
            this.creep.suicide()
        } else if (room.name === base.name) {
            recycle(this.creep)
        } else {
            moveToRoom(this.creep, base.name)
        }
    }

    /** Upgrades the room controller */
    @mprofile('logistics:upgrade')
    upgrade(): void {
        const home = Game.rooms[this.creep.memory.home]
        if (!home.controller) {
            Logger.warning(
                'logistics:upgrade:failure:no-controller',
                this.creep.name,
                this.creep.memory.home,
            )
            this.creep.memory.currentTask = NO_TASK
            return
        }

        // Check if we can upgrade this controller
        const canUpgrade =
            home.controller.my ||
            (home.controller.reservation &&
                home.controller.reservation.username === global.USERNAME)

        if (!canUpgrade) {
            Logger.warning(
                'logistics:upgrade:failure:cannot-upgrade',
                this.creep.name,
                this.creep.memory.home,
            )
            this.creep.memory.currentTask = NO_TASK
            return
        }

        const buildManager = getBuildManager(this.creep.room)
        if (
            buildManager &&
            buildManager.hasNonWallConstructionSites() &&
            home.controller.my &&
            home.controller.ticksToDowngrade >= MAX_TICKS_TO_DOWNGRADE &&
            this.creep.memory.preference !== TASK_UPGRADING
        ) {
            this.creep.memory.currentTask = TASK_BUILDING
            return
        }

        if (home.controller.ticksToDowngrade >= MAX_TICKS_TO_DOWNGRADE) {
            if (home.controller.level === 8 && hasBoostedUpgrader(home)) {
                // The controller takes no more than that one gives it: look for other work
                this.creep.memory.currentTask = NO_TASK
                return
            }
            if (this.isPausing(home, home.controller.pos)) {
                return
            }
        }
        const result = this.creep.upgradeController(home.controller)
        if (result === ERR_NOT_IN_RANGE) {
            moveToParkingSpot(
                this.creep,
                { pos: home.controller.pos, range: 3 },
                { visualizePathStyle: { stroke: '#ffffff' } },
            )
        } else if (result === OK) {
            stepAside(this.creep, { pos: home.controller.pos, range: 3 })
        }
    }

    /** Transfers energy to spawns, extensions, and towers */
    @mprofile('logistics:haulEnergy')
    haulEnergy(): void {
        if (
            !this.creep.memory.noSuicide &&
            (this.creep.ticksToLive ?? Infinity) < 50 &&
            hasNoEnergy(this.creep) &&
            this.creep.memory.preference === PREFERENCE_WORKER
        ) {
            this.creep.suicide()
        }
        if (TransferTask.makeRequest(this.creep)) {
            this.runTask()
        } else if (hasHostileCreeps(this.creep.room)) {
            this.creep.memory.currentTask = TASK_REPAIRING
        } else {
            this.assignWorkerPreference()
        }
    }

    /** Moves randomly when idle */
    @profile
    private wander(): void {
        wander(this.creep)
    }

    /** Travels back to home room */
    @profile
    travel(): void {
        // Travel to home room
        if (
            this.creep.room.name === this.creep.memory.home &&
            this.creep.pos.inRangeTo(25, 25, 23)
        ) {
            this.assignWorkerPreference()
            return
        }

        if (isMinePair(this.creep.room.name, this.creep.memory.home)) {
            const mineRoom = this.creep.memory.home
            const minePaths = getMinePaths(mineRoom)
            if (minePaths) {
                const pathKey = Object.keys(minePaths).find((k) =>
                    k.startsWith(`storage:source-${mineRoom}-`),
                )
                if (pathKey) {
                    const result = followMinePath(
                        this.creep,
                        minePaths[pathKey],
                        'logistics:travel',
                    )
                    if (result === OK || result === ERR_TIRED) return
                }
            }
            moveToRoomForMineTravel(this.creep, this.creep.memory.home)
            return
        }

        const err = moveToRoom(this.creep, this.creep.memory.home)
        if (!(err === OK || err === ERR_TIRED)) {
            Logger.warning(
                'logistics:travel:moveToRoom:failure',
                this.creep.name,
                this.creep.memory.home,
                err,
            )
        }
    }

    /** Executes the current queued task */
    @profile
    private runTask(): void {
        const task = this.creep.memory.tasks[0]
        TaskRunner.run(task, this.creep)
    }

    /**
     * Calculates carry capacity for a logistics creep at spawn's energy capacity.
     * @param spawnManager - The spawn to calculate for
     */
    static requestedCarryCapacity(spawnManager: SpawnManager): number {
        const parts = calculateParts(spawnManager.room.energyCapacityAvailable)
        const carrys = filter(parts, (p: BodyPartConstant) => p === CARRY)
        return carrys.length * 50
    }

    /**
     * Creates a logistics creep with the specified preference.
     * @param spawnManager - The spawn to create from
     * @param preference - The task preference for the creep
     * @param opts - Creation options
     */
    @profile
    public static createCreep(
        spawnManager: SpawnManager,
        preference: LogisticsPreference = TASK_HAULING,
        opts: CreateOpts = { rescue: false, noRepairLimit: false },
    ): ScreepsReturnCode {
        let capacity = opts.rescue
            ? Math.max(300, spawnManager.room.energyAvailable)
            : spawnManager.room.energyAvailable
        if (opts.capacity) {
            capacity = opts.capacity
        }
        const onRoads = isRoadWork(spawnManager.room, opts.home ?? spawnManager.room.name)
        return spawnCreep(
            spawnManager,
            calculateParts(capacity, onRoads),
            `${ROLE}:${preference}`,
            spawnManager.room.name,
            {
                memory: {
                    role: ROLE,
                    home: opts.home ?? spawnManager.room.name,
                    preference,
                    currentTask: TASK_COLLECTING,
                    currentTarget: undefined,
                    noSuicide: opts.noSuicide ?? false,
                    noRepairLimit: opts.noRepairLimit ?? false,
                    idleTimestamp: null,
                    tasks: [],
                } as LogisticsMemory,
            },
        )
    }

    /**
     * Transforms this logistics creep to a base-repairer.
     * Saves the current preference so it can be restored later.
     * @param preference - Optional preference to save (defaults to current preference)
     */
    /**
     * Checks if a logistics creep can be created with the given capacity.
     * @param capacity - Energy capacity available
     */
    @profile
    public static canCreateCreep(capacity: number): boolean {
        return fromBodyPlanSafe(capacity, BODY_PLAN_UNIT) !== null
    }

    /**
     * Determines if a new logistics creep should be spawned based on idle times.
     * @param spawnManager - The spawn to create from
     * @param capacity - Optional energy capacity override
     */
    @profile
    public static shouldCreateCreep(spawnManager: SpawnManager, capacity?: number): boolean {
        capacity = capacity ?? spawnManager.room.energyAvailable
        const logistics = filter(Object.keys(Memory.creeps), (creepName: string) => {
            const creep = Game.creeps[creepName] as LogisticsCreep
            return (
                creep &&
                creep.memory.role === 'logistics' &&
                creep.room.name === spawnManager.room.name
            )
        }).map((creepName: string) => new RoleLogistics(Game.creeps[creepName] as LogisticsCreep))

        const maxIdleTime = logistics.reduce((max: number, role: RoleLogistics) => {
            return Math.max(max, role.idleTime())
        }, 0)
        const canCreateCreep = RoleLogistics.canCreateCreep(capacity)
        const retVal = RoleLogistics.canCreateCreep(capacity) && maxIdleTime <= RESPAWN_IDLE_LIMIT
        Logger.debug(
            'logistics:shouldCreateCreep',
            JSON.stringify(
                logistics.map((role: RoleLogistics) => ({
                    name: role.creep.name,
                    idleTime: role.idleTime(),
                })),
            ),
            maxIdleTime,
            spawnManager.room.energyAvailable,
            canCreateCreep,
            retVal,
        )
        return retVal
    }
}

/**
 * Checks if a creep can spawn with the given energy capacity
 * @param capacity total energy capacity
 * @returns true if the creep can be spawned.
 */
export function calculateParts(capacity: number, onRoads = false): BodyPartConstant[] {
    return fromBodyPlan(capacity, onRoads ? ROAD_BODY_PLAN_UNIT : BODY_PLAN_UNIT)
}

/**
 * Whether a logistics creep will work on roads, so it can have the lighter road body: it works in
 * the room that spawns it, and all that room's roads are built. Building does not take it off them:
 * what is planned for a base is in build range of its roads.
 */
export function isRoadWork(room: Room, home: string): boolean {
    return home === room.name && new RoomQuery(room).allRoadsBuilt()
}

export default RoleLogistics
