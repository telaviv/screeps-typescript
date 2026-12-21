import maxBy from 'lodash/maxBy'

import { isAvoided } from 'utils/deadlock'
import * as Logger from 'utils/logger'
import * as TimeCache from 'utils/time-cache'
import { WithdrawTask, Withdrawable } from './types'
import { getFreeCapacity, getUsedCapacity } from 'utils/store'
import { ResourceCreep } from '../types'
import { WithdrawObject } from './object'
import { findClosestByRange } from 'utils/room-position'
import { isStorageStructure } from 'utils/virtual-storage'
import { getHome } from 'roles/utils'
import { isWithdrawTask } from './utils'
import { moveToRoom, moveWithinRoom } from 'utils/travel'
import { wrap } from 'utils/profiling'

const TOTAL_KEY = 'withdraw-total-resources'

export const addWithdrawTask = wrap(
    (creep: ResourceCreep, withdrawable: Withdrawable): WithdrawTask | null => {
        const withdrawObject = WithdrawObject.get(withdrawable.id)
        const task = withdrawObject.makeRequest(creep)
        if (!task) {
            return null
        }
        Logger.info(
            'withdraw:addWithdrawTask:create',
            creep.name,
            task.id,
            task.withdrawId,
            task.amount,
        )
        creep.memory.tasks.push(task)
        return task
    },
    'withdraw:addWithdrawTask',
)

interface RequestOpts {
    excludeVirtualStorage?: boolean
    excludeContainers?: boolean
    sortBy?: 'distance' | 'amount'
    /** Leaves out targets this returns true for */
    exclude?: (target: Withdrawable) => boolean
}
export const makeRequest = wrap((creep: ResourceCreep, opts?: RequestOpts): boolean => {
    const capacity = creep.store.getFreeCapacity()
    if (capacity <= 0) {
        return false
    }

    const currentRequest = getCurrentWithdrawRequest(creep)
    if (currentRequest !== null) {
        return true
    }

    const home = getHome(creep)
    if (!home) {
        Logger.error('withdraw::makeRequest:failure:no-home', creep.name)
        return false
    }
    const excludeContainers = false
    /*
        opts?.excludeContainers ||
        (LinkManager.canLinkHarvest(home) && getCreeps('static-link-harvester').length > 0)
    */
    opts = { ...opts, excludeContainers }
    // Left out before the targets are narrowed down, so that a left-out target hides no other
    const exclude = opts.exclude
    const keep = (target: Withdrawable) => !isAvoided(creep, target.id) && !exclude?.(target)
    let withdrawTargets = getEligibleTargets(home, capacity, keep, opts)
    if (creep.memory.home !== creep.room.name) {
        const remoteTargets = getEligibleTargets(creep.room, capacity, keep, opts)
        withdrawTargets = withdrawTargets.concat(remoteTargets)
    }
    if (withdrawTargets.length > 0) {
        let target
        target = withdrawTargets.find((t) => isVirtualStorage(t))
        if (target) {
            addWithdrawTask(creep, target)
            return true
        }
        const sortBy = opts?.sortBy || 'distance'
        if (sortBy === 'distance') {
            target = findClosestByRange(creep.pos, withdrawTargets, {
                range: 1,
            }) as Withdrawable
        } else {
            target = maxBy(withdrawTargets, (t) => t.store.getUsedCapacity(RESOURCE_ENERGY))
        }
        if (!target) {
            Logger.error('withdraw::makeRequest:failure:no-target', creep.name)
            return false
        }
        addWithdrawTask(creep, target)
        return true
    }
    return false
}, 'withdraw:makeRequest')

export const run = wrap((task: WithdrawTask, creep: ResourceCreep): boolean => {
    const storeable = getWithdrawable(task)
    if (storeable.room && creep.room.name !== storeable.room.name) {
        moveToRoom(creep, storeable.pos.roomName)
        return false
    }
    const creepCapacity = getFreeCapacity(creep, task.resourceType)
    const amount = Math.min(task.amount, creepCapacity)
    const err = creep.withdraw(storeable, task.resourceType, amount)
    if (err === ERR_NOT_IN_RANGE) {
        moveWithinRoom(creep, { pos: storeable.pos, range: 1 })
    } else if (err === OK) {
        Logger.info('withdraw:complete', creep.name, task.amount)
        completeRequest(creep)
        TimeCache.clearRecord(`${TOTAL_KEY}:${storeable.pos.roomName}`)
        return true
    } else if (err !== ERR_BUSY) {
        Logger.info('withdraw:run:failed', creep.name, err)
    }
    return false
}, 'task:withdraw:run')

