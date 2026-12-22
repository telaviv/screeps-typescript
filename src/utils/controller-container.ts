import { isAboveStorageFloor } from 'storage-pacing'
import { getVirtualControllerLink } from 'utils/virtual-storage'

/**
 * Until the controller link can be built, a container on its tile stands in for it. A controller
 * hauler brings it energy from the storage, for the static upgrader next to it.
 */
export function getControllerContainer(room: Room): StructureContainer | null {
    const structure = getVirtualControllerLink(room.name)
    return structure?.structureType === STRUCTURE_CONTAINER ? structure : null
}

/** Whether the controller has a container and the storage has energy to spare for it */
export function canFeedController(room: Room): boolean {
    return isAboveStorageFloor(room) && getControllerContainer(room) !== null
}
