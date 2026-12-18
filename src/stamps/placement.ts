import {
    distanceTransform,
    getPositionsFromTransform,
    sumTransformsFromPositions,
} from '../room-analysis/distance-transform'
import { Position } from '../types'
import { Stamp, StampMetadata } from './types'
import { getStampMetadata } from './utils'

/**
 * Input data needed to place a bunker in a room
 */
export interface BunkerPlacementInput {
    terrain: Pick<RoomTerrain, 'get'>
    roomName: string
    sources: Position[]
    controller: Position
    /** Needs a free tile next to it for its container, like the sources and controller */
    mineral?: Position
    stamp: Stamp
}

/**
 * Result of bunker placement calculation
 */
export interface BunkerPlacementResult {
    success: boolean
    origin: Position | null // Top-left corner of placement bounding box
    center: Position | null // Approximate center of bunker
    buildings: Map<string, Position[]> // Placed building positions by type
    score: number // Sum transform score (lower is better)
    metadata?: {
        stampMetadata: StampMetadata
        possiblePositions: number
        selectedPosition: Position | null
    }
}

/**
 * Get wall positions from terrain (including room edges)
 */
function getWallPositions(terrain: Pick<RoomTerrain, 'get'>): Position[] {
    const positions: Position[] = []
    for (let x = 0; x < 50; x++) {
        for (let y = 0; y < 50; y++) {
            if (
                terrain.get(x, y) === TERRAIN_MASK_WALL ||
                [0, 49].includes(x) ||
                [0, 49].includes(y)
            ) {
                positions.push({ x, y })
            }
        }
    }
    return positions
}

/**
 * Places a bunker stamp optimally in a room using distance transforms.
 * Finds position that minimizes total distance to controller and sources.
 *
 * Algorithm:
 * 1. Calculate wall distance transform to find open spaces
 * 2. Calculate sum distance transform from sources + controller
 * 3. Find positions far enough from walls to fit the bunker
 * 4. Sort by sum transform score (prefer positions closer to sources/controller)
 * 5. Translate stamp coordinates to room coordinates
 */
export function placeBunker(input: BunkerPlacementInput): BunkerPlacementResult {
    const { terrain, sources, controller, stamp } = input

    // Combine sources and controller as key positions
    const keyPositions = [controller, ...sources]

    // Calculate distance transforms
    const wallPositions = getWallPositions(terrain)
    const wallTransform = distanceTransform(terrain, wallPositions)
    const sumTransform = sumTransformsFromPositions(terrain, keyPositions)

    // Get stamp dimensions
    const metadata = getStampMetadata(stamp)
    const maxDimension = Math.max(metadata.width, metadata.height)
    const minDistance = Math.ceil(maxDimension / 2)

    // Find positions far enough from walls
    const possiblePositions = getPositionsFromTransform(wallTransform, minDistance)

    if (possiblePositions.length === 0) {
        return {
            success: false,
            origin: null,
            center: null,
            buildings: new Map(),
            score: Infinity,
            metadata: {
                stampMetadata: metadata,
                possiblePositions: 0,
                selectedPosition: null,
            },
        }
    }

    // Sort by sum transform score (lower is better - closer to sources/controller)
    possiblePositions.sort(
        ({ x: xa, y: ya }, { x: xb, y: yb }) => sumTransform[xa][ya] - sumTransform[xb][yb],
    )

    // Select the best position that still leaves room for the creeps that work
    // next to the sources, mineral and controller
    for (const position of possiblePositions) {
        // Calculate top-left corner of stamp placement
        const topLeft = {
            x: position.x - minDistance,
            y: position.y - minDistance,
        }
        // Translate stamp buildings to room coordinates
        const buildings = translateStampToRoom(stamp, topLeft, metadata)
        if (leavesWorkTiles(terrain, buildings, input)) {
            return {
                success: true,
                origin: topLeft,
                center: position,
                buildings,
                score: sumTransform[position.x][position.y],
                metadata: {
                    stampMetadata: metadata,
                    possiblePositions: possiblePositions.length,
                    selectedPosition: position,
                },
            }
        }
    }

    return {
        success: false,
        origin: null,
        center: null,
        buildings: new Map(),
        score: Infinity,
        metadata: {
            stampMetadata: metadata,
            possiblePositions: possiblePositions.length,
            selectedPosition: null,
        },
    }
}

/**
 * Tiles next to a position that are not walls and not covered by a bunker
 * building that blocks creeps (ramparts and containers don't block).
 */
function freeTilesAround(
    terrain: Pick<RoomTerrain, 'get'>,
    blocked: Set<string>,
    { x, y }: Position,
): string[] {
    const free: string[] = []
    for (let nx = Math.max(0, x - 1); nx <= Math.min(49, x + 1); nx++) {
        for (let ny = Math.max(0, y - 1); ny <= Math.min(49, y + 1); ny++) {
            const key = `${nx},${ny}`
            if (
                (nx !== x || ny !== y) &&
                terrain.get(nx, ny) !== TERRAIN_MASK_WALL &&
                !blocked.has(key)
            ) {
                free.push(key)
            }
        }
    }
    return free
}

/**
 * Whether a bunker layout leaves each source its own free tile for a container,
 * and a free tile next to the mineral and the controller.
 */
function leavesWorkTiles(
    terrain: Pick<RoomTerrain, 'get'>,
    buildings: Map<string, Position[]>,
    { sources, controller, mineral }: BunkerPlacementInput,
): boolean {
    const blocked = new Set<string>()
    for (const [structureType, positions] of buildings.entries()) {
        if (structureType === 'rampart' || structureType === 'container') {
            continue
        }
        for (const pos of positions) {
            blocked.add(`${pos.x},${pos.y}`)
        }
    }
    const sourceTiles = new Set<string>()
    for (const source of sources) {
        const free = freeTilesAround(terrain, blocked, source)
        if (free.length === 0) {
            return false
        }
        free.forEach((key) => sourceTiles.add(key))
    }
    if (sourceTiles.size < sources.length) {
        return false
    }
    const others = mineral ? [controller, mineral] : [controller]
    return others.every((pos) => freeTilesAround(terrain, blocked, pos).length > 0)
}

/**
 * Translates stamp building positions to room coordinates
 */
function translateStampToRoom(
    stamp: Stamp,
    topLeft: Position,
    metadata: StampMetadata,
): Map<string, Position[]> {
    const buildings = new Map<string, Position[]>()
    const { top, left } = metadata.extants

    for (const [type, positions] of Object.entries(stamp.buildings)) {
        const translatedPositions: Position[] = []

        for (const { x, y } of positions) {
            translatedPositions.push({
                x: topLeft.x + (x - left) + 1,
                y: topLeft.y + (y - top) + 1,
            })
        }

        buildings.set(type, translatedPositions)
    }

    return buildings
}

/**
 * Helper to check if a position is valid (within room bounds)
 */
export function isValidRoomPosition(pos: Position): boolean {
    return pos.x >= 0 && pos.x < 50 && pos.y >= 0 && pos.y < 50
}

/**
 * Helper to check if stamp placement collides with walls
 */
export function checkStampCollision(
    terrain: Pick<RoomTerrain, 'get'>,
    buildings: Map<string, Position[]>,
): boolean {
    for (const positions of buildings.values()) {
        for (const pos of positions) {
            if (!isValidRoomPosition(pos)) {
                return true // Out of bounds
            }
            if (terrain.get(pos.x, pos.y) === TERRAIN_MASK_WALL) {
                return true // Collision with wall
            }
        }
    }
    return false
}
