import {
    MoveOpts,
    MoveTarget,
    clearCachedPath,
    moveTo as moveToCartographerUnwrapped,
    generatePath as generatePathCartographer,
} from 'screeps-cartographer'

import { MINE_PATH_ABANDON_THRESHOLD, ROAD_STUCK_THRESHOLD } from '../constants'
import { MinePathEntry, getConstructionFeaturesV3, getMinePaths } from 'construction-features'
import { MatrixCacheManager, SOFT_BLOCK_COST } from 'matrix-cache'
import BuildManager from 'managers/build-manager'
import { Position, RoadGraph } from 'types'
import { MoveToReturnCode } from './creep'
import { RoomType, getRoomType } from './room'
import { safeRoomCallback } from './world'
import { KEEPER_AVOID_RANGE, avoidKeeperAreas, crossesCutKeeperSide } from './keeper-areas'
import { wrap } from './profiling'
import { isHeldUp, trackPosition } from './deadlock'
import * as Logger from './logger'
import { followMinePath, reverseMinePath } from './mine-travel'
import { astar, findRoadPathTo, getRoadGraph } from './road-graph'

const astarProfiled = wrap(astar, 'travel:astar')

declare global {
    interface Memory {
        cartographerDebugEnabled?: boolean
        astarDebugEnabled?: boolean
    }
}

const MAX_ROOM_RANGE = 20
/** Range from a room's center that takes in every tile of the room, its edges included */
const ANY_TILE_RANGE = 25
const ASTAR_DEBUG_CPU_THRESHOLD = 0
/**
 * How a stuck creep looks for a new path in a room: the room matrix already keeps it away from
 * creeps where it can. Cartographer's own way makes them walls, and then two creeps facing each
 * other in a narrow gap have no path, and never both move on the same tick to swap places.
 */
const STUCK_IN_ROOM_OPTS: MoveOpts = {}

type MoveToTarget = _HasRoomPosition | RoomPosition | MoveTarget | RoomPosition[] | MoveTarget[]

function formatTargetForLog(target: MoveToTarget): string {
    if (Array.isArray(target)) {
        return `[${target.map((t) => formatTargetForLog(t)).join(',')}]`
    }
    if (typeof (target as RoomPosition).roomName === 'string') {
        const p = target as RoomPosition
        return `${p.roomName}:(${p.x},${p.y})`
    }
    if (typeof (target as _HasRoomPosition).pos !== 'undefined') {
        const t = target as _HasRoomPosition
        const range = (target as { range?: number }).range
        if (range !== undefined) {
            return `{pos:${formatTargetForLog(t.pos)},range:${range}}`
        }
        return `{pos:${formatTargetForLog(t.pos)}}`
    }
    const m = target as MoveTarget
    return JSON.stringify({ pos: m.pos, range: (m as { range?: number }).range })
}

export const moveToCartographer = wrap(
    (
        creep: Creep,
        target: MoveToTarget,
        opts: MoveOpts = {},
        stuckOpts?: MoveOpts,
    ): ReturnType<typeof moveToCartographerUnwrapped> => {
        if (Memory.cartographerDebugEnabled) {
            const start = Game.cpu.getUsed()
            const result = moveToCartographerUnwrapped(creep, target, opts, stuckOpts)
            const cpu = Game.cpu.getUsed() - start
            if (cpu > 2) {
                const pos = creep.pos
                console.log(
                    '[cartographer]',
                    'creep:',
                    creep.name,
                    'pos:',
                    `${pos.roomName}:(${pos.x},${pos.y})`,
                    'target:',
                    formatTargetForLog(target),
                    'opts:',
                    JSON.stringify(opts),
                    'err:',
                    result,
                    'cpu:',
                    cpu.toFixed(2),
                )
            }
            return result
        }
        return moveToCartographerUnwrapped(creep, target, opts, stuckOpts)
    },
    'travel:moveToCartographer',
)

function hasRoomPosition(target: MoveToTarget): target is _HasRoomPosition {
    return (target as _HasRoomPosition).pos !== undefined
}

export { KEEPER_AVOID_RANGE, avoidKeeperAreas }

function roomCallback(roomName: string, forceSafe?: true): CostMatrix | boolean {
    if (!forceSafe && !safeRoomCallback(roomName)) {
        return false
    }
    if (!Memory.rooms[roomName]) {
        return true
    }
    const matrix = MatrixCacheManager.getTravelMatrix(roomName)
    if (getRoomType(roomName) === RoomType.SOURCE_KEEPER) {
        // The cached matrix is shared, so mark a copy
        return avoidKeeperAreas(roomName, matrix.clone())
    }
    return matrix
}

/**
 * Route cost of a room: unsafe rooms are left out. Source keeper rooms are allowed, since the
 * travel matrix keeps creeps away from their keepers, and the direct way is usually shorter, but
 * not through an exit side the keeper areas cut off: no path keeping away from the keepers
 * crosses there.
 */
