import { SpawnManager } from 'managers/spawn-manager'
import sortBy from 'lodash/sortBy'

import { canSpendSurplus, isAboveStorageTarget, isBelowStorageFloor } from 'storage-pacing'
import * as Logger from 'utils/logger'
import {
    MAX_TICKS_TO_DOWNGRADE,
    PREFERENCE_BASE_REPAIRER,
    PREFERENCE_WORKER,
    TASK_BUILDING,
    TASK_REPAIRING,
    TASK_UPGRADING,
} from 'roles/logistics-constants'
import {
    MAX_USEFUL_ENERGY,
    MAX_LIMITED_HARVESTER_CAPACITY,
    MIN_USEFUL_LINK_ENERGY,
    BUILDERS_COUNT,
    LOGISTICS_UNIT_COST,
    MASON_COUNT,
    MAX_WORKERS_WITH_CONTAINER,
    MINE_HARVESTER_CAPACITY,
    MIN_MINE_BUILDER_PARTS,
    RESCUE_WORKER_COUNT,
    UPGRADERS_COUNT,
} from './constants'
import WarDepartment, { WarStatus } from 'war-department'
import { createImportantWarCreeps, createLatentSpawnWorkers } from './create-war-creeps'
import { getCreeps, getLogisticsCreeps, getScouts } from 'utils/creep'
import {
    findWorkedMines,
    getLatentWorkerInterval,
    getLimitedCapacity,
    isEnergyRestricted,
    isLatentWorkerDue,
    shouldOperateAtLimitedCapacity,
} from './utils'
import { isTravelTask } from 'tasks/travel/utils'
import roleEnergyHauler from 'roles/energy-hauler'
import roleMason, { MasonCreep } from 'roles/mason'
import LinkManager, { areSourcesLinked, hasLinkedSource } from 'managers/link-manager'
import DefenseDepartment from 'defense-department'
import { MineManager } from 'managers/mine-manager'
import RoleLogistics from 'roles/logistics'
import { RoomManager } from 'managers/room-manager'
import RoomQuery from 'spawn/room-query'
import SourcesManager from 'managers/sources-manager'
import {
    getConstructionSites,
    getEnergyCapacityForRCL,
    getMineral,
    getTowers,
    hasFragileWall,
    hasWallSite,
} from 'utils/room'
import { getStationaryPoints } from 'construction-features'
import { energyHaulerTarget, MIN_ENERGY_HAULERS } from 'energy-hauler-control'
import { rebalancerTarget } from 'rebalancer-control'
import {
    canFeedController,
    getControllerContainer,
    hasEnergyForController,
} from 'utils/controller-container'
import { getStorageStructures } from 'utils/virtual-storage'
import { minAttackerCost } from 'roles/attacker'
import roleClaimer from 'roles/claim'
import roleControllerHauler from 'roles/controller-hauler'
import roleHarvester from 'roles/harvester'
import roleHealer from 'roles/healer'
import roleLooter from 'roles/looter'
import roleRebalancer, { MAX_CARRY, MAX_CARRY_WITH_LINKS } from 'roles/rebalancer'
import roleRemoteHauler, { getMaxHaulerCapacity } from 'roles/remote-hauler'
import roleScout from 'roles/scout'
import roleStaticLinkHauler from 'roles/static-link-hauler'
import roleStaticUpgrader from 'roles/static-upgrader'
import { wrap } from 'utils/profiling'
import MineralManager, { createMineralHarvester } from 'managers/mineral-manager'

declare global {
    interface RoomMemory {
        lastLatentWorker?: number
    }
}

export default wrap((spawnManager: SpawnManager): void => {
    updateRescueStatus(spawnManager.room)
    if (!spawnManager.hasFreeSpawn()) {
        return
    }

    if (spawnManager.room.memory.collapsed) {
        createRescueCreeps(spawnManager)
        return
    }

    if (spawnManager.ticksToCheck() > 0) {
        return
    }

    const room = spawnManager.room
    const roomManager = new RoomManager(room)
    const defenseDepartment = new DefenseDepartment(spawnManager.room)
    const capacity = isEnergyRestricted(room)
        ? Math.min(MAX_USEFUL_ENERGY, room.energyCapacityAvailable)
        : room.energyCapacityAvailable
    const roomQuery = new RoomQuery(room)

    if (roomManager.getScoutRoomTasks().length > 0) {
        roomManager.scoutRoom(spawnManager)
        return
    }

    if (room.energyAvailable < SPAWN_ENERGY_CAPACITY) {
        return
    }

    if (defenseDepartment.needsDefenders()) {
        defenseDepartment.createDefender(spawnManager, capacity)
        return
    }

    if (defenseDepartment.needsHealer()) {
        defenseDepartment.createHealer(spawnManager)
        return
    }

    // If overwhelming healing detected, prioritize wall repair workers
    if (defenseDepartment.hasOverwhelmingHealing()) {
        const baseRepairers = roomQuery.getLogisticsCreepCount({
            preference: PREFERENCE_BASE_REPAIRER,
        })
        const totalWorkers = roomQuery.getLogisticsCreepCount({
            preference: PREFERENCE_WORKER,
        })
        // Spawn base-repairer specialists focused on defense repairs
        if (baseRepairers < 3) {
            RoleLogistics.createCreep(spawnManager, PREFERENCE_BASE_REPAIRER, {
                capacity,
            })
            return
        }
        if (totalWorkers < 2) {
            RoleLogistics.createCreep(spawnManager, PREFERENCE_WORKER, {
                capacity,
            })
            return
        }
    }

    if (roomQuery.linkCount() >= 2) {
        linkStrategy(spawnManager)
    } else {
        swarmStrategy(spawnManager)
    }
}, 'rcl-2:run-strategy')

