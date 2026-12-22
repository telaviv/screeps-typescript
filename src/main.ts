import * as Logger from 'utils/logger'
import {
    accountingRoom,
    chargeCpu,
    endAccountingTick,
    recordRoomEvents,
    recordSpawnCost,
    startAccountingTick,
} from 'accounting'
import { recordStorage } from 'storage-pacing'
import * as TaskRunner from 'tasks/runner'
import * as TimeCache from 'utils/time-cache'
import assignGlobals, { findUsername, tickStatsMonitor } from 'utils/globals'
import { handleMovementEventLog } from 'construction-movement'
import { recordGameStats, recordRoomStats } from 'utils/stats'
import roleAttacker, { Attacker } from 'roles/attacker'
import roleBaseRepairer, { BaseRepairerCreep } from 'roles/base-repairer'
import roleClaimer, { Claimer } from 'roles/claim'
import roleEnergyHauler, { EnergyHauler } from 'roles/energy-hauler'
import roleHarvester, { Harvester } from 'roles/harvester'
import roleHealer, { Healer } from 'roles/healer'
import roleMason, { Mason } from 'roles/mason'
import roleRebalancer, { Rebalancer } from 'roles/rebalancer'
import roleRemoteHauler, { RemoteHauler } from 'roles/remote-hauler'
import roleRemoteUpgrade, { RemoteWorker } from 'roles/remote-worker'
import roleScout, { Scout } from 'roles/scout'
import roleControllerHauler, { ControllerHauler } from 'roles/controller-hauler'
import roleStaticLinkHauler, { StaticLinkHauler } from 'roles/static-link-hauler'
import roleStaticUpgrader, { StaticUpgrader } from 'roles/static-upgrader'
import roleWrecker, { Wrecker } from 'roles/wrecker'
import survey, { isSurveyComplete } from './surveyor'
import { reportExpensiveTick, startTickProfile, trackProfiler, wrap } from 'utils/profiling'
import updateStrategy, { StrategyPhase } from './strategy'
import DefenseDepartment from 'defense-department'
import Empire from 'empire'
import ErrorMapper from 'utils/ErrorMapper'
import { HostileRecorder, pruneHostileRecord } from 'hostiles'
import LinkManager from 'managers/link-manager'
import { LogisticsCreep } from 'roles/logistics-constants'
import { MatrixCacheManager } from 'matrix-cache'
import RoleLogistics from 'roles/logistics'
import { ScoutManager } from 'managers/scout-manager'
import { runLabs } from 'managers/lab-manager'
import { runLabTrades } from 'managers/lab-trades'
import { runMarket } from 'managers/market-manager'
import { World } from 'utils/world'
import { assignMines } from 'managers/mine-manager'
import { ensureSlidingWindow } from 'room-window'
import {
    addBuildSubscriptions,
    clearDirtyBuild,
    getBuildManager,
    shouldRunEnsureConstructionSites,
} from 'managers/build-manager'
import { hasHostileCreeps } from 'utils/room'
import { keepMemory, reuseMemory } from 'utils/memory-reuse'
import { recordSpawnTick } from 'energy-hauler-control'
import { recordRebalancerTick } from 'rebalancer-control'
import migrate from 'migrations'
import { runSpawn } from './spawn'
import { runTower } from './tower'
import { visualize } from 'room-visualizer'
import roleMineralHarvester, { MineralHarvester } from 'roles/mineral-harvester'