export function completeRequest(creep: ResourceCreep): void {
    if (!creep.memory.tasks || creep.memory.tasks.length === 0) {
        Logger.warning('withdraw::complete:failure', creep.name, creep.memory.tasks)
    }
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
    const task = creep.memory.tasks[0]
    if (isWithdrawTask(task)) {
        task.complete = true
    } else {
        Logger.warning('withdraw:complete:no-transfer', creep.name, creep.memory.tasks)
    }
}

export function cleanup(task: WithdrawTask, creep: Creep): boolean {
    if (Game.getObjectById(task.withdrawId) === null) {
        Logger.info('withdraw:cleanup:failure', task.withdrawId, creep.name, task)
        return true
    }

    const withdrawable = getWithdrawable(task)
    const withdrawCapacity = getUsedCapacity(withdrawable, task.resourceType)
    const creepCapacity = getFreeCapacity(creep, task.resourceType)
    const ret = withdrawCapacity === 0 || creepCapacity === 0
    if (ret && withdrawable instanceof Structure) {
        Logger.info(
            'withdraw:cleanup:capacity-failure',
            withdrawCapacity,
            creepCapacity,
            creep.name,
            task.amount,
        )
    }
    return ret
}

function getCurrentWithdrawRequest(creep: ResourceCreep): WithdrawTask | null {
    if (creep.memory.tasks.length === 0) {
        return null
    }

    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
    const currentTask = creep.memory.tasks[0]
    if (isWithdrawTask(currentTask)) {
        return currentTask
    }

    return null
}

function getWithdrawable(task: WithdrawTask): Withdrawable {
    return Game.getObjectById(task.withdrawId) as Withdrawable
}

function isRuin(obj: any): boolean {
    return (
        Object.prototype.hasOwnProperty.call(obj, 'structure') &&
        Object.prototype.hasOwnProperty.call(obj, 'ticksToDecay')
    )
}

function isTombstone(obj: any): boolean {
    return Object.prototype.hasOwnProperty.call(obj, 'deathTime')
}

function isTemporary(withdrawable: WithdrawObject): boolean {
    const object = Game.getObjectById(withdrawable.withdrawable.id)
    return isRuin(object) || isTombstone(object)
}

/** Checks if a target is the room's storage or a container standing in for it */
export function isVirtualStorage(structure: Withdrawable): boolean {
    return isStorageStructure(structure)
}

/** Finds withdrawable targets, prioritizing tombstones/ruins then by capacity */
const getEligibleTargets = wrap(
    (
        room: Room,
        capacity: number,
        keep: (target: Withdrawable) => boolean,
        opts?: RequestOpts,
    ): Withdrawable[] => {
        const withdrawObjects = WithdrawObject.getTargetsInRoom(room, opts).filter((target) =>
            keep(target.withdrawable),
        )
        const candidates = withdrawObjects.map((target) => ({
            target,
            available: target.resourcesAvailable(RESOURCE_ENERGY),
            temporary: isTemporary(target),
        }))

        const nonEmpties = candidates.filter(
            ({ available, temporary }) => available >= 50 || (available > 0 && temporary),
        )

        const temporaries = nonEmpties.filter(({ temporary }) => temporary)

        if (temporaries.length > 0) {
            return temporaries.map(({ target }) => target.withdrawable)
        }

        const eligibles = nonEmpties.filter(({ available }) => available >= capacity)

        if (eligibles.length > 0) {
            return eligibles.map(({ target }) => target.withdrawable)
        }

        if (nonEmpties.length === 0) {
            return []
        }
        const best = maxBy(nonEmpties, ({ available }) => available)
        if (!best) {
            return []
        }
        return [best.target.withdrawable]
    },
    'withdraw:getEligibleTargets',
)

/** Returns total unclaimed withdrawable energy in a room (cached per tick, invalidated on successful withdrawal) */
export function getTotalWithdrawableResources(room: Room): number {
    return TimeCache.get(`${TOTAL_KEY}:${room.name}`, () => {
        const withdrawObjects = WithdrawObject.getTargetsInRoom(room)
        return withdrawObjects.reduce(
            (acc, target) => acc + target.resourcesAvailable(RESOURCE_ENERGY),
            0,
        )
    })
}

export default {
    verifyType: isWithdrawTask,
    run,
    cleanup,
}
