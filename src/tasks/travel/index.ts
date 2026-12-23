import * as Logger from 'utils/logger'
import { ResourceCreep } from '../types'
import { TravelTask } from './types'
import autoIncrement from 'utils/autoincrement'
import { getConstructionFeatures, getConstructionFeaturesV3 } from 'construction-features'
import { isTravelTask } from './utils'
import { moveToRoom } from 'utils/travel'
import { isOtherPlayersRoom } from 'utils/world'
import { wrap } from 'utils/profiling'

export const makeRequest = wrap((creep: ResourceCreep, destination: string): boolean => {
    addTravelTask(creep, destination)
    return true
}, 'travel:makeRequest')

const DIRECTION_OFFSETS: Record<DirectionConstant, [number, number]> = {
    [TOP]: [0, -1],
    [TOP_RIGHT]: [1, -1],
    [RIGHT]: [1, 0],
    [BOTTOM_RIGHT]: [1, 1],
    [BOTTOM]: [0, 1],
    [BOTTOM_LEFT]: [-1, 1],
    [LEFT]: [-1, 0],
    [TOP_LEFT]: [-1, -1],
}

/**
 * Takes a creep that stays in a room off its roads, the planned ones too: haulers follow the way
 * between a base and its mine before its roads are built, and would be held up by it.
 */
function stepOffRoad(creep: ResourceCreep): void {
    const planned = new Set(
        (getConstructionFeatures(creep.room)?.[STRUCTURE_ROAD] ?? []).map(
            ({ x, y }) => `${x},${y}`,
        ),
    )
    const isRoad = (x: number, y: number) =>
        planned.has(`${x},${y}`) ||
        creep.room.lookForAt(LOOK_STRUCTURES, x, y).some((s) => s.structureType === STRUCTURE_ROAD)
    if (!isRoad(creep.pos.x, creep.pos.y)) {
        return
    }
    const terrain = creep.room.getTerrain()
    for (const dir of [
        TOP,
        TOP_RIGHT,
        RIGHT,
        BOTTOM_RIGHT,
        BOTTOM,
        BOTTOM_LEFT,
        LEFT,
        TOP_LEFT,
    ] as DirectionConstant[]) {
        const [dx, dy] = DIRECTION_OFFSETS[dir]
        const x = creep.pos.x + dx
        const y = creep.pos.y + dy
        if (x < 1 || x > 48 || y < 1 || y > 48) {
            continue
        }
        if (terrain.get(x, y) === TERRAIN_MASK_WALL) {
            continue
        }
        if (!isRoad(x, y)) {
            creep.move(dir)
            return
        }
    }
}

/**
 * Search limit for a whole trip, not per room. Rooms within scouting range can need about
 * 15,000 operations, and a limit that is too low looks the same as a room with no path.
 */
const MAX_TRAVEL_OPS = 20000
/** Ticks a traveler waits after a failed search, because those use the full limit */
export const NO_PATH_RETRY_TICKS = 50

declare global {
    interface CreepMemory {
        /** Tick of the creep's last failed travel search */
        noPathAt?: number
    }
}

/** Whether the creep's last travel search failed too recently to start another trip */
export function failedSearchRecently(creep: Creep): boolean {
    const noPathAt = creep.memory.noPathAt
    return noPathAt !== undefined && Game.time - noPathAt < NO_PATH_RETRY_TICKS
}

/** Completes when creep reaches the destination room center. Permanent tasks wait for construction features. */
export const run = wrap((task: TravelTask, creep: ResourceCreep): boolean => {
    // Another player's room is reached at any tile: its walls may keep creeps from the middle,
    // and a creep anywhere in it gives vision of it
    const anyTile = isOtherPlayersRoom(task.destination)
    if (creep.room.name === task.destination && (anyTile || creep.pos.inRangeTo(25, 25, 23))) {
        if (getConstructionFeaturesV3(creep.room)) {
            if (task.permanent) {
                stepOffRoad(creep)
                return false
            }
            completeRequest(creep)
            return true
        }
        // In the destination room and in range but no construction features yet.
        // Permanent scouts stay put and wait for features to be placed.
        if (task.permanent) {
            return false
        }
        // Non-permanent: room was visited and data recorded — complete the task.
        // Falling through to moveToRoom would return OK (already within range) and stall forever.
        completeRequest(creep)
        return true
    }
    const blockedAt = Memory.pathBlockedRooms?.[task.destination]
    if (task.permanent && blockedAt !== undefined && Game.time - blockedAt < NO_PATH_RETRY_TICKS) {
        return false
    }
    const err = moveToRoom(creep, task.destination, {
        anyTile,
        maxOps: MAX_TRAVEL_OPS,
        reusePath: 100,
        ...(task.ignoreDenylist && {
            routeCallback: () => undefined,
            roomCallback: () => true,
        }),
    })
    if (err === ERR_NO_PATH) {
        creep.memory.noPathAt = Game.time
        const blocked = Memory.pathBlockedRooms ?? {}
        blocked[task.destination] = Game.time
        Memory.pathBlockedRooms = blocked
        // Never complete a permanent task on ERR_NO_PATH — the scout should keep trying.
        if (task.permanent) {
            return false
        }
        completeRequest(creep)
        return true
    }
    return false
}, 'task:travel:run')

function addTravelTask(creep: ResourceCreep, destination: string): TravelTask {
    const task = createTravelTask(creep.name, destination)
    creep.memory.tasks.push(task)
    return task
}

/** Creates a travel task. If permanent=true, task never completes (for scouts) */
export function createTravelTask(
    creepName: string,
    destination: string,
    permanent = false,
    ignoreDenylist = false,
): TravelTask {
    return {
        type: 'travel',
        id: autoIncrement().toString(),
        creep: creepName,
        destination,
        timestamp: Game.time,
        permanent,
        ignoreDenylist: ignoreDenylist || undefined,
        complete: false,
    }
}

export function completeRequest(creep: ResourceCreep): void {
    if (!creep.memory.tasks || creep.memory.tasks.length === 0) {
        Logger.warning('task:travel::complete:failure', creep.name, creep.memory.tasks)
    }
    const task = creep.memory.tasks[0]
    task.complete = true
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function cleanup(task: TravelTask, creep: ResourceCreep): boolean {
    return false
}

export default {
    verifyType: isTravelTask,
    run,
    cleanup,
}
