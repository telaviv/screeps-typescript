/* eslint-disable no-bitwise */

import {
    getConstructionFeaturesV3,
    getStationaryPoints,
    isStationaryBase,
} from 'construction-features'
import * as Logger from 'utils/logger'
import { mprofile, profile, wrap } from 'utils/profiling'
import { SubscriptionEvent } from 'pub-sub/constants'
import { getObstacleKeys, getObstacles } from 'utils/room'
import { subscribe } from 'pub-sub/pub-sub'

/** Tags used to identify different cost matrix configurations */
export type MatrixTag =
    | 'default-terrain'
    | 'road-preferred-terrain'
    | 'no-edges'
    | 'no-obstacles'
    | 'base-defense-bounds'

/** Order in which matrix tags are applied when building composite matrices */
const TAG_ORDER: MatrixTag[] = [
    'default-terrain',
    'road-preferred-terrain',
    'no-edges',
    'no-obstacles',
    'base-defense-bounds',
]
const MATRIX_CACHE_ID = 'matrix-cache'
/** Ticks a cached matrix can go unused before it is evicted */
export const EVICTION_TIME = 2500
/** Ticks between checks for unused matrices */
const EVICTION_CHECK_INTERVAL = 100
/** The only matrix kept in Memory: it is defense state, not a cache */
const BASE_DEFENSE_BOUNDS = 'base-defense-bounds'

/** Cost values for different terrain types in pathfinding */
interface TerrainCosts {
    swamp: number
    plain: number
}

/** Default terrain costs favoring plains over swamps */
const DEFAULT_TERRAIN_COSTS: TerrainCosts = { swamp: 10, plain: 2 }
/** Terrain costs when roads are preferred (swamps less penalized) */
const ROAD_PREFERRED_TERRAIN_COSTS: TerrainCosts = { swamp: 5, plain: 4 }
/** Cost for traveling on roads */
const ROAD_COST = 1
/** Cost indicating an impassable tile */
const WALL_COST = 255
/** Cost of a tile to stay off unless it is the only way. Cartographer never stops a creep on one */
export const SOFT_BLOCK_COST = 254

/** Matrices kept in Memory, as serialized JSON strings. Only base defense bounds are kept there */
interface MatrixCache {
    [key: string]: { matrix: string; time: number }
}

declare global {
    interface RoomMemory {
        matrixCache?: MatrixCache
    }

    namespace NodeJS {
        interface Global {
            matrix: { clear: () => void; keys: () => void }
        }
    }
}

/**
 * Converts an array of matrix tags to a cache key string.
 * @param tags - Array of matrix tags
 * @returns Colon-separated key string
 */
const tagsToKey = wrap((tags: MatrixTag[]): string => {
    if (tags.length === 0) {
        throw new Error('Cannot convert empty tags to key')
    }
    const tagSet = new Set(tags)
    const sortedTags = TAG_ORDER.filter((tag) => tagSet.has(tag))
    return sortedTags.join(':')
}, 'matrix-cache:tagsToKey')

/**
 * Converts a cache key string back to an array of matrix tags.
 * @param key - Colon-separated key string
 */
function keyToTags(key: string): MatrixTag[] {
    return key.split(':') as MatrixTag[]
}

/** Whether a matrix includes things that move, such as creeps, so it is only good for one tick */
function isPerTick(key: string): boolean {
    return key === 'mine-travel' || keyToTags(key).includes('no-obstacles')
}

/** A matrix cached in the heap */
interface HeapEntry {
    matrix: CostMatrix
    /** Tick it was built */
    built: number
    /** Last tick it was asked for */
    used: number
    /** This tick's copy, handed to callers so that changing it cannot change the cached matrix */
    copy?: { time: number; matrix: CostMatrix }
}

/**
 * Splits tags into prefix array and last tag for incremental matrix building.
 * @param tags - Array of matrix tags
 * @returns Tuple of [prefix tags, last tag]
 */
function splitTags(tags: MatrixTag[]): [MatrixTag[], MatrixTag | null] {
    const copy = tags.slice()
    const latest = copy.pop()
    return [copy, latest ?? null]
}

/**
 * Debug utility to print a cost matrix to the console.
 * @param matrix - The cost matrix to print
 */
