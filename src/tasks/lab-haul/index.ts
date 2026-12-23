import * as Logger from 'utils/logger'
import { getLabHaulTarget, isLabHaulTask } from './utils'
import { LabHaulTask } from './types'
import { LabJob } from 'managers/lab-manager'
import { ResourceCreep } from '../types'
import { bringToStorage } from 'utils/storage-drop'
import { isAvoided } from 'utils/deadlock'
import { makeTask } from 'tasks/utils'
import { moveWithinRoom } from 'utils/travel'
import { wrap } from 'utils/profiling'

/** Gives the creep a job for the labs, unless it got stuck on the way there a short while ago */
export function addLabHaulTask(creep: ResourceCreep, job: LabJob): boolean {
    if (isAvoided(creep, job.from) || isAvoided(creep, job.to)) {
        return false
    }
    creep.memory.tasks.push(makeTask('lab-haul', { creep: creep.name, ...job }))
    return true
}

/**
 * Puts anything else the creep holds in the storage, then takes the resource and delivers it. The
 * task is over when either fails: what is left in the creep goes to the storage, as minerals do.
 */
export const run = wrap((task: LabHaulTask, creep: ResourceCreep): boolean => {
    const { store } = creep
    const { resource } = task
    const other = (Object.keys(store) as ResourceConstant[]).find(
        (held) => held !== resource && store[held] > 0,
    )
    if (other) {
        bringToStorage(creep, other)
        return false
    }
    const carried = store.getUsedCapacity(resource)
    const load = Math.min(task.amount, store.getCapacity())
    if (carried >= load) {
        task.loaded = true
    }
    const target = Game.getObjectById(getLabHaulTarget(task)) as AnyStoreStructure
    const err = task.loaded
        ? creep.transfer(target, resource, Math.min(carried, task.amount))
        : creep.withdraw(target, resource, load - carried)
    if (err === ERR_NOT_IN_RANGE) {
        moveWithinRoom(creep, { pos: target.pos, range: 1 })
        return false
    }
    if (err === OK && !task.loaded) {
        task.loaded = true
        return false
    }
    if (err !== OK) {
        Logger.warning('task:lab-haul:run:failed', creep.name, task, err)
    }
    task.complete = true
    return true
}, 'task:lab-haul:run')

/** Whether what the creep goes to is gone */
export function cleanup(task: LabHaulTask): boolean {
    return Game.getObjectById(getLabHaulTarget(task)) === null
}

export default {
    verifyType: isLabHaulTask,
    run,
    cleanup,
}
