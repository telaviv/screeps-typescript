import mapValues from 'lodash/mapValues'
import sortBy from 'lodash/sortBy'

import {
    CostCallback,
    MultiRoomCostCallback,
    createMultiRoomTerrainCost,
    createTerrainCostCallback,
    findMultiRoomPath,
    findPath,
    withMultiRoomObstacles,
    withMultiRoomPreferredPaths,
    withObstacles,
    withPreferred,
} from '../libs/pathfinding'
import { FlatRoomPosition, Position } from '../types'
import { Mine } from '../managers/mine-manager'
import * as Logger from '../utils/logger'
import { getBigWallKeys } from '../utils/big-walls'

/**
 * Result of calculating roads from base to a remote mine
 */
export interface MineRoadResult {
    name: string
    /** The mine that the road goes through, for one two rooms from the base */
    via?: string
    /** Roads in that mine */
    viaRoads: Position[]
    exitPosition: FlatRoomPosition
    entrancePosition: FlatRoomPosition
    minerRoads: Position[] // Roads in base room. None if the road follows another mine's there
    /** Per-source full multi-room paths: sourceId → path from base storageLink to source container */
    sourcePaths: Record<string, FlatRoomPosition[]>
    /** Path between source containers within mine room (null if fewer than 2 sources) */
    sourceToSourcePath: FlatRoomPosition[] | null
}

/** Extra cost of a tile on a room's edge */
const EDGE_COST = 50

/**
 * Keeps routes off the edges of rooms, but for the one tile where they cross. A creep that steps
 * on an exit is in the next room a tick later, so a route along the edge sends it back and forth.
 */
function addEdgeCost(cost: number, x: number, y: number): number {
    const onEdge = x === 0 || x === 49 || y === 0 || y === 49
    return onEdge && cost < 255 ? cost + EDGE_COST : cost
}

/** Costs inside a mine: its terrain, with the edges avoided */
function createMineTerrainCost(mineName: string): CostCallback {
    const getCost = createTerrainCostCallback(Game.map.getRoomTerrain(mineName))
    return (x, y) => addEdgeCost(getCost(x, y), x, y)
}

interface SourcePathsResult {
    sourcePaths: Record<string, FlatRoomPosition[]>
    exitPosition: FlatRoomPosition
    entrancePosition: FlatRoomPosition
    /** Roads in the room the paths start in */
    startRoads: Position[]
}

const toKey = ({ roomName, x, y }: FlatRoomPosition): string => `${roomName}:${x},${y}`

/**
 * Identifies which source ID was reached by finding the source adjacent to the container.
 * Falls back to the closest source by Chebyshev distance.
 */
function findNearestSourceId(
    sourceEntries: [string, Position][],
    container: FlatRoomPosition,
): string {
    for (const [sourceId, sourcePos] of sourceEntries) {
        if (
            Math.max(Math.abs(sourcePos.x - container.x), Math.abs(sourcePos.y - container.y)) <= 1
        ) {
            return sourceId
        }
    }
    let bestId = sourceEntries[0][0]
    let minDist = Infinity
    for (const [sourceId, sourcePos] of sourceEntries) {
        const dist = Math.max(
            Math.abs(sourcePos.x - container.x),
            Math.abs(sourcePos.y - container.y),
        )
        if (dist < minDist) {
            minDist = dist
            bestId = sourceId
        }
    }
    return bestId
}

/**
 * Builds the multi-room cost callback for pathfinding from base to mine.
 * Prefers bunker road tiles, blocks all other bunker structures, the base's stationary points
 * (where harvesters and link haulers stand all their lives), source tiles, and the mine's big
 * walls (too slow to dismantle). Walls in the base are not avoided: a base can destroy them.
 */
function buildMineRoadCostCallback(
    baseRoomName: string,
    storage: Position,
    baseBunkerBuildings: Map<string, Position[]>,
    mineName: string,
    sourcePositions: Position[],
    baseStationaryPoints: Position[],
): MultiRoomCostCallback {
    const obstacles = new Set<string>()
    // A road to a source ends on the harvester's tile, so without this a mine road could follow
    // it and run on through the harvester, which never moves out of the way
    for (const pos of baseStationaryPoints) {
        obstacles.add(`${baseRoomName}:${pos.x},${pos.y}`)
    }
    const roadPositions = new Set<string>()

    for (const pos of baseBunkerBuildings.get('road') ?? []) {
        roadPositions.add(`${baseRoomName}:${pos.x},${pos.y}`)
    }

    for (const [structType, positions] of baseBunkerBuildings.entries()) {
        if (structType !== 'road' && structType !== 'rampart') {
            for (const pos of positions) {
                obstacles.add(`${baseRoomName}:${pos.x},${pos.y}`)
            }
        }
    }
    // Storage shouldn't block itself
    obstacles.delete(`${baseRoomName}:${storage.x},${storage.y}`)

    return createRoadCost(roadPositions, obstacles, mineName, sourcePositions)
}

