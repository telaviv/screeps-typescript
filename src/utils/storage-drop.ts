import { getConstructionFeatures } from 'construction-features'
import { moveWithinRoom } from './travel'

/** The planned storage tile of a room */
export function getStoragePosition(roomName: string): RoomPosition | null {
    const storage = getConstructionFeatures(roomName)?.[STRUCTURE_STORAGE]?.[0]
    return storage ? new RoomPosition(storage.x, storage.y, roomName) : null
}

/** Whether a dropped resource lies next to the room's storage tile, where storage overflow goes */
export function isNextToStorage(resource: Resource, roomName: string): boolean {
    const storagePos = getStoragePosition(roomName)
    return storagePos !== null && resource.pos.inRangeTo(storagePos, 1)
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
