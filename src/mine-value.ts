import {
    getConstructionFeatures,
    getMinePaths,
    getStationaryPointsBase,
    getStationaryPointsMine,
} from 'construction-features'
import { Position } from 'types'
import sum from 'lodash/sum'
import { getBigWallKeys } from 'utils/big-walls'

/**
 * What a mine should be worth, known before anything is built there. The figures were fitted to 19
 * mines of bases at RCL 4 to 7: the net energy per CPU came out within 0.5 of theirs on average.
 */

/** Net energy a mine should bring for each CPU it takes. Bases turn a CPU into about as much */
export const MIN_MINE_SCORE = 2.5

/** Energy a source of a reserved mine brings a tick: harvesters do not quite get all 10 */
const SOURCE_INCOME = 9.3
/** Share of the calculated income that mines really bring, after losses and delays */
const REAL_INCOME_SHARE = 0.88
/** CPU a creep of a mine takes, with its share of the other work for the mine */
const CREEP_CPU = 0.4
/** What a mine's creeps really cost, for each energy calculated: some die early or come too soon */
const REAL_COST_SHARE = 1.2
/** Extra CARRY capacity to cover delays on the road, as the mine manager asks for */
const HAULER_BUFFER = 1.2
/** Energy a tick to repair each tile of road */
const ROAD_UPKEEP = 0.0035

/**
 * Ticks that what is built for a mine is paid off over, to compare it with mines there are: about a
 * day. Those have paid already, so mines are not swapped back and forth.
 */
export const SETUP_TICKS = 20000

const HARVESTER_COST = 750
const HARVESTER_PARTS = 10
/** A hauler unit is two CARRY and a MOVE part */
const HAULER_UNIT_COST = 150
const MAX_HAULER_UNITS = 16
const RESERVER_COST = 650
/** How many reservers are bought for each life of one: they also get lost and come too early */
const RESERVER_RATE = 1.15
/** Average number of reservers a mine has */
const RESERVER_COUNT = 0.8

export interface MineEstimate {
    /** Energy a tick delivered, after paying for the creeps */
    net: number
    cpu: number
    /** Energy a tick that its creeps cost, which the energy haulers bring to the spawns */
    creepCost: number
    /** Share of one spawn's time that its creeps take */
    spawnShare: number
}

/**
 * What a mine should bring and take, from the length of the road to each of its sources and the
 * energy the base can spend on a creep.
 */
export function estimateMine(distances: number[], energyCapacity: number): MineEstimate {
    const furthest = Math.max(...distances)
    const haulerUnits = Math.min(Math.floor(energyCapacity / HAULER_UNIT_COST), MAX_HAULER_UNITS)
    const perSourceTick = SOURCE_ENERGY_CAPACITY / ENERGY_REGEN_TIME

    let creepCost = (RESERVER_COST * RESERVER_RATE) / (CREEP_CLAIM_LIFE_TIME - furthest)
    let parts = (2 * RESERVER_RATE) / (CREEP_CLAIM_LIFE_TIME - furthest)
    let creeps = RESERVER_COUNT
    for (const distance of distances) {
        const carryParts = Math.ceil(
            (perSourceTick * 2 * distance * HAULER_BUFFER) / CARRY_CAPACITY,
        )
        const units = carryParts / 2
        const harvesterLife = CREEP_LIFE_TIME - distance
        creepCost += (units * HAULER_UNIT_COST) / CREEP_LIFE_TIME + HARVESTER_COST / harvesterLife
        parts += (units * 3) / CREEP_LIFE_TIME + HARVESTER_PARTS / harvesterLife
        creeps += units / haulerUnits + 1
    }
    const income = (SOURCE_INCOME - ROAD_UPKEEP * furthest) * distances.length
    return {
        net: (income - creepCost) * REAL_INCOME_SHARE,
        cpu: creeps * CREEP_CPU,
        creepCost: creepCost * REAL_COST_SHARE,
        spawnShare: parts * CREEP_SPAWN_TIME,
    }
}

/** Net energy a mine should bring, less what is still to be built for it, spread over SETUP_TICKS */
export function getNetAfterSetup({ net }: MineEstimate, setupCost = 0): number {
    return net - setupCost / SETUP_TICKS
}

/** Net energy a mine should bring for each CPU it takes, less what is still to be built for it */
export function getMineScore(estimate: MineEstimate, setupCost = 0): number {
    return getNetAfterSetup(estimate, setupCost) / estimate.cpu
}

/** The way to a mine that is not open yet */
export interface MineRoute {
    /** Length of the road from the base's storage to each source */
    distances: number[]
    /** Energy to build the containers, and the roads that are not there for something else */
    setupCost: number
}

/** Routes found so far. Terrain does not change, and the key says how many roads there were */
const routeCache = new Map<string, MineRoute>()

/** The same for distances from rooms that are not ours yet: null where there is no way */
const distanceCache = new Map<string, number[] | null>()

export function clearMineRoutes(): void {
    routeCache.clear()
    distanceCache.clear()
}

/** Length of the planned roads from the storage to the sources of an open mine */
export function getMineDistances(mine: string): number[] {
    return (
        Object.entries(getMinePaths(mine) ?? {})
            .filter(([key]) => key.startsWith(`storage:source-${mine}-`))
            // The path stops next to the harvester
            .map(([, path]) => path.length + 1)
    )
}

/**
 * The way from a base's storage to the sources of a mine, or null if there is none, or nothing to
 * go by yet. It follows the roads that are planned already where that is no detour.
 * @param via - The base's own mine that the road goes through, for a mine two rooms away
 */