/** Pre-link spawn strategy: uses mobile haulers and workers to distribute energy */
export const swarmStrategy = wrap((spawnManager: SpawnManager): void => {
    const minEnergy = Math.min(0.95 * spawnManager.room.energyCapacityAvailable, MAX_USEFUL_ENERGY)
    if (spawnManager.room.energyAvailable < minEnergy) {
        return
    }

    const room = spawnManager.room
    const constructionSites = getConstructionSites(room).filter(
        (site) => site.structureType !== STRUCTURE_RAMPART,
    )
    const haulers = getCreeps('energy-hauler', room)
    const roomManager = new RoomManager(room)
    const sourcesManager = new SourcesManager(room)
    const hasStorage = hasStoragePlace(room)
    const roomQuery = new RoomQuery(room)
    const isLimited = shouldOperateAtLimitedCapacity(room, roomQuery)
    const capacity = isLimited ? getLimitedCapacity(room) : room.energyCapacityAvailable
    const harvesterCapacity = isLimited
        ? Math.min(capacity, MAX_LIMITED_HARVESTER_CAPACITY)
        : capacity

    if (!sourcesManager.hasAllContainerHarvesters()) {
        sourcesManager.createHarvester(spawnManager, {
            roadsBuilt: roomQuery.allRoadsBuilt(),
            capacity: harvesterCapacity,
        })
        return
    }
    const lastingHaulers = countLastingEnergyHaulers(haulers)

    if (lastingHaulers < 1) {
        roleEnergyHauler.create(spawnManager, capacity, roomQuery.allRoadsBuilt())
        return
    }

    // Until an attacker comes, a mine with hostiles stands empty and all its creeps wait
    if (Memory.miningEnabled && createDefendersForMines(spawnManager, roomQuery, capacity)) {
        return
    }

    // The 2nd energy hauler comes before everything else: with one, the extensions refill too slowly
    // and the spawn waits on them
    if (
        lastingHaulers < energyHaulerTarget(room) &&
        (!isEnergyRestricted(room) || roomQuery.getCreepCount('rebalancer') === 0)
    ) {
        roleEnergyHauler.create(spawnManager, capacity, roomQuery.allRoadsBuilt())
        return
    }

    if (
        roomQuery.getLogisticsCreepCount({ preference: PREFERENCE_WORKER }) < 1 &&
        hasGeneralWork(room)
    ) {
        RoleLogistics.createCreep(spawnManager, PREFERENCE_WORKER, { capacity })
        return
    }

    if (!sourcesManager.hasEnoughHarvesters()) {
        sourcesManager.createHarvester(spawnManager, {
            roadsBuilt: roomQuery.allRoadsBuilt(),
            capacity: harvesterCapacity,
        })
        return
    }

    const hasStaticUpgrading = canUseStaticUpgrader(spawnManager, capacity)
    if (needsMobileUpgrader(roomQuery, hasStaticUpgrading) && canSpawnUpgrader(room)) {
        RoleLogistics.createCreep(spawnManager, TASK_UPGRADING, { capacity })
        return
    }

    if (
        roomQuery.getLogisticsCreepCount({ preference: TASK_BUILDING }) < BUILDERS_COUNT &&
        constructionSites.length > 0
    ) {
        RoleLogistics.createCreep(spawnManager, TASK_BUILDING, { capacity })
        return
    }

    const lastingRebalancers = countLasting(getCreeps('rebalancer', room))
    if (lastingRebalancers < 1 && hasStorage) {
        roleRebalancer.create(spawnManager, capacity, roomQuery.allRoadsBuilt())
        return
    }

    // A 2nd one when energy keeps waiting at the sources for a rebalancer
    if (lastingRebalancers < rebalancerTarget(room) && hasStorage) {
        roleRebalancer.create(spawnManager, capacity, roomQuery.allRoadsBuilt())
        return
    }

    if (hasStaticUpgrading) {
        if (createNeededControllerHauler(spawnManager, capacity, roomQuery)) {
            return
        }
        if (roleStaticUpgrader.isNeeded(room)) {
            roleStaticUpgrader.create(spawnManager, room.name, capacity)
            return
        }
    }

    const warDepartment = new WarDepartment(spawnManager.room)
    if (warDepartment.status !== WarStatus.NONE) {
        if (Memory.miningEnabled && createHarvestersForMines(spawnManager, roomQuery)) {
            return
        }
        const err = createImportantWarCreeps(spawnManager, warDepartment)
        if (err === OK || isSavingEnergy(room, err)) {
            return
        }
    }

    if (roomManager.canClaimRoom(spawnManager)) {
        roomManager.claimRoom(spawnManager)
        return
    }

    if (roomManager.getScoutRoomTasks().length > 0) {
        roomManager.scoutRoom(spawnManager)
        return
    }

    if (needsMason(room, roomQuery)) {
        roleMason.create(spawnManager, capacity)
        return
    }

    // With plenty of energy stored, more upgrading is worth more than what the mines bring
    if (
        hasStaticUpgrading &&
        isAboveStorageTarget(room) &&
        roleStaticUpgrader.isExtraNeeded(room)
    ) {
        roleStaticUpgrader.create(spawnManager, room.name, room.energyCapacityAvailable)
        return
    }

    const isLooterNeeded = roleLooter.isNeeded(room)
    if (isLooterNeeded && roleLooter.isBeforeMines(room)) {
        roleLooter.create(spawnManager, capacity)
        return
    }

    if (Memory.miningEnabled) {
        if (createWorkersForMines(spawnManager, capacity, roomQuery)) {
            return
        }
    }

    if (isLooterNeeded) {
        roleLooter.create(spawnManager, capacity)
        return
    }

    if (createLatentSpawnWorkers(spawnManager, warDepartment) === OK) {
        return
    }

    // Better than latent workers, which spend most of their time walking for energy
    if (hasStaticUpgrading && !isEnergyRestricted(room) && roleStaticUpgrader.isExtraNeeded(room)) {
        roleStaticUpgrader.create(spawnManager, room.name, capacity)
        return
    }

    createLatentWorkers(spawnManager, capacity)
}, 'rcl-2:swarm-strategy')