function routeCallback(fromRoom: string, toRoom: string): number | undefined {
    if (!safeRoomCallback(toRoom) || crossesCutKeeperSide(fromRoom, toRoom)) {
        return Infinity
    }
    return undefined
}

/**
 * Route cost when travelling to a room: the destination and the creep's own room may always be
 * entered, whatever their owner. Every other room entered follows the room rules, the creep's
 * neighbors too: the search may not enter an unsafe room, so a route through one fails.
 */
const moveToRoomRouteCallback =
    (room: string, currentRoom: string) =>
    (fromRoom: string, toRoom: string): number | undefined => {
        if (toRoom === room || toRoom === currentRoom) {
            return undefined
        }
        return routeCallback(fromRoom, toRoom)
    }

const moveToRoomRoomCallback =
    (room: string, currentRoom: string) =>
    (roomName: string): CostMatrix | boolean => {
        if (roomName === room || roomName === currentRoom) {
            return roomCallback(roomName, true)
        }
        return roomCallback(roomName)
    }

/**
 * Returns a minePath spanning currentRoom and targetRoom, or null if none exists.
 * Stored paths go base→mine; reverses the path when travelling mine→base.
 */
function findMinePathForRooms(currentRoom: string, targetRoom: string): MinePathEntry[] | null {
    const currentFeatures = getConstructionFeaturesV3(currentRoom)
    const targetFeatures = getConstructionFeaturesV3(targetRoom)
    const mineRoom =
        targetFeatures?.type === 'mine'
            ? targetRoom
            : currentFeatures?.type === 'mine'
            ? currentRoom
            : null
    if (!mineRoom) return null

    const minePaths = getMinePaths(mineRoom)
    if (!minePaths) return null

    for (const rawPath of Object.values(minePaths)) {
        if (
            rawPath.some((e) => e.roomName === currentRoom) &&
            rawPath.some((e) => e.roomName === targetRoom)
        ) {
            return mineRoom === targetRoom ? rawPath : reverseMinePath(rawPath)
        }
    }
    return null
}

declare global {
    interface Memory {
        /** Last tick a failed search between two rooms was emailed, by "from>to" */
        pathAlerts?: Record<string, number>
    }
}

/** Ticks between emails about the same pair of rooms: about a day */
export const PATH_ALERT_INTERVAL = 20000

type RoomCost = (fromRoom: string, toRoom: string) => number | undefined

/** The rooms of a room route under the given room rules, start included, or null if none */
function findRoomRoute(fromRoom: string, toRoom: string, roomCost: RoomCost): string[] | null {
    const route = Game.map.findRoute(fromRoom, toRoom, {
        // findRoute passes the room entered first; the bot's callbacks take the room left first
        routeCallback: (enteredRoom, leftRoom) => roomCost(leftRoom, enteredRoom) ?? 1,
    })
    if (route === ERR_NO_PATH) {
        return null
    }
    return [fromRoom, ...route.map((step) => step.room)]
}

/**
 * Keeps a search to the rooms of one room route. Otherwise Cartographer pads its route with
 * neighboring rooms, up to 64: the search then spends its whole limit in rooms off the route, and
 * a lower limit leaves PathFinder too few rooms for a long route. The route is only found when
 * Cartographer plans a path, so a creep following a stored path pays nothing for it.
 */
function searchAlongRoute(
    fromRoom: string,
    toRoom: string,
    roomCost: RoomCost,
): { routeCallback: RoomCost; route: () => string[] | null } {
    let rooms: Set<string> | null | undefined
    const route = (): string[] | null => {
        if (rooms === undefined) {
            const found = findRoomRoute(fromRoom, toRoom, roomCost)
            rooms = found && new Set(found)
        }
        return rooms && [...rooms]
    }
    const onRoute = (first: string, second: string): number | undefined => {
        route()
        if (!rooms || !rooms.has(first) || !rooms.has(second)) {
            return Infinity
        }
        return roomCost(first, second)
    }
    return { routeCallback: onRoute, route }
}

/**
 * Raises an alarm when a search fails although its room route exists. A failure with no room
 * route is ordinary: the target is walled off or only reachable through unsafe rooms. With a
 * route, the search itself gave up, which is a bug to fix rather than a result to live with.
 */
export function reportFailedSearch(creep: Creep, roomName: string, route: string[]): void {
    const rooms = route.join(' > ')
    Logger.error('travel:search-failed-with-route', creep.name, creep.pos, roomName, rooms)
    const key = `${creep.room.name}>${roomName}`
    const alerts = Memory.pathAlerts ?? {}
    for (const [pair, time] of Object.entries(alerts)) {
        if (Game.time - time >= PATH_ALERT_INTERVAL) {
            delete alerts[pair]
        }
    }
    if (alerts[key] === undefined) {
        Game.notify(
            `Path search failed although a room route exists: ${creep.name} at ${creep.pos} ` +
                `to ${roomName}, route ${rooms}`,
        )
        alerts[key] = Game.time
    }
    Memory.pathAlerts = alerts
}

