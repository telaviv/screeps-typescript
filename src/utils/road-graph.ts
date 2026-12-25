import PriorityQueue from 'ts-priority-queue'

import { ConstructionFeatures } from '../construction-features'
import { wrap } from 'utils/profiling'
import { ticksToNextTurn } from 'utils/stagger'
import { Position, RoadGraph, RoadGraphNode, RoadGraphObstacleEntry } from 'types'

function posKey(x: number, y: number): string {
    return `${x},${y}`
}

/**
 * The road graph of each room whose roads are all built. They are not saved in Memory, which
 * takes CPU every tick: updateRoadGraphs makes them again when the code is loaded.
 */
const roadGraphs = new Map<string, RoadGraph>()

export function getRoadGraph(roomName: string): RoadGraph | undefined {
    return roadGraphs.get(roomName)
}

export function setRoadGraph(roomName: string, graph: RoadGraph): void {
    roadGraphs.set(roomName, graph)
}

/** Whether the graphs were built since the code was loaded */
let wereGraphsBuilt = false

/** Returns true once after the code is loaded, when no room has its road graph yet */
export function takeFirstGraphBuild(): boolean {
    const isFirst = !wereGraphsBuilt
    wereGraphsBuilt = true
    return isFirst
}

/** Forgets a room's road graph and whether its roads are built, or those of every room */
export function clearRoadGraph(roomName?: string): void {
    if (roomName === undefined) {
        roadGraphs.clear()
        roadChecks.clear()
        wereGraphsBuilt = false
    } else {
        roadGraphs.delete(roomName)
        roadChecks.delete(roomName)
    }
}

/**
 * Ticks between looks at whether a room's roads are all built, each room on its own tick. Looking
 * at every road took 3.6 CPU a tick over 43 rooms. A road that is gone only slows creeps down until
 * it is noticed.
 */
export const ROAD_CHECK_INTERVAL = 25

const roadChecks = new Map<string, { until: number; built: boolean }>()

/** Whether a room's roads are all built, as of the last look, less than ROAD_CHECK_INTERVAL ago */
export function checkRoads(roomName: string, look: () => boolean): boolean {
    const last = roadChecks.get(roomName)
    if (last && Game.time < last.until) {
        return last.built
    }
    const built = look()
    const until = Game.time + ticksToNextTurn(roomName, ROAD_CHECK_INTERVAL)
    roadChecks.set(roomName, { until, built })
    return built
}

/**
 * Planned roads that can be walked on. The plan describes the finished base, so a planned road
 * can run under a building that has not been moved yet (e.g. the first spawn).
 */
function getWalkableRoads(features: ConstructionFeatures, obstacleKeys: Set<string>): Position[] {
    return (features[STRUCTURE_ROAD] ?? []).filter((p) => !obstacleKeys.has(posKey(p.x, p.y)))
}

/**
 * Builds a graph of the planned roads in a room.
 * @param features - The planned construction features
 * @param obstacleKeys - "x,y" keys of tiles occupied by buildings, which are left out of the graph
 */
export function buildRoadGraph(
    features: ConstructionFeatures,
    obstacleKeys: Set<string> = new Set(),
): RoadGraph {
    const roads = getWalkableRoads(features, obstacleKeys)

    const roadSet = new Set<string>(roads.map((p) => posKey(p.x, p.y)))

    // Build forward map: "x,y" -> structure types at that position (excluding roads)
    const structureMap = new Map<string, BuildableStructureConstant[]>()
    for (const [structureType, positions] of Object.entries(features) as [
        BuildableStructureConstant,
        Position[] | undefined,
    ][]) {
        if (structureType === STRUCTURE_ROAD || !positions) continue
        for (const pos of positions) {
            const key = posKey(pos.x, pos.y)
            const existing = structureMap.get(key)
            if (existing) {
                if (!existing.includes(structureType)) {
                    existing.push(structureType)
                }
            } else {
                structureMap.set(key, [structureType])
            }
        }
    }

    const nodes: { [key: string]: RoadGraphNode } = {}
    const obstacles: { [posKey: string]: RoadGraphObstacleEntry } = {}

    for (const road of roads) {
        const key = posKey(road.x, road.y)
        const neighbors: string[] = []
        const structures: BuildableStructureConstant[] = []

        for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
                if (dx === 0 && dy === 0) continue
                const nx = road.x + dx
                const ny = road.y + dy
                const neighborKey = posKey(nx, ny)

                if (roadSet.has(neighborKey)) {
                    neighbors.push(neighborKey)
                }

                const adjacentStructures = structureMap.get(neighborKey)
                if (adjacentStructures) {
                    for (const structureType of adjacentStructures) {
                        if (!structures.includes(structureType)) {
                            structures.push(structureType)
                        }
                    }

                    if (!obstacles[neighborKey]) {
                        obstacles[neighborKey] = { type: adjacentStructures[0], roads: [] }
                    }
                    if (!obstacles[neighborKey].roads.includes(key)) {
                        obstacles[neighborKey].roads.push(key)
                    }
                }
            }
        }

        nodes[key] = { x: road.x, y: road.y, structures, neighbors }
    }

    return { nodes, obstacles }
}

/** Checks that a graph contains exactly the planned roads that are not under a building */
export function isRoadGraphCurrent(
    graph: RoadGraph,
    features: ConstructionFeatures,
    obstacleKeys: Set<string>,
): boolean {
    const walkable = new Set(getWalkableRoads(features, obstacleKeys).map((p) => posKey(p.x, p.y)))
    return (
        walkable.size === Object.keys(graph.nodes).length &&
        Array.from(walkable).every((key) => graph.nodes[key] !== undefined)
    )
}