/**
 * Checks if the room has no logistics creep for general work. Upgraders are not counted
 * because they never build or repair.
 */
export function needsGeneralWorker(roomQuery: RoomQuery): boolean {
    const upgraders = roomQuery.getLogisticsCreepCount({ preference: TASK_UPGRADING })
    return roomQuery.getCreepCount('logistics') - upgraders < 1
}

/**
 * Energy haulers that will outlive the spawning of a replacement. The spawn needs two haulers
 * filling it all the time, so one about to die counts as gone and its replacement is spawned
 * before it dies, instead of after.
 */
export function countLastingEnergyHaulers(haulers: Creep[]): number {
    return countLasting(haulers)
}

/**
 * Creeps that will outlive the spawning of a replacement. Counting only these, the replacement
 * starts before the old creep dies, so the room is never without one.
 */
export function countLasting(creeps: Creep[]): number {
    return creeps.filter((creep) => !roleEnergyHauler.isDying(creep)).length
}

/**
 * Whether a room has work that calls for a general worker: something to build. The mason builds and
 * repairs the ramparts and towers do the other repairs, so a room with a tower and nothing else to
 * build spares the spawn time.
 */
export function hasGeneralWork(room: Room): boolean {
    const sites = room.find(FIND_MY_CONSTRUCTION_SITES)
    return (
        getTowers(room).length === 0 ||
        sites.some(
            ({ structureType }) =>
                structureType !== STRUCTURE_RAMPART && structureType !== STRUCTURE_WALL,
        )
    )
}

/**
 * Whether the room needs a mason and can afford one. Below the storage floor it only gets one while a
 * rampart is missing or below the fragile limit. Both the floor and that limit rise with the
 * controller level, so a base that just reached one keeps its mason until the ramparts catch up. The
 * general worker can't be left with them, as it builds first, which then takes most of a day.
 */
export function needsMason(room: Room, roomQuery: RoomQuery): boolean {
    return (
        roomQuery.getCreepCount('mason') < MASON_COUNT &&
        (!isBelowStorageFloor(room) || isMasonUrgent(room)) &&
        MasonCreep.shouldCreate(room)
    )
}

/**
 * Whether the room can afford an upgrader that fetches its own energy. Below the storage floor it
 * does without, unless the controller is about to downgrade.
 */
export function canSpawnUpgrader(room: Room): boolean {
    const ticksToDowngrade = room.controller?.ticksToDowngrade ?? Infinity
    return !isBelowStorageFloor(room) || ticksToDowngrade < MAX_TICKS_TO_DOWNGRADE
}

/**
 * Whether the walls need a mason ahead of the mines and the mineral harvester: a wall or rampart
 * is below the fragile limit, or one is waiting to be built. Otherwise the mason waits for them.
 */
export function isMasonUrgent(room: Room): boolean {
    return hasFragileWall(room) || hasWallSite(room)
}

/**
 * Checks if the room needs an upgrader that fetches its own energy. A static upgrader takes
 * energy from the controller link (RCL 5 to 7, depending on the distances), or from the container
 * that stands in for it once the room has energy to spare. Without either, upgrading
 * would be left to general workers, who only do it once every rampart is above the fragile
 * limit. That limit rises from 20k to 100k hits at RCL 6, so they may never get to it.
 */
export function needsMobileUpgrader(roomQuery: RoomQuery, canCreateStatic: boolean): boolean {
    return (
        !canCreateStatic &&
        roomQuery.getCreepCount('static-upgrader') === 0 &&
        roomQuery.getLogisticsCreepCount({ preference: TASK_UPGRADING }) < UPGRADERS_COUNT
    )
}

