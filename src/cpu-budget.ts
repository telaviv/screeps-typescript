/**
 * What the CPU is spent on. The bases' own work is a fixed cost. Mines are what the CPU can be
 * shared out by: the MineDecider opens and closes them to stay within the budget.
 */
import sum from 'lodash/sum'
import { summarize } from 'accounting'

/** Share of the CPU limit that may be used on average. The rest is a buffer for spikes. */
export const CPU_BUDGET_SHARE = 0.8
/** Ticks of CPU history needed to go by it, so one quiet stretch is not mistaken for room */
export const MIN_CPU_TICKS = 1000
/** Accounting windows the averages are taken over, besides the current one */
const CPU_WINDOWS = 2

export interface CpuUse {
    /** Ticks the averages are taken over */
    ticks: number
    /** Average CPU a tick */
    average: number
    /** Average CPU a tick that may be used */
    budget: number
    /** Average CPU a tick of each base without its mines, over all the ticks */
    bases: Record<string, number>
    /** The same for each mine */
    mines: Record<string, number>
    /**
     * Average CPU a tick without what went to other rooms: mines closed by now, whose creeps are
     * still there, and rooms that were scouted, looted or fought in. That goes away by itself.
     */
    lasting: number
}

export function getCpuUse(): CpuUse {
    const { ticks, cpu, rooms } = summarize(CPU_WINDOWS)
    const perTick = (total = 0) => (ticks > 0 ? total / ticks : 0)
    const bases: Record<string, number> = {}
    const mines: Record<string, number> = {}
    for (const { name, controller, memory } of Object.values(Game.rooms)) {
        if (!controller?.my) continue
        bases[name] = perTick(rooms[name]?.cpu)
        for (const mine of memory.mines ?? []) {
            mines[mine.name] = perTick(rooms[mine.name]?.cpu)
        }
    }
    const elsewhere = Object.keys(rooms).filter((name) => !(name in bases) && !(name in mines))
    return {
        ticks,
        average: perTick(cpu),
        budget: Game.cpu.limit * CPU_BUDGET_SHARE,
        bases,
        mines,
        lasting: perTick(cpu) - sum(elsewhere.map((name) => perTick(rooms[name].cpu))),
    }
}