interface QueueEntry {
    key: string
    priority: number
}

export function astar(
    graph: RoadGraph,
    startKey: string,
    targetKeys: Set<string>,
    blockedNodes?: Set<string>,
): string[] | null {
    if (targetKeys.size === 0) return null
    if (!graph.nodes[startKey]) return null

    if (targetKeys.has(startKey)) return [startKey]

    const validTargets = Array.from(targetKeys)
        .filter((k) => graph.nodes[k])
        .map((k) => graph.nodes[k])

    if (validTargets.length === 0) return null

    function h(key: string): number {
        const node = graph.nodes[key]
        if (!node) return Infinity
        let min = Infinity
        for (const t of validTargets) {
            const dist = Math.max(Math.abs(node.x - t.x), Math.abs(node.y - t.y))
            if (dist < min) min = dist
        }
        return min
    }

    const distances: { [key: string]: number } = { [startKey]: 0 }
    const cameFrom: { [key: string]: string } = {}
    const visited = new Set<string>()

    const pq = new PriorityQueue<QueueEntry>({
        comparator: (a, b) => a.priority - b.priority,
    })
    pq.queue({ key: startKey, priority: h(startKey) })

    while (pq.length > 0) {
        const { key: curKey } = pq.dequeue()

        if (visited.has(curKey)) continue
        visited.add(curKey)

        if (targetKeys.has(curKey)) {
            const path: string[] = []
            let current = curKey
            while (current !== startKey) {
                path.push(current)
                current = cameFrom[current]
            }
            path.push(startKey)
            return path.reverse()
        }

        const curNode = graph.nodes[curKey]
        if (!curNode) continue

        for (const neighborKey of curNode.neighbors) {
            if (visited.has(neighborKey)) continue
            if (blockedNodes?.has(neighborKey) && !targetKeys.has(neighborKey)) continue
            const newDist = distances[curKey] + 1
            if (distances[neighborKey] === undefined || newDist < distances[neighborKey]) {
                distances[neighborKey] = newDist
                cameFrom[neighborKey] = curKey
                pq.queue({ key: neighborKey, priority: newDist + h(neighborKey) })
            }
        }
    }

    return null
}

/** Ticks after which a graph's remembered paths are searched for again, as a safeguard */
export const ROAD_PATH_TTL = 1000

/** A path from a road to a road next to an obstacle: what is left of `path` from index `from` */
interface RememberedPath {
    path: string[]
    from: number
}

/** Paths found on each road graph, dropped with the graph when the roads change */
const rememberedPaths = new WeakMap<
    RoadGraph,
    { since: number; paths: Map<string, RememberedPath | null> }
>()

/**
 * The shortest path over roads only, from a road to one next to an obstacle, or null if there is
 * none. Creeps ask for it again at every step, so it is remembered for all roads along the way.
 */
export function findRoadPathTo(
    graph: RoadGraph,
    startKey: string,
    obstacleKey: string,
): string[] | null {
    let remembered = rememberedPaths.get(graph)
    if (!remembered || Game.time - remembered.since >= ROAD_PATH_TTL) {
        remembered = { since: Game.time, paths: new Map() }
        rememberedPaths.set(graph, remembered)
    }
    const { paths } = remembered
    const keyFrom = (road: string) => `${road}>${obstacleKey}`

    const known = paths.get(keyFrom(startKey))
    if (known !== undefined) {
        return known && known.path.slice(known.from)
    }
    const path = searchRoadPath(graph, startKey, new Set(graph.obstacles[obstacleKey]?.roads))
    if (!path) {
        paths.set(keyFrom(startKey), null)
        return null
    }
    path.forEach((road, from) => {
        if (!paths.has(keyFrom(road))) {
            paths.set(keyFrom(road), { path, from })
        }
    })
    return path.slice()
}

const searchRoadPath = wrap(astar, 'travel:astar')

/**
 * The shortest way over roads only, from a road next to one tile to a road next to another. Empty
 * if no roads connect the two.
 */
export function findRoadsBetween(graph: RoadGraph, from: Position, to: Position): Position[] {
    const roadsNextTo = (pos: Position): string[] =>
        Object.keys(graph.nodes).filter((key) => {
            const { x, y } = graph.nodes[key]
            return Math.max(Math.abs(x - pos.x), Math.abs(y - pos.y)) === 1
        })
    const ends = new Set(roadsNextTo(to))
    let best: string[] = []
    for (const start of roadsNextTo(from)) {
        const path = astar(graph, start, ends)
        if (path && (best.length === 0 || path.length < best.length)) {
            best = path
        }
    }
    return best.map((key) => ({ x: graph.nodes[key].x, y: graph.nodes[key].y }))
}

export function findPathOnRoadGraph(
    graph: RoadGraph,
    start: Position,
    targetType: BuildableStructureConstant,
): Position[] | null {
    const nodes = graph.nodes

    const startExact = posKey(start.x, start.y)
    let startKey: string

    if (nodes[startExact]) {
        startKey = startExact
    } else {
        let minDist = Infinity
        let nearest: string | null = null
        for (const key of Object.keys(nodes)) {
            const node = nodes[key]
            const dist = Math.max(Math.abs(node.x - start.x), Math.abs(node.y - start.y))
            if (dist < minDist) {
                minDist = dist
                nearest = key
            }
        }
        if (!nearest) return null
        startKey = nearest
    }

    const targetKeys = new Set(
        Object.keys(nodes).filter((k) => nodes[k].structures.includes(targetType)),
    )

    const keyPath = astar(graph, startKey, targetKeys)
    if (!keyPath) return null

    return keyPath.map((k) => {
        const node = nodes[k]
        return { x: node.x, y: node.y }
    })
}