export function printMatrix(matrix: CostMatrix): void {
    const rows = []
    for (let y = 0; y < 50; y++) {
        const row = []
        for (let x = 0; x < 50; x++) {
            const val = matrix.get(x, y)
            row.push(val === 255 ? 'x' : val.toString())
        }
        rows.push(row.join(''))
    }
    Logger.error('\n' + rows.join('\n'))
}

/**
 * Manages cached cost matrices for pathfinding optimization.
 * Builds composite matrices from tagged layers and handles cache eviction.
 */
export class MatrixCacheManager {
    private roomName: string

    /**
     * Matrices cached in the heap, by room and key. They last until a global reset, which is far
     * cheaper than keeping them in Memory: Memory is parsed and serialized every tick.
     */
    private static heap: Map<string, Map<string, HeapEntry>> = new Map()

    /** Base defense bounds parsed from Memory this tick, by room */
    private static boundsThisTick: Map<string, { time: number; matrix: CostMatrix }> = new Map()

    /**
     * @param roomName - Name of the room to manage matrices for
     */
    constructor(roomName: string) {
        this.roomName = roomName
    }

    get room(): Room {
        return Game.rooms[this.roomName]
    }

    /** Subscribes to construction feature updates for cache invalidation. */
    public static addSubscriptions(): void {
        for (const [roomName, { matrixCache }] of Object.entries(Memory.rooms)) {
            if (!matrixCache) {
                continue
            }
            subscribe(
                SubscriptionEvent.CONSTRUCTION_FEATURES_UPDATES,
                roomName,
                MATRIX_CACHE_ID,
                () => {
                    Logger.info(
                        'caught event',
                        SubscriptionEvent.CONSTRUCTION_FEATURES_UPDATES,
                        roomName,
                    )
                },
            )
        }
    }

    /**
     * Gets a full cost matrix for a room including terrain, edges, and obstacles.
     * @param roomName - Name of the room
     * @param roadPreferred - If true, uses road-preferred terrain costs
     */
    @mprofile('MatrixCacheManager.getFullCostMatrix')
    public static getRoomMatrix(roomName: string, roadPreferred = false): CostMatrix {
        const manager = new MatrixCacheManager(roomName)
        const keys: MatrixTag[] = roadPreferred
            ? ['road-preferred-terrain', 'no-edges', 'no-obstacles']
            : ['default-terrain', 'no-edges', 'no-obstacles']
        return manager.getCostMatrix(keys)
    }

    /**
     * Gets a travel matrix without edge restrictions (for inter-room travel).
     * @param roomName - Name of the room
     * @param roadPreferred - If true, uses road-preferred terrain costs
     */
    @mprofile('MatrixCacheManager.getRoomTravelMatrix')
    public static getTravelMatrix(roomName: string, roadPreferred = false): CostMatrix {
        const manager = new MatrixCacheManager(roomName)
        const keys: MatrixTag[] = roadPreferred
            ? ['road-preferred-terrain', 'no-obstacles']
            : ['default-terrain', 'no-obstacles']
        const cm = manager.getCostMatrix(keys)
        return cm
    }

    /**
     * Gets a mine-travel cost matrix: roads and entrance/exit positions at cost 1, everything else 255.
     * Bypasses the tag system since this is a standalone matrix not built incrementally from other layers.
     * @param roomName - Name of the room to get the matrix for
     * @returns Cost matrix for mine travel pathfinding
     */
    @mprofile('MatrixCacheManager.getMineTravelMatrix')
    public static getMineTravelMatrix(roomName: string): CostMatrix {
        const manager = new MatrixCacheManager(roomName)
        const key = 'mine-travel'
        const cached = manager.heapCache.get(key)
        if (cached && cached.built === Game.time) {
            return cached.matrix.clone()
        }
        const matrix = manager.generateMineTravelMatrix()
        manager.heapCache.set(key, { matrix, built: Game.time, used: Game.time })
        return matrix.clone()
    }

    /**
     * Gets a default empty cost matrix for a room.
     * @param roomName - Name of the room
     */
    @mprofile('MatrixCacheManager.getDefaultCostMatrix')
    public static getDefaultCostMatrix(roomName: string): CostMatrix {
        const manager = new MatrixCacheManager(roomName)
        return manager.getCostMatrix([])
    }

