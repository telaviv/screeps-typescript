/** Ticks a creep can stand still while trying to move before it gives up on what it went for */
export const GIVE_UP_STUCK_TICKS = 50
/** Ticks a creep stays away from something it gave up on */
export const AVOID_TICKS = 100

declare global {
    interface CreepMemory {
        /** Something the creep gave up on, such as a pile two creeps blocked each other over */
        _avoid?: { id: string; until: number }
    }
}

/**
 * Tracks whether a creep actually moved since the last tick by comparing its current
 * position to the position stored in `_dlPos` from the previous tick.
 *
 * Must be called once per tick at the start of each top-level movement function.
 * Updates both `_dlWait` (stuck counter) and `_dlPos` (position snapshot for next tick).
 *
 * @param creep - The creep about to move
 */
export function trackPosition(creep: Creep): void {
    const currentPosKey = `${creep.pos.x},${creep.pos.y},${creep.pos.roomName}`
    const lastPos = creep.memory._dlPos

    if (!lastPos || lastPos !== currentPosKey) {
        // Creep moved since last tick (or first tick) — reset counter
        // eslint-disable-next-line no-underscore-dangle
        creep.memory._dlWait = 0
    } else {
        // Creep is at the same position as last tick — increment stuck counter
        // eslint-disable-next-line no-underscore-dangle
        creep.memory._dlWait = (creep.memory._dlWait ?? 0) + 1
    }

    // Record current position for comparison next tick
    // eslint-disable-next-line no-underscore-dangle
    creep.memory._dlPos = currentPosKey
}

/** Whether a creep is still where it was, after trying to move on for this many ticks */
export function isHeldUp(creep: Creep, ticks: number): boolean {
    const { x, y, roomName } = creep.pos
    // eslint-disable-next-line no-underscore-dangle
    return creep.memory._dlPos === `${x},${y},${roomName}` && (creep.memory._dlWait ?? 0) >= ticks
}

/** Whether a creep has stood still for GIVE_UP_STUCK_TICKS while trying to move */
export function isStuck(creep: Creep): boolean {
    // eslint-disable-next-line no-underscore-dangle
    return (creep.memory._dlWait ?? 0) >= GIVE_UP_STUCK_TICKS
}

/**
 * Gives up on a target: the creep leaves it alone for AVOID_TICKS, so it goes for something
 * else instead of getting stuck on the same target again, and its stuck count starts over.
 */
export function avoidTarget(creep: Creep, id: string): void {
    // eslint-disable-next-line no-underscore-dangle
    creep.memory._avoid = { id, until: Game.time + AVOID_TICKS }
    // eslint-disable-next-line no-underscore-dangle
    creep.memory._dlWait = 0
}

/** Whether the creep gave up on this target a short while ago */
export function isAvoided(creep: Creep, id: string): boolean {
    // eslint-disable-next-line no-underscore-dangle
    const avoid = creep.memory._avoid
    return avoid !== undefined && avoid.id === id && Game.time < avoid.until
}
