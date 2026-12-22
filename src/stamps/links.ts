import { Position } from '../types'
import { findReachable, getNeighbors, getRange, isAtEdge, toKey } from './tiles'
import { hasBlockingStructure, StationaryPointsResult } from './stationary-points'
import { isUnbuildableNextToExit } from './exits'
import sortBy from 'lodash/sortBy'

/** Version of the links stored with a room's construction features */
export const LINKS_VERSION = '1.0.0'

/**
 * Result of links calculation
 * Defines the link network configuration for energy transfer
 */
export interface LinksResult {
    version: string
    /** Controller link position */
    controller: Position
    /**
     * Where the first static upgrader stands: next to the controller link and in range of the
     * controller.
     */
    upgrader: Position
    /** Storage link position (for link hauler) */
    storage: Position
    /** Source container links with associated data */
    sourceContainers: {
        source: string // Source ID
        container: Position
        link: Position
    }[]
}

/**
 * Check if two positions are equal
 */
function positionsEqual(a: Position, b: Position): boolean {
    return a.x === b.x && a.y === b.y
}

/**
 * Sort by number of containers adjacent to position (more is better for link placement)
 */
function sortByAdjacentContainers(positions: Position[], containers: Position[]): Position[] {
    const containerSet = new Set(containers.map((c) => `${c.x},${c.y}`))

    const scored = positions.map((pos) => {
        const neighbors = getNeighbors(pos)
        const adjacentContainerCount = neighbors.filter((n) =>
            containerSet.has(`${n.x},${n.y}`),
        ).length
        return { pos, count: adjacentContainerCount }
    })

    // Sort by count descending
    const sorted = scored.sort((a, b) => b.count - a.count)
    return sorted.map((s) => s.pos)
}

/** How far from the controller a creep can upgrade it */
export const UPGRADE_RANGE = 3

/** Structures a creep can stand on */
const WALKABLE_STRUCTURES: string[] = [STRUCTURE_ROAD, STRUCTURE_RAMPART, STRUCTURE_CONTAINER]

/**
 * Finds the tile for the controller link, and the one the first upgrader stands on. The best link
 * has the most tiles around it that upgraders can work from. Among equals it is the one closest to
 * the controller, then the one closest to the storage. As a link is an obstacle, it goes nowhere
 * it would cut off part of the room, if there is another choice. The upgrader takes the tile with
 * the longest walk from the storage, out of the way of the others and of the hauler that fills a
 * container in place of the link. Returns null if there is no place for both.
 */
function findControllerLink(
    terrain: Pick<RoomTerrain, 'get'>,
    bunkerBuildings: Map<string, Position[]>,
    start: Position,
    controller: Position,
    storageLink: Position,
    taken: Position[],
): { link: Position; upgrader: Position } | null {
    const obstacles = new Set([controller, ...taken].map(toKey))
    for (const [structureType, positions] of bunkerBuildings.entries()) {
        if (!WALKABLE_STRUCTURES.includes(structureType)) {
            positions.forEach((pos) => obstacles.add(toKey(pos)))
        }
    }
    const isOpen = (pos: Position) =>
        terrain.get(pos.x, pos.y) !== TERRAIN_MASK_WALL && !obstacles.has(toKey(pos))
    const reachable = findReachable([start], isOpen)

    // The tiles to stand or build on: roads are left to the creeps that pass
    const free = reachable.filter(
        (pos) =>
            !isAtEdge(pos) &&
            toKey(pos) !== toKey(start) &&
            !hasBlockingStructure(bunkerBuildings, pos.x, pos.y),
    )
    const upgradeTiles = free.filter((pos) => getRange(pos, controller) <= UPGRADE_RANGE)
    const getSpots = (from: Position) => upgradeTiles.filter((pos) => getRange(pos, from) === 1)
    const candidates = sortBy(
        free.filter(
            (pos) =>
                getRange(pos, controller) <= UPGRADE_RANGE + 1 &&
                !isUnbuildableNextToExit(terrain, pos, STRUCTURE_LINK) &&
                getSpots(pos).length > 0,
        ),
        [
            (pos) => -getSpots(pos).length,
            (pos) => getRange(pos, controller),
            (pos) => getRange(pos, storageLink),
        ],
    )
    const cutsNothingOff = (at: Position) =>
        findReachable([start], (pos) => isOpen(pos) && toKey(pos) !== toKey(at)).length ===
        reachable.length - 1
    const link = candidates.find(cutsNothingOff) ?? candidates[0]
    if (!link) {
        return null
    }
    const spots = getSpots(link)
    return { link, upgrader: spots[spots.length - 1] }
}

/** Where the containers of a base stand: next to each source, and next to the mineral */
function getContainers(points: StationaryPointsResult, sources: { id: string }[]): Position[] {
    return [...sources.map(({ id }) => points.sources[id]), points.mineral]
}

/**
 * Finds a tile for the link next to each source's container, if possible next to other containers
 * too. Returns null if one of them has no place.
 */