// thunder force iv
console.log(String.raw`
    ________
  |__   __/   _   _   _   _   _   _ __    _____  ____
 ___ | | | | | | | | | | | \ | | | |\ \  |  __/ | |\ \  _
|    | | | |_| | | | | | |  \| | | | | | | |_   | | | |  |
|    | | |  _  | | | | | |     | | | | | |  _/  | |-,<   |
 \   | | | | | | | |_| | | |\  | | |_| | | |___ | | | | /
  \  |/  |/  |/   \__/\| |/  \/  |__/|/  |____/ |/  |/ /
   \       _______                                    /
    \     |_   __/_____   ____    _____  _____       /
     \      | |__|  /| | | |\ \  |  __/ |  __/      /
      \     |  _/| | | | | | | | | |    | |__      /
       \    | |  | | | | | |-,<  | |    |  _/     /
        \   | |  | |_| | | | | | | |___ | |___   /
         \  |/   |__/ \| |/  |/  |____/ |____/  /
          \          ___   __      _           /
           \        \   / \  /    \ /         /
            \        | |   \ \    //         /
             \______ | | __ \ \  // ________/
                     | |     \ \//
                    /___\     \_/    
    
    `)

if (!global.USERNAME) {
    global.USERNAME = findUsername()
}

if (Game.time === 0 || Game.time % 233 === 0) {
    assignMines()
}

if (!Memory.rooms) {
    Memory.rooms = {}
}

/** Minimum CPU bucket level required before rendering room visuals */
const VISUALS_CPU_MIN = 1000

declare global {
    /*
      Example types, expand on these or remove them and add your own.
      Note: Values, properties defined here do no fully *exist* by this type definition alone.
            You must also give them an implemention if you would like to use them. (ex. actually setting a `role` property in a Creeps memory)

      Types added in this `global` block are in an ambient, global context. This is needed because `main.ts` is a module file (uses import or export).
      Interfaces matching on name from @types/screeps will be merged. This is how you can extend the 'built-in' interfaces from @types/screeps.
    */
    // Memory extension samples
    interface Memory {
        creepRunDebugEnabled?: boolean
    }

    interface FlatRoomPosition {
        x: number
        y: number
        roomName: string
    }

    interface RoomMemory {
        strategy: StrategyPhase
        collapsed: boolean
        updated: number
        baseDefense?: {
            state: null | 'repair'
            repairTargets?: FlatRoomPosition[]
        }
    }

    interface CreepMemory {
        role: string
        home: string | undefined
        _dlPos?: string // Stuck detection: serialized position from last tick
        _dlWait?: number // Stuck detection: consecutive ticks at the same position
        _dlCooldown?: number // Stuck detection: ticks remaining in avoidance mode after deadlock
        _noPath?: { room: string; until: number } // Travel: no path to room, no search until then
    }

    // Syntax for adding proprties to `global` (ex "global.log")
    namespace NodeJS {
        // eslint-disable-next-line @typescript-eslint/no-empty-interface
        interface Global {
            USERNAME: string
        }
    }
}

assignGlobals()
migrate()

if (!Memory.creeps) {
    Memory.creeps = {}
}

/** Number of ticks between creep memory cleanup cycles */
const CREEP_MEMORY_TIMEOUT = 500

/**
 * Removes memory entries for dead creeps.
 * Runs every CREEP_MEMORY_TIMEOUT ticks to prevent memory bloat.
 */
const clearCreepMemory = wrap(() => {
    if (Game.time % CREEP_MEMORY_TIMEOUT !== 0) {
        return
    }
    for (const name in Memory.creeps) {
        if (!Game.creeps[name]) {
            delete Memory.creeps[name]
        }
    }
}, 'main:clearCreepMemory')

/** Ticks between checks for room memory that has expired */
const ROOM_MEMORY_CHECK_INTERVAL = 1000
/** Room memory not updated for this many ticks (about a week) is deleted */
export const ROOM_MEMORY_EXPIRATION = 200000

/**
 * Deletes the memory of rooms that have not been seen for ROOM_MEMORY_EXPIRATION ticks.
 * Rooms with an active war or mines, or that were manually denied, are kept.
 * A room's memory is created again the next time it is seen.
 */
