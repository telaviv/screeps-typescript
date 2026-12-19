/** All structure types that can be built via construction sites */
export const ALL_BUILDABLE_STRUCTURES: BuildableStructureConstant[] = [
    STRUCTURE_EXTENSION,
    STRUCTURE_RAMPART,
    STRUCTURE_ROAD,
    STRUCTURE_SPAWN,
    STRUCTURE_LINK,
    STRUCTURE_WALL,
    STRUCTURE_STORAGE,
    STRUCTURE_TOWER,
    STRUCTURE_OBSERVER,
    STRUCTURE_POWER_SPAWN,
    STRUCTURE_EXTRACTOR,
    STRUCTURE_LAB,
    STRUCTURE_TERMINAL,
    STRUCTURE_CONTAINER,
    STRUCTURE_NUKER,
    STRUCTURE_FACTORY,
]

/**
 * Type guard to check if a string is a valid buildable structure type.
 * @param structure - The string to check
 */
export function isBuildableStructureConstant(
    structure: string,
): structure is BuildableStructureConstant {
    return ALL_BUILDABLE_STRUCTURES.includes(structure as BuildableStructureConstant)
}

/**
 * Maximum room distance for claiming a new room, counted in exits from a room that can spawn a
 * claimer. A claimer lives 600 ticks and a room takes about 50 of them to cross, so 10 rooms
 * leaves a margin for swamps and detours. Farther rooms come in reach as new bases grow.
 */
export const MAX_CLAIM_DISTANCE = 10
/** Maximum room distance for sending savior creeps to rebuild a lost room: as far as claims go */
export const MAX_SAVIOR_DISTANCE = MAX_CLAIM_DISTANCE
/** Minimum distance buffer from enemy rooms when selecting claim targets */
export const ENEMY_DISTANCE_BUFFER = 1
/**
 * Claims prefer rooms at least this far from our own rooms, so that bases' mines do not overlap.
 * A preference, not a limit: each room closer adds one to the candidate's penalty.
 */
export const PREFERRED_CLAIM_SPACING = 3
/**
 * Claims prefer rooms at most this far from the claiming base, so that saviors arrive quickly.
 * A preference, not a limit: each room farther adds one to the candidate's penalty.
 */
export const PREFERRED_CLAIM_REACH = 5
/** Number of ticks a creep must be stuck on a road graph path before repathing via cartographer */
export const ROAD_STUCK_THRESHOLD = 5
/** Number of ticks a creep must be stuck in mine-path avoidance before falling back to cartographer */
export const MINE_PATH_ABANDON_THRESHOLD = 15
