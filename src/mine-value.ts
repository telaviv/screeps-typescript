import {
    getMinePaths,
    getStationaryPointsBase,
    getStationaryPointsMine,
} from 'construction-features'
import { Position } from 'types'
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

/** Net energy a mine should bring for each CPU it takes */
export function getMineScore({ net, cpu }: MineEstimate): number {
    return net / cpu
}

/** Road lengths found so far, by base, room in between and mine. Terrain does not change */
const distanceCache = new Map<string, number[]>()

export function clearMineDistances(): void {
    distanceCache.clear()
}

/**
 * How long the road from a base's storage to each source of a mine would be, or null if there is
 * no way, or nothing to go by yet.
 * @param via - The base's own mine that the road goes through, for a mine two rooms away
 */
export function findMineDistances(base: string, mine: string, via?: string): number[] | null {
    const key = `${base}:${via ?? ''}:${mine}`
    const cached = distanceCache.get(key)
    if (cached) {
        return cached
    }
    const sources = Object.values(Memory.rooms[mine]?.scout?.sourcePositions ?? {})
    const start = via ? findRoadInto(via) : findStorage(base)
    if (!start || sources.length === 0) {
        return null
    }
    const distances: number[] = []
    for (const source of sources) {
        const { path, incomplete } = PathFinder.search(
            start.pos,
            { pos: new RoomPosition(source.x, source.y, mine), range: 1 },
            {
                // The costs roads are planned with
                plainCost: 2,
                swampCost: 5,
                maxOps: 10000,
                roomCallback: (name) =>
                    name === start.pos.roomName || name === mine ? getBlockedMatrix(name) : false,
            },
        )
        if (incomplete) {
            return null
        }
        distances.push(start.distance + path.length)
    }
    distanceCache.set(key, distances)
    return distances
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

/** Blocks what roads are planned around: big walls, and where a mine's harvesters stand */
function getBlockedMatrix(roomName: string): CostMatrix {
    const matrix = new PathFinder.CostMatrix()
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