/**
 * Whether a static upgrader would get energy at its spot: from the storage while that has energy to
 * spare, or from a source with a link of its own to send to the controller link.
 */
function canUseStaticUpgrader(spawnManager: SpawnManager, capacity: number): boolean {
    const { room } = spawnManager
    return (
        roleStaticUpgrader.canCreate(spawnManager, capacity) &&
        (hasEnergyForController(room) ||
            (LinkManager.hasControllerLink(room) && hasLinkedSource(room)))
    )
}

/**
 * Spawns a hauler for the controller's container if it needs one: each upgrader there has one that
 * brings what it uses. Returns false if none is needed.
 */
function createNeededControllerHauler(
    spawnManager: SpawnManager,
    capacity: number,
    roomQuery: RoomQuery,
): boolean {
    const { room } = spawnManager
    const needed = Math.max(roleStaticUpgrader.countLasting(room), 1)
    if (!canFeedController(room) || countLasting(getCreeps('controller-hauler', room)) >= needed) {
        return false
    }
    roleControllerHauler.create(spawnManager, capacity, roomQuery.allRoadsBuilt())
    return true
}

/**
 * Checks if a creep could not be paid for yet but can be once the room fills up. Callers should
 * then stop, because cheaper creeps further down would keep spending the energy it needs.
 */
function isSavingEnergy(room: Room, err: number | null): boolean {
    return err === ERR_NOT_ENOUGH_ENERGY && room.energyAvailable < room.energyCapacityAvailable
}

/**
 * Whether rebalancers have a place to bring energy to: the storage, the container standing in for it
 * or, while the storage is being built where that container was, the ground next to it. Haulers and
 * builders take it from there. Without that a base would have only what they fetch from the sources
 * for the thousands of ticks a storage takes.
 */
function hasStoragePlace(room: Room): boolean {
    return (
        getStorageStructures(room.name).length > 0 ||
        getConstructionSites(room).some((site) => site.structureType === STRUCTURE_STORAGE)
    )
}

