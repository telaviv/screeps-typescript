import { restore, stub } from 'sinon'
import { expect } from 'chai'

import * as CreepUtils from '../../../src/utils/creep'
import {
    BATCH_SIZE,
    amountKeptForLabs,
    countReactors,
    findBoostJob,
    findBoostLab,
    findLabJob,
    getLabLayouts,
    runLabs,
} from '../../../src/managers/lab-manager'
import { FixedMarket, makeFixedMarket, makeRealMarket } from './market-model'
import { makeLab, makeRoom, makeUpgrader, simulateLabs } from './lab-simulation'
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

    it('needs a lab within range of two others', () => {
        expect(countReactors(room)).to.equal(1)
        labs[2] = makeLab('c', 5)
        clearAll()
        expect(countReactors(room)).to.equal(0)
        expect(getLabLayouts(room)).to.deep.equal([])
    })

    it('has as many labs react as it can', () => {
        // From one end of the row, labs c and d reach all others. The other pairs leave some out
        const ids = ['a', 'b', 'c', 'd', 'e', 'f']
        const x = [1, 2, 3, 3, 4, 5]
        labs = ids.map((id, i) => makeLab(id, x[i]))
        room = makeRoom(labs)
        clearAll()
        expect(countReactors(room)).to.equal(4)
        expect(getLabLayouts(room).map((layout) => layout.map((lab) => lab.id))).to.deep.equal([
            ['c', 'd', 'a', 'b', 'e', 'f'],
            ['d', 'c', 'a', 'b', 'e', 'f'],
        ])
    })

    describe('with six labs', () => {
        beforeEach(() => {
            stubCreeps()
            labs = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => makeLab(id, 1, { energy: 1000 }))
            room = makeRoom(labs)
            clearAll()
            setBatch('G')
            room.memory.labBatch.labs = labs.map((lab) => lab.id)
        })
        const made = () => labs.slice(2).map((lab) => lab.store.G)

        it('reacts in four at once, as long as the inputs last', () => {
            fillForGhodium()
            runLabs(room)
            expect(made()).to.deep.equal([5, 5, 5, 5])
            expect(room.memory.labBatch.left).to.equal(480)
        })

        it('starts no more reactions than there is input for', () => {
            // As in the game, where the stores only change at the end of the tick
            labs[0].store.UL = 10
            labs[1].store.ZK = 100
            const reactions = labs.slice(2).map((lab) => stub(lab, 'runReaction').returns(OK))
            runLabs(room)
            expect(reactions.filter((reaction) => reaction.called).length).to.equal(2)
        })

        it('makes no more than the batch', () => {
            fillForGhodium()
            room.memory.labBatch.left = 10
            runLabs(room)
            expect(made()).to.deep.equal([5, 5, 0, 0])
        })

        it('lends out one lab for a boost, and goes on in the others', () => {
            fillForGhodium()
            room.terminal.store.GH = 600
            upgraders = [makeUpgrader(room, 200, 20)]
            runLabs(room)
            expect(made()).to.deep.equal([0, 5, 5, 5])
            expect(findBoostJob(room)).to.include({ resource: 'GH', from: 'terminal', to: 'c' })
        })

        it('brings hydride for a boost from the lab that made it', () => {
            labs[3].store.GH = 400
            labs[4].store.GH = 40
            upgraders = [makeUpgrader(room, 200, 20)]
            expect(findBoostJob(room)).to.include({ resource: 'GH', from: 'd', to: 'c' })
            // Not worth a trip
            labs[3].store.GH = 100
            labs[2].store.GH = 100
            expect(findBoostJob(room)).to.equal(null)
        })

        it('empties every lab that holds something else', () => {
            labs[5].store.ZK = 30
            expect(findLabJob(room)).to.include({ resource: 'ZK', from: 'f', to: 'storage' })
        })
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

    it('leaves the labs alone only while the storage is below its floor', () => {
        stubCreeps()
        setBatch('G')
        room.terminal.store.UL = 1000
        const setEnergy = (energy: number) =>
            Object.defineProperty(room.storage.store, 'getUsedCapacity', {
                value: () => energy,
                configurable: true,
            })
        setEnergy(49000)
        expect(findLabJob(room)).to.equal(null)
        // Far below the target of 150000
        setEnergy(51000)
        expect(findLabJob(room)).to.include({ resource: 'UL', to: 'a' })
    })

    it('keeps its mineral for the labs only where there are labs', () => {
        expect(amountKeptForLabs(room)).to.equal(2 * BATCH_SIZE)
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

    it('boosts at RCL 8 only what the controller takes', () => {
        stubCreeps()
        labs[1].store.GH = 600
        const old = makeUpgrader(room, 200, 15)
        const boosts = (work: number, ...others: any[]) => {
            const creep = makeUpgrader(room, 1490, 0, work)
            upgraders = [creep, ...others]
            return findBoostLab(creep) !== null
        }
        expect(boosts(20, makeUpgrader(room, 1000, 20))).to.equal(true)
        room.controller.level = 8
        expect(boosts(15)).to.equal(true)
        // The one it replaces is about to die
        expect(boosts(15, old)).to.equal(true)
        expect(boosts(20)).to.equal(false)
        expect(boosts(15, makeUpgrader(room, 1000, 20))).to.equal(false)
        expect(findBoostJob(room)).to.equal(null)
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

        it('boosts more than twice as many parts with six labs, if it can pay for them', () => {
            const boosted = [3, 6].map((count) => {
                restore()
                const { boosts } = simulateLabs({
                    market: makeFixedMarket(market),
                    ticks: 21000,
                    labs: count,
                    work: 40,
                    // Enough to sell to pay for the other inputs
                    hydrogen: 3,
                })
                return average(later(boosts))
            })
            expect(boosted[1]).to.be.above(2 * boosted[0])
        }).timeout(40000)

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
