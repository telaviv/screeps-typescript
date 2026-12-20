import sortBy from 'lodash/sortBy'

import * as Logger from './logger'
import { RoomType, findMyRooms, getRoomType } from './room'
import { profile } from './profiling'
import * as TimeCache from './time-cache'

export interface RoomDistanceInfo {
    roomName: string
    distance: number
}

export type OwnedRoomProgress = Map<string, number>

declare global {
    namespace NodeJS {
        interface Global {
            USERNAME: string
        }
    }
}

const CLOSEST_ROOM_CACHE_TTL = 10000
const CLOSEST_ROOM_CACHE: Map<string, { time: number; info: RoomDistanceInfo[] }> = new Map()

type RoomStatusName = RoomStatus['status']

/**
 * Ticks a room's status is kept. Statuses change rarely (novice and respawn areas last for days),
 * and a lookup costs about 0.05 CPU, which adds up over the hundreds of rooms a search reaches.
 */
const ROOM_STATUS_TTL = 1000
const ROOM_STATUS_CACHE = new Map<string, { status: RoomStatusName; time: number }>()

/** A room's status, looked up again every ROOM_STATUS_TTL ticks */
export function getRoomStatus(roomName: string): RoomStatusName {
    const cached = ROOM_STATUS_CACHE.get(roomName)
    if (cached && Game.time - cached.time < ROOM_STATUS_TTL) {
        return cached.status
    }
    const status = Game.map.getRoomStatus(roomName).status
    ROOM_STATUS_CACHE.set(roomName, { status, time: Game.time })
    return status
}

/** Checks if any owned room is in a respawn area. Worked out once a tick */
function isInRespawnArea(): boolean {
    return TimeCache.get('world:isInRespawnArea', () =>
        findMyRooms().some((room) => getRoomStatus(room.name) === 'respawn'),
    )
}

/**
 * Checks if room should be avoided: enemy-owned, wrong status, etc. A room another player only
 * mines is safe to cross: remote mines have no towers. Mines and claims skip those rooms on their
 * own.
 */
function isRoomUnsafe(roomName: string): boolean {
    const scout = Memory.rooms[roomName]?.scout

    // Check manual denial first
    if (scout?.manuallyDenied) {
        Logger.debug(`isRoomUnsafe(${roomName}): manually denied`)
        return true
    }

    // Block highway rooms when in respawn area (highway rules differ in respawn)
    if (isInRespawnArea() && getRoomType(roomName) === RoomType.HIGHWAY) {
        Logger.debug(`isRoomUnsafe(${roomName}): highway room while in respawn area`)
        return true
    }

    const status = currentStatusSearchSpace()
    const roomStatus = getRoomStatus(roomName)

    // If we're in normal areas, only allow normal rooms
    // If we're in respawn, allow both respawn and normal rooms
    if (status === 'normal' && roomStatus !== 'normal') {
        Logger.debug(
            `isRoomUnsafe(${roomName}): status mismatch (my: ${status}, room: ${roomStatus})`,
        )
        return true
    }

    if (!scout) {
        return false
    }

    // not every room has a controller owner.
    // if it does, make sure it's not the enemys'
    if (scout.controllerOwner && scout.controllerOwner !== global.USERNAME) {
        if (scout.safeMode && scout.updatedAt + scout.safeMode > Game.time) {
            return false
        }
        Logger.debug(`isRoomUnsafe(${roomName}): enemy owned`)
        return true
    }
    return false
}

/** Which rooms searches may use: normal ones, or respawn ones too. Worked out once a tick */
function currentStatusSearchSpace(): 'normal' | 'respawn' {
    return TimeCache.get('world:currentStatusSearchSpace', () =>
        getRoomStatus(findMyRooms()[0].name) === 'respawn' ? 'respawn' : 'normal',
    )
}

/**
 * Wraps Game.map.describeExits to filter out exits blocked by respawn room walls.
 * Cleans up expired respawn data automatically.
 * @param roomName - The room to get exits for
 * @returns Exit information with respawn blocks filtered out
 */
function describeExitsWithRespawnBlocks(roomName: string): ExitsInformation {
    const exits = Game.map.describeExits(roomName)
    const scout = Memory.rooms[roomName]?.scout

    if (!scout || !scout.respawnBlocks || scout?.respawnBlocks.length === 0) {
        return exits ?? {}
    }

    // Check if respawn period has expired
    if (scout.respawnRoomUntil !== undefined && Game.time > scout.respawnRoomUntil) {
        // Clean up expired respawn data
        delete scout.respawnRoomUntil
        delete scout.respawnBlocks
        return exits ?? {}
    }

    // Filter out blocked exits
    const filteredExits = {} as ExitsInformation
    for (const [direction, exit] of Object.entries(exits ?? {})) {
        if (!scout.respawnBlocks.includes(direction)) {
            filteredExits[direction as keyof ExitsInformation] = exit
        }
    }

    return filteredExits
}

function safeDescribeExits(roomName: string): ExitsInformation {
    const exits = describeExitsWithRespawnBlocks(roomName)
    const exitCopy = {} as ExitsInformation
    const filtered: string[] = []

    for (const [direction, exit] of Object.entries(exits)) {
        if (isRoomUnsafe(exit)) {
            filtered.push(exit)
            continue
        }
        exitCopy[direction as keyof ExitsInformation] = exit
    }

    if (filtered.length > 0) {
        Logger.debug(`safeDescribeExits(${roomName}): filtered out ${filtered.join(', ')}`)
    }

    return exitCopy
}