/** Costs of a road into a mine: it follows roads there are, and goes around obstacles and sources */
function createRoadCost(
    roadPositions: Set<string>,
    obstacles: Set<string>,
    mineName: string,
    sourcePositions: Position[],
): MultiRoomCostCallback {
    const sourceObstacles = new Set<string>(
        sourcePositions.map((pos) => `${mineName}:${pos.x},${pos.y}`),
    )
    for (const key of getBigWallKeys(mineName)) {
        sourceObstacles.add(`${mineName}:${key}`)
    }

    const getTerrainCost = createMultiRoomTerrainCost()
    let getCost: MultiRoomCostCallback = (roomName, x, y) =>
        addEdgeCost(getTerrainCost(roomName, x, y), x, y)
    getCost = withMultiRoomPreferredPaths(getCost, roadPositions, 1)
    getCost = withMultiRoomObstacles(getCost, obstacles, 255)
    getCost = withMultiRoomObstacles(getCost, sourceObstacles, 255)
    return getCost
}

/**
 * Calculates per-source paths using a single corridor through the room they start in, which is the
 * base, or the mine in between.
 *
 * A multi-goal path finds the nearest source and establishes the exit/entrance
 * border crossing. Remaining sources are reached via single-room pathfinding
 * from the entrance, then prefixed with the shared first segment — so there is
 * always exactly one road corridor between the base and the mine.
 */
function calculateSourcePaths(
    start: FlatRoomPosition,
    mineName: string,
    sourceEntries: [string, Position][],
    getCost: MultiRoomCostCallback,
): SourcePathsResult | null {
    // Multi-goal: find path to nearest source (original road behaviour)
    const allGoals: FlatRoomPosition[] = sourceEntries.map(([, pos]) => ({
        roomName: mineName,
        x: pos.x,
        y: pos.y,
    }))

    const nearestPath = findMultiRoomPath(start, allGoals, getCost, { range: 1 })

    if (!nearestPath || nearestPath.length === 0) {
        Logger.error('calculateSourcePaths:no-path', mineName)
        return null
    }

    const startRoom = start.roomName
    const startSegment = nearestPath.filter((p) => p.roomName === startRoom)
    const nearestMineSegment = nearestPath.filter((p) => p.roomName === mineName)

    if (startSegment.length === 0 || nearestMineSegment.length === 0) {
        Logger.error('calculateSourcePaths:empty-path-segment', mineName)
        return null
    }

    // With the 99-wide combined grid, the room border tile is shared and always decoded as the
    // mine (goal) side. So nearestMineSegment[0] is always the mine edge tile (x=0/49 or y=0/49).
    //
    // The pathfinder may take a diagonal step across the border (e.g. base (22,1) → mine (23,49)).
    // Screeps teleports preserve the coordinate parallel to the border axis, so the mine entrance
    // x (for N/S crossings) or y (for E/W crossings) is authoritative — the base exit must use
    // the same parallel coordinate. Using lastBaseTile's coordinate was wrong when the diagonal
    // went toward the road rather than away from it.
    const rawEntrancePosition = nearestMineSegment[0]
    const entrancePosition: FlatRoomPosition = rawEntrancePosition

    // Derive the base-side exit tile from the corrected mine entrance
    const exitPosition: FlatRoomPosition =
        entrancePosition.x === 0
            ? { roomName: startRoom, x: 49, y: entrancePosition.y }
            : entrancePosition.x === 49
            ? { roomName: startRoom, x: 0, y: entrancePosition.y }
            : entrancePosition.y === 0
            ? { roomName: startRoom, x: entrancePosition.x, y: 49 }
            : { roomName: startRoom, x: entrancePosition.x, y: 0 }

    const nearestContainer = nearestMineSegment[nearestMineSegment.length - 1]
    const nearestSourceId = findNearestSourceId(sourceEntries, nearestContainer)

    const sourcePaths: Record<string, FlatRoomPosition[]> = {}
    sourcePaths[nearestSourceId] = nearestPath

    // Remaining sources: route from entrance within mine room, share the first segment
    if (sourceEntries.length > 1) {
        const mineTerrainCost: CostCallback = withObstacles(
            createMineTerrainCost(mineName),
            getBigWallKeys(mineName),
        )

        // Track stationary (miner) positions computed so far — they must be treated as
        // impassable since a creep will permanently occupy that tile.
        const stationaryObstacles = new Set<string>()
        stationaryObstacles.add(`${nearestContainer.x},${nearestContainer.y}`)

        for (const [sourceId, sourcePos] of sourceEntries) {
            if (sourceId === nearestSourceId) continue

            const mineBaseCost = withObstacles(mineTerrainCost, stationaryObstacles)
            const mineInternalPath = findPath(
                { x: entrancePosition.x, y: entrancePosition.y },
                { x: sourcePos.x, y: sourcePos.y },
                mineBaseCost,
                { range: 1 },
            )

            if (!mineInternalPath || mineInternalPath.length === 0) {
                Logger.error('calculateSourcePaths:no-internal-path', mineName, sourceId)
                continue
            }

            // Full path: shared first segment → entrance → mine-internal path to source
            sourcePaths[sourceId] = [
                ...startSegment,
                { x: entrancePosition.x, y: entrancePosition.y, roomName: mineName },
                ...mineInternalPath.map((p) => ({ x: p.x, y: p.y, roomName: mineName })),
            ]

            // Add this source's container to obstacles for subsequent source paths
            const newContainer = mineInternalPath[mineInternalPath.length - 1]
            stationaryObstacles.add(`${newContainer.x},${newContainer.y}`)
        }
    }

    // With the 99-wide grid the border edge tile is in the mine segment, so there is no
    // un-buildable edge tile to exclude here.
    const startRoads = startSegment.map(({ x, y }) => ({ x, y }))

    return { sourcePaths, exitPosition, entrancePosition, startRoads }
}

