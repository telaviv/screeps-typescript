/**
 * Checks if a room is a valid candidate for claiming.
 * Requires 2 sources, no enemy ownership, no active mining by enemies, and unblocked controller.
 * @param roomMemory - The room's memory containing scout data
 * @returns True if the room can be claimed
 */
export function canBeClaimCandidate(roomMemory: RoomMemory): boolean {
    const memory = roomMemory.scout
    return Boolean(
        memory &&
            memory.sourceCount === 2 &&
            (memory.controllerOwner ?? global.USERNAME) === global.USERNAME &&
            !memory.enemyThatsMining &&
            !memory.controllerBlocked,
    )
}

/**
 * How claim candidates are scored, in mine sources: a candidate scores the energy its mines would
 * add, plus what its mineral is worth, less these costs. The costs were weighed against each other
 * in a quiz of claim choices. How close together things are in the room itself does not count: once
 * links serve the sources and the controller it hardly matters.
 */
export const CLAIM_SCORE = {
    /**
     * Energy a tick that counts as one mine source: what a source brought in after what its creeps
     * cost, measured over 19 mines
     */
    energyPerSource: 4.1,
    /** Cost per room the claiming base is farther than reach, for the trip claimers and saviors make */
    reach: 5,
    reachCost: 0.5,
    /** Cost per room the nearest enemy base is closer than enemyDistance */
    enemyDistance: 7,
    enemyCost: 1,
    /** Cost per ATTACK, RANGED_ATTACK or HEAL part of hostiles seen there recently */
    dangerCost: 1,
    /** Credits per unit that pay for mining a mineral: a cheaper one adds nothing */
    mineralCost: 45,
    /**
     * Credits per unit above mineralCost that make a mineral worth one mine source. A mineral's
     * worth was modelled on real prices, for bases that all boost upgraders at controller level 8.
     * Whether we have the mineral already does not matter: the market takes far more than we mine.
     */
    mineralPricePerSource: 400,
}

/** The figures a claim candidate is scored on */
export interface ClaimFigures {
    /** Room steps from the claiming base */
    distance: number
    /** ATTACK, RANGED_ATTACK and HEAL parts of hostiles seen there recently */
    danger: number
    /** Room steps to the nearest enemy base, null when none is within MAX_CLAIM_DISTANCE */
    enemyDistance: number | null
    /** Energy a tick that our mines would bring more (see estimateClaimGain) */
    mineEnergy: number
    /** Average market price of the room's mineral. Null when the mineral or its price is not known */
    mineralPrice: number | null
}

/** A claim candidate paired with the base that would claim it, its figures and its score */
export interface ClaimPair extends ClaimFigures {
    candidate: string
    claimer: string
    /** The mines the new base would run that we do not have yet */
    mines: string[]
    score: number
}

/** The costs a candidate's score is made of, each in mine sources */
export function claimCosts(figures: ClaimFigures): {
    reach: number
    enemy: number
    danger: number
} {
    const s = CLAIM_SCORE
    const enemyDistance = figures.enemyDistance ?? Infinity
    return {
        reach: Math.max(0, figures.distance - s.reach) * s.reachCost,
        enemy: Math.max(0, s.enemyDistance - enemyDistance) * s.enemyCost,
        danger: figures.danger * s.dangerCost,
    }
}

/** What a candidate's mineral adds to its score, in mine sources */
export function mineralBonus({ mineralPrice }: ClaimFigures): number {
    if (mineralPrice === null) return 0
    const { mineralCost, mineralPricePerSource } = CLAIM_SCORE
    return Math.max(0, mineralPrice - mineralCost) / mineralPricePerSource
}

/** What a candidate's mines add to its score, in mine sources */
export function mineBonus({ mineEnergy }: ClaimFigures): number {
    return mineEnergy / CLAIM_SCORE.energyPerSource
}

/** A candidate's score: what its mines and mineral add, less its costs. Higher is better */
export function claimScore(figures: ClaimFigures): number {
    const { reach, enemy, danger } = claimCosts(figures)
    return mineBonus(figures) + mineralBonus(figures) - reach - enemy - danger
}

/**
 * Orders claim pairs: highest score, then closest to the claiming base, then the claiming base
 * with the most energy capacity.
 */
export function compareClaimPairs(
    a: ClaimPair,
    b: ClaimPair,
    energyCapacity: (roomName: string) => number,
): number {
    if (a.score !== b.score) return b.score - a.score
    if (a.distance !== b.distance) return a.distance - b.distance
    return energyCapacity(b.claimer) - energyCapacity(a.claimer)
}