    /**
     * Gets the base defense bounds matrix for a room.
     * Returns null if the matrix hasn't been generated yet.
     * @param roomName - Name of the room
     */
    @mprofile('MatrixCacheManager.getBaseDefenseBounds')
    public static getBaseDefenseBounds(roomName: string): CostMatrix | null {
        const stored = Memory.rooms[roomName]?.matrixCache?.[BASE_DEFENSE_BOUNDS]
        if (!stored) {
            return null
        }
        const parsed = MatrixCacheManager.boundsThisTick.get(roomName)
        if (parsed && parsed.time === Game.time) {
            return parsed.matrix
        }
        const matrix = PathFinder.CostMatrix.deserialize(JSON.parse(stored.matrix) as number[])
        MatrixCacheManager.boundsThisTick.set(roomName, { time: Game.time, matrix })
        return matrix
    }

    /**
     * Generates and caches the base defense bounds matrix.
     * Uses BFS from spawn to mark inside positions.
     * Returns null if rampart construction sites exist or no spawn found.
     * @param roomName - Name of the room
     */
    @mprofile('MatrixCacheManager.generateBaseDefenseBounds')
    public static generateBaseDefenseBounds(roomName: string): CostMatrix | null {
        const room = Game.rooms[roomName]
        if (!room) {
            return null
        }

        // Check if rampart construction sites exist
        const rampartSites = room.find(FIND_CONSTRUCTION_SITES, {
            filter: (s) => s.structureType === STRUCTURE_RAMPART,
        })

        if (rampartSites.length > 0) {
            Logger.info('base-defense:matrix-skipped:rampart-sites', roomName, rampartSites.length)
            return null
        }

        const spawns = room.find(FIND_MY_SPAWNS)
        if (spawns.length === 0) {
            Logger.error('base-defense:matrix-failed:no-spawn', roomName)
            return null
        }

        const matrix = new PathFinder.CostMatrix()
        const terrain = new Room.Terrain(roomName)

        // Initialize all positions to 255 (outside)
        for (let x = 0; x < 50; x++) {
            for (let y = 0; y < 50; y++) {
                matrix.set(x, y, 255)
            }
        }

        // BFS from spawn to mark inside positions
        const start = spawns[0].pos
        const queue: RoomPosition[] = [start]
        const visited = new Set<string>()
        visited.add(`${start.x},${start.y}`)

        // Get ramparts for walkability check
        const ramparts = room.find(FIND_STRUCTURES, {
            filter: (s) => s.structureType === STRUCTURE_RAMPART,
        })
        const rampartPositions = new Set(ramparts.map((r) => `${r.pos.x},${r.pos.y}`))

        while (queue.length > 0) {
            const pos = queue.shift()
            if (!pos) break
            const terrainType = terrain.get(pos.x, pos.y)

            // Set cost based on terrain
            if (terrainType === TERRAIN_MASK_WALL) {
                matrix.set(pos.x, pos.y, 255)
            } else if (terrainType === TERRAIN_MASK_SWAMP) {
                matrix.set(pos.x, pos.y, 10)
            } else {
                matrix.set(pos.x, pos.y, 2)
            }

            // Check all adjacent positions
            for (let dx = -1; dx <= 1; dx++) {
                for (let dy = -1; dy <= 1; dy++) {
                    if (dx === 0 && dy === 0) continue

                    const nx = pos.x + dx
                    const ny = pos.y + dy

                    if (nx < 0 || nx >= 50 || ny < 0 || ny >= 50) continue

                    const key = `${nx},${ny}`
                    if (visited.has(key)) continue

                    const neighborTerrain = terrain.get(nx, ny)
                    const hasRampart = rampartPositions.has(key)

                    // Walkable if: (plain or swamp) OR has rampart
                    const isWalkable = neighborTerrain !== TERRAIN_MASK_WALL || hasRampart

                    if (isWalkable) {
                        visited.add(key)
                        queue.push(new RoomPosition(nx, ny, roomName))
                    }
                }
            }
        }

        // Cache the matrix
        const manager = new MatrixCacheManager(roomName)
        manager.matrixCache[BASE_DEFENSE_BOUNDS] = {
            matrix: JSON.stringify(matrix.serialize()),
            time: Game.time,
        }
        MatrixCacheManager.boundsThisTick.delete(roomName)

        return matrix
    }