export function safeRoomCallback(roomName: string): boolean {
    return !isRoomUnsafe(roomName)
}

/**
 * Whether another player owns a room within distance rooms of roomName. Every exit counts:
 * World.getClosestRooms skips unsafe rooms, so it never reaches the rooms other players own.
 */
/** Whether another player owns a room, as scouted */
export function isOtherPlayersRoom(roomName: string): boolean {
    const owner = Memory.rooms[roomName]?.scout?.controllerOwner
    return owner !== undefined && owner !== global.USERNAME
}

export function isNearEnemyBase(roomName: string, distance: number): boolean {
    return findEnemyBaseDistance(roomName, distance) !== null
}

/**
 * Room steps from a room to the nearest room another player owns, as scouted, counting through
 * rooms creeps may not enter. Null when there is none within maxDistance.
 */
export function findEnemyBaseDistance(roomName: string, maxDistance: number): number | null {
    let frontier = [roomName]
    const seen = new Set(frontier)
    for (let step = 1; step <= maxDistance; step++) {
        const next: string[] = []
        for (const room of frontier) {
            for (const exit of Object.values(Game.map.describeExits(room) ?? {})) {
                if (seen.has(exit)) continue
                seen.add(exit)
                const owner = Memory.rooms[exit]?.scout?.controllerOwner
                if (owner && owner !== global.USERNAME) {
                    return step
                }
                next.push(exit)
            }
        }
        frontier = next
    }
    return null
}

/** World map utilities for finding rooms and calculating distances */
export class World {
    describeExits: (roomName: string) => ExitsInformation

    // eslint-disable-next-line @typescript-eslint/unbound-method
    constructor(describeExits: (roomName: string) => ExitsInformation = safeDescribeExits) {
        this.describeExits = describeExits
    }

    /** BFS to find all rooms within maxDistance, avoiding unsafe rooms */
    @profile
    getClosestRooms(roomNames: string[], maxDistance: number): RoomDistanceInfo[] {
        const cacheKey = World.getClosestRoomCacheKey(roomNames, maxDistance)
        if (CLOSEST_ROOM_CACHE.has(cacheKey)) {
            return (CLOSEST_ROOM_CACHE.get(cacheKey) as { time: number; info: RoomDistanceInfo[] })
                .info
        }
        const distanceQueue: RoomDistanceInfo[] = roomNames.map((roomName) => ({
            roomName,
            distance: 0,
        }))
        const visited = new Set<string>(roomNames)
        const results: RoomDistanceInfo[] = []

        while (distanceQueue.length > 0) {
            const { roomName, distance } = distanceQueue.shift() as RoomDistanceInfo
            const exits = this.describeExits(roomName)
            if (exits === null) continue

            for (const exit of Object.values(exits)) {
                if (visited.has(exit)) continue
                visited.add(exit)

                if (distance + 1 <= maxDistance) {
                    const roomDistance = { roomName: exit, distance: distance + 1 }
                    distanceQueue.push(roomDistance)
                    results.push(roomDistance)
                }
            }
        }
        CLOSEST_ROOM_CACHE.set(cacheKey, { time: Game.time, info: results })
        return results
    }

    private static getClosestRoomCacheKey(roomNames: string[], maxDistance: number): string {
        const sorted = sortBy(roomNames)
        return `${sorted.join()}:${maxDistance}`
    }

    public static clearClosestRoomCache(): void {
        for (const [key, { time }] of CLOSEST_ROOM_CACHE) {
            if (Game.time - time > CLOSEST_ROOM_CACHE_TTL) {
                CLOSEST_ROOM_CACHE.delete(key)
            }
        }
    }

    getClosestRoom(start: string, end: string[], maxDistance: number): RoomDistanceInfo | null {
        const closestRooms = this.getClosestRooms([start], maxDistance)
        if (closestRooms.length === 0) return null
        const endSet = new Set(end)
        for (const { roomName, distance } of closestRooms) {
            if (endSet.has(roomName)) return { roomName, distance }
        }
        return null
    }

    /** Finds the best owned room to handle a target, sorted by distance then progress */
    findBestOwnedRoom(
        targetRoom: string,
        maxDistance: number,
        ownedRoomProgress: OwnedRoomProgress,
        opts?: { filter: (roomName: string) => boolean },
    ): string | null {
        const closestRooms = this.getClosestRooms([targetRoom], maxDistance)
        if (closestRooms.length === 0) return null
        const ownedRooms = Array.from(ownedRoomProgress.keys())
        const candidates = closestRooms.filter(({ roomName }) => {
            if (!ownedRooms.includes(roomName)) {
                return false
            }
            if (opts?.filter) {
                return opts.filter(roomName)
            }
            return true
        })
        if (candidates.length === 0) return null
        candidates.sort(({ roomName: ar, distance: ad }, { roomName: br, distance: bd }) => {
            const roomAProgress = ownedRoomProgress.get(ar) ?? Infinity
            const roomBProgress = ownedRoomProgress.get(br) ?? Infinity
            if (ad !== bd) return ad - bd
            return roomBProgress - roomAProgress
        })
        return candidates[0].roomName
    }
}
