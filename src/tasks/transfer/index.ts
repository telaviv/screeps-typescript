import sortBy from 'lodash/sortBy'
import * as Logger from 'utils/logger'
import { getExtensions, getSpawns, getTowers, hasHostileCreeps, isTowerLow } from 'utils/room'
import { moveToRoom, moveWithinRoom } from 'utils/travel'
import { MINIMUM_EXTENSION_ENERGY } from 'roles/logistics-constants'
import { ResourceCreep } from 'tasks/types'
import { TransferStructure } from 'tasks/transfer/structure'
import { TransferTask } from './types'
import { currentEnergyHeld } from 'utils/creep'
import { getStorageStructures } from 'utils/virtual-storage'
import { isTransferTask } from './utils'
import { wrap } from 'utils/profiling'

interface RequestOpts {
    structure?: AnyStoreStructure
    excludeVirtualStorage?: boolean
}
/**
 * Finds a structure needing energy and creates a transfer task.
 * Priority: towers in need (if extensions are mostly filled) > extensions > spawns > other towers.
 */
export const makeRequest = wrap(
    (creep: ResourceCreep, opts?: RequestOpts): AnyStoreStructure | null => {
        const energy = currentEnergyHeld(creep)
        if (energy === 0) {
            return null
        }

        const currentRequest = getCurrentTransferRequest(creep)
        if (currentRequest !== null) {
            return getStructure(currentRequest)
        }

        if (opts && opts.structure) {
            const fillable = filterFillableStructures([opts.structure], opts)
            if (fillable.length === 0) {
                return null
            }
            const request = addTransferTask(creep, fillable[0])
            return getStructure(request)
        }

        const canFillTowers =
            creep.room.energyAvailable >
            Math.min(MINIMUM_EXTENSION_ENERGY, creep.room.energyCapacityAvailable * 0.75)
        const towers = canFillTowers ? fillableTowers(creep.room) : []
        const towersInNeed = findTowersInNeed(creep.room, towers)
        if (towersInNeed.length > 0) {
            const tower = creep.pos.findClosestByRange(towersInNeed) as StructureTower
            const request = addTransferTask(creep, tower)
            return getStructure(request)
        }

        const extensions = fillableExtensions(creep.room)
        if (extensions.length > 0) {
            const extension = creep.pos.findClosestByRange(extensions) as StructureExtension
            const request = addTransferTask(creep, extension)
            return getStructure(request)
        }

        const spawns = fillableSpawns(creep.room)
        if (spawns.length > 0) {
            const spawn = creep.pos.findClosestByRange(spawns) as StructureSpawn
            const request = addTransferTask(creep, spawn)
            return getStructure(request)
        }

        if (towers.length > 0) {
            const tower = creep.pos.findClosestByRange(towers) as StructureTower
            const request = addTransferTask(creep, tower)
            return getStructure(request)
        }

        return takeOverDelivery(creep)
    },
    'transfer:makeRequest',
)

/**
 * With nothing unclaimed to fill, takes over the closest delivery to a spawn, extension or tower
 * from a creep farther from it, which then looks for something else. Without this a creep next to
 * the spawn waits while one from across the room walks over. A delivery to the storage, or to the
 * container standing in for it, is never taken over.
 */
function takeOverDelivery(creep: ResourceCreep): AnyStoreStructure | null {
    const room = creep.room
    const claims = TransferStructure.getAllStructures()
    // Idle creeps get here every tick, mostly while nobody is delivering anything
    const claimed = [...getSpawns(room), ...getExtensions(room), ...getTowers(room)].filter(
        ({ id }) => claims[id],
    )
    if (claimed.length === 0) {
        return null
    }
    const storageIds = new Set(getStorageStructures(room.name).map((s) => s.id as string))
    const targets = sortBy(claimed, (structure) => creep.pos.getRangeTo(structure))
    for (const structure of targets) {
        const transfer = claims[structure.id]
        if (!transfer || storageIds.has(structure.id)) {
            continue
        }
        const range = creep.pos.getRangeTo(structure)
        const task = transfer.tasks.find((claim) => {
            if (claim.creep === creep.name || claim.complete) {
                return false
            }
            const other = Game.creeps[claim.creep]
            return !other || other.pos.getRangeTo(structure) > range
        })
        if (!task) {
            continue
        }
        const claimer = Game.creeps[task.creep] as ResourceCreep | undefined
        if (claimer) {
            claimer.memory.tasks = claimer.memory.tasks.filter((t) => t.id !== task.id)
        }
        TransferStructure.forgetClaims(structure.id)
        Logger.info('transfer:take-over', creep.name, task.creep, structure.structureType)
        const request = addTransferTask(creep, structure)
        return getStructure(request)
    }
    return null
}

/** Checks if anything in the room needs energy that no creep is bringing yet */
export const hasUnclaimedDemand = wrap(
    (room: Room): boolean =>
        fillableTowers(room).length > 0 ||
        fillableSpawns(room).length > 0 ||
        fillableExtensions(room).length > 0,
    'transfer:hasUnclaimedDemand',
)

