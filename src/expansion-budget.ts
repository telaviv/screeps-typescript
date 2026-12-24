/**
 * Whether the empire can afford another base, so that expanding does not push CPU over the limit.
 *
 * A new base is claimed only if the CPU projected for the bases alone, once they and the new one
 * have grown, stays within the budget (see cpu-budget). Each base is counted at what it uses now or
 * GROWN_BASE_CPU, whichever is more, and the new one at GROWN_BASE_CPU. Mines do not stand in the
 * way: the new base's own mines take the place of the worst ones if the CPU runs out. The bucket is
 * no guide: it is spent on a pixel each time it fills up. Only one base is claimed at a time: the
 * next claim waits until the last new base has a spawn.
 */
import sum from 'lodash/sum'
import { WarStatus } from 'war-department'
import { isClaimRoomTask } from 'managers/room-manager'
import { MIN_CPU_TICKS, getCpuUse } from 'cpu-budget'

/**
 * CPU a grown base uses without its mines. 13 bases at RCL 4 to 7 used 3.7 on average, and none
 * more than 4.3. There are no figures for RCL 8 yet: check it against them when there are.
 */
export const GROWN_BASE_CPU = 4.5

export interface ClaimBudget {
    allowed: boolean
    reason: string
    /** Average CPU a tick over the recent windows */
    averageCpu: number
    /** Average CPU a tick that may be used */
    budget: number
    /** Average CPU a tick each base uses so far, without its mines */
    baseCpu: Record<string, number>
    /** Average CPU a tick all the mines use */
    mineCpu: number
    /** CPU the bases still to grow will add: what each is short of GROWN_BASE_CPU */
    growthCpu: number
    /** Average CPU a tick without mines, once every base and a new one have grown */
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

/** Works out whether another base can be claimed now, and why not */
export function getClaimBudget(): ClaimBudget {
    const { ticks, average: averageCpu, budget, bases: baseCpu, mines } = getCpuUse()
    const mineCpu = sum(Object.values(mines))
    const growthCpu = sum(Object.values(baseCpu).map((cpu) => Math.max(0, GROWN_BASE_CPU - cpu)))
    const projectedCpu = averageCpu - mineCpu + growthCpu + GROWN_BASE_CPU
    const claimsInProgress = findClaimsInProgress()
    const result = {
        averageCpu,
        budget,
        ticks,
        baseCpu,
        mineCpu,
        growthCpu,
        projectedCpu,
        claimsInProgress,
    }

    if (ticks < MIN_CPU_TICKS) {
        return { ...result, allowed: false, reason: `only ${ticks} ticks of CPU history` }
    }
    if (claimsInProgress.length > 0) {
        return { ...result, allowed: false, reason: `claiming ${claimsInProgress.join(', ')}` }
    }
    if (projectedCpu > budget) {
        return {
            ...result,
            allowed: false,
            reason: `projected CPU without mines ${projectedCpu.toFixed(
                1,
            )} is over the budget of ${budget.toFixed(0)}`,
        }
    }
    return { ...result, allowed: true, reason: 'within budget' }
}