/** Post-link spawn strategy: uses link network with static haulers/upgraders */
export const linkStrategy = wrap((spawnManager: SpawnManager): void => {
    if (spawnManager.room.energyAvailable < MIN_USEFUL_LINK_ENERGY) {
        return
    }

    const room = spawnManager.room
    const roomManager = new RoomManager(room)
    const sourcesManager = new SourcesManager(room)
    const haulers = getCreeps('energy-hauler', room)
    const hasStorage = hasStoragePlace(room)
    const roomQuery = new RoomQuery(room)
    const isLimited = shouldOperateAtLimitedCapacity(room, roomQuery)
    const capacity = isLimited ? getLimitedCapacity(room) : room.energyCapacityAvailable
    const harvesterCapacity = isLimited
        ? Math.min(capacity, MAX_LIMITED_HARVESTER_CAPACITY)
        : capacity

    if (!sourcesManager.hasAllContainerHarvesters()) {
        sourcesManager.createHarvester(spawnManager, {
            capacity: harvesterCapacity,
            roadsBuilt: roomQuery.allRoadsBuilt(),
        })
        return
    }

    const lastingHaulers = countLastingEnergyHaulers(haulers)
    // With both links elsewhere, the rebalancers bring in the energy of all sources, as without links
    const isSourceLinked = hasLinkedSource(room)

    if (needsGeneralWorker(roomQuery) && hasGeneralWork(room)) {
        RoleLogistics.createCreep(spawnManager, PREFERENCE_WORKER, { capacity, noSuicide: true })
        return
    } else if (lastingHaulers < 1) {
        roleEnergyHauler.create(spawnManager, capacity, roomQuery.allRoadsBuilt())
        return
    } else if (
        countLasting(getCreeps('rebalancer', room)) <
            (isSourceLinked ? 1 : rebalancerTarget(room)) &&
        hasStorage &&
        !areSourcesLinked(room)
    ) {
        roleRebalancer.create(
            spawnManager,
            capacity,
            roomQuery.allRoadsBuilt(),
            isSourceLinked ? MAX_CARRY_WITH_LINKS : MAX_CARRY,
        )
        return
    }

    // Until an attacker comes, a mine with hostiles stands empty and all its creeps wait
    if (
        roomQuery.allRoadsBuilt() &&
        Memory.miningEnabled &&
        createDefendersForMines(spawnManager, roomQuery, capacity)
    ) {
        return
    }

    // A base on links keeps 2, whatever the energy hauler control measures: its spawn waits on
    // refills only after big spawns, which a 3rd hauler hardly shortens
    if (
        lastingHaulers < MIN_ENERGY_HAULERS &&
        (!isEnergyRestricted(room) || roomQuery.getCreepCount('rebalancer') === 0)
    ) {
        roleEnergyHauler.create(spawnManager, capacity, roomQuery.allRoadsBuilt())
        return
    }

    const warDepartment = new WarDepartment(spawnManager.room)
    if (warDepartment.status !== WarStatus.NONE) {
        if (
            roomQuery.allRoadsBuilt() &&
            Memory.miningEnabled &&
            createHarvestersForMines(spawnManager, roomQuery)
        ) {
            return
        }
        const err = createImportantWarCreeps(spawnManager, warDepartment)
        if (err === OK || isSavingEnergy(room, err)) {
            return
        }
    }

    if (roomManager.canClaimRoom(spawnManager)) {
        roomManager.claimRoom(spawnManager)
        return
    }

    if (roomManager.getScoutRoomTasks().length > 0) {
        roomManager.scoutRoom(spawnManager)
        return
    }

    if (
        roomQuery.getCreepCount('static-link-hauler') === 0 &&
        roleStaticLinkHauler.canCreate(spawnManager, capacity)
    ) {
        roleStaticLinkHauler.create(spawnManager, room.name, capacity)
        return
    }

    // With plenty of energy stored, a full-size upgrader is worth waiting for: its spot takes only
    // one, so a small one would upgrade less for all its life
    const upgraderCapacity = isAboveStorageTarget(room) ? room.energyCapacityAvailable : capacity
    const canCreateUpgrader = canUseStaticUpgrader(spawnManager, upgraderCapacity)
    if (canCreateUpgrader && createNeededControllerHauler(spawnManager, capacity, roomQuery)) {
        return
    }
    if (roleStaticUpgrader.isNeeded(room) && canCreateUpgrader) {
        roleStaticUpgrader.create(spawnManager, room.name, upgraderCapacity)
        return
    }

    if (needsMobileUpgrader(roomQuery, canCreateUpgrader) && canSpawnUpgrader(room)) {
        RoleLogistics.createCreep(spawnManager, TASK_UPGRADING, { capacity })
        return
    }

    if (!sourcesManager.hasEnoughHarvesters()) {
        sourcesManager.createHarvester(spawnManager, {
            capacity: harvesterCapacity,
            roadsBuilt: roomQuery.allRoadsBuilt(),
        })
        return
    }

    const isMasonNeeded = needsMason(room, roomQuery)
    if (isMasonNeeded && isMasonUrgent(room)) {
        roleMason.create(spawnManager, capacity)
        return
    }

    // With plenty of energy stored, minerals to sell and more upgrading are worth more than what the
    // mines bring
    if (isAboveStorageTarget(room)) {
        if (createNeededMineralHarvester(spawnManager, capacity, roomQuery)) {
            return
        }
        if (canCreateUpgrader && roleStaticUpgrader.isExtraNeeded(room)) {
            roleStaticUpgrader.create(spawnManager, room.name, upgraderCapacity)
            return
        }
    }

    const isLooterNeeded = roleLooter.isNeeded(room)
    if (isLooterNeeded && roleLooter.isBeforeMines(room)) {
        roleLooter.create(spawnManager, capacity)
        return
    }

    if (roomQuery.allRoadsBuilt() && Memory.miningEnabled) {
        if (createWorkersForMines(spawnManager, capacity, roomQuery)) {
            return
        }
    }

    if (isLooterNeeded) {
        roleLooter.create(spawnManager, capacity)
        return
    }

    if (createNeededMineralHarvester(spawnManager, capacity, roomQuery)) {
        return
    }

    // Walls in good condition: the mason only tops them up, so it comes after the mines
    if (isMasonNeeded) {
        roleMason.create(spawnManager, capacity)
        return
    }

    if (createLatentSpawnWorkers(spawnManager, warDepartment) === OK) {
        return
    }

    // Better than latent workers: about three times the upgrading for the same spawn time
    if (canCreateUpgrader && roleStaticUpgrader.isExtraNeeded(room)) {
        roleStaticUpgrader.create(spawnManager, room.name, upgraderCapacity)
        return
    }

    createLatentWorkers(spawnManager, capacity)
}, 'rcl-2:link-strategy')

/** Spawns a harvester for the base's mineral if it needs one. Returns false if it does not. */
function createNeededMineralHarvester(
    spawnManager: SpawnManager,
    capacity: number,
    roomQuery: RoomQuery,
): boolean {
    const mineral = getMineral(spawnManager.room)
    if (!mineral || !MineralManager.createFromMineral(mineral).shouldBuildMineralHarvester()) {
        return false
    }
    createMineralHarvester(spawnManager, mineral.id, {
        capacity,
        roadsBuilt: roomQuery.allRoadsBuilt(),
    })
    return true
}

/**
 * Spawns a creep for the first mine that needs one. Mines without a harvester go first, because
 * nothing else there is of use without it. A mine that only has to wait does not hold up the
 * others. Returns false if there is nothing to spawn right now.
 */
function createWorkersForMines(
    spawnManager: SpawnManager,
    capacity: number,
    roomQuery: RoomQuery,
): boolean {
    if (createRoadWorkerForLootedMine(spawnManager, capacity, roomQuery)) {
        return true
    }
    // Mines without a harvester first, then the ones about to lose their reservation, which would
    // halve what they bring, then the ones shortest of haulers
    const mines = sortBy(findWorkedMines(spawnManager.room, roomQuery), [
        (mm) => mm.hasEnoughHarvesters(),
        (mm) => !mm.needsReserverUrgently(),
        (mm) => -mm.haulerShortfallRatio(),
    ])
    return mines.some((mm) => mm.needsAttention() && createMineWorkers(spawnManager, capacity, mm))
}

