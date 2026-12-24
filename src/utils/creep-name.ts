/** Digits and letters */
const RADIX = 36
/** Three characters repeat after 46,656 ticks, long after a creep of that name has died */
const CODE_LENGTH = 3

/** The last CODE_LENGTH characters of a tick in base 36 */
function toCode(tick: number): string {
    return (tick % RADIX ** CODE_LENGTH).toString(RADIX).padStart(CODE_LENGTH, '0')
}

/**
 * A free name for a new creep: the parts, such as its role and base, and a short code for the tick,
 * like energy-hauler:W57S41:3cx. A second creep with the same parts in one tick gets the next code.
 */
export function createCreepName(...parts: string[]): string {
    let tick = Game.time
    let name: string
    do {
        name = [...parts, toCode(tick++)].join(':')
    } while (name in Game.creeps)
    return name
}
