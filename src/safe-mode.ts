import * as Logger from 'utils/logger'
import { getHostileCreeps } from 'utils/room'
import { isPlayerCreep } from 'hostiles'
import { wrap } from 'utils/profiling'

/** Cheap to replace, and worn down by any fight that takes place on them */
const EXPENDABLE_STRUCTURES: string[] = [STRUCTURE_ROAD, STRUCTURE_CONTAINER]
/** What keeps players out */
const DEFENSIVE_STRUCTURES: string[] = [STRUCTURE_WALL, STRUCTURE_RAMPART]

/**
 * Whether the loss of a structure is worth one of the few safe modes a room has. A road or container
 * never is, and a wall or rampart only when a player gets through: NPCs leave or die by themselves.
 * @param type - What was destroyed
 * @param hostiles - The hostile creeps in the room
 */
function isWorthSafeMode(type: string, hostiles: Creep[]): boolean {
    if (EXPENDABLE_STRUCTURES.includes(type)) {
        return false
    }
    if (DEFENSIVE_STRUCTURES.includes(type)) {
        return hostiles.some(isPlayerCreep)
    }
    return hostiles.length > 0
}

/** Activates safe mode when hostiles destroy a structure that matters */
export const ensureSafeMode = wrap((room: Room) => {
    if (!room.controller || !room.controller.safeModeAvailable) {
        return
    }
    for (const event of room.getEventLog()) {
        if (event.event !== EVENT_OBJECT_DESTROYED || event.data.type === 'creep') {
            continue
        }
        if (isWorthSafeMode(event.data.type, getHostileCreeps(room))) {
            const err = room.controller.activateSafeMode()
            Logger.error(`ensure safe mode for ${room.name}: ${event.data.type} destroyed.`, err)
            return
        }
    }
}, 'ensureSafeMode')