export function findMineRoute(base: string, mine: string, via?: string): MineRoute | null {
    const roads = getConstructionFeatures(via ?? base)?.[STRUCTURE_ROAD] ?? []
    const key = `${base}:${via ?? ''}:${mine}:${roads.length}`
    const cached = routeCache.get(key)
    if (cached) {
        return cached
    }
    const sources = Object.values(Memory.rooms[mine]?.scout?.sourcePositions ?? {})
    const start = via ? findRoadInto(via) : findStorage(base)
    if (!start || sources.length === 0) {
        return null
    }
    const startRoom = start.pos.roomName
    const roadKeys = new Set(roads.map(({ x, y }) => toKey(startRoom, x, y)))
    const newRoads = new Map<string, number>()
    const distances: number[] = []
    for (const source of sources) {
        const path = findPath(start.pos, new RoomPosition(source.x, source.y, mine), roads, [mine])
        if (!path) {
            return null
        }
        distances.push(start.distance + path.length)
        // The last tile is the harvester's
        for (const { x, y, roomName } of path.slice(0, -1)) {
            const tile = toKey(roomName, x, y)
            if (!roadKeys.has(tile) && !isOnEdge(x, y)) {
                newRoads.set(tile, getRoadCost(roomName, x, y))
            }
        }
    }
    const containers = sources.length * CONSTRUCTION_COST[STRUCTURE_CONTAINER]
    const route = { distances, setupCost: containers + sum([...newRoads.values()]) }
    routeCache.set(key, route)
    return route
}

/**
 * Length of the way from a planned base's storage to each source of a room it could mine, or null
 * if there is no way or no plan. Unlike findMineRoute it needs no plan of the rooms in between.
 * @param via - Rooms the way may go through, for a mine two rooms away
 */
export function findMineDistances(base: string, mine: string, via: string[] = []): number[] | null {
    const key = `${base}:${via.join(',')}:${mine}`
    const cached = distanceCache.get(key)
    if (cached !== undefined) {
        return cached
    }
    const sources = Object.values(Memory.rooms[mine]?.scout?.sourcePositions ?? {})
    const start = findStorage(base)
    if (!start || sources.length === 0) {
        return null
    }
    const roads = getConstructionFeatures(base)?.[STRUCTURE_ROAD] ?? []
    let distances: number[] | null = []
    for (const source of sources) {
        const target = new RoomPosition(source.x, source.y, mine)
        const path = findPath(start.pos, target, roads, [mine, ...via])
        if (!path) {
            distances = null
            break
        }
        distances.push(path.length)
    }
    distanceCache.set(key, distances)
    return distances
}

/**
 * The way a road would take to a source, or null if there is none
 * @param roads - Planned roads in the room it starts in
 * @param rooms - The other rooms it may go through
 */
function findPath(
    start: RoomPosition,
    source: RoomPosition,
    roads: Position[],
    rooms: string[],
): RoomPosition[] | null {
    const { path, incomplete } = PathFinder.search(
        start,
        { pos: source, range: 1 },
        {
            // The costs roads are planned with
            plainCost: 2,
            swampCost: 5,
            maxOps: 10000,
            roomCallback: (name) => {
                if (name === start.roomName) return createMatrix(name, roads)
                return rooms.includes(name) ? createMatrix(name, []) : false
            },
        },
    )
    return incomplete ? null : path
}

function toKey(roomName: string, x: number, y: number): string {
    return `${roomName}:${x},${y}`
}

/** Nothing can be built on the edge of a room */
function isOnEdge(x: number, y: number): boolean {
    return x === 0 || x === 49 || y === 0 || y === 49
}

function getRoadCost(roomName: string, x: number, y: number): number {
    const isSwamp = Game.map.getRoomTerrain(roomName).get(x, y) === TERRAIN_MASK_SWAMP
    const ratio = isSwamp ? CONSTRUCTION_COST_ROAD_SWAMP_RATIO : 1
    return CONSTRUCTION_COST[STRUCTURE_ROAD] * ratio
}

interface RoadStart {
    pos: RoomPosition
    /** Tiles from the base's storage to it */
    distance: number
}

function findStorage(base: string): RoadStart | null {
    const storage = getStationaryPointsBase(base)?.storageLink
    return storage ? { pos: new RoomPosition(storage.x, storage.y, base), distance: 0 } : null
}

/** Where the road to a mine enters it. The roads to mines further on follow it to there */
function findRoadInto(mine: string): RoadStart | null {
    const [path] = Object.values(getMinePaths(mine) ?? {}).filter(
        ([first]) => first && first.roomName !== mine,
    )
    const steps = path?.findIndex(({ roomName }) => roomName === mine) ?? -1
    if (steps === -1) {
        return null
    }
    const { x, y } = path[steps]
    return { pos: new RoomPosition(x, y, mine), distance: steps + 1 }
}

/** Prefers roads, and blocks what they are planned around: big walls and a mine's harvesters */
function createMatrix(roomName: string, roads: Position[]): CostMatrix {
    const matrix = new PathFinder.CostMatrix()
    for (const { x, y } of roads) {
        matrix.set(x, y, 1)
    }
    const harvesters: Position[] = Object.values(getStationaryPointsMine(roomName)?.sources ?? {})
    for (const key of getBigWallKeys(roomName)) {
        const [x, y] = key.split(',').map(Number)
        matrix.set(x, y, 255)
    }
    for (const { x, y } of harvesters) {
        matrix.set(x, y, 255)
    }
    return matrix
}