/**
 * Sends attackers to a mine with hostiles, as many ATTACK parts as the hostiles call for. Called
 * once the base has a harvester at each source and an energy hauler, before the 2nd one, because
 * nothing works in the mine until the hostiles are gone. A mine where only an invader core stands
 * waits: the core blocks the mine's income but threatens no one.
 */
export function createDefendersForMines(
    spawnManager: SpawnManager,
    roomQuery: RoomQuery,
    capacity: number,
): boolean {
    for (const mineManager of roomQuery.getMineManagers()) {
        if (
            mineManager.needsProtection() &&
            !mineManager.hasOnlyInvaderCore() &&
            !mineManager.hasEnoughDefenders()
        ) {
            mineManager.createDefender(spawnManager, capacity)
            return true
        }
    }
    return false
}

/**
 * Replaces a missing or dying harvester in one of the room's mines. Called before the room helps
 * another one, such as a new base, so that the help does not starve the mines that pay for it.
 * A mine reserved by someone else or with hostiles is left to createWorkersForMines, which sends
 * claimers and defenders there first.
 */
export function createHarvestersForMines(
    spawnManager: SpawnManager,
    roomQuery: RoomQuery,
): boolean {
    for (const mineManager of findWorkedMines(spawnManager.room, roomQuery)) {
        if (mineManager.isReservedByOther() || mineManager.needsProtection()) {
            continue
        }
        const roadsBuilt = roomQuery.allMineRoadsBuilt(mineManager.name)
        if (createMineHarvester(spawnManager, mineManager, roadsBuilt)) {
            return true
        }
    }
    return false
}

/** Spawns a harvester if the mine needs one, even if the mine is not visible */
function createMineHarvester(
    spawnManager: SpawnManager,
    mineManager: MineManager,
    roadsBuilt: boolean,
): boolean {
    const target = mineManager.getNextHarvesterTarget()
    if (!target) {
        return false
    }
    // Does not depend on the energy available now: one that is too small wastes the whole mine
    const capacity = Math.min(MINE_HARVESTER_CAPACITY, spawnManager.room.energyCapacityAvailable)
    roleHarvester.create(spawnManager, target.source, target.pos, {
        capacity,
        roadsBuilt,
        inMine: true,
    })
    return true
}

/** Spawns a builder if the mine has more to build than its builders can handle */
function createMineBuilder(
    spawnManager: SpawnManager,
    capacity: number,
    mineManager: MineManager,
): boolean {
    if (mineManager.hasEnoughConstructionParts()) {
        return false
    }
    const parts = Math.max(mineManager.getMissingBuildParts(), MIN_MINE_BUILDER_PARTS)
    RoleLogistics.createCreep(spawnManager, PREFERENCE_WORKER, {
        home: mineManager.name,
        capacity: Math.min(capacity, parts * LOGISTICS_UNIT_COST),
        // The source regularly runs dry, and the builder is still needed after that
        noSuicide: true,
    })
    return true
}

/** Spawns a repairer if something in the mine is worn down and no one is there to repair it */
function createMineRepairer(
    spawnManager: SpawnManager,
    capacity: number,
    mineManager: MineManager,
): boolean {
    if (!mineManager.needsRepairs() || mineManager.getRepairers().length > 0) {
        return false
    }
    Logger.info('creating repairer', mineManager.name)
    RoleLogistics.createCreep(spawnManager, TASK_REPAIRING, {
        home: mineManager.name,
        capacity: Math.min(capacity, MINE_REPAIRER_UNITS * LOGISTICS_UNIT_COST),
        noRepairLimit: true,
    })
    return true
}

/**
 * Spawns a builder or repairer for the roads of a mine that the base loots. The mine needs them
 * afterwards anyway, and until then they let each looter carry more.
 */
function createRoadWorkerForLootedMine(
    spawnManager: SpawnManager,
    capacity: number,
    roomQuery: RoomQuery,
): boolean {
    const target = spawnManager.room.memory.loot?.target
    const mineManager = roomQuery.getMineManagers().find(({ name }) => name === target)
    if (!mineManager?.room || mineManager.needsProtection() || mineManager.isReservedByOther()) {
        return false
    }
    const affordable = Math.min(capacity, spawnManager.room.energyAvailable)
    return (
        createMineBuilder(spawnManager, affordable, mineManager) ||
        createMineRepairer(spawnManager, affordable, mineManager)
    )
}

/**
 * Spawns creeps for a remote mine in priority order:
 * scout/claimer → defenders → healers → urgent reservers → harvesters → builders → haulers →
 * repairers → dismantlers → reservers
 *
 * Returns false if there is nothing to spawn for this mine right now.
 *
 * If someone else has reserved the controller, only defenders, healers and claimers are spawned,
 * because nothing can be harvested until that reservation is gone.
 */
