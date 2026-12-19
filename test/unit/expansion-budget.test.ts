import { expect } from 'chai'
import {
    CLAIM_CPU_SHARE,
    CLAIM_MIN_CPU_TICKS,
    NEW_BASE_CPU,
    YOUNG_BASE_LEVEL,
    getClaimBudget,
} from '../../src/expansion-budget'

const LIMIT = 140

describe('expansion budget', () => {
    /** Sets the recorded CPU history to `ticks` ticks averaging `cpu` a tick */
    const history = (ticks: number, cpu: number) => {
        ;(Memory as any).accounting = {
            current: { start: 1000, ticks, cpu: ticks * cpu, rooms: {} },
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
        expect(budget.budget).to.equal(LIMIT * CLAIM_CPU_SHARE)
    })

    it('refuses a claim that would put the average over the budget', () => {
        history(2000, LIMIT * CLAIM_CPU_SHARE - NEW_BASE_CPU + 1)
        const budget = getClaimBudget()
        expect(budget.allowed).to.equal(false)
        expect(budget.reason).to.contain('over the budget')
    })

    it('waits for enough CPU history', () => {
        history(CLAIM_MIN_CPU_TICKS - 1, 10)
        expect(getClaimBudget().allowed).to.equal(false)
        history(CLAIM_MIN_CPU_TICKS, 10)
        expect(getClaimBudget().allowed).to.equal(true)
    })

    it('claims again while a young base grows, if the CPU budget has room', () => {
        history(2000, 40)
        Game.rooms.W2N1 = base('W2N1', YOUNG_BASE_LEVEL - 1) as any
        const budget = getClaimBudget()
        expect(budget.allowed).to.equal(true)
        expect(budget.youngBases).to.deep.equal(['W2N1'])
    })

    it('charges each young base a new base worth of CPU', () => {
        const budget = LIMIT * CLAIM_CPU_SHARE
        history(2000, budget - NEW_BASE_CPU * 2 + 1)
        expect(getClaimBudget().allowed).to.equal(true)
        Game.rooms.W2N1 = base('W2N1', YOUNG_BASE_LEVEL - 1) as any
        const withYoungBase = getClaimBudget()
        expect(withYoungBase.allowed).to.equal(false)
        expect(withYoungBase.reason).to.contain('over the budget')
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