/**
 * Calculates a path between the two source containers within the mine room.
 * Uses the mine road tiles from the source paths as preferred (low-cost) tiles.
 * Returns null if there are not exactly 2 sources or no path is found.
 */
function calculateSourceToSourcePath(
    mineName: string,
    sourcePaths: Record<string, FlatRoomPosition[]>,
): FlatRoomPosition[] | null {
    const sortedIds = Object.keys(sourcePaths).sort()
    if (sortedIds.length !== 2) {
        return null
    }

    const mineSegment1 = sourcePaths[sortedIds[0]].filter((p) => p.roomName === mineName)
    const mineSegment2 = sourcePaths[sortedIds[1]].filter((p) => p.roomName === mineName)

    if (mineSegment1.length === 0 || mineSegment2.length === 0) {
        return null
    }

    // pickup1 / pickup2: the hauler's standing tile for each source (one step before the
    // stationary point). All minePaths must start and end at pickup points so that
    // followMinePath's findIndex lookup succeeds at path transitions.
    const pickup1 = mineSegment1[mineSegment1.length - 2] ?? mineSegment1[mineSegment1.length - 1]
    const pickup2 = mineSegment2[mineSegment2.length - 2] ?? mineSegment2[mineSegment2.length - 1]

    const mineRoadPreferred = new Map<string, number>()
    for (const pos of [...mineSegment1, ...mineSegment2]) {
        mineRoadPreferred.set(`${pos.x},${pos.y}`, 1)
    }

    // The harvesters stand on the stationary points, so haulers can't pass through them.
    // Obstacles go on last: the stationary points are on the mine roads, which are preferred.
    const obstacles = getBigWallKeys(mineName)
    for (const segment of [mineSegment1, mineSegment2]) {
        const stationary = segment[segment.length - 1]
        obstacles.add(`${stationary.x},${stationary.y}`)
    }
    const cost: CostCallback = withObstacles(
        withPreferred(createMineTerrainCost(mineName), mineRoadPreferred),
        obstacles,
    )
    // findPath excludes the start node, so start from pickup1 and prepend it manually.
    // This guarantees s2sPath[0] === pickup1 and s2sPath[-1] === pickup2 exactly.
    const s2sRest = findPath({ x: pickup1.x, y: pickup1.y }, { x: pickup2.x, y: pickup2.y }, cost, {
        range: 0,
    })

    if (!s2sRest) {
        Logger.warning('calculateSourceToSourcePath:no-path', mineName)
        return null
    }

    return [pickup1, ...s2sRest].map((p) => ({ x: p.x, y: p.y, roomName: mineName }))
}

/**
 * Orchestrates all path calculations for a single mine. Returns null if no
 * source paths could be found.
 */
