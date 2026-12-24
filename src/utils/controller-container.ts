import { canSpendSurplus, isAboveStorageFloor, storageFloor } from 'storage-pacing'
import { getVirtualControllerLink, getVirtualStorage } from 'utils/virtual-storage'
import { hasBoostedUpgrader } from 'utils/boosted-upgrader'

/** First controller level that can afford a static upgrader */
const MIN_CONTROLLER_CONTAINER_RCL = 3
/** Share of the container standing in for the storage that is kept for spawning */
const STORAGE_CONTAINER_RESERVE = 0.5

/**
 * Until the controller link can be built, a container on its tile stands in for it. A controller
 * hauler brings it energy from the storage, for the static upgrader next to it.
 */
export function getControllerContainer(room: Room): StructureContainer | null {
    const structure = getVirtualControllerLink(room.name)
    return structure?.structureType === STRUCTURE_CONTAINER ? structure : null
}

/** What a controller hauler takes its energy from: the storage, or the container standing in for it */
export function getFeedingStorage(room: Room): StructureStorage | StructureContainer | null {
    return room.storage ?? getVirtualStorage(room.name)
}

/**
 * Whether the room gains by having a container for its controller. That takes a storage with energy
 * for optional spending, and enough of it to stay above the floor after paying for the container.
 * Without a storage it takes a full container in its place: more energy than that is left on the
 * ground, where it decays.
 */
export function canAffordControllerContainer(room: Room): boolean {
    if (room.storage) {
        const stored = room.storage.store.getUsedCapacity(RESOURCE_ENERGY)
        return (
            stored >= storageFloor(room) + CONSTRUCTION_COST[STRUCTURE_CONTAINER] &&
            canSpendSurplus(room)
        )
    }
    return (
        (room.controller?.level ?? 0) >= MIN_CONTROLLER_CONTAINER_RCL &&
        getVirtualStorage(room.name)?.store.getFreeCapacity(RESOURCE_ENERGY) === 0
    )
}

/** Whether the storage, or the container standing in for it, has energy to spare for upgrading */
export function hasEnergyForController(room: Room): boolean {
    if (room.storage) {
        return isAboveStorageFloor(room)
    }
    const store = getVirtualStorage(room.name)?.store
    return (
        !!store &&
        store.getUsedCapacity(RESOURCE_ENERGY) >
            store.getCapacity(RESOURCE_ENERGY) * STORAGE_CONTAINER_RESERVE
    )
}

/**
 * Whether the controller has a container and the storage has energy to spare for it, or a boosted
 * upgrader there needs it
 */
export function canFeedController(room: Room): boolean {
    return (
        (hasEnergyForController(room) || hasBoostedUpgrader(room)) &&
        getControllerContainer(room) !== null
    )
}