export const clearStaleRoomMemory = wrap(() => {
    if (Game.time % ROOM_MEMORY_CHECK_INTERVAL !== 0) {
        return
    }
    for (const [name, memory] of Object.entries(Memory.rooms)) {
        pruneHostileRecord(memory)
        if (Game.rooms[name] || Game.time - (memory.updated ?? 0) <= ROOM_MEMORY_EXPIRATION) {
            continue
        }
        const hasWar = memory.war !== undefined && memory.war.status !== 'none'
        const hasMines = (memory.mines?.length ?? 0) > 0
        if (hasWar || hasMines || memory.scout?.manuallyDenied) {
            continue
        }
        delete Memory.rooms[name]
    }
}, 'main:clearStaleRoomMemory')

/**
 * Executes per-tick logic for an owned room.
 * Handles construction, link management, tower/spawn operations, and mine management.
 * @param room - The owned room to process
 */
const runMyRoom = wrap(
    (room: Room) => chargeCpu(room.name, () => runMyRoomUnmeasured(room)),
    'main:runMyRoom',
)

// Profiled wrappers for the per-room work below, so the profiler shows where it goes
const profiledRecordRoomStats = wrap(recordRoomStats, 'main:recordRoomStats')
const profiledRemoveEnemySites = wrap(
    (buildManager: NonNullable<ReturnType<typeof getBuildManager>>) =>
        buildManager.removeEnemyConstructionSites(),
    'main:removeEnemyConstructionSites',
)
const profiledUpdateBaseDefense = wrap(
    (room: Room) => new DefenseDepartment(room).updateBaseDefenseState(),
    'main:updateBaseDefenseState',
)
const profiledMovementEventLog = wrap(handleMovementEventLog, 'main:handleMovementEventLog')
const profiledRunLinks = wrap((room: Room) => {
    const linkManager = LinkManager.createFromRoom(room)
    if (linkManager) {
        linkManager.run()
    }
}, 'main:runLinks')
const profiledRunTower = wrap(runTower, 'main:runTower')
const profiledRunSpawn = wrap(runSpawn, 'main:runSpawn')
const profiledRecordStorage = wrap(recordStorage, 'main:recordStorage')
const profiledUpdateStrategy = wrap(updateStrategy, 'main:updateStrategy')
const profiledRecordHostiles = wrap(
    (room: Room) => new HostileRecorder(room.name).record(),
    'main:recordHostiles',
)
const profiledScoutSubscriptions = wrap(
    () => ScoutManager.addSubscriptions(),
    'main:scoutSubscriptions',
)

function runMyRoomUnmeasured(room: Room): void {
    profiledRecordRoomStats(room)
    if (Game.time % 11 === 0) {
        ensureSlidingWindow(room)
    }
    const buildManager = getBuildManager(room)
    if (!buildManager) {
        return
    }
    profiledRemoveEnemySites(buildManager)

    // Update base defense state
    profiledUpdateBaseDefense(room)
    if (shouldRunEnsureConstructionSites(room)) {
        buildManager.ensureConstructionSites()
        clearDirtyBuild(room.name)
    }
    profiledMovementEventLog(room)
    ensureSafeMode(room)

    profiledRunLinks(room)
    runLabs(room)
    const structures: Structure[] = room.find(FIND_MY_STRUCTURES, {
        filter: (s) => {
            return s.structureType === STRUCTURE_TOWER || s.structureType === STRUCTURE_SPAWN
        },
    })

    recordSpawnTick(
        room,
        structures.filter((s): s is StructureSpawn => s.structureType === STRUCTURE_SPAWN),
    )
    recordRebalancerTick(room)
    for (const structure of structures) {
        if (structure.structureType === STRUCTURE_TOWER) {
            profiledRunTower(structure as StructureTower)
        } else if (structure.structureType === STRUCTURE_SPAWN) {
            profiledRunSpawn(structure as StructureSpawn)
        }
    }
    if (Memory.miningEnabled) {
        for (const mine of room.memory.mines ?? []) {
            runMine(mine.name)
        }
    }
}

/**
 * Executes per-tick logic for a remote mining room.
 * Handles construction site management for mining infrastructure.
 * @param mineName - The name of the remote mining room
 */