export const run = wrap((task: TransferTask, creep: ResourceCreep): boolean => {
    const structure = getStructure(task)
    if (structure.room && creep.room.name !== structure.room.name) {
        moveToRoom(creep, structure.pos.roomName)
        return false
    }
    const err = creep.transfer(structure, RESOURCE_ENERGY)
    if (err === ERR_NOT_IN_RANGE) {
        moveWithinRoom(creep, { pos: structure.pos, range: 1 })
    } else if (err === OK) {
        completeRequest(creep)
        return true
    } else {
        Logger.warning('task:transfer:run:failed', creep.name, err)
    }
    return false
}, 'task:transfer:run')

const addTransferTask = wrap((creep: ResourceCreep, structure: AnyStoreStructure) => {
    const transferStructure = TransferStructure.get(structure.id)
    const task = transferStructure.makeRequest(creep)
    Logger.info(
        'transfer:create',
        creep.name,
        structure.structureType,
        task.id,
        task.amount,
        task.structureId,
        structure.store.getFreeCapacity(RESOURCE_ENERGY),
    )
    creep.memory.tasks.push(task)
    return task
}, 'transfer:addTransferTask')

export function completeRequest(creep: ResourceCreep): void {
    if (!creep.memory.tasks || creep.memory.tasks.length === 0) {
        Logger.warning('task:transfer:complete:failure', creep.name, creep.memory.tasks)
    }
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
    const task = creep.memory.tasks[0]
    if (isTransferTask(task)) {
        task.complete = true
    } else {
        Logger.warning('task:transfer:complete:no-transfer', creep.name, creep.memory.tasks)
    }
}

export function cleanup(task: TransferTask, creep: ResourceCreep): boolean {
    if (Game.getObjectById(task.structureId) === null) {
        Logger.warning('transfer:cleanup:failure', task.structureId, creep.name, task)
        return true
    }

    const structure = getStructure(task)
    const capacity = structure.store.getFreeCapacity(RESOURCE_ENERGY)
    return capacity === 0
}

function getCurrentTransferRequest(creep: ResourceCreep): TransferTask | null {
    if (creep.memory.tasks.length === 0) {
        return null
    }

    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
    const currentTask = creep.memory.tasks[0]
    if (isTransferTask(currentTask)) {
        return currentTask
    }

    return null
}

function getStructure(task: TransferTask): AnyStoreStructure {
    return Game.getObjectById(task.structureId) as AnyStoreStructure
}

/** Whether the spawns and extensions are full, which the room tells without looking at each */
function isSpawnEnergyFull(room: Room): boolean {
    return room.energyAvailable === room.energyCapacityAvailable
}

const fillableExtensions = wrap((room: Room): AnyStoreStructure[] => {
    if (isSpawnEnergyFull(room)) {
        return []
    }
    const extensions = getExtensions(room)
    return filterFillableStructures(extensions)
}, 'transfer:fillableExtensions')

const fillableTowers = wrap((room: Room): AnyStoreStructure[] => {
    const towers = getTowers(room)
    return towers.filter((structure) => {
        // A tower with less room than that need not be checked for claims
        if (structure.store.getFreeCapacity(RESOURCE_ENERGY) < CARRY_CAPACITY) {
            return false
        }
        const transfer = TransferStructure.get(structure.id)
        return transfer.remainingCapacity(RESOURCE_ENERGY) >= CARRY_CAPACITY
    })
}, 'transfer:fillableTowers')

/**
 * The towers to fill before the extensions and spawns: with hostiles in the room all of them,
 * otherwise those less than half full. Towers that repair always have room, so with weak haulers
 * the spawn would never get the last energy it waits for.
 */
function findTowersInNeed(room: Room, towers: AnyStoreStructure[]): AnyStoreStructure[] {
    if (towers.length === 0 || hasHostileCreeps(room)) {
        return towers
    }
    return towers.filter((tower) => isTowerLow(tower as StructureTower))
}

const fillableSpawns = wrap((room: Room): AnyStoreStructure[] => {
    if (isSpawnEnergyFull(room)) {
        return []
    }
    const spawns = getSpawns(room)
    return filterFillableStructures(spawns)
}, 'transfer:fillableSpawns')

/** Filters structures that have free capacity not already claimed by pending tasks */
function filterFillableStructures(
    structures: AnyStoreStructure[],
    opts?: RequestOpts,
): AnyStoreStructure[] {
    if (structures.length === 0) {
        return []
    }
    const storageIds = new Set(
        getStorageStructures(structures[0].room.name).map((s) => s.id as string),
    )
    const transferStructures = TransferStructure.getAllStructures()
    return structures.filter((structure) => {
        if (structure.store.getFreeCapacity(RESOURCE_ENERGY) === 0) {
            return false
        }
        if (opts?.excludeVirtualStorage && storageIds.has(structure.id)) {
            return false
        }
        const transfer = transferStructures[structure.id] ?? new TransferStructure(structure, [])
        return transfer.remainingCapacity(RESOURCE_ENERGY) > 0
    })
}

export default {
    verifyType: isTransferTask,
    run,
    cleanup,
}
