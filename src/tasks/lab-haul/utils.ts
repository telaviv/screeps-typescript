import { LabHaulTask } from './types'
import { Task } from 'tasks/types'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function isLabHaulTask(task: Task<any>): task is LabHaulTask {
    return task.type === 'lab-haul'
}

/** Where the creep goes next on its trip */
export function getLabHaulTarget(task: LabHaulTask): Id<AnyStoreStructure> {
    return task.loaded ? task.to : task.from
}
