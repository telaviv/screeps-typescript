import {
    getCalculatedLinks,
    getConstructionFeatures,
    getConstructionFeaturesV3,
} from 'construction-features'
import { getContainers } from './room'
import { getOldStorage } from 'old-storage'
import * as TimeCache from './time-cache'

/**
 * The structure on the planned storage tile, followed by any container a moved base marked to tear
 * down. Until it is torn down, energy can sit in the old storage container too.
 */
export function getStorageStructures(roomName: string): (StructureStorage | StructureContainer)[] {
    return TimeCache.get(`storageStructures:${roomName}`, () => {
        const planned = getVirtualStorage(roomName)
        const old = getContainersToTearDown(roomName)
        return planned ? [planned, ...old] : old
    })
}

/** Whether a structure is one of the room's storage structures (see getStorageStructures) */
export function isStorageStructure(structure: { id: string; room?: Room }): boolean {
    if (!structure.room) {
        return false
    }
    return getStorageStructures(structure.room.name).some((s) => s.id === structure.id)
}

function getContainersToTearDown(roomName: string): StructureContainer[] {
    const room = Game.rooms[roomName]
    const featuresV3 = getConstructionFeaturesV3(roomName)
    const moveFrom =
        featuresV3?.type === 'base' ? featuresV3.movement?.[STRUCTURE_CONTAINER]?.moveFrom : null
    if (!room || !moveFrom) {
        return []
    }
    return moveFrom.flatMap(({ x, y }) =>
        room
            .lookForAt(LOOK_STRUCTURES, x, y)
            .filter((s): s is StructureContainer => s.structureType === STRUCTURE_CONTAINER),
    )
}

/**
 * The storage, or the container standing in for it, on the planned storage tile. In a room with a
 * storage another player left, that one, until it is used up.
 */
export function getVirtualStorage(roomName: string): StructureStorage | StructureContainer | null {
    const old = getOldStorage(Game.rooms[roomName])
    if (old) {
        return old
    }
    const features = getConstructionFeatures(roomName)
    if (!features || !features[STRUCTURE_STORAGE] || features[STRUCTURE_STORAGE].length === 0) {
        return null
    }
    const pos = features[STRUCTURE_STORAGE][0]
    const roomPosition = new RoomPosition(pos.x, pos.y, roomName)
    const structures = roomPosition.lookFor(LOOK_STRUCTURES)
    for (const structure of structures) {
        if (structure.structureType === STRUCTURE_STORAGE) {
            return structure
        } else if (structure.structureType === STRUCTURE_CONTAINER) {
            return structure
        }
    }
    return null
}

export function getVirtualControllerLink(
    roomName: string,
): StructureLink | StructureContainer | null {
    const links = getCalculatedLinks(typeof roomName === 'string' ? Game.rooms[roomName] : roomName)
    if (!links || !links.controller) {
        return null
    }
    const pos = links.controller
    const roomPosition = new RoomPosition(pos.x, pos.y, roomName)
    const structures = roomPosition.lookFor(LOOK_STRUCTURES)
    for (const structure of structures) {
        if (structure.structureType === STRUCTURE_LINK) {
            return structure
        } else if (structure.structureType === STRUCTURE_CONTAINER) {
            return structure
        }
    }
    return null
}

/**
 * Gets all containers in a room excluding virtual storage and virtual controller link containers.
 *
 * This is important because virtual containers serve specialized roles:
 * - Virtual storage container: Temporary storage before RCL 4, managed by rebalancer
 * - Virtual controller link container: Temporary controller link until the real one is built, filled
 *   by the controller hauler
 *
 * These containers should not be treated as regular containers (e.g., for rebalancer idle positioning)
 * to avoid creating circular dependencies where the rebalancer tries to collect from the same
 * container it's meant to fill.
 *
 * @param room - The room to search for containers
 * @returns Array of containers excluding virtual storage and virtual controller link containers
 */
export function getNonVirtualContainers(room: Room): StructureContainer[] {
    const storageIds = new Set(getStorageStructures(room.name).map((s) => s.id as string))
    const virtualControllerLink = getVirtualControllerLink(room.name)
    const containers = getContainers(room)
    return containers.filter((container) => {
        if (storageIds.has(container.id)) {
            return false
        }
        if (
            virtualControllerLink &&
            virtualControllerLink.structureType === STRUCTURE_CONTAINER &&
            container.id === virtualControllerLink.id
        ) {
            return false
        }
        return true
    })
}