/** Ticks a creep waits after finding no path to a room before it searches again */
export const NO_PATH_RETRY_TICKS = 20

/** Moves creep to center of a room, avoiding unsafe rooms */
export const moveToRoom = wrap(
    (
        creep: Creep,
        roomName: string,
        opts: MoveOpts & { skipMinePath?: boolean; anyTile?: boolean } = {},
    ): ReturnType<typeof moveToCartographer> => {
        const { skipMinePath, anyTile, ...cartographerOpts } = opts
        const startCPU = Game.cpu.getUsed()
        Logger.info('moveToRoom:starting', creep.name, creep.room.name, roomName, startCPU)
        if (creep.fatigue > 0) {
            return ERR_TIRED
        }

        trackPosition(creep)

        if (!skipMinePath) {
            const minePath = findMinePathForRooms(creep.room.name, roomName)
            if (minePath) {
                // eslint-disable-next-line no-underscore-dangle
                const dlWait = creep.memory._dlWait ?? 0
                // eslint-disable-next-line no-underscore-dangle
                const dlCooldown = creep.memory._dlCooldown ?? 0
                const isDeadlocked = dlWait > 1 || dlCooldown > 0
                if (!isDeadlocked) {
                    const result = followMinePath(creep, minePath, 'moveToRoom')
                    if (result !== ERR_NOT_FOUND) {
                        return result as CreepMoveReturnCode
                    }
                    return moveTowardMinePath(creep, minePath) as CreepMoveReturnCode
                }
                // After too long in avoidance mode, abandon mine path and let cartographer route freely
                if (dlWait > MINE_PATH_ABANDON_THRESHOLD) {
                    // eslint-disable-next-line no-underscore-dangle
                    creep.memory._dlCooldown = 0
                    // fall through to cartographer below
                } else {
                    // Refresh cooldown when newly stuck; decrement when coasting on prior deadlock
                    if (dlWait > 1) {
                        // eslint-disable-next-line no-underscore-dangle
                        creep.memory._dlCooldown = 5
                    } else {
                        // eslint-disable-next-line no-underscore-dangle
                        creep.memory._dlCooldown = dlCooldown - 1
                    }
                    return moveTowardMinePathAvoidingStuck(creep, minePath) as CreepMoveReturnCode
                }
            }
        }

        // A search that finds no path is expensive, and the next tick's would fail the same way
        // eslint-disable-next-line no-underscore-dangle
        const noPath = creep.memory._noPath
        if (noPath && noPath.room === roomName && Game.time < noPath.until) {
            return ERR_NO_PATH
        }

        const moveToCartographerStartCPU = Game.cpu.getUsed()
        const target = {
            pos: new RoomPosition(25, 25, roomName),
            range: anyTile ? ANY_TILE_RANGE : MAX_ROOM_RANGE,
        }
        const search = searchAlongRoute(
            creep.room.name,
            roomName,
            cartographerOpts.routeCallback ?? moveToRoomRouteCallback(roomName, creep.room.name),
        )
        const err = moveToCartographer(creep, target, {
            roomCallback: moveToRoomRoomCallback(roomName, creep.room.name),
            ...cartographerOpts,
            routeCallback: search.routeCallback,
        })
        const route = err === ERR_NO_PATH ? search.route() : null
        if (route) {
            reportFailedSearch(creep, roomName, route)
        }
        if (err === ERR_NO_PATH) {
            Logger.error('moveToCartographer:no-path', creep.name, creep.room.name, roomName)
            // eslint-disable-next-line no-underscore-dangle
            creep.memory._noPath = { room: roomName, until: Game.time + NO_PATH_RETRY_TICKS }
        } else if (noPath) {
            // eslint-disable-next-line no-underscore-dangle
            delete creep.memory._noPath
        }
        const moveToCartographerEndCPU = Game.cpu.getUsed()
        Logger.info(
            `moveToCartographer: ${moveToCartographerEndCPU - moveToCartographerStartCPU}`,
            creep.name,
            creep.room.name,
            roomName,
            err,
        )

        Logger.info(
            `moveToRoom: ${Game.cpu.getUsed() - startCPU}`,
            creep.name,
            creep.room.name,
            roomName,
            err,
        )
        return err
    },
    'travel:moveToRoom',
)

/**
 * The base and mine when currentRoom and targetRoom are a base and one of its mines, with the
 * base's exit and the mine's entrance planned, so creeps can follow the planned mine paths
 * between them, whether or not the roads are built yet. Otherwise null.
 */
