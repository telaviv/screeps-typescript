import * as Logger from 'utils/logger'
import { getConstructionFeatures } from 'construction-features'
import { getOldStorage } from 'old-storage'
import { moveWithinRoom } from './travel'

/** The planned storage tile of a room, or where the storage another player left there stands */
export function getStoragePosition(roomName: string): RoomPosition | null {
    const old = getOldStorage(Game.rooms[roomName])
    if (old) {
        return old.pos
    }
    const storage = getConstructionFeatures(roomName)?.[STRUCTURE_STORAGE]?.[0]
    return storage ? new RoomPosition(storage.x, storage.y, roomName) : null
}

/** Whether a dropped resource lies next to the room's storage tile, where storage overflow goes */
export function isNextToStorage(resource: Resource, roomName: string): boolean {
    const storagePos = getStoragePosition(roomName)
    return storagePos !== null && resource.pos.inRangeTo(storagePos, 1)
}

/** The piles of energy next to a room's storage tile: more than the storage had room for */
export function findStorageOverflow(room: Room): Resource[] {
    return room.find(FIND_DROPPED_RESOURCES, {
        filter: (resource) =>
            resource.resourceType === RESOURCE_ENERGY && isNextToStorage(resource, room.name),
    })
}

/**
 * Leaves a creep's energy next to the storage when the storage is full and nothing else needs it,
 * as remote haulers do: builders can pick it up there, and the creep can go back for more.
 */
export function dropAtStorage(creep: Creep & { memory: { home?: string } }): void {
    const pos = creep.memory.home ? getStoragePosition(creep.memory.home) : null
    if (!pos) {
        return
    }
    if (!creep.pos.isNearTo(pos)) {
        moveWithinRoom(creep, { pos, range: 1 })
        return
    }
    creep.drop(RESOURCE_ENERGY)
}

/** Brings all the creep holds of a resource to the room's storage, or drops it if that fails */
export function bringToStorage(creep: Creep, resource: ResourceConstant): void {
    const storage = creep.room.storage
    const err = storage ? creep.transfer(storage, resource) : ERR_NOT_FOUND
    if (storage && err === ERR_NOT_IN_RANGE) {
        moveWithinRoom(creep, { pos: storage.pos, range: 1 })
    } else if (err !== OK) {
        // Holding on to it would keep the creep from doing anything else
        Logger.warning('storage-drop:bring:failure', creep.name, resource, err)
        creep.drop(resource)
    }
}