const createMineWorkers = wrap(
    (spawnManager: SpawnManager, capacity: number, mineManager: MineManager): boolean => {
        if (!mineManager.room) {
            // If hostiles were recently recorded, send an attacker — not a scout that will just die
            if (mineManager.needsProtection()) {
                if (!mineManager.hasEnoughDefenders()) {
                    mineManager.createDefender(spawnManager, capacity)
                    return true
                }
                return false
            }

            // The harvester also provides vision
            if (createMineHarvester(spawnManager, mineManager, false)) {
                return true
            }

            // Check if there's already a scout on the way to this mine
            const scouts = getScouts(true) // Get permanent scouts
            const scoutAlreadyTraveling = scouts.some((scout) =>
                scout.memory.tasks.some(
                    (task) => isTravelTask(task) && task.destination === mineManager.name,
                ),
            )
            if (scoutAlreadyTraveling) {
                return false
            }

            // Check if there's already a scout task queued for this mine
            if (
                RoomManager.getAllScoutTasks().some((task) => task.data.room === mineManager.name)
            ) {
                return false
            }

            // Check if there's already a claimer on the way (which would also provide vision)
            const claimers = mineManager.getClaimers()
            if (claimers.length > 0) {
                return false
            }

            if (mineManager.hasCapacityToReserve()) {
                roleClaimer.create(spawnManager, mineManager.name, { reserve: true, capacity })
                return true
            }
            roleScout.create(spawnManager, mineManager.name, true)
            return true
        }

        if (mineManager.needsProtection() && !mineManager.hasEnoughDefenders()) {
            mineManager.createDefender(spawnManager, capacity)
            return true
        }

        if (mineManager.needsHealer()) {
            roleHealer.create(spawnManager, mineManager.name)
            return true
        }

        if (mineManager.isReservedByOther()) {
            if (mineManager.needsReservationCleared()) {
                roleClaimer.create(spawnManager, mineManager.name, { reserve: true, capacity })
                return true
            }
            return false
        }

        if (mineManager.needsReserverUrgently()) {
            roleClaimer.create(spawnManager, mineManager.name, { reserve: true, capacity })
            return true
        }

        const mineQuery = new RoomQuery(mineManager.room)
        const reservationTicks = mineManager.controllerReservationTicksLeft()
        const droppedResources = mineQuery.getDroppedResourceCount()
        const useLowerCapacity = shouldUseLowerMineCapacity(
            spawnManager.room.controller?.level ?? 0,
            reservationTicks,
            droppedResources,
        )

        let effectiveCapacity = capacity
        if (useLowerCapacity) {
            const room = spawnManager.room
            const targetRcl = Math.max(1, (room.controller?.level ?? 1) - 1)
            effectiveCapacity = getEnergyCapacityForRCL(targetRcl)
            Logger.info(
                `createMineWorkers:lower-capacity:${mineManager.name}`,
                `reservationTicks=${reservationTicks}`,
                `droppedResources=${droppedResources}`,
                `rcl=${room.controller?.level}`,
                `targetRcl=${targetRcl}`,
                `capacity=${effectiveCapacity}`,
            )
        }

        // Haulers wait for the energy they need: smaller ones would only be topped up again
        const haulerCapacity = effectiveCapacity

        // Ensure we never try to spawn with more energy than available
        effectiveCapacity = Math.min(effectiveCapacity, spawnManager.room.energyAvailable)

        const roomQuery = new RoomQuery(spawnManager.room)
        const roadsBuilt = roomQuery.allMineRoadsBuilt(mineManager.name)
        if (createMineHarvester(spawnManager, mineManager, roadsBuilt)) {
            return true
        }

        if (createMineBuilder(spawnManager, effectiveCapacity, mineManager)) {
            return true
        }

        if (mineManager.getHaulerShortfall() > 0) {
            roleRemoteHauler.create(spawnManager, {
                remote: mineManager.name,
                capacity: haulerCapacity,
                roadsBuilt,
                carryCapacity: mineManager.getHaulerSize(
                    getMaxHaulerCapacity(haulerCapacity, roadsBuilt),
                ),
            })
            return true
        }

        if (createMineRepairer(spawnManager, capacity, mineManager)) {
            return true
        }

        if (mineManager.hasMovementDiff()) {
            // Only spawn a dismantler if we don't already have enough workers
            const workers = mineManager.getWorkers()
            if (workers.length < 4) {
                // Using MAX_BUILDER_COUNT (4) as the limit
                console.log('creating dismantler for movement diff', mineManager.name)
                RoleLogistics.createCreep(spawnManager, PREFERENCE_WORKER, {
                    home: mineManager.name,
                    capacity: effectiveCapacity,
                })
                return true
            }
        }

        if (mineManager.needsReserver()) {
            roleClaimer.create(spawnManager, mineManager.name, { reserve: true, capacity })
            return true
        }
        return false
    },
    'rcl-2:create-mine-workers',
)

/** Size of a mine's repairer: haulers already repair most of the roads they walk on */
const MINE_REPAIRER_UNITS = 3

/** Lowest controller level whose room can afford a claimer (CLAIM + MOVE = 650 energy) */
const MIN_RESERVING_RCL = 3

/**
 * Whether creeps for a mine are spawned at the capacity of the base's RCL minus one: while the
 * mine has 1000 or fewer ticks of reservation, or 1000 or more energy lies on the ground there.
 * The reservation part applies only to bases that can afford a claimer. A base below RCL 3 can
 * never reserve its mines, so the lower capacity would never lift.
 */