export function getMinePair(
    currentRoom: string,
    targetRoom: string,
): { baseRoom: string; mineRoom: string; via?: string } | null {
    const currentFeatures = getConstructionFeaturesV3(currentRoom)
    const targetFeatures = getConstructionFeaturesV3(targetRoom)

    if (!currentFeatures || !targetFeatures) {
        return null
    }

    let baseRoom: string
    let mineRoom: string

    if (currentFeatures.type === 'base' && targetFeatures.type === 'mine') {
        baseRoom = currentRoom
        mineRoom = targetRoom
    } else if (currentFeatures.type === 'mine' && targetFeatures.type === 'base') {
        baseRoom = targetRoom
        mineRoom = currentRoom
    } else {
        return null
    }

    const baseFeatures = getConstructionFeaturesV3(baseRoom)
    const mineFeatures = getConstructionFeaturesV3(mineRoom)

    if (
        !baseFeatures ||
        baseFeatures.type !== 'base' ||
        !mineFeatures ||
        mineFeatures.type !== 'mine'
    ) {
        return null
    }

    if (!baseFeatures.miner[mineRoom]?.exitPosition) {
        return null
    }

    if (
        !mineFeatures.minee ||
        mineFeatures.minee.miner !== baseRoom ||
        !mineFeatures.minee.entrancePosition
    ) {
        return null
    }

    const via = Memory.rooms[baseRoom]?.mines?.find(({ name }) => name === mineRoom)?.via
    return { baseRoom, mineRoom, via }
}

/** Whether currentRoom and targetRoom are a base and one of its mines: see getMinePair */
export function isMinePair(currentRoom: string, targetRoom: string): boolean {
    return getMinePair(currentRoom, targetRoom) !== null
}

/**
 * Returns true when currentRoom and targetRoom are a base/mine pair with matching
 * entrance/exit positions and all roads built in both rooms, so the road-only mine travel
 * matrix can be used. It cannot for a mine two rooms away: the matrix of the room in between has
 * no exit to it.
 */
export function isMineTravel(currentRoom: string, targetRoom: string): boolean {
    const pair = getMinePair(currentRoom, targetRoom)
    if (!pair || pair.via) {
        return false
    }

    const baseRoomObj = Game.rooms[pair.baseRoom]
    const mineRoomObj = Game.rooms[pair.mineRoom]

    if (!baseRoomObj || !mineRoomObj) {
        return false
    }

    return BuildManager.allRoadsBuilt(baseRoomObj) && BuildManager.allRoadsBuilt(mineRoomObj)
}

/** roomCallback for mine travel: uses getMineTravelMatrix for both rooms, blocks all others. */
const mineTravelRoomCallback =
    (room: string, currentRoom: string) =>
    (roomName: string): CostMatrix | boolean => {
        if (roomName === room || roomName === currentRoom) {
            return MatrixCacheManager.getMineTravelMatrix(roomName)
        }
        return false
    }

/** Moves a creep toward a room, using road-only matrices when traveling between a base and its mine. */
export const moveToRoomForMineTravel = wrap(
    (
        creep: Creep,
        roomName: string,
        opts: MoveOpts = {},
    ): ReturnType<typeof moveToCartographer> => {
        if (!isMineTravel(creep.room.name, roomName)) {
            // Mine travel not available — use terrain-only pathfinding (no roomCallback) so that
            // creep congestion near room exits doesn't produce an impassable obstacle matrix and
            // an expensive 4000-op ERR_NO_PATH search.
            if (creep.fatigue > 0) {
                return ERR_TIRED
            }
            trackPosition(creep)
            const homeRoom = creep.room.name
            const rooms = [homeRoom, roomName, getMinePair(homeRoom, roomName)?.via]
            return moveToCartographer(
                creep,
                { pos: new RoomPosition(25, 25, roomName), range: MAX_ROOM_RANGE },
                {
                    swampCost: 5,
                    plainCost: 2,
                    roomCallback: (room: string) => rooms.includes(room),
                    routeCallback: moveToRoomRouteCallback(roomName, homeRoom),
                    ...opts,
                },
            )
        }

        if (creep.fatigue > 0) {
            return ERR_TIRED
        }

        trackPosition(creep)

        const target = { pos: new RoomPosition(25, 25, roomName), range: MAX_ROOM_RANGE }

        let err = moveToCartographer(creep, target, {
            roomCallback: mineTravelRoomCallback(roomName, creep.room.name),
            routeCallback: moveToRoomRouteCallback(roomName, creep.room.name),
            ...opts,
        })

        if (err === ERR_NO_PATH) {
            // Creep is off the mine-road network (e.g. near spawn after drop-off).
            // Use terrain-only pathfinding restricted to just the two rooms so cartographer
            // doesn't floodfill up to 64 rooms and blow the CPU budget.
            const homeRoom = creep.room.name
            err = moveToCartographer(creep, target, {
                swampCost: 5,
                plainCost: 2,
                roomCallback: (room: string) =>
                    room === homeRoom || room === roomName ? true : false,
                routeCallback: moveToRoomRouteCallback(roomName, homeRoom),
                ...opts,
            })
        }

        return err
    },
    'travel:moveToRoomForMineTravel',
)