function findSourceLinks(
    terrain: Pick<RoomTerrain, 'get'>,
    bunkerBuildings: Map<string, Position[]>,
    points: StationaryPointsResult,
    sources: { id: string }[],
): LinksResult['sourceContainers'] | null {
    const containers = getContainers(points, sources)
    const found: LinksResult['sourceContainers'] = []
    for (const { id } of sources) {
        const container = points.sources[id]
        const available = getNeighbors(container).filter(
            (pos) =>
                terrain.get(pos.x, pos.y) !== TERRAIN_MASK_WALL &&
                !found.some((other) => positionsEqual(other.link, pos)) &&
                !containers.some((other) => positionsEqual(other, pos)) &&
                !hasBlockingStructure(bunkerBuildings, pos.x, pos.y),
        )
        if (available.length === 0) {
            return null
        }
        const link = sortByAdjacentContainers(available, containers)[0]
        found.push({ source: id, container, link })
    }
    return found
}

/**
 * Whether a bunker leaves places for the links outside of it: one next to each source's container,
 * and one near the controller with a tile next to it for the upgrader. calculateLinks fails where
 * it does not, so a bunker is not placed there.
 */
export function hasRoomForLinks(
    terrain: Pick<RoomTerrain, 'get'>,
    bunkerBuildings: Map<string, Position[]>,
    points: StationaryPointsResult,
    sources: { id: string }[],
    controller: Position,
): boolean {
    const sourceLinks = findSourceLinks(terrain, bunkerBuildings, points, sources)
    return (
        sourceLinks !== null &&
        findControllerLink(
            terrain,
            bunkerBuildings,
            points.storageLink,
            controller,
            bunkerBuildings.get('link')?.[0] ?? points.storageLink,
            [...sourceLinks.map(({ link }) => link), ...getContainers(points, sources)],
        ) !== null
    )
}

/**
 * Calculate link configuration for a bunker layout
 *
 * Determines and places the link network:
 * - Source links: Adjacent to source containers (prefers positions near multiple containers)
 * - Controller link: where the most upgraders can use it (see findControllerLink)
 * - Storage link: From bunker stamp (already placed)
 *
 * @param terrain Room terrain data
 * @param bunkerBuildings Map of structure type to positions (will be modified to add links)
 * @param stationaryPoints Calculated stationary points (includes container positions)
 * @param sources Array of sources with IDs and positions
 * @param controller Controller position
 * @returns Link configuration for the room
 */
export function calculateLinks(
    terrain: Pick<RoomTerrain, 'get'>,
    bunkerBuildings: Map<string, Position[]>,
    stationaryPoints: StationaryPointsResult,
    sources: { id: string; x: number; y: number }[],
    controller: Position,
): LinksResult {
    const storage = bunkerBuildings.get('storage')

    if (!storage || storage.length === 0) {
        throw new Error('Storage not found in bunker buildings')
    }

    const storagePos = storage[0]

    const allContainers = getContainers(stationaryPoints, sources)
    const sourceContainerLinks = findSourceLinks(
        terrain,
        bunkerBuildings,
        stationaryPoints,
        sources,
    )
    if (!sourceContainerLinks) {
        throw new Error('No available position for a link next to a source container')
    }
    const placedLinks = sourceContainerLinks.map(({ link }) => link)

    // Storage link should already be in bunker buildings from the stamp
    // Note: The bunker stamp places the storage link 2 positions north of storage,
    // not immediately adjacent, so we can't use neighbor checking.
    // Instead, we use the link from the bunker stamp directly.
    const bunkerLinks = bunkerBuildings.get('link') || []
    let storageLink = bunkerLinks.length > 0 ? bunkerLinks[0] : null

    // If not in bunker, place it adjacent to storage link hauler position
    if (!storageLink) {
        const storageLinkHaulerPos = stationaryPoints.storageLink
        const storageNeighbors = getNeighbors(storagePos)
        const storageLinkNeighbors = getNeighbors(storageLinkHaulerPos)
        const availableStoragePositions = storageLinkNeighbors.filter((pos) => {
            return (
                terrain.get(pos.x, pos.y) !== TERRAIN_MASK_WALL &&
                !placedLinks.some((l) => positionsEqual(l, pos)) &&
                // Should be adjacent to storage
                storageNeighbors.some((n) => positionsEqual(n, pos))
            )
        })

        if (availableStoragePositions.length === 0) {
            throw new Error(
                `No available position for storage link adjacent to hauler at (${storageLinkHaulerPos.x}, ${storageLinkHaulerPos.y})`,
            )
        }

        storageLink = availableStoragePositions[0]
        placedLinks.push(storageLink)
    }

    const controllerPlace = findControllerLink(
        terrain,
        bunkerBuildings,
        stationaryPoints.storageLink,
        controller,
        storageLink,
        [...placedLinks, ...allContainers],
    )
    if (!controllerPlace) {
        throw new Error(
            `No available position for controller link near controller at (${controller.x}, ${controller.y})`,
        )
    }
    const { link: controllerLink, upgrader } = controllerPlace
    placedLinks.push(controllerLink)

    // Add all calculated links to bunker buildings
    const existingLinks = bunkerBuildings.get('link') || []
    const allLinks = [...existingLinks, ...placedLinks]
    bunkerBuildings.set('link', allLinks)

    return {
        version: LINKS_VERSION,
        controller: controllerLink,
        upgrader,
        storage: storageLink,
        sourceContainers: sourceContainerLinks,
    }
}
