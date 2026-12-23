import { restore, stub } from 'sinon'
import { expect } from 'chai'

import * as CreepUtils from '../../../src/utils/creep'
import {
    INPUT_STOCK,
    amountKeptForLabs,
    findBoostJob,
    findBoostLab,
    findLabJob,
    getLabTrio,
    runLabs,
} from '../../../src/managers/lab-manager'
import { FixedMarket, makeFixedMarket, makeRealMarket } from './market-model'
import { makeLab, makeRoom, makeStore, makeUpgrader, simulateLabs } from './lab-simulation'
import { clearAll } from '../../../src/utils/time-cache'

/* eslint-disable @typescript-eslint/no-explicit-any */

describe('lab-manager', () => {
    let labs: any[]
    let room: any
    let upgraders: any[]

    beforeEach(() => {
        labs = [makeLab('a', 1), makeLab('b', 2), makeLab('c', 3)]
        labs.forEach((lab) => (lab.store.energy = 1000))
        room = makeRoom(labs)
        upgraders = [makeUpgrader(room, 1000, 20)]
        ;(global as any).Game = {
            ...(global as any).Game,
            time: 1000,
            getObjectById: (id: string) => labs.find((lab) => lab.id === id),
        }
        clearAll()
    })

    afterEach(() => restore())

    const stubCreeps = () =>
        stub(CreepUtils, 'getCreeps').callsFake((role) =>
            role === 'static-upgrader' ? upgraders : [],
        )
    const setBatch = (product: string, left = 500) =>
        (room.memory.labBatch = {
            product,
            left,
            labs: ['a', 'b', 'c'],
            lastReaction: Game.time,
            maxPrices: {},
        })
    /** Puts the inputs of ghodium in the labs, in the order of the recipe */
    const fillForGhodium = () => {
        labs[0].store.UL = 100
        labs[1].store.ZK = 100
    }

    it('needs three labs that all reach each other', () => {
        expect(getLabTrio(room)?.map((lab) => lab.id)).to.deep.equal(['a', 'b', 'c'])
        labs[2] = makeLab('c', 4)
        clearAll()
        expect(getLabTrio(room)).to.equal(null)
    })

    it('takes out what does not belong in a lab before it brings anything', () => {
        stubCreeps()
        setBatch('G')
        room.terminal.store.UL = 1000
        room.terminal.store.ZK = 1000
        labs[1].store.GH = 80
        expect(findLabJob(room)).to.include({
            resource: 'GH',
            amount: 80,
            from: 'b',
            to: 'storage',
        })
        labs[1].store.GH = 0
        expect(findLabJob(room)).to.include({ amount: 500, from: 'terminal', to: 'a' })
    })

    it('leaves the labs alone while the storage is below its target', () => {
        stubCreeps()
        setBatch('G')
        room.terminal.store.UL = 1000
        Object.defineProperty(room.storage.store, 'getUsedCapacity', { value: () => 100000 })
        room.storage = {
            id: 'storage',
            store: Object.assign(makeStore(), { getUsedCapacity: () => 100000 }),
        }
        expect(findLabJob(room)).to.equal(null)
    })

    it('keeps its mineral for the labs only where there are labs', () => {
        expect(amountKeptForLabs(room)).to.equal(INPUT_STOCK)
        labs.pop()
        clearAll()
        expect(amountKeptForLabs(room)).to.equal(0)
    })

    it('boosts new upgraders only, at the lab with the hydride', () => {
        labs[1].store.GH = 300
        expect(findBoostLab(makeUpgrader(room, 1490))?.id).to.equal('b')
        expect(findBoostLab(makeUpgrader(room, 1490, 1))).to.equal(null)
        expect(findBoostLab(makeUpgrader(room, 1000))).to.equal(null)
        labs[1].store.GH = 100
        expect(findBoostLab(makeUpgrader(room, 1490))).to.equal(null)
    })

    it('reacts until the batch is made', () => {
        stubCreeps()
        setBatch('G', 10)
        fillForGhodium()
        runLabs(room)
        expect(labs[2].store.G).to.equal(5)
        expect(room.memory.labBatch.left).to.equal(5)
        // The lab is still cooling down
        runLabs(room)
        expect(labs[2].store.G).to.equal(5)
    })

    it('stops and lends the lab out shortly before the next upgrader', () => {
        stubCreeps()
        setBatch('G')
        fillForGhodium()
        labs[2].store.G = 50
        room.terminal.store.GH = 600
        upgraders = [makeUpgrader(room, 200, 20)]
        runLabs(room)
        expect(labs[2].store.G).to.equal(50)
        expect(findLabJob(room)).to.include({ resource: 'G', from: 'c', to: 'storage' })
        labs[2].store.G = 0
        expect(findLabJob(room)).to.include({ resource: 'GH', from: 'terminal', to: 'c' })
        // The new upgrader has been boosted
        upgraders.push(makeUpgrader(room, 1450, 20))
        runLabs(room)
        expect(labs[2].store.G).to.equal(5)
    })

    it('keeps reacting while one of several upgraders is due, until the new one comes', () => {
        stubCreeps()
        setBatch('G')
        fillForGhodium()
        room.terminal.store.GH = 600
        upgraders = [makeUpgrader(room, 200, 20), makeUpgrader(room, 900, 20)]
        runLabs(room)
        expect(labs[2].store.G).to.equal(5)
        upgraders.push(makeUpgrader(room, 1490))
        expect(findLabJob(room)).to.include({ resource: 'G', from: 'c', to: 'storage' })
    })

    describe('what a boost needs', () => {
        beforeEach(() => {
            stubCreeps()
            setBatch('G')
            room.terminal.store.GH = 900
            upgraders = [makeUpgrader(room, 200, 20)]
        })

        it('is first an empty lab, then hydride, then energy', () => {
            labs[2].store.G = 50
            labs[2].store.energy = 300
            expect(findBoostJob(room)).to.include({ resource: 'G', from: 'c', to: 'storage' })
            labs[2].store.G = 0
            expect(findBoostJob(room)).to.include({ resource: 'GH', amount: 900, to: 'c' })
            labs[2].store.GH = 600
            expect(findBoostJob(room)).to.include({ resource: 'energy', to: 'c' })
            labs[2].store.energy = 400
            expect(findBoostJob(room)).to.equal(null)
        })

        it('is nothing while no upgrader is due, or without hydride', () => {
            upgraders = [makeUpgrader(room, 800, 20)]
            expect(findBoostJob(room)).to.equal(null)
            upgraders = [makeUpgrader(room, 200, 20)]
            room.terminal.store.GH = 0
            expect(findBoostJob(room)).to.equal(null)
        })

        it('comes before other trips for the labs', () => {
            // Wrong mineral in an input lab
            labs[0].store.H = 100
            expect(findLabJob(room)).to.include({ resource: 'GH', to: 'c' })
        })
    })

    it('does not stop without hydride to boost with', () => {
        stubCreeps()
        setBatch('G')
        fillForGhodium()
        upgraders = [makeUpgrader(room, 200, 20)]
        runLabs(room)
        expect(labs[2].store.G).to.equal(5)
    })

    describe('simulated for 21000 ticks', () => {
        const market: FixedMarket = {
            ZK: { ask: [90, 5] },
            UL: { ask: [570, 3] },
            H: { ask: [403, 9], average: 400 },
            GH: { average: 1450 },
            energy: { average: 106 },
        }
        const later = (boosts: number[]) => boosts.slice(4)
        const average = (boosts: number[]) => boosts.reduce((a, b) => a + b, 0) / boosts.length

        it('boosts nearly every upgrader with its own hydride, from what it earns', () => {
            const { boosts, game } = simulateLabs({ market: makeFixedMarket(market), ticks: 21000 })
            expect(later(boosts).length).to.be.above(8)
            expect(later(boosts).filter((parts) => parts === 0).length).to.be.below(2)
            expect(average(later(boosts))).to.be.above(10)
            expect(game.market.credits).to.be.above(13000000)
        }).timeout(20000)

        it('sells ghodium and buys hydride while that brings more', () => {
            const { boosts, game } = simulateLabs({
                market: makeFixedMarket({
                    ...market,
                    G: { bid: [1186, 0.7] },
                    GH: { ask: [2104, 0.4], average: 1450 },
                }),
                ticks: 21000,
            })
            const sold = game.market.outgoingTransactions.map((t: any) => t.order.resourceType)
            expect(sold).to.include('G')
            expect(average(later(boosts))).to.be.above(12)
        }).timeout(20000)

        it('never buys back the ghodium it sells', () => {
            const { boosts, game } = simulateLabs({
                market: makeFixedMarket({
                    ...market,
                    G: { ask: [2055, 0.5], bid: [1548, 0.7] },
                }),
                ticks: 21000,
                hydrogen: 1.5,
            })
            expect(game.bought.G ?? 0).to.equal(0)
            expect(average(later(boosts))).to.be.above(10)
        }).timeout(20000)

        it('keeps boosting in the real market, with a hauler that is often busy', () => {
            const { boosts, game } = simulateLabs({
                market: makeRealMarket(1),
                ticks: 21000,
                maxWait: 100,
            })
            expect(average(later(boosts))).to.be.above(9)
            expect(game.market.credits).to.be.above(12000000)
        }).timeout(20000)

        it('goes on boosting after its own hydrogen has run out', () => {
            const { boosts, game } = simulateLabs({
                market: makeRealMarket(1),
                ticks: 30000,
                hydrogenLeft: 0,
            })
            expect(boosts.slice(-10).filter((parts) => parts > 0).length).to.be.above(3)
            expect(game.market.credits).to.be.above(12000000)
        }).timeout(20000)

        it('leaves no hydride unused at a boost when the hauler has hardly any time', () => {
            const { missed } = simulateLabs({
                market: makeFixedMarket(market),
                ticks: 21000,
                maxWait: 600,
            })
            expect(missed).to.equal(0)
        }).timeout(20000)

        it('does nothing when nothing is for sale', () => {
            const { boosts, game } = simulateLabs({
                market: makeFixedMarket({ H: market.H, energy: market.energy }),
                ticks: 3000,
            })
            expect(Math.max(...boosts)).to.equal(0)
            expect(game.market.credits).to.be.at.least(14000000)
        }).timeout(20000)
    })
})