const runMine = wrap(
    (mineName: string) => chargeCpu(mineName, () => runMineUnmeasured(mineName)),
    'main:runMine',
)

function runMineUnmeasured(mineName: string): void {
    const room = Game.rooms[mineName]
    if (!room) {
        return
    }
    if (Game.time % 11 === 0) {
        ensureSlidingWindow(room)
    }
    const buildManager = getBuildManager(room)
    if (!buildManager) {
        return
    }
    buildManager.removeEnemyConstructionSites()
    buildManager.ensureMineConstructionSites()
    handleMovementEventLog(room)
}

/**
 * Activates safe mode if a non-creep structure is destroyed by hostiles.
 * Monitors room event log for destruction events and triggers safe mode when needed.
 * @param room - The room to check for safe mode activation
 */
const ensureSafeMode = wrap((room: Room) => {
    if (!room.controller || !room.controller.safeModeAvailable) {
        return
    }
    for (const event of room.getEventLog()) {
        if (event.event === EVENT_OBJECT_DESTROYED) {
            if (event.data.type !== 'creep') {
                if (!hasHostileCreeps(room)) {
                    continue
                }
                const err = room.controller.activateSafeMode()
                Logger.error(
                    `ensure safe mode for ${room.name}: ${event.data.type} destroyed.`,
                    err,
                )
            }
        }
    }
}, 'ensureSafeMode')

/**
 * Dispatches a creep to its role-specific behavior handler.
 * Routes the creep to the appropriate role module based on memory.role.
 * @param creepName - The name of the creep to run
 */
const runCreep = wrap((creepName: string) => {
    const creep = Game.creeps[creepName]
    recordSpawnCost(creep)
    chargeCpu(accountingRoom(creep.memory), () => runCreepRole(creep))
}, 'main:runCreep')

function runCreepRole(creep: Creep): void {
    const debugStart = Memory.creepRunDebugEnabled ? Game.cpu.getUsed() : 0
    if (creep.memory.role === 'harvester') {
        roleHarvester.run(creep as unknown as Harvester)
    } else if (creep.memory.role === 'logistics') {
        RoleLogistics.staticRun(creep as LogisticsCreep)
    } else if (creep.memory.role === 'base-repairer') {
        roleBaseRepairer.run(creep as BaseRepairerCreep)
    } else if (creep.memory.role === 'claimer') {
        roleClaimer.run(creep as Claimer)
    } else if (creep.memory.role === 'wrecker') {
        roleWrecker.run(creep as Wrecker)
    } else if (creep.memory.role === 'attack') {
        roleAttacker.run(creep as Attacker)
    } else if (creep.memory.role === 'scout') {
        roleScout.run(creep as Scout)
    } else if (creep.memory.role === 'remote-worker') {
        roleRemoteUpgrade.run(creep as RemoteWorker)
    } else if (creep.memory.role === 'mason') {
        roleMason.run(creep as Mason)
    } else if (creep.memory.role === 'static-link-hauler') {
        roleStaticLinkHauler.run(creep as StaticLinkHauler)
    } else if (creep.memory.role === 'static-upgrader') {
        roleStaticUpgrader.run(creep as StaticUpgrader)
    } else if (creep.memory.role === 'healer') {
        roleHealer.run(creep as Healer)
    } else if (creep.memory.role === 'controller-hauler') {
        roleControllerHauler.run(creep as ControllerHauler)
    } else if (creep.memory.role === 'rebalancer') {
        roleRebalancer.run(creep as Rebalancer)
    } else if (creep.memory.role === 'energy-hauler') {
        roleEnergyHauler.run(creep as EnergyHauler)
    } else if (creep.memory.role === 'remote-hauler') {
        roleRemoteHauler.run(creep as RemoteHauler)
    } else if (creep.memory.role === 'mineral-harvester') {
        roleMineralHarvester.run(creep as MineralHarvester)
    }
    const cpu = Game.cpu.getUsed() - debugStart
    if (Memory.creepRunDebugEnabled && cpu > 2) {
        const pos = creep.pos
        console.log(
            '[creepRun]',
            'name:',
            creep.name,
            'pos:',
            `${pos.roomName}:(${pos.x},${pos.y})`,
            'memory:',
            JSON.stringify(creep.memory),
            'cpu:',
            cpu.toFixed(2),
        )
    }
}

