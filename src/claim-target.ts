/**
 * The room to claim next, chosen from the console instead of by score. While one is set, autoclaim
 * claims nothing else: it waits until that room can be claimed. The GCL and the CPU budget still
 * decide when. Being near another player's base does not rule it out, as it does for the rooms
 * autoclaim finds on its own.
 */
import { canBeClaimCandidate } from 'claim'
import { getConstructionFeaturesV3 } from 'construction-features'
import { isBeingLooted } from 'loot'
import { isOtherPlayersRoom } from 'utils/world'

declare global {
    interface Memory {
        /** The room to claim next, if one was chosen */
        claimTarget?: string
    }
    namespace NodeJS {
        interface Global {
            claimTarget: {
                set: (roomName: string) => void
                clear: () => void
                status: () => void
            }
        }
    }
}

/** The room chosen to be claimed next. Forgotten once it is ours */
export function getClaimTarget(): string | undefined {
    const target = Memory.claimTarget
    if (target && Game.rooms[target]?.controller?.my) {
        delete Memory.claimTarget
    }
    return Memory.claimTarget
}

/** What keeps the chosen room from being claimed, or null if nothing does */
export function getClaimTargetProblem(target: string): string | null {
    const memory = Memory.rooms[target]
    if (!memory?.scout) {
        return 'it is not scouted'
    }
    if (isOtherPlayersRoom(target)) {
        return `${String(memory.scout.controllerOwner)} owned it when it was last scouted`
    }
    if (!canBeClaimCandidate(memory)) {
        return 'it has no two sources, someone mines it, or its controller cannot be reached'
    }
    if (getConstructionFeaturesV3(target)?.type !== 'base') {
        return 'our base does not fit in it'
    }
    // The claimer destroys everything there that is not ours, except a storage with something in it
    if (isBeingLooted(target)) {
        return 'we are still looting it'
    }
    return null
}

/** The chosen room and whether it can be claimed, for the console */
export function describeClaimTarget(): string {
    const target = getClaimTarget()
    if (!target) {
        return 'Next claim: the candidate with the highest score'
    }
    const problem = getClaimTargetProblem(target)
    return `Next claim: ${target}, chosen, ${problem ? `waiting: ${problem}` : 'ready'}`
}

global.claimTarget = {
    /** Has autoclaim claim this room next, and nothing before it: claimTarget.set('W57S43') */
    set: (roomName) => {
        Memory.claimTarget = roomName
        console.log(describeClaimTarget())
    },
    /** Lets autoclaim choose by score again */
    clear: () => {
        delete Memory.claimTarget
        console.log(describeClaimTarget())
    },
    status: () => console.log(describeClaimTarget()),
}
