import {
    distanceTransform,
    getPositionsFromTransform,
    sumTransformsFromPositions,
} from '../room-analysis/distance-transform'
import { Position } from '../types'
import { Stamp, StampMetadata } from './types'
import { getStampMetadata } from './utils'
import { isUnbuildableNextToExit } from './exits'
import { hasRoomForLinks } from './links'
import { calculateStationaryPoints } from './stationary-points'

export { isUnbuildableNextToExit }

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
    /**
     * Where the storage link of a bunker already planned in this room is. The bunker is kept
     * there if all of it can be built, so that replanning a base does not move what is built.
     */
    keepStorageLink?: Position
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
 * Version of the placement rules. A room the bunker did not fit is tried again when this changes.
 * 2: exact fit, tile by tile, when no wall-free square of the bunker's size fits
 * 3: no building but roads and containers on a tile next to an exit
 */
export const BUNKER_PLACEMENT_VERSION = 3

/** Whether every building of a placed stamp is somewhere the game allows it */
function avoidsExits(
    terrain: Pick<RoomTerrain, 'get'>,
    buildings: Map<string, Position[]>,
): boolean {
    for (const [structureType, positions] of buildings.entries()) {
        if (positions.some((pos) => isUnbuildableNextToExit(terrain, pos, structureType))) {
            return false
        }
    }
    return true
}

/**
 * Places the stamp so that its storage link lands on the given position, if every building can
 * then be built: none on a wall, off the room, or where the game refuses it next to an exit.
 */
function placeAtStorageLink(
    input: BunkerPlacementInput,
    storageLink: Position,
    metadata: StampMetadata,
    minDistance: number,
): BunkerPlacementResult | null {
    const { stamp, terrain } = input
    const { left, top } = metadata.extants
    const topLeft = {
        x: storageLink.x - (stamp.stationaryPoints.storageLink.x - left) - 1,
        y: storageLink.y - (stamp.stationaryPoints.storageLink.y - top) - 1,
    }
    const buildings = translateStampToRoom(stamp, topLeft, metadata)
    if (checkStampCollision(terrain, buildings) || !avoidsExits(terrain, buildings)) {
        return null
    }
    const center = { x: topLeft.x + minDistance, y: topLeft.y + minDistance }
    return {
        success: true,
        origin: topLeft,
        center,
        buildings,
        score: 0,
        metadata: { stampMetadata: metadata, possiblePositions: 1, selectedPosition: center },
    }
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

    if (input.keepStorageLink) {
        const kept = placeAtStorageLink(input, input.keepStorageLink, metadata, minDistance)
        if (kept) {
            return kept
        }
    }

    // Positions far enough from walls that the bunker's whole square is clear. These are tried
    // first so that rooms the square fits keep the layout they were planned with.
    const squarePositions = getPositionsFromTransform(wallTransform, minDistance)
    const bySum = ({ x: xa, y: ya }: Position, { x: xb, y: yb }: Position) =>
        sumTransform[xa][ya] - sumTransform[xb][yb]
    squarePositions.sort(bySum)
    const tried = new Set(squarePositions.map(({ x, y }) => `${x},${y}`))
    // Then positions where only the bunker's own tiles are clear: walls may fill its gaps
    const exactPositions = getExactFitPositions(terrain, stamp, minDistance, metadata).filter(
        ({ x, y }) => !tried.has(`${x},${y}`),
    )
    exactPositions.sort(bySum)
    const possiblePositions = [...squarePositions, ...exactPositions]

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
        if (avoidsExits(terrain, buildings) && leavesWorkTiles(terrain, buildings, input)) {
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
 * Centers where every tile of the stamp is inside the room's buildable area (1 to 48) and on a
 * tile that is not a wall. Unlike the distance transform this lets walls fill the stamp's gaps.
 * The stamp's tiles are checked once per center, about 150 x 2,500 terrain reads.
 */
function getExactFitPositions(
    terrain: Pick<RoomTerrain, 'get'>,
    stamp: Stamp,
    minDistance: number,
    metadata: StampMetadata,
): Position[] {
    // Offsets of the stamp's tiles from the center, as translateStampToRoom places them
    const offsets = new Map<string, Position>()
    for (const position of translateStampToRoom(stamp, { x: 0, y: 0 }, metadata).values()) {
        for (const { x, y } of position) {
            offsets.set(`${x},${y}`, { x: x - minDistance, y: y - minDistance })
        }
    }
    const tiles = [...offsets.values()]
    const positions: Position[] = []
    for (let x = 0; x < 50; x++) {
        for (let y = 0; y < 50; y++) {
            const fits = tiles.every(({ x: dx, y: dy }) => {
                const tx = x + dx
                const ty = y + dy
                return (
                    tx >= 1 &&
                    tx <= 48 &&
                    ty >= 1 &&
                    ty <= 48 &&
                    terrain.get(tx, ty) !== TERRAIN_MASK_WALL
                )
            })
            if (fits) {
                positions.push({ x, y })
            }
        }
    }
    return positions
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
 * and a free tile next to the mineral and the controller. The links outside of the bunker need
 * places too.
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
    if (others.some((pos) => freeTilesAround(terrain, blocked, pos).length === 0)) {
        return false
    }
    if (!mineral) {
        return true
    }
    const named = sources.map(({ x, y }, i) => ({ id: `${i}`, x, y }))
    const points = calculateStationaryPoints(terrain, buildings, named, controller, mineral)
    return hasRoomForLinks(terrain, buildings, points, named, controller)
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
