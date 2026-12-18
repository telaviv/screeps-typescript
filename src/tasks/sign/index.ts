import * as Logger from 'utils/logger'
import { moveToRoom } from 'utils/travel'
import { ResourceCreep } from '../types'
import { SignTask } from './types'
import { isSignTask } from './utils'
import { makeTask } from 'tasks/utils'
import { wrap } from 'utils/profiling'

declare global {
    interface RoomMemory {
        signed?: boolean
        /** Tick when a sign task last gave up in this room */
        signFailed?: number
    }
}

const MESSAGE = "i'm learning be gentle 😿"
/** Ticks a sign task may take before it gives up */
export const SIGN_TIMEOUT = 300
/** Ticks to wait after a sign task gives up before trying that room again */
export const SIGN_RETRY_TIME = 10000

/** Whether a room still needs signing and has not recently failed to be signed */
export function needsSign(room: Room): boolean {
    if (room.memory.signed) {
        return false
    }
    const failed = room.memory.signFailed
    return failed === undefined || Game.time - failed >= SIGN_RETRY_TIME
}

export function makeRequest(creep: ResourceCreep): boolean {
    const room = creep.memory.home && Game.rooms[creep.memory.home]
    if (!room) {
        Logger.warning('task:sign::makeRequest:failure:no-room', creep.name, creep.memory.home)
        return false
    }
    if (!room.controller) {
        Logger.warning('task:sign::makeRequest:failure:no-controller', creep.name, room.name)
        return false
    }

    const task = makeTask('sign', { message: MESSAGE, roomName: room.name })

    creep.memory.tasks.push(task)
    return true
}

export const run = wrap((task: SignTask, creep: ResourceCreep): boolean => {
    const room = Game.rooms[task.roomName]
    if (!room || !room.controller) {
        Logger.warning('task:sign::run:failure:no-room', creep.name, task.roomName)
        return false
    }
    const controller = room.controller
    if (room.name !== creep.room.name) {
        moveToRoom(creep, room.name)
        return false
    }
    const err = creep.signController(controller, task.message)
    if (err === ERR_NOT_IN_RANGE) {
        // The game's own pathing only avoids what is built. The room matrix also blocks planned
        // stationary points, and a planned controller link can be the only tile next to the
        // controller.
        creep.moveTo(controller, { range: 1 })
        return false
    } else if (err === OK) {
        room.memory.signed = true
        return true
    }
    return false
}, 'task:sign:run')

export function completeRequest(creep: ResourceCreep): void {
    if (!creep.memory.tasks || creep.memory.tasks.length === 0) {
        Logger.warning('task:mining::complete:failure', creep.name, creep.memory.tasks)
    }
    const task = creep.memory.tasks[0]
    task.complete = true
}

export function cleanup(task: SignTask, creep: ResourceCreep): boolean {
    const room = Game.rooms[task.roomName]
    if (!room) {
        Logger.warning('task:sign::cleanup:failure:no-room', creep.name, task)
        return true
    }
    if (room.memory.signed === true) {
        Logger.warning('task:sign::cleanup:failure:room-signed', creep.name, room.name)
        return true
    }
    if (Game.time - task.timestamp > SIGN_TIMEOUT) {
        Logger.warning('task:sign::cleanup:timeout', creep.name, room.name)
        room.memory.signFailed = Game.time
        return true
    }
    return false
}

export default {
    verifyType: isSignTask,
    run,
    cleanup,
}
