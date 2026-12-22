import { storageFloor } from 'storage-pacing'
import { LINK_COUNTS } from 'utils/room'
import { getVirtualControllerLink } from 'utils/virtual-storage'

/** Links that are built before the controller's: the storage's and one source's */
const LINKS_BEFORE_CONTROLLER = 2

/**
 * Until the controller link can be built, a container on its tile stands in for it. A controller
 * hauler brings it energy from the storage, for the static upgrader next to it.
 */
export function getControllerContainer(room: Room): StructureContainer | null {
    const structure = getVirtualControllerLink(room.name)
    return structure?.structureType === STRUCTURE_CONTAINER ? structure : null
}

/** Whether the controller level allows enough links for the controller to have one (RCL 6) */
export function isControllerLinkAllowed(room: Room): boolean {
    return LINK_COUNTS[room.controller?.level ?? 0] > LINKS_BEFORE_CONTROLLER
}

/** Whether the controller has a container and the storage has energy to spare for it */
export function canFeedController(room: Room): boolean {
    return (
        !!room.storage &&
        room.storage.store.getUsedCapacity(RESOURCE_ENERGY) > storageFloor(room) &&
        getControllerContainer(room) !== null
    )
}