    /**
     * Clears the base defense bounds matrix from cache.
     * @param roomName - Name of the room
     */
    public static clearBaseDefenseBounds(roomName: string): void {
        const manager = new MatrixCacheManager(roomName)
        const cache = manager.matrixCache
        delete cache[BASE_DEFENSE_BOUNDS]
        MatrixCacheManager.boundsThisTick.delete(roomName)
    }

    /**
     * Clears cached matrices: in the heap, those only good for this tick, and every
     * EVICTION_CHECK_INTERVAL ticks those unused for EVICTION_TIME. In Memory, every matrix but the
     * base defense bounds: they are cached in the heap now.
     * @param clearAll - If true, clears all of them, base defense bounds included
     */
    @mprofile('MatrixCacheManager.clearCaches')
    public static clearCaches(clearAll = false): void {
        for (const roomMemory of Object.values(Memory.rooms)) {
            const cache = roomMemory.matrixCache
            if (!cache) {
                continue
            }
            for (const key of Object.keys(cache)) {
                if (clearAll || key !== BASE_DEFENSE_BOUNDS) {
                    delete cache[key]
                }
            }
            if (Object.keys(cache).length === 0) {
                delete roomMemory.matrixCache
            }
        }

        if (clearAll) {
            MatrixCacheManager.heap.clear()
            MatrixCacheManager.boundsThisTick.clear()
            return
        }
        const checkAge = Game.time % EVICTION_CHECK_INTERVAL === 0
        for (const [roomName, entries] of MatrixCacheManager.heap) {
            for (const [key, entry] of entries) {
                if (isPerTick(key) || (checkAge && Game.time - entry.used > EVICTION_TIME)) {
                    entries.delete(key)
                }
            }
            if (entries.size === 0) {
                MatrixCacheManager.heap.delete(roomName)
            }
        }
    }

    /** Room and key of each matrix cached in the heap, for checks and tests */
    public static heapKeys(): string[] {
        const keys: string[] = []
        for (const [roomName, entries] of MatrixCacheManager.heap) {
            for (const key of entries.keys()) {
                keys.push(`${roomName}: ${key}`)
            }
        }
        return keys
    }

    private get heapCache(): Map<string, HeapEntry> {
        let entries = MatrixCacheManager.heap.get(this.roomName)
        if (!entries) {
            entries = new Map()
            MatrixCacheManager.heap.set(this.roomName, entries)
        }
        return entries
    }

    private get matrixCache(): MatrixCache {
        if (!Memory.rooms[this.roomName]) {
            throw new Error(`No memory for room ${this.roomName}`)
        }
        if (!Memory.rooms[this.roomName].matrixCache) {
            Memory.rooms[this.roomName].matrixCache = {}
        }
        return Memory.rooms[this.roomName].matrixCache as MatrixCache
    }

    /**
     * Gets a cost matrix built from the specified tags. Callers get this tick's copy, so changing
     * it does not change the cached matrix.
     * @param tags - Array of matrix tags defining the matrix configuration
     */
    @profile
    public getCostMatrix(tags: MatrixTag[]): CostMatrix {
        const entry = this.ensureCache(tags)
        entry.used = Game.time
        if (isPerTick(tagsToKey(tags))) {
            return entry.matrix
        }
        if (!entry.copy || entry.copy.time !== Game.time) {
            entry.copy = { time: Game.time, matrix: entry.matrix.clone() }
        }
        return entry.copy.matrix
    }

    /**
     * Gets a serialized cost matrix for the specified tags.
     * @param tags - Array of matrix tags defining the matrix configuration
     */
    @profile
    public getSerializedMatrix(tags: MatrixTag[]): number[] {
        return this.getCostMatrix(tags).serialize()
    }

