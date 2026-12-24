import { SinonStub, restore, stub } from 'sinon'
import { expect } from 'chai'

import * as CreepUtils from '../../../src/utils/creep'
import * as labManager from '../../../src/managers/lab-manager'
import {
    CREDIT_RESERVE,
    STARTING_BUDGET,
    getBudget,
    recordSales,
} from '../../../src/managers/lab-funds'
import { DEAL_PRICE, DEAL_STOCK, tradeForLabs } from '../../../src/managers/lab-trades'
import { clearPrices, getPrices } from '../../../src/managers/market-prices'
import { clearAll } from '../../../src/utils/time-cache'
import { makeStore } from './lab-simulation'

/* eslint-disable @typescript-eslint/no-explicit-any */

describe('trading for the labs', () => {
    let orders: any[]
    let market: any
    let room: any
    let deal: SinonStub

    const offer = (type: string, resourceType: string, price: number, amount = 5000) => ({
        id: `${type}-${resourceType}-${price}`,
        type,
        resourceType,
        price,
        amount,
        roomName: 'W2N2',
    })

    beforeEach(() => {
        deal = stub().returns(OK)
        orders = []
        market = {
            credits: CREDIT_RESERVE + 9000000,
            orders: {},
            outgoingTransactions: [],
            getAllOrders: ({ type, resourceType }: any = {}) =>
                orders.filter(
                    (o) =>
                        (!type || o.type === type) &&
                        (!resourceType || o.resourceType === resourceType),
                ),
            // Energy has no price, so that transport costs nothing, unless a test sets one
            getHistory: (resource: string) =>
                resource === 'energy' ? [] : [{ avgPrice: 1000, volume: 10 }],
            calcTransactionCost: (amount: number, _: string, to: string) =>
                to === 'W9N9' ? amount * 0.1 : amount,
            deal,
        }
        ;(global as any).Game = { ...(global as any).Game, market, time: 5000 }
        ;(global as any).Memory = { labFunds: { budget: 300000, time: 4000 } }
        room = {
            name: 'W1N1',
            memory: {
                labPlan: {
                    hydrideTarget: 1200,
                    buysHydride: false,
                    maxHydridePrice: 2500,
                    keepCredits: 0,
                    keep: [],
                },
            },
            storage: { store: makeStore() },
            terminal: { cooldown: 0, store: makeStore({ energy: 5000 }) },
            find: () => [],
        }
        stub(CreepUtils, 'getCreeps').returns([])
        clearAll()
        clearPrices()
    })

    afterEach(() => restore())

    const setBatch = (maxPrices: any) =>
        (room.memory.labBatch = { product: 'G', left: 500, labs: [], lastReaction: 0, maxPrices })

    it('buys the ingredients of this batch and the next from the cheapest offer', () => {
        orders = [offer('sell', 'ZK', 95), offer('sell', 'ZK', 90), offer('sell', 'ZK', 10, 99)]
        setBatch({ ZK: 100 })
        room.terminal.store.ZK = 200
        expect(tradeForLabs(room)).to.equal(true)
        expect(deal.args).to.deep.equal([['sell-ZK-90', 800, 'W1N1']])
        expect(getBudget()).to.equal(300000 - 800 * 90)
    })

    it('pays no more than planned for ingredients', () => {
        orders = [offer('sell', 'ZK', 2000)]
        setBatch({ ZK: 100 })
        expect(tradeForLabs(room)).to.equal(false)
    })

    it('stays within the budget for everyday buying, and above the reserve', () => {
        orders = [offer('sell', 'ZK', 1000)]
        setBatch({ ZK: 1000 })
        tradeForLabs(room)
        expect(deal.lastCall.args[1]).to.equal(300)
        market.credits = CREDIT_RESERVE + 150000
        ;(global as any).Memory.labFunds.budget = 300000
        tradeForLabs(room)
        expect(deal.lastCall.args[1]).to.equal(150)
        market.credits = CREDIT_RESERVE - 1
        expect(tradeForLabs(room)).to.equal(false)
    })

    it('buys what it needs for a batch to sell before the budget has the credits', () => {
        // No usual prices, so no deals
        market.getHistory = () => ({})
        orders = [offer('sell', 'ZK', 90)]
        setBatch({ ZK: 100 })
        ;(global as any).Memory.labFunds.budget = 1000
        expect(tradeForLabs(room)).to.equal(false)
        room.memory.labBatch.isForSale = true
        tradeForLabs(room)
        expect(deal.args).to.deep.equal([['sell-ZK-90', 1000, 'W1N1']])
        expect(getBudget()).to.equal(1000 - 90000)
        // Nothing else is bought until that is paid back
        orders = [offer('sell', 'GH', 2000)]
        room.memory.labPlan.buysHydride = true
        expect(tradeForLabs(room)).to.equal(false)
        orders = [offer('sell', 'ZK', 90)]
        market.credits = CREDIT_RESERVE
        expect(tradeForLabs(room)).to.equal(false)
    })

    it('buys only what the terminal has the energy to transport', () => {
        orders = [offer('sell', 'ZK', 90)]
        setBatch({ ZK: 100 })
        room.terminal.store.energy = 400
        tradeForLabs(room)
        expect(deal.lastCall.args[1]).to.equal(400)
        room.terminal.store.energy = 99
        expect(tradeForLabs(room)).to.equal(false)
    })

    it('buys hydride when the plan says so', () => {
        orders = [offer('sell', 'GH', 2000)]
        expect(tradeForLabs(room)).to.equal(false)
        room.memory.labPlan.buysHydride = true
        tradeForLabs(room)
        expect(deal.args).to.deep.equal([['sell-GH-2000', 150, 'W1N1']])
    })

    it('buys hydride only with what the next batch does not need', () => {
        orders = [offer('sell', 'GH', 1000)]
        market.getHistory = () => ({})
        Object.assign(room.memory.labPlan, { buysHydride: true, keepCredits: 100000 })
        tradeForLabs(room)
        expect(deal.lastCall.args[1]).to.equal(200)
        room.memory.labPlan.keepCredits = 400000
        ;(global as any).Memory.labFunds.budget = 300000
        expect(tradeForLabs(room)).to.equal(false)
    })

    it('buys a stock of what is far below its usual price from spare credits', () => {
        ;(global as any).Memory.labFunds.budget = 0
        orders = [offer('sell', 'GH', 1000 * DEAL_PRICE + 1)]
        expect(tradeForLabs(room)).to.equal(false)
        orders = [offer('sell', 'GH', 1000 * DEAL_PRICE)]
        room.terminal.store.GH = DEAL_STOCK - 1200
        tradeForLabs(room)
        expect(deal.lastCall.args[1]).to.equal(1200)
        expect((global as any).Memory.labFunds.budget).to.equal(0)
        room.terminal.store.GH = DEAL_STOCK
        expect(tradeForLabs(room)).to.equal(false)
        // Without upgraders to boost there is no use for it
        room.terminal.store.GH = 0
        room.memory.labPlan.hydrideTarget = 0
        expect(tradeForLabs(room)).to.equal(false)
    })

    it('sells compounds to the best buyer unless the plan needs them or it makes a loss', () => {
        // No usual prices, so no deals
        market.getHistory = () => ({})
        orders = [
            offer('buy', 'G', 900, 300),
            offer('buy', 'G', 800),
            offer('sell', 'ZK', 1000),
            offer('sell', 'UL', 1000),
        ]
        room.terminal.store.G = 500
        expect(tradeForLabs(room)).to.equal(false)
        orders[2].price = 90
        orders[3].price = 570
        clearPrices()
        room.memory.labPlan.keep = ['G']
        expect(tradeForLabs(room)).to.equal(false)
        room.memory.labPlan.keep = []
        tradeForLabs(room)
        expect(deal.args).to.deep.equal([['buy-G-900', 300, 'W1N1']])
    })

    it('never sells what boosts are made from, nor minerals', () => {
        orders = ['GH', 'ZK', 'UL', 'H'].map((resource) => offer('buy', resource, 9000))
        orders.push(...['Z', 'K', 'U', 'L', 'G', 'H'].map((r) => offer('sell', r, 1)))
        Object.assign(room.terminal.store, { GH: 3000, ZK: 3000, UL: 3000, H: 3000 })
        expect(tradeForLabs(room)).to.equal(false)
    })

    it('waits for the terminal and for a plan', () => {
        orders = [offer('sell', 'ZK', 90)]
        setBatch({ ZK: 100 })
        room.terminal.cooldown = 5
        expect(tradeForLabs(room)).to.equal(false)
        room.terminal.cooldown = 0
        delete room.memory.labPlan
        expect(tradeForLabs(room)).to.equal(false)
    })

    describe('budget', () => {
        const sale = (time: number, type: string) => ({
            time,
            amount: 10,
            order: { type, price: 100 },
        })

        it('counts every sale once, less the fee of own orders', () => {
            market.outgoingTransactions = [sale(5000, 'buy'), sale(4000, 'sell'), sale(3999, 'buy')]
            Game.time = 5001
            recordSales()
            recordSales()
            expect(getBudget()).to.be.closeTo(300000 + 1000 + 950, 0.01)
        })

        it('does not count what was sent without an order', () => {
            market.outgoingTransactions = [{ time: 4500, amount: 10 }]
            recordSales()
            expect(getBudget()).to.equal(300000)
        })

        it('starts with enough for the first ingredients', () => {
            delete (global as any).Memory.labFunds
            expect(getBudget()).to.equal(STARTING_BUDGET)
        })
    })

    describe('energy for transport', () => {
        const near = (type: string, resourceType: string, price: number) => ({
            ...offer(type, resourceType, price),
            roomName: 'W9N9',
        })

        beforeEach(() => {
            market.getHistory = (resource: string) =>
                resource === 'energy' ? [{ avgPrice: 100, volume: 10 }] : []
        })

        it('is part of the prices the plan is made with', () => {
            orders = [offer('sell', 'ZK', 100), offer('buy', 'G', 1500)]
            expect(getPrices('W1N1').ZK?.buy).to.equal(200)
            expect(getPrices('W1N1').G?.sell).to.equal(1400)
        })

        it('makes a nearby offer better than a cheaper one far away', () => {
            orders = [offer('sell', 'ZK', 100), near('sell', 'ZK', 150)]
            setBatch({ ZK: 170 })
            tradeForLabs(room)
            expect(deal.lastCall.args[0]).to.equal('sell-ZK-150')
            // Only the credits come out of the budget
            expect(getBudget()).to.equal(300000 - 1000 * 150)
        })

        it('counts towards the most to pay', () => {
            orders = [offer('sell', 'ZK', 100)]
            setBatch({ ZK: 199 })
            expect(tradeForLabs(room)).to.equal(false)
            setBatch({ ZK: 200 })
            expect(tradeForLabs(room)).to.equal(true)
        })

        it('makes a nearby buyer better than one who pays more far away', () => {
            orders = [
                offer('buy', 'G', 1500),
                near('buy', 'G', 1450),
                offer('sell', 'ZK', 90),
                offer('sell', 'UL', 570),
            ]
            room.terminal.store.G = 500
            tradeForLabs(room)
            expect(deal.args).to.deep.equal([['buy-G-1450', 500, 'W1N1']])
        })

        it('is worked out for each room', () => {
            orders = [near('sell', 'ZK', 100)]
            expect(getPrices('W1N1').ZK?.buy).to.equal(110)
            market.calcTransactionCost = (amount: number) => amount
            expect(getPrices('W2N2').ZK?.buy).to.equal(200)
        })
    })

    it('reads the price of a batch, over several orders and without own ones', () => {
        orders = [
            offer('sell', 'ZK', 100, 250),
            offer('sell', 'ZK', 200, 250),
            offer('sell', 'UL', 5),
        ]
        orders.push(offer('sell', 'X', 50, 499))
        market.orders = { 'sell-UL-5': {} }
        expect(getPrices('W1N1').ZK).to.deep.equal({ buy: 150, sell: undefined })
        expect(getPrices('W1N1').UL?.buy).to.equal(undefined)
        expect(getPrices('W1N1').X?.buy).to.equal(undefined)
    })

    it('counts what haulers carry as stock', () => {
        room.terminal.store.GH = 100
        ;(CreepUtils.getCreeps as SinonStub).callsFake((role) =>
            role === 'energy-hauler' ? [{ store: { GH: 500 } }] : [],
        )
        expect(labManager.countStock(room, 'GH')).to.equal(600)
    })
})