export function generatePathToRoom(
    from: RoomPosition,
    roomName: string,
    opts: MoveOpts = {},
): ReturnType<typeof generatePathCartographer> {
    return generatePathCartographer(
        from,
        [{ pos: new RoomPosition(25, 25, roomName), range: MAX_ROOM_RANGE }],
        {
            roomCallback,
            routeCallback,
            ...opts,
        },
    )
}

export const moveTo = (
    creep: Creep,
    target: MoveToTarget,
    opts: MoveOpts = {},
    stuckOpts?: MoveOpts,
): ReturnType<typeof moveToCartographer> => {
    // const startCPU = Game.cpu.getUsed()
    if (creep.fatigue > 0) {
        return ERR_TIRED
    }

    let err = moveToCartographer(creep, target, { roomCallback, routeCallback, ...opts }, stuckOpts)
    if (err === ERR_NO_PATH) {
        if (Array.isArray(target)) {
            target = target[0]
        }
        const pos = hasRoomPosition(target) ? target.pos : target
        if (creep.room.name === pos.roomName) {
            // Terrain-only retry scoped to the current room.
            // Calling moveToRoom here would re-enter mine-path logic and cause infinite recursion.
            return moveToCartographer(creep, target, {
                swampCost: 5,
                plainCost: 2,
                roomCallback: (r) => (r === creep.room.name ? true : false),
                routeCallback: (_from, toRoom) =>
                    toRoom === creep.room.name ? undefined : Infinity,
            })
        } else {
            err = moveToCartographer(creep, target, {
                swampCost: 5,
                maxOps: 2000,
                roomCallback,
                routeCallback,
                ...opts,
            })
            // Logger.error(`moveTo: ${Game.cpu.getUsed() - startCPU}`, creep.name, target, err)
        }
    }

    return err
}

function moveAlongRoadPath(
    creep: Creep,
    path: string[],
    graph: RoadGraph,
    roomName: string,
): MoveToReturnCode {
    const firstNode = graph.nodes[path[0]]
    const atFirst = creep.pos.x === firstNode.x && creep.pos.y === firstNode.y
    if (atFirst && path.length === 1) return OK
    const nextKey = atFirst ? path[1] : path[0]
    const next = graph.nodes[nextKey]
    const dir = creep.pos.getDirectionTo(new RoomPosition(next.x, next.y, roomName))
    return creep.move(dir)
}

/**
 * Moves a creep toward the nearest step of a mine path in its current room.
 * Uses the road graph A* when the creep is already on a road node; otherwise
 * falls back to cartographer via moveWithinRoom.
 */
export function moveTowardMinePath(creep: Creep, path: MinePathEntry[]): MoveToReturnCode {
    const roomName = creep.room.name
    const stepsInRoom = path.filter((e) => e.roomName === roomName)
    if (stepsInRoom.length === 0) return ERR_NOT_FOUND

    const graph = getRoadGraph(roomName)
    const startKey = `${creep.pos.x},${creep.pos.y}`

    if (
        graph &&
        Game.rooms[roomName] &&
        BuildManager.allRoadsBuilt(Game.rooms[roomName]) &&
        graph.nodes[startKey]
    ) {
        const targetKeys = new Set(
            stepsInRoom.filter((e) => graph.nodes[`${e.x},${e.y}`]).map((e) => `${e.x},${e.y}`),
        )
        if (targetKeys.size > 0) {
            const astarPath = astarProfiled(graph, startKey, targetKeys)
            if (astarPath) {
                return moveAlongRoadPath(creep, astarPath, graph, roomName)
            }
        }
    }

    // Not on road graph or no A* path — use cartographer
    return moveOntoMinePath(creep, stepsInRoom)
}

/**
 * Walks a creep that is off the road graph to the nearest free step of a mine path.
 * Creeps are obstacles in the room matrix, so aiming for one fixed step fails with
 * ERR_NO_PATH whenever another creep stands on it (such as a worker next to storage).
 */
function moveOntoMinePath(creep: Creep, stepsInRoom: MinePathEntry[]): MoveToReturnCode {
    return moveWithinRoomToNearest(
        creep,
        stepsInRoom.map((step) => ({
            pos: new RoomPosition(step.x, step.y, step.roomName),
            range: 0,
        })),
    )
}

/**
 * Like moveTowardMinePath, but treats any creep with _dlWait > 1 (other than self) as a
 * blocked road node so the A* routes around them. A creep already on the path aims for the steps
 * ahead of it that no stuck creep stands on: aiming for any step would end the search where it
 * stands, and it would not move until it gave up on the mine path.
 */