    /**
     * Ensures a matrix is cached for the given tags, building it if necessary.
     * @param tags - Array of matrix tags
     */
    @profile
    private ensureCache(tags: MatrixTag[]): HeapEntry {
        if (tags.length === 0) {
            throw new Error('Cannot get matrix with empty tags')
        }
        const key = tagsToKey(tags)
        const cached = this.heapCache.get(key)
        if (cached && (!isPerTick(key) || cached.built === Game.time)) {
            return cached
        }

        if (key === BASE_DEFENSE_BOUNDS) {
            // Generated by generateBaseDefenseBounds and read by getBaseDefenseBounds
            throw new Error('base-defense-bounds is not a cached matrix')
        }

        const [prefix, latest] = splitTags(tags)
        let prefixMatrix =
            prefix.length === 0 ? new PathFinder.CostMatrix() : this.getCostMatrix(prefix).clone()
        if (latest === 'default-terrain') {
            prefixMatrix = this.calculateTerrain(DEFAULT_TERRAIN_COSTS, prefixMatrix)
        } else if (latest === 'road-preferred-terrain') {
            prefixMatrix = this.calculateTerrain(ROAD_PREFERRED_TERRAIN_COSTS, prefixMatrix)
        } else if (latest === 'no-edges') {
            prefixMatrix = this.addEdges(prefixMatrix)
        } else if (latest === 'no-obstacles') {
            prefixMatrix = this.addObstacles(prefixMatrix)
        } else {
            throw new Error(`Unknown matrix tag: ${latest}`)
        }
        const entry: HeapEntry = { matrix: prefixMatrix, built: Game.time, used: Game.time }
        this.heapCache.set(key, entry)
        return entry
    }

    /**
     * Generates a mine-travel matrix: roads and entrance/exit positions at cost 1, everything else 255.
     */
    @profile
    private generateMineTravelMatrix(): CostMatrix {
        let matrix = new PathFinder.CostMatrix()

        // Start with default: everything 255 (road-only: only roads/entrance will be 1)
        for (let x = 0; x < 50; x++) {
            for (let y = 0; y < 50; y++) {
                matrix.set(x, y, WALL_COST)
            }
        }

        // Add built roads as cost 1
        matrix = this.addRoads(matrix)

        // Add entrance/exit positions as cost 1
        const entranceExitPositions = this.getMineTravelEntranceExitPositions()
        for (const pos of entranceExitPositions) {
            matrix.set(pos.x, pos.y, ROAD_COST)
        }

        return matrix
    }

    /** Gets entrance/exit positions for mine travel in this room. */
    private getMineTravelEntranceExitPositions(): Array<{ x: number; y: number }> {
        const constructionFeatures = getConstructionFeaturesV3(this.roomName)
        if (!constructionFeatures) {
            return []
        }

        const positions: Array<{ x: number; y: number }> = []

        if (constructionFeatures.type === 'base' && constructionFeatures.miner) {
            for (const { exitPosition } of Object.values(constructionFeatures.miner)) {
                if (exitPosition.roomName === this.roomName) {
                    positions.push({ x: exitPosition.x, y: exitPosition.y })
                }
            }
        } else if (
            constructionFeatures.type === 'mine' &&
            constructionFeatures.minee?.entrancePosition
        ) {
            const entrance = constructionFeatures.minee.entrancePosition
            if (entrance.roomName === this.roomName) {
                positions.push({ x: entrance.x, y: entrance.y })
            }
        }

        return positions
    }

    /**
     * Adds all obstacles to a cost matrix (buildings, roads, creeps, stationary points).
     * @param matrix - The base matrix to add obstacles to
     */
    @profile
    public addObstacles(matrix: CostMatrix): CostMatrix {
        if (!this.room) {
            return matrix
        }
        matrix = matrix.clone()
        matrix = this.addBuildings(matrix)
        matrix = this.addRoads(matrix)
        matrix = this.addStationaryPoints(matrix)
        matrix = this.addCreeps(matrix)
        return matrix
    }

    /**
     * Applies terrain costs to a matrix based on the room's terrain.
     * @param costs - Cost values for swamp and plain tiles
     * @param matrix - The matrix to modify
     */
    @profile
    private calculateTerrain(costs: TerrainCosts, matrix: CostMatrix): CostMatrix {
        const terrain = new Room.Terrain(this.roomName)
        for (let x = 0; x < 50; x++) {
            for (let y = 0; y < 50; y++) {
                if (terrain.get(x, y) === TERRAIN_MASK_WALL) {
                    matrix.set(x, y, WALL_COST)
                } else if (terrain.get(x, y) === TERRAIN_MASK_SWAMP) {
                    matrix.set(x, y, costs.swamp)
                } else {
                    matrix.set(x, y, costs.plain)
                }
            }
        }
        return matrix
    }

