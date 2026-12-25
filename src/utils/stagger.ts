import hash from 'utils/hash'

/*
 * Spreads work that need not run every tick. With `Game.time % 10 === 0` every room would do it on
 * the same tick, so each room gets its own tick instead, picked by a hash of its name.
 */

/** Whether it is this key's tick, which comes once every `interval` ticks */
export function isTurn(key: string, interval: number): boolean {
    return getPhase(key, interval) === 0
}

/** Ticks until this key's next tick after this one, from 1 to `interval` */
export function ticksToNextTurn(key: string, interval: number): number {
    return interval - getPhase(key, interval)
}

/** Ticks since this key's last tick, 0 if it is now */
function getPhase(key: string, interval: number): number {
    return (Game.time + (hash(key) % interval)) % interval
}