export function shouldUseLowerMineCapacity(
    baseRcl: number,
    reservationTicks: number,
    droppedResources: number,
): boolean {
    const awaitingReservation = baseRcl >= MIN_RESERVING_RCL && reservationTicks <= 1000
    return awaitingReservation || droppedResources >= 1000
}

/**
 * Whether a base needs no extra workers. With a static upgrader and nothing to build they would only
 * upgrade, at about a third of what one does for the same spawn time, which mines can use better.
 * What they would use is stored, and pays for the next static upgrader. While there is something to
 * build, a base with a container for its controller has enough with a few, up to its storage target.
 */
export function hasEnoughWorkers(room: Room): boolean {
    if (roleStaticUpgrader.isNeeded(room)) {
        return false
    }
    if (!hasGeneralWork(room)) {
        return true
    }
    return (
        getControllerContainer(room) !== null &&
        !isAboveStorageTarget(room) &&
        new RoomQuery(room).getLogisticsCreepCount({ preference: PREFERENCE_WORKER }) >=
            MAX_WORKERS_WITH_CONTAINER
    )
}

/** Spawns extra workers on a timer when room has excess energy and all priorities are met */
const createLatentWorkers = wrap((spawnManager: SpawnManager, capacity?: number): void => {
    if (!capacity) {
        capacity = spawnManager.room.energyAvailable
    }
    const room = spawnManager.room
    if (hasEnoughWorkers(room)) {
        return
    }
    if (RoleLogistics.shouldCreateCreep(spawnManager, capacity)) {
        if (isEnergyRestricted(room)) {
            Logger.debug(
                'rcl-2:create-latent-workers:lowEnergy',
                isEnergyRestricted(room),
                spawnManager.room.name,
            )
            return
        }
        if (!canSpendSurplus(room)) {
            Logger.debug('rcl-2:create-latent-workers:pacing', spawnManager.room.name)
            return
        }
        let cerr: ScreepsReturnCode | null = null
        if (isLatentWorkerDue(room)) {
            cerr = RoleLogistics.createCreep(spawnManager, PREFERENCE_WORKER, { capacity })
        } else {
            Logger.info(
                'rcl-2:create-latent-workers:too-soon',
                spawnManager.room.name,
                (room.memory.lastLatentWorker ?? 0) + getLatentWorkerInterval(room) - Game.time,
            )
        }
        if (cerr === OK) {
            room.memory.lastLatentWorker = Game.time
        }
    }
}, 'rcl-2:create-latent-workers')

/** Emergency spawning when room is collapsed: prioritizes defenders, workers, then harvesters */
export function createRescueCreeps(spawnManager: SpawnManager): void {
    const room = spawnManager.room
    const stationaryPoints = getStationaryPoints(room)
    if (!stationaryPoints) {
        Logger.error('createRescueCreeps:missing-stationary-points', room.name)
        return
    }
    const sourcesManager = new SourcesManager(room)
    const workers = getLogisticsCreeps({ room }).filter(
        (creep) => creep.getActiveBodyparts(WORK) > 0,
    )
    const defenseDepartment = new DefenseDepartment(spawnManager.room)

    if (defenseDepartment.needsDefenders()) {
        // While under attack the room spawns only a defender, as big as its energy allows. Until
        // it has the energy for the smallest one, it waits.
        if (room.energyAvailable >= minAttackerCost()) {
            defenseDepartment.createDefender(spawnManager, room.energyAvailable)
        }
    } else if (workers.length < RESCUE_WORKER_COUNT) {
        RoleLogistics.createCreep(spawnManager, PREFERENCE_WORKER, { rescue: true })
    } else if (!sourcesManager.hasAllContainerHarvesters()) {
        // Asked by source, as createHarvester does: a harvester sent by another base before the
        // room was ours has that base as its home, but it still holds its source
        sourcesManager.createHarvester(spawnManager, { rescue: true })
    }
}

/**
 * Updates room.memory.collapsed based on creep population.
 * Room is "self-sufficient" if it has either hauler+harvester or standalone logistics creeps.
 */
const updateRescueStatus = wrap((room: Room): void => {
    const stationaryPoints = getStationaryPoints(room)
    if (!stationaryPoints) {
        Logger.error('updateRescueStatus:missing-stationary-points', room.name)
        return
    }
    const sourceCount = Object.keys(stationaryPoints.sources).length
    const roomQuery = new RoomQuery(room)

    const selfSufficient =
        (roomQuery.getCreepCount('energy-hauler') > 0 &&
            roomQuery.getCreepCount('harvester') > 0) ||
        (roomQuery.getCreepCount('logistics') > 0 && roomQuery.getCreepCount('energy-hauler') === 0)
    if (
        room.memory.collapsed &&
        roomQuery.getCreepCount('logistics') >= RESCUE_WORKER_COUNT &&
        roomQuery.getCreepCount('harvester') >= sourceCount
    ) {
        room.memory.collapsed = false
    } else if (!selfSufficient) {
        room.memory.collapsed = true
    }
}, 'rcl-2:updateRescueStatus')