function calculateMineRoad(
    baseRoomName: string,
    storage: Position,
    mineName: string,
    baseBunkerBuildings: Map<string, Position[]>,
    sourceEntries: [string, Position][],
    baseStationaryPoints: Position[],
): MineRoadResult | null {
    const getCost = buildMineRoadCostCallback(
        baseRoomName,
        storage,
        baseBunkerBuildings,
        mineName,
        sourceEntries.map(([, pos]) => pos),
        baseStationaryPoints,
    )

    const sourceResult = calculateSourcePaths(
        { roomName: baseRoomName, x: storage.x, y: storage.y },
        mineName,
        sourceEntries,
        getCost,
    )
    if (!sourceResult) {
        Logger.error('calculateMineRoad:no-valid-source-paths', mineName)
        return null
    }

    const { sourcePaths, exitPosition, entrancePosition, startRoads } = sourceResult

    return {
        name: mineName,
        viaRoads: [],
        exitPosition,
        entrancePosition,
        minerRoads: startRoads,
        sourcePaths,
        sourceToSourcePath: calculateSourceToSourcePath(mineName, sourcePaths),
    }
}

/**
 * Plans the road to a mine two rooms from the base. It follows the road to the mine in between up
 * to where that one enters the mine, and goes on from there.
 */
function calculateFarMineRoad(
    via: MineRoadResult,
    mineName: string,
    sourceEntries: [string, Position][],
): MineRoadResult | null {
    const viaPaths = Object.values(via.sourcePaths).map((path) =>
        path.filter((pos) => pos.roomName === via.name),
    )
    const harvesterSpots = viaPaths.map((path) => path[path.length - 1])
    const getCost = createRoadCost(
        new Set([...viaPaths, via.sourceToSourcePath ?? []].flat().map(toKey)),
        new Set([
            ...harvesterSpots.map(toKey),
            ...[...getBigWallKeys(via.name)].map((key) => `${via.name}:${key}`),
        ]),
        mineName,
        sourceEntries.map(([, pos]) => pos),
    )
    const result = calculateSourcePaths(via.entrancePosition, mineName, sourceEntries, getCost)
    if (!result) {
        Logger.error('calculateFarMineRoad:no-valid-source-paths', via.name, mineName)
        return null
    }

    const [viaPath] = Object.values(via.sourcePaths)
    const entrance = viaPath.findIndex((pos) => pos.roomName === via.name)
    const toEntrance = viaPath.slice(0, entrance + 1)
    const sourcePaths = mapValues(result.sourcePaths, (path) => [...toEntrance, ...path])
    return {
        name: mineName,
        via: via.name,
        viaRoads: result.startRoads.filter(({ x, y }) => x > 0 && x < 49 && y > 0 && y < 49),
        exitPosition: via.exitPosition,
        entrancePosition: result.entrancePosition,
        minerRoads: [],
        sourcePaths,
        sourceToSourcePath: calculateSourceToSourcePath(mineName, sourcePaths),
    }
}

/**
 * Calculates roads from base storage to remote mine sources using multi-room pathfinding.
 * Returns exit/entrance positions, road positions for the base room, and pre-calculated
 * paths for all remote hauler navigation (storage→source, source↔source).
 *
 * @param baseRoomName - Name of the base (miner) room
 * @param storage - Position of storage link in base room (start of all paths)
 * @param mines - List of mines assigned to this base room
 * @param baseBunkerBuildings - Map of structure types to positions in the base bunker
 * @param baseStationaryPoints - Tiles in the base where creeps stand for good (harvesters,
 *   mineral harvester, controller link hauler); roads must not pass through them
 * @returns Array of mine road results
 */
export function calculateMineRoads(
    baseRoomName: string,
    storage: Position,
    mines: Mine[],
    baseBunkerBuildings: Map<string, Position[]>,
    baseStationaryPoints: Position[] = [],
): MineRoadResult[] {
    const results: MineRoadResult[] = []

    // The roads to mines two rooms away go on from those to the mines in between
    for (const mine of sortBy(mines, ({ via }) => via !== undefined)) {
        const scout = Memory.rooms[mine.name]?.scout
        if (!scout?.sourcePositions) {
            Logger.warning(
                'calculateMineRoads:no-scout-data',
                mine.name,
                'Skipping - no scout data',
            )
            continue
        }

        const sourceEntries = Object.entries(scout.sourcePositions)
        const via = results.find(({ name }) => name === mine.via)
        const result = via
            ? calculateFarMineRoad(via, mine.name, sourceEntries)
            : calculateMineRoad(
                  baseRoomName,
                  storage,
                  mine.name,
                  baseBunkerBuildings,
                  sourceEntries,
                  baseStationaryPoints,
              )

        if (result) {
            results.push(result)
        }
    }

    return results
}