    /**
     * Marks room edge tiles as impassable (cost 255).
     * @param matrix - The matrix to modify
     */
    @profile
    private addEdges(matrix: CostMatrix): CostMatrix {
        matrix = matrix.clone()
        for (let x = 0; x < 50; x++) {
            matrix.set(x, 0, 255)
            matrix.set(x, 49, 255)
        }
        for (let y = 0; y < 50; y++) {
            matrix.set(0, y, 255)
            matrix.set(49, y, 255)
        }
        return matrix
    }

    /**
     * Marks building and construction site positions as impassable.
     * @param matrix - The matrix to modify
     */
    @profile
    private addBuildings(matrix: CostMatrix): CostMatrix {
        if (!this.room) {
            return matrix
        }
        const obstacles = getObstacles(this.room)
        for (const obstacle of obstacles) {
            matrix.set(obstacle.pos.x, obstacle.pos.y, 255)
        }
        const constructionSites = this.room.find(FIND_CONSTRUCTION_SITES)
        for (const site of constructionSites) {
            matrix.set(site.pos.x, site.pos.y, 255)
        }
        return matrix
    }

    /**
     * Sets road positions to low cost for faster pathing.
     * Roads underneath a building (e.g. a spawn) are skipped because creeps cannot enter them.
     * @param matrix - The matrix to modify
     */
    @profile
    private addRoads(matrix: CostMatrix): CostMatrix {
        if (!this.room) {
            return matrix
        }
        const roads = this.room.find(FIND_STRUCTURES, {
            filter: (s) => s.structureType === STRUCTURE_ROAD,
        })
        const obstacleKeys = getObstacleKeys(this.room)
        for (const road of roads) {
            if (obstacleKeys.has(`${road.pos.x},${road.pos.y}`)) {
                continue
            }
            matrix.set(road.pos.x, road.pos.y, ROAD_COST)
        }
        return matrix
    }

    /**
     * Marks creep positions: a way around is always better, but where there is none, such as a gap
     * one tile wide, two of our creeps can swap places. Other players' creeps are impassable.
     * @param matrix - The matrix to modify
     */
    @profile
    private addCreeps(matrix: CostMatrix): CostMatrix {
        if (!this.room) {
            return matrix
        }
        const creeps = this.room.find(FIND_CREEPS)
        for (const creep of creeps) {
            const { x, y } = creep.pos
            if (!creep.my) {
                matrix.set(x, y, WALL_COST)
            } else if (matrix.get(x, y) !== WALL_COST) {
                matrix.set(x, y, SOFT_BLOCK_COST)
            }
        }
        return matrix
    }

    /**
     * Marks stationary creep positions (harvesters, link haulers) as impassable.
     * A base that is only planned has none of those creeps yet. Blocking their positions there can
     * cut off the controller from the claimer, so they are skipped until the room is owned.
     * @param matrix - The matrix to modify
     */
    @profile
    private addStationaryPoints(matrix: CostMatrix): CostMatrix {
        const points = getStationaryPoints(this.roomName)
        if (!points || (isStationaryBase(points) && !this.room?.controller?.my)) {
            return matrix
        }
        for (const source of Object.values(points.sources)) {
            matrix.set(source.x, source.y, 255)
        }
        if (isStationaryBase(points)) {
            matrix.set(points.controllerLink.x, points.controllerLink.y, 255)
            matrix.set(points.storageLink.x, points.storageLink.y, 255)
        }
        return matrix
    }
}

/** Console command to clear all matrix caches. */
function clearAllCaches(): void {
    MatrixCacheManager.clearCaches(true)
}

global.matrix = {
    clear: clearAllCaches,
    keys: (): void => {
        const descriptions = MatrixCacheManager.heapKeys().map((key) => `heap ${key}`)
        for (const [roomName, roomMemory] of Object.entries(Memory.rooms)) {
            for (const key of Object.keys(roomMemory.matrixCache ?? {})) {
                descriptions.push(`Memory ${roomName}: ${key}`)
            }
        }
        descriptions.sort()
        console.log('matrix-cache key count: ', descriptions.length)
        for (const description of descriptions) {
            console.log(description)
        }
    },
}