export function moveTowardMinePathAvoidingStuck(
    creep: Creep,
    path: MinePathEntry[],
): MoveToReturnCode {
    const roomName = creep.room.name
    const stepsInRoom = path.filter((e) => e.roomName === roomName)
    if (stepsInRoom.length === 0) return ERR_NOT_FOUND
    const here = stepsInRoom.findIndex((e) => e.x === creep.pos.x && e.y === creep.pos.y)
    const stepsAhead =
        here === -1 || here === stepsInRoom.length - 1 ? stepsInRoom : stepsInRoom.slice(here + 1)

    const graph = getRoadGraph(roomName)
    const startKey = `${creep.pos.x},${creep.pos.y}`

    if (
        graph &&
        Game.rooms[roomName] &&
        BuildManager.allRoadsBuilt(Game.rooms[roomName]) &&
        graph.nodes[startKey]
    ) {
        const blockedNodes = new Set<string>()
        for (const c of Object.values(Game.creeps)) {
            // eslint-disable-next-line no-underscore-dangle
            if (c.name !== creep.name && (c.memory._dlWait ?? 0) > 1 && c.room.name === roomName) {
                const key = `${c.pos.x},${c.pos.y}`
                if (graph.nodes[key]) {
                    blockedNodes.add(key)
                }
            }
        }
        const onGraph = stepsAhead.map((e) => `${e.x},${e.y}`).filter((key) => graph.nodes[key])
        const free = onGraph.filter((key) => !blockedNodes.has(key))
        const targetKeys = new Set(free.length > 0 ? free : onGraph)
        if (targetKeys.size > 0) {
            const astarPath = astarProfiled(graph, startKey, targetKeys, blockedNodes)
            if (astarPath) {
                return moveAlongRoadPath(creep, astarPath, graph, roomName)
            }
        }
    }

    // Not on road graph or no A* path — use cartographer. It keeps a path for as long as the
    // targets are among those it was made for, so the one that led to this step has to go: at its
    // end the creep would stand still until it counts as stuck, and that after every step.
    if (here !== -1) {
        clearCachedPath(creep)
    }
    return moveOntoMinePath(creep, stepsAhead)
}

/**
 * Moves a creep along a fixed path in its room to a target next to the path's end. A creep that is
 * not on the path joins it at the closest step, or further on if a creep stands there: going back
 * would lead it to the creep it just went around. Only a creep that is held up leaves the path.
 */
export function moveAlongFixedPath(
    creep: Creep,
    path: Position[],
    target: MoveTarget,
): MoveToReturnCode {
    const here = path.findIndex(({ x, y }) => x === creep.pos.x && y === creep.pos.y)
    if (here === path.length - 1 || isHeldUp(creep, ROAD_STUCK_THRESHOLD)) {
        return moveWithinRoom(creep, target)
    }
    if (creep.fatigue > 0) {
        return ERR_TIRED
    }
    const stepTo = ({ x, y }: Position): CreepMoveReturnCode => {
        trackPosition(creep)
        return creep.move(creep.pos.getDirectionTo(x, y))
    }
    if (here !== -1) {
        return stepTo(path[here + 1])
    }
    const ranges = path.map(({ x, y }) => creep.pos.getRangeTo(x, y))
    const steps = path
        .slice(ranges.lastIndexOf(Math.min(...ranges)))
        .map(({ x, y }) => new RoomPosition(x, y, creep.room.name))
        .filter((pos) => pos.lookFor(LOOK_CREEPS).length === 0)
    if (steps.length === 0) {
        return moveWithinRoom(creep, target)
    }
    if (creep.pos.getRangeTo(steps[0]) === 1) {
        return stepTo(steps[0])
    }
    return moveWithinRoomToNearest(
        creep,
        steps.map((pos) => ({ pos, range: 0 })),
    )
}

