import { expect } from 'chai'

import {
    PLAN_LAB_TICKS,
    Prices,
    WayFinder,
    getRecipes,
    listResources,
    planBoosts,
    reactionTicks,
} from '../../../src/managers/lab-planner'

describe('lab-planner', () => {
    const own = { H: 400 }
    const prices: Prices = { ZK: { buy: 90 }, UL: { buy: 570 }, GH: { buy: 2100 } }
    const plan = (changes: Prices = {}, opts: Partial<Parameters<typeof planBoosts>[0]> = {}) =>
        planBoosts({
            prices: { ...prices, ...changes },
            own,
            budget: 1000000,
            needed: 600,
            maxCredits: 2500,
            reactors: 1,
            ...opts,
        })

    it('knows what compounds are made from and how long that takes', () => {
        expect(getRecipes().GH).to.have.members(['G', 'H'])
        expect(getRecipes().G).to.have.members(['ZK', 'UL'])
        expect(getRecipes().H).to.equal(undefined)
        expect(reactionTicks('GH')).to.equal(2)
    })

    it('adds up credits and lab time through all steps', () => {
        const [made, bought] = new WayFinder(prices, own)
            .find('GH')
            .sort((a, b) => a.credits - b.credits)
        // Ghodium takes 1 tick a unit, hydride 2
        expect([made.credits, made.ticks]).to.deep.equal([90 + 570 + 400, 3])
        expect([bought.credits, bought.ticks]).to.deep.equal([2100, 0])
        expect(listResources(made)).to.have.members(['GH', 'G', 'ZK', 'UL', 'H'])
    })

    it('drops ways that another way beats on both credits and time', () => {
        const ways = new WayFinder({ ...prices, GH: { buy: 900 } }, own).find('GH')
        expect(ways.map((way) => way.from)).to.deep.equal(['buy'])
    })

    it('makes hydride as far as lab time goes, and buys the rest with what is left', () => {
        const { boosts, make, isBuying } = plan()
        expect(make?.resource).to.equal('GH')
        expect(isBuying).to.equal(true)
        expect(boosts).to.be.above(PLAN_LAB_TICKS / 3)
    })

    it('makes hydride only as far as the budget goes', () => {
        expect(plan({}, { budget: 106000 }).boosts).to.be.closeTo(100, 5)
    })

    it('makes the ingredients too when they are too dear', () => {
        const { make } = plan({ ZK: { buy: 3000 }, Z: { buy: 20 }, K: { buy: 60 } })
        expect(make && listResources(make)).to.include.members(['Z', 'K'])
    })

    it('spends lab time on something to sell when that buys more hydride', () => {
        const { boosts, earn, earnShare } = plan({ G: { sell: 1700 } }, { budget: 400000 })
        expect(earn?.resource).to.equal('G')
        expect(earnShare).to.be.above(0)
        expect(boosts).to.be.above(plan({}, { budget: 400000 }).boosts)
    })

    it('never buys what the labs make to sell', () => {
        // Without hydride for sale, bought ghodium would make the most of the lab time
        const usesBought = (sell?: number) => {
            const { make } = plan({ GH: {}, G: { buy: 2055, sell } }, { budget: 3000000 })
            const inputs = Array.isArray(make?.from) ? make?.from : []
            return inputs?.some(({ resource, from }) => resource === 'G' && from === 'buy')
        }
        expect(usesBought()).to.equal(true)
        expect(usesBought(1548)).to.equal(false)
    })

    it('makes nothing to sell without a good profit', () => {
        expect(plan({ G: { sell: 700 } }).earn).to.equal(null)
    })

    it('does not go for hydride that costs more than it is worth', () => {
        const { boosts, make, isBuying } = plan({}, { maxCredits: 1000 })
        expect([boosts, make, isBuying]).to.deep.equal([0, null, false])
    })
})
