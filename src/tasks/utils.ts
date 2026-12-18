import { Task, isResourceCreep } from './types'
import autoIncrement from 'utils/autoincrement'

export function* getAllTasks(): Generator<Task<unknown>> {
    for (const creep of Object.values(Game.creeps)) {
        if (isResourceCreep(creep)) {
            for (const task of creep.memory.tasks) {
                if (task === undefined) {
                    throw new Error(`undefined task: creep.name`)
                }
                yield task
            }
        }
    }
}

/**
 * Removes, in place, tasks that are no longer in their creep's queue: finished, or their creep died.
 * Looks only at the creeps the tasks name, so it is far cheaper than going through every creep's tasks.
 */
export function removeUnqueuedTasks<T extends { id: string; creep: string }>(tasks: T[]): void {
    for (let i = tasks.length - 1; i >= 0; i--) {
        const { id, creep: name } = tasks[i]
        const creep = Game.creeps[name] as Creep | undefined
        const queue = (creep?.memory as { tasks?: Task<unknown>[] } | undefined)?.tasks
        if (!queue || !queue.some((task) => task.id === id)) {
            tasks.splice(i, 1)
        }
    }
}

export function makeTask<T>(type: T, data: Record<string, unknown>): Task<T> {
    return {
        type,
        id: autoIncrement().toString(),
        timestamp: Game.time,
        complete: false,
        ...data,
    }
}

export function findTaskByType<T>(type: T): Task<T> | undefined {
    for (const task of getAllTasks()) {
        if (task.type === type) {
            return task as Task<T>
        }
    }
    return undefined
}