/** Moves within current room to the nearest of multiple targets, using per-room cost matrix */
export const moveWithinRoomToNearest = wrap(
    (creep: Creep, targets: MoveTarget[], opts: MoveOpts = {}): MoveToReturnCode => {
        trackPosition(creep)

        const roomName = creep.room.name
        const graph = getRoadGraph(roomName)
        if (graph && BuildManager.allRoadsBuilt(creep.room)) {
            const startKey = `${creep.pos.x},${creep.pos.y}`
            if (graph.nodes[startKey]) {
                let bestPath: string[] | null = null
                const astarStart = Memory.astarDebugEnabled ? Game.cpu.getUsed() : 0
                for (const t of targets) {
                    const tRange = (t as { range?: number }).range ?? 1
                    if (tRange !== 1) continue
                    const obstacleKey = `${t.pos.x},${t.pos.y}`
                    if (!graph.obstacles[obstacleKey]) continue
                    const path = findRoadPathTo(graph, startKey, obstacleKey)
                    if (path && (!bestPath || path.length < bestPath.length)) {
                        bestPath = path
                    }
                }
                if (Memory.astarDebugEnabled) {
                    const astarCpu = Game.cpu.getUsed() - astarStart
                    if (astarCpu > ASTAR_DEBUG_CPU_THRESHOLD) {
                        console.log(
                            '[astar:moveWithinRoomToNearest]',
                            'creep:',
                            creep.name,
                            'pos:',
                            `${roomName}:(${creep.pos.x},${creep.pos.y})`,
                            'targets:',
                            targets.length,
                            'bestPathLen:',
                            bestPath ? bestPath.length : 'null',
                            'cpu:',
                            astarCpu.toFixed(4),
                        )
                    }
                }
                if (bestPath) {
                    return moveAlongRoadPath(creep, bestPath, graph, roomName)
                }
            }
        }

        const moveCount = creep.getActiveBodyparts(MOVE)
        const totalCount = creep.body.length
        const roadPreferred = moveCount / totalCount < 0.5
        // Made only when a path is searched for: a creep with a path does not need it
        const nRoomCallback = (rn: string): CostMatrix | boolean =>
            rn === roomName ? MatrixCacheManager.getRoomMatrix(roomName, roadPreferred) : false
        const nRouteCallback = (_from: string, toRoom: string): number | undefined =>
            toRoom === roomName ? undefined : Infinity
        return moveTo(
            creep,
            targets,
            { roomCallback: nRoomCallback, routeCallback: nRouteCallback, ...opts },
            STUCK_IN_ROOM_OPTS,
        )
    },
    'creep:moveWithinRoomToNearest',
)

/** Moves within current room using per-room cost matrix (respects roads based on MOVE ratio) */
export const moveWithinRoom = wrap(
    (creep: Creep, target: MoveTarget, opts: MoveOpts = {}): MoveToReturnCode => {
        // const startCPU = Game.cpu.getUsed()

        trackPosition(creep)

        const range = target.range ?? 1
        if (range === 1) {
            const roomName = creep.room.name
            const graph = getRoadGraph(roomName)
            if (graph && Game.rooms[roomName] && BuildManager.allRoadsBuilt(Game.rooms[roomName])) {
                const startKey = `${creep.pos.x},${creep.pos.y}`
                if (graph.nodes[startKey]) {
                    const obstacleKey = `${target.pos.x},${target.pos.y}`
                    if (graph.obstacles[obstacleKey]) {
                        const astarStart = Memory.astarDebugEnabled ? Game.cpu.getUsed() : 0
                        const path = findRoadPathTo(graph, startKey, obstacleKey)
                        if (Memory.astarDebugEnabled) {
                            const astarCpu = Game.cpu.getUsed() - astarStart
                            if (astarCpu > ASTAR_DEBUG_CPU_THRESHOLD) {
                                console.log(
                                    '[astar:moveWithinRoom]',
                                    'creep:',
                                    creep.name,
                                    'pos:',
                                    `${roomName}:(${creep.pos.x},${creep.pos.y})`,
                                    'target:',
                                    `${roomName}:(${target.pos.x},${target.pos.y})`,
                                    'pathLen:',
                                    path ? path.length : 'null',
                                    'cpu:',
                                    astarCpu.toFixed(4),
                                )
                            }
                        }
                        if (path) {
                            // eslint-disable-next-line no-underscore-dangle
                            if ((creep.memory._dlWait ?? 0) >= ROAD_STUCK_THRESHOLD) {
                                // Stuck on road graph — route directly to target via cartographer,
                                // but keep the room constraint so the pathfinder cannot escape
                                // through a room exit into an adjacent room.
                                const stuckMatrix = MatrixCacheManager.getRoomMatrix(
                                    roomName,
                                    creep.getActiveBodyparts(MOVE) / creep.body.length < 0.5,
                                )
                                return moveToCartographer(
                                    creep,
                                    target,
                                    {
                                        roomCallback: (rn: string) =>
                                            rn === roomName ? stuckMatrix : false,
                                        routeCallback: (_from: string, toRoom: string) =>
                                            toRoom === roomName ? undefined : Infinity,
                                    },
                                    STUCK_IN_ROOM_OPTS,
                                )
                                // // Stuck on road graph — pass up to 5 lookahead waypoints to
                                // // cartographer so it can route around whatever is blocking
                                // const lookahead = path.slice(1, 6)
                                // if (lookahead.length === 0) {
                                //     return moveAlongRoadPath(creep, path, graph, roomName)
                                // }
                                // const waypoints: MoveTarget[] = lookahead.map((key) => ({
                                //     pos: new RoomPosition(
                                //         graph.nodes[key].x,
                                //         graph.nodes[key].y,
                                //         roomName,
                                //     ),
                                //     range: 0,
                                // }))
                                // return moveToCartographer(creep, waypoints)
                            }
                            return moveAlongRoadPath(creep, path, graph, roomName)
                        }
                    }
                }
            }
        }

        const moveCount = creep.getActiveBodyparts(MOVE)
        const totalCount = creep.body.length
        const roadPreferred = moveCount / totalCount < 0.5
        const currentRoom = creep.room.name
        // Made only when a path is searched for: a creep with a path does not need it
        const nRoomCallback = (roomName: string): CostMatrix | boolean => {
            if (roomName === target.pos.roomName) {
                return MatrixCacheManager.getRoomMatrix(currentRoom, roadPreferred)
            }
            return false
        }
        const nRouteCallback = (fromRoom: string, toRoom: string): number | undefined => {
            if (toRoom === target.pos.roomName) {
                return undefined
            }
            return Infinity
        }
        // When stuck, force a fresh path calculation to route around blockers
        // eslint-disable-next-line no-underscore-dangle
        const reusePath = (creep.memory._dlWait ?? 0) >= ROAD_STUCK_THRESHOLD ? 0 : 10
        // Call moveToCartographer directly instead of moveTo to avoid re-entering mine-path
        // logic (moveTo's same-room ERR_NO_PATH branch can recurse back through moveToRoom).
        return moveToCartographer(
            creep,
            target,
            {
                reusePath,
                roomCallback: nRoomCallback,
                routeCallback: nRouteCallback,
                ...opts,
            },
            STUCK_IN_ROOM_OPTS,
        )
        // Logger.error(`moveWithinRoom: ${Game.cpu.getUsed() - startCPU}`, creep.name, target, err)
    },
    'creep:moveWithinRoom',
)

