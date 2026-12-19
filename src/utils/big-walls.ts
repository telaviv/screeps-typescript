/**
 * Constructed walls too big to dismantle for a mine road. Scouting records them, and mine roads
 * go around them.
 */

/**
 * Most hits a constructed wall in a mine may have to be dismantled for a road: a WORK part takes
 * 50 hits a tick. Mine roads go around bigger walls.
 */
export const MAX_DISMANTLE_WALL_HITS = 1000

/** Constructed walls in a room with more than MAX_DISMANTLE_WALL_HITS, as y * 50 + x */
export function findBigWalls(room: Room): number[] {
    return room
        .find(FIND_STRUCTURES)
        .filter((s) => s.structureType === STRUCTURE_WALL && s.hits > MAX_DISMANTLE_WALL_HITS)
        .map((s) => s.pos.y * 50 + s.pos.x)
}

/** The big walls recorded for a room, as "x,y" keys */
export function getBigWallKeys(roomName: string): Set<string> {
    const walls = Memory.rooms[roomName]?.scout?.bigWalls ?? []
    return new Set(walls.map((packed) => `${packed % 50},${Math.floor(packed / 50)}`))
}
