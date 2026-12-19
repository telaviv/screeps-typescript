import { MAX_CLAIM_DISTANCE, PREFERRED_CLAIM_REACH, PREFERRED_CLAIM_SPACING } from './constants'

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

/** A claim candidate paired with the base that would claim it, and the figures it is ranked by */
export interface ClaimPair {
    candidate: string
    claimer: string
    /** Room steps from the claiming base */
    distance: number
    danger: number
    /** Room steps to our nearest owned room, null when none is within MAX_CLAIM_DISTANCE */
    ownDistance: number | null
    /** Room steps to the nearest enemy base, null when none is within MAX_CLAIM_DISTANCE */
    enemyDistance: number | null
    /** Rooms by which the candidate misses PREFERRED_CLAIM_SPACING and PREFERRED_CLAIM_REACH */
    penalty: number
}

/** Penalty for a candidate: one per room closer than PREFERRED_CLAIM_SPACING to our own rooms
 * and one per room farther than PREFERRED_CLAIM_REACH from the claiming base */
export function claimPenalty(ownDistance: number | null, claimerDistance: number): number {
    const tooClose = ownDistance === null ? 0 : Math.max(0, PREFERRED_CLAIM_SPACING - ownDistance)
    const tooFar = Math.max(0, claimerDistance - PREFERRED_CLAIM_REACH)
    return tooClose + tooFar
}

/**
 * Orders claim pairs: least danger, then least penalty, then farthest from enemy bases, then
 * closest to the claiming base, then the claiming base with the most energy capacity.
 */
export function compareClaimPairs(
    a: ClaimPair,
    b: ClaimPair,
    energyCapacity: (roomName: string) => number,
): number {
    if (a.danger !== b.danger) return a.danger - b.danger
    if (a.penalty !== b.penalty) return a.penalty - b.penalty
    const enemyA = a.enemyDistance ?? MAX_CLAIM_DISTANCE + 1
    const enemyB = b.enemyDistance ?? MAX_CLAIM_DISTANCE + 1
    if (enemyA !== enemyB) return enemyB - enemyA
    if (a.distance !== b.distance) return a.distance - b.distance
    return energyCapacity(b.claimer) - energyCapacity(a.claimer)
}

declare global {
    interface Memory {
        autoclaim: boolean
    }
    namespace NodeJS {
        interface Global {
            findClaimCandidates: () => void
            checkControllerBlocked: (roomName: string) => void
            nextScoutRoom: () => void
            enableAutoClaim: () => void
            disableAutoClaim: () => void
            expansionStatus: () => void
        }
    }
}

if (Memory.autoclaim === undefined) Memory.autoclaim = false
