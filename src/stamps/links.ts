import { LINKS_VERSION } from '../construction-features'
import { Position } from '../types'
import { findReachable, getNeighbors, getRange, isAtEdge, toKey } from './tiles'
import { hasBlockingStructure, StationaryPointsResult } from './stationary-points'
import { isUnbuildableNextToExit } from './exits'
import sortBy from 'lodash/sortBy'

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
 * container in place of the link.
 */
function findControllerLink(
    terrain: Pick<RoomTerrain, 'get'>,
    bunkerBuildings: Map<string, Position[]>,
    start: Position,
    controller: Position,
    storageLink: Position,
    taken: Position[],
): { link: Position; upgrader: Position } {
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
        throw new Error(
            `No available position for controller link near controller at (${controller.x}, ${controller.y})`,
        )
    }
    const spots = getSpots(link)
    return { link, upgrader: spots[spots.length - 1] }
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

    // Get all container positions
    const allContainers = sources.map((s) => stationaryPoints.sources[s.id])
    allContainers.push(stationaryPoints.mineral)

    // Calculate source container links
    const sourceContainerLinks: {
        source: string
        container: Position
        link: Position
    }[] = []

    const placedLinks: Position[] = []

    for (const source of sources) {
        const containerPos = stationaryPoints.sources[source.id]
        if (!containerPos) {
            throw new Error(`Container position not found for source ${source.id}`)
        }

        // Find neighbors of container that are walkable and not blocked
        const containerNeighbors = getNeighbors(containerPos)
        const availablePositions = containerNeighbors.filter((pos) => {
            return (
                terrain.get(pos.x, pos.y) !== TERRAIN_MASK_WALL &&
                !placedLinks.some((l) => positionsEqual(l, pos)) &&
                !allContainers.some((c) => positionsEqual(c, pos)) &&
                !hasBlockingStructure(bunkerBuildings, pos.x, pos.y)
            )
        })

        if (availablePositions.length === 0) {
            throw new Error(
                `No available position for link adjacent to source container at (${containerPos.x}, ${containerPos.y})`,
            )
        }

        // Prefer positions adjacent to multiple containers
        const sortedByContainers = sortByAdjacentContainers(availablePositions, allContainers)
        const linkPos = sortedByContainers[0]

        placedLinks.push(linkPos)
        sourceContainerLinks.push({
            source: source.id,
            container: containerPos,
            link: linkPos,
        })
    }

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

    const { link: controllerLink, upgrader } = findControllerLink(
        terrain,
        bunkerBuildings,
        stationaryPoints.storageLink,
        controller,
        storageLink,
        [...placedLinks, ...allContainers],
    )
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
