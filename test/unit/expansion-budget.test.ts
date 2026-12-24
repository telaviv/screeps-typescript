import { expect } from 'chai'
import { CPU_BUDGET_SHARE, MIN_CPU_TICKS, getCpuUse } from '../../src/cpu-budget'
import { GROWN_BASE_CPU, getClaimBudget } from '../../src/expansion-budget'

const LIMIT = 140

describe('expansion budget', () => {
    /** Sets the recorded CPU history to `ticks` ticks averaging `cpu` a tick */
    const history = (ticks: number, cpu: number, roomCpu: Record<string, number> = {}) => {
        const rooms: Record<string, { cpu: number }> = {}
        for (const [name, perTick] of Object.entries(roomCpu)) {
            rooms[name] = { cpu: ticks * perTick }
        }
        ;(Memory as any).accounting = {
            current: { start: 1000, ticks, cpu: ticks * cpu, rooms },
            history: [],
        }
    }

    const base = (name: string, level: number, memory: Partial<RoomMemory> = {}) => ({
        name,
        controller: { my: true, level },
        memory,
    })

    beforeEach(() => {
        ;(global as any).Game = {
            time: 5000,
            cpu: { limit: LIMIT, getUsed: () => 0 },
            rooms: { W1N1: base('W1N1', 6) },
        }
        ;(global as any).Memory = { rooms: {} }
    })

    it('allows a claim when the average CPU leaves room for a new base', () => {
        history(2000, 40)
        const budget = getClaimBudget()
        expect(budget.allowed).to.equal(true)
        expect(budget.averageCpu).to.equal(40)
        expect(budget.budget).to.equal(LIMIT * CPU_BUDGET_SHARE)
    })

    it('refuses a claim that would put the average over the budget', () => {
        history(2000, LIMIT * CPU_BUDGET_SHARE - GROWN_BASE_CPU * 2 + 1)
        const budget = getClaimBudget()
        expect(budget.allowed).to.equal(false)
        expect(budget.reason).to.contain('over the budget')
    })

    it('waits for enough CPU history', () => {
        history(MIN_CPU_TICKS - 1, 10)
        expect(getClaimBudget().allowed).to.equal(false)
        history(MIN_CPU_TICKS, 10)
        expect(getClaimBudget().allowed).to.equal(true)
    })

    it('projects a base that uses less than a grown one at the CPU of a grown one', () => {
        // W1N1 uses nothing so far: it still has to grow, and so does the new base
        history(2000, 40)
        const budget = getClaimBudget()
        expect(budget.growthCpu).to.equal(GROWN_BASE_CPU)
        expect(budget.projectedCpu).to.equal(40 + GROWN_BASE_CPU * 2)
    })

    it('counts a base that uses more than a grown one at what it uses', () => {
        history(2000, 40, { W1N1: 15 })
        const budget = getClaimBudget()
        expect(budget.growthCpu).to.equal(0)
        expect(budget.projectedCpu).to.equal(40 + GROWN_BASE_CPU)
    })

    it('leaves out mines, which make way for a new base', () => {
        const mines = [{ name: 'W1N2' }] as any
        Game.rooms.W1N1 = base('W1N1', 6, { mines }) as any
        history(2000, 130, { W1N1: GROWN_BASE_CPU - 1, W1N2: 50, W5N5: 2 })
        const budget = getClaimBudget()
        expect(budget.baseCpu).to.deep.equal({ W1N1: GROWN_BASE_CPU - 1 })
        expect(budget.mineCpu).to.equal(50)
        expect(budget.growthCpu).to.equal(1)
        expect(budget.projectedCpu).to.equal(80 + 1 + GROWN_BASE_CPU)
        expect(budget.allowed).to.equal(true)
    })

    it('tells lasting CPU use from what goes to rooms we do not run', () => {
        const mines = [{ name: 'W1N2' }] as any
        Game.rooms.W1N1 = base('W1N1', 6, { mines }) as any
        history(2000, 40, { W1N1: 4, W1N2: 3, W5N5: 2 })
        const use = getCpuUse()
        expect(use.average).to.equal(40)
        expect(use.lasting).to.equal(38)
        expect(use.mines).to.deep.equal({ W1N2: 3 })
    })

    it('refuses a claim once bases still to grow would put CPU over the budget', () => {
        const budget = LIMIT * CPU_BUDGET_SHARE
        history(2000, budget - GROWN_BASE_CPU * 2 + 1, { W1N1: GROWN_BASE_CPU })
        expect(getClaimBudget().allowed).to.equal(true)
        Game.rooms.W2N1 = base('W2N1', 1) as any
        const withNewBase = getClaimBudget()
        expect(withNewBase.allowed).to.equal(false)
        expect(withNewBase.reason).to.contain('over the budget')
    })

    it('takes a base at its share of the whole average', () => {
        // Founded half way through: 6 a tick for 1000 of 2000 ticks is 3 of the average
        ;(Memory as any).accounting = {
            current: { start: 4000, ticks: 1000, cpu: 1000 * 50, rooms: { W1N1: { cpu: 6000 } } },
            history: [{ start: 3000, ticks: 1000, cpu: 1000 * 50, rooms: {} }],
        }
        expect(getClaimBudget().baseCpu.W1N1).to.equal(3)
    })

    it('waits while a claim task is queued', () => {
        history(2000, 40)
        Game.rooms.W1N1 = base('W1N1', 6, {
            tasks: [{ type: 'claim', id: 1, data: { name: 'W3N1' } }] as any,
        }) as any
        const budget = getClaimBudget()
        expect(budget.allowed).to.equal(false)
        expect(budget.claimsInProgress).to.deep.equal(['W3N1'])
    })

    it('waits until the last claimed base has a spawn', () => {
        history(2000, 40)
        const war = { status: 'claim', target: 'W3N1' } as any
        Game.rooms.W1N1 = base('W1N1', 6, { war }) as any
        expect(getClaimBudget().allowed).to.equal(false)
        war.status = 'spawn'
        expect(getClaimBudget().allowed).to.equal(false)
        war.status = 'none'
        war.target = ''
        expect(getClaimBudget().allowed).to.equal(true)
    })

    it('averages over finished windows too, not only the current one', () => {
        ;(Memory as any).accounting = {
            current: { start: 4500, ticks: 500, cpu: 500 * 20, rooms: {} },
            history: [{ start: 3000, ticks: 1500, cpu: 1500 * 100, rooms: {} }],
        }
        expect(getClaimBudget().averageCpu).to.equal(80)
    })
})
