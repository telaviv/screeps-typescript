/**
 * Whether the empire can afford another base, so that expanding does not push CPU over the limit.
 *
 * A new base is claimed only if the CPU used on average, plus what a new base is expected to cost,
 * stays within CLAIM_CPU_SHARE of the CPU limit. The rest of the limit is a buffer for spikes and
 * for bases growing. The bucket is no guide: it is spent on a pixel each time it fills up.
 * Only one base is claimed at a time: the next claim waits until the last new base has a spawn.
 * A young base is charged NEW_BASE_CPU however little it uses yet, because the average lags
 * behind a base that is still growing.
 */
import { summarize } from 'accounting'
import { WarStatus } from 'war-department'
import { isClaimRoomTask } from 'managers/room-manager'

/** Share of the CPU limit that bases may use on average. The rest is a buffer. */
export const CLAIM_CPU_SHARE = 0.8
/** CPU a new base is expected to use while it grows, mines included */
export const NEW_BASE_CPU = 12
/** Ticks of CPU history needed before claiming, so one quiet stretch is not mistaken for room */
export const CLAIM_MIN_CPU_TICKS = 1000
/** Accounting windows the average CPU is taken over, besides the current one */
const CLAIM_CPU_WINDOWS = 2
/** A base below this controller level is young: it is charged NEW_BASE_CPU in the budget */
export const YOUNG_BASE_LEVEL = 3

export interface ClaimBudget {
    allowed: boolean
    reason: string
    /** Average CPU a tick over the recent windows */
    averageCpu: number
    /** Average CPU a tick bases may use: CLAIM_CPU_SHARE of the limit */
    budget: number
    /** Ticks the average is taken over */
    ticks: number
    /** Owned rooms below YOUNG_BASE_LEVEL */
    youngBases: string[]
    /** Rooms being claimed: queued claim tasks, and claims whose new base has no spawn yet */
    claimsInProgress: string[]
}

/** Rooms being claimed: queued claim tasks, and claims whose new base has no spawn yet */
function findClaimsInProgress(): string[] {
    const claims: string[] = []
    for (const room of Object.values(Game.rooms)) {
        if (!room.controller?.my) continue
        for (const task of room.memory.tasks ?? []) {
            if (isClaimRoomTask(task)) claims.push(task.data.name)
        }
        const war = room.memory.war
        if (war && (war.status === WarStatus.CLAIM || war.status === WarStatus.SPAWN)) {
            claims.push(war.target)
        }
    }
    return claims
}

/** Works out whether another base can be claimed now, and why not */
export function getClaimBudget(): ClaimBudget {
    const summary = summarize(CLAIM_CPU_WINDOWS)
    const ticks = summary.ticks
    const averageCpu = ticks > 0 ? summary.cpu / ticks : 0
    const budget = Game.cpu.limit * CLAIM_CPU_SHARE
    const youngBases = Object.values(Game.rooms)
        .filter((room) => room.controller?.my && room.controller.level < YOUNG_BASE_LEVEL)
        .map((room) => room.name)
    const claimsInProgress = findClaimsInProgress()
    const result = { averageCpu, budget, ticks, youngBases, claimsInProgress }

    if (ticks < CLAIM_MIN_CPU_TICKS) {
        return { ...result, allowed: false, reason: `only ${ticks} ticks of CPU history` }
    }
    if (claimsInProgress.length > 0) {
        return { ...result, allowed: false, reason: `claiming ${claimsInProgress.join(', ')}` }
    }
    const newBases = youngBases.length + 1
    if (averageCpu + NEW_BASE_CPU * newBases > budget) {
        return {
            ...result,
            allowed: false,
            reason:
                `average CPU ${averageCpu.toFixed(1)} + ${NEW_BASE_CPU} for each of ` +
                `${newBases} young or new bases is over the budget of ${budget.toFixed(0)}`,
        }
    }
    return { ...result, allowed: true, reason: 'within budget' }
}
