/**
 * Whether the empire can afford another base, so that expanding does not push CPU over the limit.
 *
 * A new base is claimed only if the CPU projected for when every base and the new one have grown
 * stays within CLAIM_CPU_SHARE of the CPU limit. The projection counts each base, mines included,
 * at what it uses now or GROWN_BASE_CPU, whichever is more, and the new base at GROWN_BASE_CPU.
 * The rest of the limit is a buffer for spikes. The bucket is no guide: it is
 * spent on a pixel each time it fills up. Only one base is claimed at a time: the next claim waits
 * until the last new base has a spawn.
 */
import { AccountingWindow, summarize } from 'accounting'
import sum from 'lodash/sum'
import { WarStatus } from 'war-department'
import { isClaimRoomTask } from 'managers/room-manager'

/** Share of the CPU limit that bases may use on average. The rest is a buffer. */
export const CLAIM_CPU_SHARE = 0.8
/**
 * CPU a grown base uses with its mines: one standard deviation over the average, rounded up. The 11
 * bases at RCL 4 to 6 used 6.9 on average, with a deviation of 1.0. There are no figures for RCL 7
 * and 8 yet: check it against them when there are
 */
export const GROWN_BASE_CPU = 8
/** Ticks of CPU history needed before claiming, so one quiet stretch is not mistaken for room */
export const CLAIM_MIN_CPU_TICKS = 1000
/** Accounting windows the average CPU is taken over, besides the current one */
const CLAIM_CPU_WINDOWS = 2

export interface ClaimBudget {
    allowed: boolean
    reason: string
    /** Average CPU a tick over the recent windows */
    averageCpu: number
    /** Average CPU a tick bases may use: CLAIM_CPU_SHARE of the limit */
    budget: number
    /** Average CPU a tick each base uses so far, mines included, by base */
    baseCpu: Record<string, number>
    /** CPU the bases still to grow will add: what each is short of GROWN_BASE_CPU */
    growthCpu: number
    /** Average CPU a tick once every base and a new one have grown */
    projectedCpu: number
    /** Ticks the average is taken over */
    ticks: number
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

/**
 * Average CPU a tick each base uses so far, its current mines included: its share of the average,
 * over all the ticks the average is taken over
 */
function findBaseCpu(summary: AccountingWindow): Record<string, number> {
    const baseCpu: Record<string, number> = {}
    for (const room of Object.values(Game.rooms)) {
        if (!room.controller?.my) continue
        const rooms = [room.name, ...(room.memory.mines ?? []).map((mine) => mine.name)]
        const cpu = sum(rooms.map((name) => summary.rooms[name]?.cpu ?? 0))
        baseCpu[room.name] = summary.ticks > 0 ? cpu / summary.ticks : 0
    }
    return baseCpu
}

/** Works out whether another base can be claimed now, and why not */
export function getClaimBudget(): ClaimBudget {
    const summary = summarize(CLAIM_CPU_WINDOWS)
    const ticks = summary.ticks
    const averageCpu = ticks > 0 ? summary.cpu / ticks : 0
    const budget = Game.cpu.limit * CLAIM_CPU_SHARE
    const baseCpu = findBaseCpu(summary)
    const growthCpu = sum(Object.values(baseCpu).map((cpu) => Math.max(0, GROWN_BASE_CPU - cpu)))
    const projectedCpu = averageCpu + growthCpu + GROWN_BASE_CPU
    const claimsInProgress = findClaimsInProgress()
    const result = { averageCpu, budget, ticks, baseCpu, growthCpu, projectedCpu, claimsInProgress }

    if (ticks < CLAIM_MIN_CPU_TICKS) {
        return { ...result, allowed: false, reason: `only ${ticks} ticks of CPU history` }
    }
    if (claimsInProgress.length > 0) {
        return { ...result, allowed: false, reason: `claiming ${claimsInProgress.join(', ')}` }
    }
    if (projectedCpu > budget) {
        return {
            ...result,
            allowed: false,
            reason: `projected CPU ${projectedCpu.toFixed(
                1,
            )} is over the budget of ${budget.toFixed(0)}`,
        }
    }
    return { ...result, allowed: true, reason: 'within budget' }
}
