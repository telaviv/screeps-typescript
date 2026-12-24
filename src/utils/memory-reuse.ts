/* eslint-disable no-underscore-dangle */

/**
 * Keeps the parsed Memory between ticks. The game parses Memory from a string on its first use
 * each tick, which takes longer the bigger it is, and saves whatever object RawMemory._parsed
 * holds once the tick and the console commands are done.
 */

type ParsedRawMemory = RawMemory & { _parsed?: Memory }

/** Memory as the last finished tick left it, and the RawMemory that saved it */
let kept: { time: number; memory: Memory; raw: ParsedRawMemory } | null = null

/**
 * Call before anything uses Memory. Puts back the Memory of the last tick, unless this global did
 * not run that tick to its end, or RawMemory.set replaced it: then the game parses it as usual.
 * Returns whether it put it back.
 */
export function reuseMemory(): boolean {
    const last = kept
    kept = null
    if (!last || last.time !== Game.time - 1 || last.raw._parsed !== last.memory) {
        return false
    }
    // The game defines Memory as a getter that parses, which can be deleted but not assigned
    delete (global as { Memory?: Memory }).Memory
    ;(global as { Memory?: Memory }).Memory = last.memory
    ;(RawMemory as ParsedRawMemory)._parsed = last.memory
    return true
}

/** Call at the end of the tick. A tick that is cut short is not saved, so it keeps nothing. */
export function keepMemory(): void {
    if (typeof RawMemory === 'undefined') {
        return
    }
    kept = { time: Game.time, memory: Memory, raw: RawMemory }
}
