import { ConstructionFeatures } from '../construction-features'
import { Position, FlatRoomPosition } from '../types'
import * as Logger from '../utils/logger'

/**
 * Result of calculating mine internal features
 */
export interface MineInternalResult {
    features: ConstructionFeatures
    /** Stationary point per source: tile the miner permanently occupies (adjacent to source) */
    stationary: { [id: Id<Source>]: Position }
    /** Pickup point per source: tile the hauler stands on to withdraw from the container */
    pickup: { [id: Id<Source>]: Position }
}

/** Roads can't be built on a room's edge, except where the road enters the room */
function isBuildable(pos: Position, entrance: Position): boolean {
    const onEdge = pos.x === 0 || pos.x === 49 || pos.y === 0 || pos.y === 49
    return !onEdge || (pos.x === entrance.x && pos.y === entrance.y)
}

/**
 * Calculates roads and containers for a remote mining room from the routes creeps walk, so the
 * roads are always under them:
 * - each source route ends on the container, where the miner stands; the tile before it is where
 *   haulers stand to withdraw
 * - the controller route ends next to the controller, where claimers stand
 *
 * @param mineName - Name of the mining room
 * @param entrancePosition - Position where the road enters from the base room
 * @param sourcePaths - Routes from base storage to each source's container, by source id
 * @param controllerPath - Route from base storage to the controller, if the room has one
 * @returns Features and stationary points for the mine, or null if a source route is missing
 */
export function calculateMineInternal(
    mineName: string,
    entrancePosition: FlatRoomPosition,
    sourcePaths: Record<string, FlatRoomPosition[]>,
    controllerPath: FlatRoomPosition[] | null,
): MineInternalResult | null {
    const roads: Position[] = []
    const containers: Position[] = []
    const stationary: { [id: Id<Source>]: Position } = {}
    const pickup: { [id: Id<Source>]: Position } = {}
    const inMine = (path: FlatRoomPosition[]) =>
        path.filter((p) => p.roomName === mineName).map(({ x, y }) => ({ x, y }))

    for (const [sourceId, path] of Object.entries(sourcePaths) as [
        Id<Source>,
        FlatRoomPosition[],
    ][]) {
        const steps = inMine(path)
        if (steps.length === 0) {
            Logger.error('calculateMineInternal:no-source-path', mineName, sourceId)
            return null
        }
        roads.push(...steps.slice(0, -1))
        const container = steps[steps.length - 1]
        containers.push(container)
        stationary[sourceId] = container
        if (steps.length >= 2) {
            pickup[sourceId] = steps[steps.length - 2]
        }
    }

    if (controllerPath) {
        roads.push(...inMine(controllerPath))
    }

    // No road under a container, where a miner stands, or on an edge, and each tile once
    const containerKeys = new Set(containers.map((p) => `${p.x},${p.y}`))
    const seenRoads = new Set<string>()
    const uniqueRoads = roads.filter((road) => {
        const key = `${road.x},${road.y}`
        if (seenRoads.has(key) || containerKeys.has(key) || !isBuildable(road, entrancePosition)) {
            return false
        }
        seenRoads.add(key)
        return true
    })

    return {
        features: {
            [STRUCTURE_ROAD]: uniqueRoads,
            [STRUCTURE_CONTAINER]: containers,
        },
        stationary,
        pickup,
    }
}