/**
 * Moves a creep to a parking spot near the target, preferring non-road tiles.
 * Clones the room matrix and makes roads within target.range a last resort, so the pathfinder
 * steers the creep onto plain/swamp tiles instead of blocking traffic, but still goes over a road
 * that is the only way in.
 */
export const moveToParkingSpot = wrap(
    (creep: Creep, target: MoveTarget, opts: MoveOpts = {}): MoveToReturnCode => {
        if (creep.fatigue > 0) return ERR_TIRED
        trackPosition(creep)

        const roomName = creep.room.name
        const range = target.range ?? 1
        const roadPreferred = creep.getActiveBodyparts(MOVE) / creep.body.length < 0.5

        // Called only when a path is searched for: a creep with a path does not need the matrix
        const makeMatrix = (): CostMatrix => {
            const matrix = MatrixCacheManager.getRoomMatrix(roomName, roadPreferred).clone()
            const roads = target.pos.findInRange(FIND_STRUCTURES, range, {
                filter: (s: Structure) => s.structureType === STRUCTURE_ROAD,
            })
            for (const { pos } of roads) {
                if (matrix.get(pos.x, pos.y) < SOFT_BLOCK_COST) {
                    matrix.set(pos.x, pos.y, SOFT_BLOCK_COST)
                }
            }
            return matrix
        }

        const nRoomCallback = (rn: string): CostMatrix | boolean =>
            rn === roomName ? makeMatrix() : false
        const nRouteCallback = (_from: string, toRoom: string): number | undefined =>
            toRoom === roomName ? undefined : Infinity

        return moveTo(
            creep,
            target,
            { roomCallback: nRoomCallback, routeCallback: nRouteCallback, ...opts },
            STUCK_IN_ROOM_OPTS,
        )
    },
    'travel:moveToParkingSpot',
)

/** Follows another creep, staying adjacent and moving in sync */
export const followCreep = wrap((creep: Creep, target: Creep): MoveToReturnCode => {
    // const startCPU = Game.cpu.getUsed()
    if (creep.fatigue > 0) {
        return ERR_TIRED
    }
    let err
    if (!creep.pos.isNearTo(target)) {
        if (creep.room.name !== target.room.name) {
            err = moveToRoom(creep, target.room.name)
            // Logger.error(`followCreep:moveToRoom: ${Game.cpu.getUsed() - startCPU}`, creep.name, target, err)
            return err
        } else {
            err = moveWithinRoom(creep, { pos: target.pos, range: 1 })
            // Logger.error(`followCreep:moveWithinRoom: ${Game.cpu.getUsed() - startCPU}`, creep.name, target, err)
            return err
        }
    }
    const diffX = target.pos.x - creep.pos.x
    const diffY = target.pos.y - creep.pos.y
    if (diffX === -1 && diffY === -1) {
        return creep.move(TOP_LEFT)
    } else if (diffX === 0 && diffY === -1) {
        return creep.move(TOP)
    } else if (diffX === 1 && diffY === -1) {
        return creep.move(TOP_RIGHT)
    } else if (diffX === -1 && diffY === 0) {
        return creep.move(LEFT)
    } else if (diffX === 1 && diffY === 0) {
        return creep.move(RIGHT)
    } else if (diffX === -1 && diffY === 1) {
        return creep.move(BOTTOM_LEFT)
    } else if (diffX === 0 && diffY === 1) {
        return creep.move(BOTTOM)
    }
    return creep.move(BOTTOM_RIGHT)
}, 'travel:followCreep')