const runScoutManager = wrap(() => ScoutManager.create().run(), 'main:runScoutManager')
const runEmpire = wrap(() => new Empire().run(), 'main:runEmpire')
const runTaskRunnerCleanup = wrap(() => TaskRunner.cleanup(), 'main:taskRunnerCleanup')
const runSurvey = wrap(survey, 'main:survey')

/**
 * Performs per-tick initialization tasks.
 * Sets up global state, clears stale data, runs scouts, and executes empire-level logic.
 */
const initialize = wrap(() => {
    if (!global.USERNAME) {
        global.USERNAME = findUsername()
        // One-time per global reset: MatrixCacheManager subscriptions are idempotent
        // and don't need to be re-registered each tick.
        MatrixCacheManager.addSubscriptions()
        addBuildSubscriptions()
    }

    clearCreepMemory()
    clearStaleRoomMemory()
    runScoutManager()
    // ScoutManager subscriptions run every tick to pick up rooms that newly gained features.
    profiledScoutSubscriptions()
    runEmpire()
    runMarket()
    runLabTrades()
    if (Game.time % 11 === 0) {
        runSurvey()
    }
    runTaskRunnerCleanup()
}, 'main:initialize')

/**
 * Iterates over all visible rooms and executes room-level logic.
 * Updates strategies, records hostiles, and runs owned room operations.
 */
const runAllRooms = wrap(() => {
    Object.values(Game.rooms).forEach((room) => {
        room.memory.updated = Game.time
        profiledRecordStorage(room)
        recordRoomEvents(room)
        profiledUpdateStrategy(room)
        profiledRecordHostiles(room)
        if (room.controller && room.controller.my && isSurveyComplete(room)) {
            runMyRoom(room)
        }
    })
}, 'main:runAllRooms')

/**
 * Executes behavior logic for all owned creeps.
 */
const runAllCreeps = () => {
    for (const name of Object.keys(Game.creeps)) {
        runCreep(name)
    }
}

/**
 * Main game loop executed each tick without error mapping.
 * Orchestrates initialization, room processing, creep execution, stats recording, and cache clearing.
 */
function unwrappedLoop(): void {
    reuseMemory()
    startTickProfile()
    startAccountingTick()
    initialize()
    runAllRooms()
    runAllCreeps()
    recordGameStats()
    World.clearClosestRoomCache()
    MatrixCacheManager.clearCaches()
    TimeCache.clearAll()
    trackProfiler()

    if (Game.cpu.bucket === 10000 && Game.cpu.generatePixel) {
        Game.cpu.generatePixel()
        Logger.info('PIXEL generated')
    }

    if (Game.cpu.bucket >= VISUALS_CPU_MIN) {
        visualize()
    }

    tickStatsMonitor()
    endAccountingTick()
    reportExpensiveTick()
    keepMemory()
}

// When compiling TS to JS and bundling with rollup, the line numbers and file names in error messages change
// This utility uses source maps to get the line numbers and file names of the original, TS source code

// const pretickProfiled = wrap(preTick, 'main:preTick')
// const reconcileTrafficProfiled = wrap(reconcileTraffic, 'main:reconcileTraffic')

/**
 * Primary entry point called by Screeps each game tick.
 * Wraps the main loop with error mapping for production environments.
 */
const loop = wrap(() => {
    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-ignore : global trickery in tests
    // pretickProfiled()
    if (!global.Game || global.Game.cpu.tickLimit < 30) {
        unwrappedLoop()
    } else {
        ErrorMapper.wrap(unwrappedLoop)()
    }
    // reconcileTrafficProfiled()
}, 'main:loop')

export { loop, unwrappedLoop }
