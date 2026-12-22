import { expect } from 'chai'
import { SinonStub, restore, stub } from 'sinon'
import * as labManager from '../../../src/managers/lab-manager'
import * as roomUtils from '../../../src/utils/room'
import {
    CREDIT_RESERVE,
    MAX_BUY_PRICE,
    MIN_ORDER_AMOUNT,
    buyForLabs,
    findMarketPrice,
    sellFromTerminal,
} from '../../../src/managers/market-manager'

describe('market-manager', () => {
    let market: {
        credits: number
        orders: Record<string, Partial<Order>>
        getHistory: SinonStub
        createOrder: SinonStub
        extendOrder: SinonStub
        changeOrderPrice: SinonStub
        cancelOrder: SinonStub
    }

    const day = (avgPrice: number, volume: number) => ({ avgPrice, volume })
    const terminal = (amount: number) =>
        ({
            room: { name: 'W57S37' },
            store: { getUsedCapacity: () => amount },
        } as unknown as StructureTerminal)
    const sellOrder = (price: number, remainingAmount: number) => ({
        id: 'order1',
        type: ORDER_SELL,
        resourceType: RESOURCE_HYDROGEN,
        roomName: 'W57S37',
        price,
        remainingAmount,
    })

    beforeEach(() => {
        market = {
            credits: 1000000,
            orders: {},
            getHistory: stub().returns([day(400, 1000)]),
            createOrder: stub().returns(OK),
            extendOrder: stub().returns(OK),
            changeOrderPrice: stub().returns(OK),
            cancelOrder: stub().returns(OK),
        }
        ;(global as any).Game = { ...(global as any).Game, market, time: 100 }
    })

    describe('buyForLabs', () => {
        let deal: SinonStub
        let offers: any[]
        let room: any

        beforeEach(() => {
            deal = stub().returns(OK)
            offers = [
                { id: 'dear', price: 120, amount: 5000, roomName: 'W1N1' },
                { id: 'cheap', price: 90, amount: 5000, roomName: 'W1N1' },
                { id: 'scrap', price: 10, amount: 99, roomName: 'W1N1' },
            ]
            Object.assign(market, {
                credits: CREDIT_RESERVE + 1000000,
                deal,
                getAllOrders: () => offers,
                calcTransactionCost: (amount: number) => amount,
            })
            room = { name: 'W57S37', terminal: { cooldown: 0, store: { energy: 2000 } } }
            stub(labManager, 'isMakingCompounds').returns(true)
            stub(labManager, 'findAmountToBuy').callsFake((_, input) => (input === 'ZK' ? 700 : 0))
            stub(roomUtils, 'getMineral').returns(null as any)
        })

        afterEach(() => restore())

        it('takes the cheapest offer that is worth a deal', () => {
            expect(buyForLabs(room)).to.equal(true)
            expect(deal.args).to.deep.equal([['cheap', 700, 'W57S37']])
        })

        it('keeps the credit reserve', () => {
            market.credits = CREDIT_RESERVE + 90 * 200
            buyForLabs(room)
            expect(deal.firstCall.args[1]).to.equal(200)
            market.credits = CREDIT_RESERVE - 1
            expect(buyForLabs(room)).to.equal(false)
        })

        it('does not pay more than its limit', () => {
            offers = [{ id: 'x', price: MAX_BUY_PRICE.ZK + 1, amount: 5000, roomName: 'W1N1' }]
            expect(buyForLabs(room)).to.equal(false)
        })

        it('needs the energy for transport', () => {
            room.terminal.store.energy = 699
            expect(buyForLabs(room)).to.equal(false)
        })

        it('does not buy a mineral it can still mine', () => {
            ;(labManager.findAmountToBuy as SinonStub).callsFake((_, i) => (i === 'H' ? 700 : 0))
            const mineral = { mineralType: 'H', mineralAmount: 1000 }
            ;(roomUtils.getMineral as SinonStub).returns(mineral)
            expect(buyForLabs(room)).to.equal(false)
            mineral.mineralAmount = 0
            expect(buyForLabs(room)).to.equal(true)
        })
    })

    describe('findMarketPrice', () => {
        it('averages the last 3 days, weighted by volume', () => {
            // (300 x 2 + 400 + 500) / 4; the first day is too old to count
            market.getHistory.returns([day(1000, 5), day(300, 2), day(400, 1), day(500, 1)])
            expect(findMarketPrice(RESOURCE_HYDROGEN)).to.equal(375)
        })

        it('has no price without trades', () => {
            market.getHistory.returns([])
            expect(findMarketPrice(RESOURCE_HYDROGEN)).to.equal(null)
        })
    })

    describe('sellFromTerminal', () => {
        it('puts all the terminal holds on sale at the market price', () => {
            sellFromTerminal(terminal(11000), RESOURCE_HYDROGEN)
            expect(market.createOrder.firstCall.args[0]).to.deep.equal({
                type: ORDER_SELL,
                resourceType: RESOURCE_HYDROGEN,
                price: 400,
                totalAmount: 11000,
                roomName: 'W57S37',
            })
        })

        it('sells only as much as the credits pay the fee for', () => {
            // 12,000 credits pay the 20 credit fee of 600 units at 400
            market.credits = 12000
            sellFromTerminal(terminal(11000), RESOURCE_HYDROGEN)
            expect(market.createOrder.firstCall.args[0].totalAmount).to.equal(600)
        })

        it('adds what came in since to the order', () => {
            market.orders.order1 = sellOrder(400, 3000)
            sellFromTerminal(terminal(5000), RESOURCE_HYDROGEN)
            expect(market.extendOrder.calledOnceWith('order1', 2000)).to.equal(true)
            expect(market.createOrder.called).to.equal(false)
        })

        it('waits until enough has come in', () => {
            market.orders.order1 = sellOrder(400, 3000)
            sellFromTerminal(terminal(3000 + MIN_ORDER_AMOUNT - 1), RESOURCE_HYDROGEN)
            expect(market.extendOrder.called).to.equal(false)
        })

        it('moves the price once the market has moved away, and adds no more that time', () => {
            market.orders.order1 = sellOrder(400, 3000)
            market.getHistory.returns([day(420, 1000)])
            sellFromTerminal(terminal(5000), RESOURCE_HYDROGEN)
            expect(market.changeOrderPrice.calledOnceWith('order1', 420)).to.equal(true)
            expect(market.extendOrder.called).to.equal(false)
        })

        it('leaves the price alone while the market is close to it', () => {
            market.orders.order1 = sellOrder(400, 3000)
            market.getHistory.returns([day(405, 1000)])
            sellFromTerminal(terminal(3000), RESOURCE_HYDROGEN)
            expect(market.changeOrderPrice.called).to.equal(false)
        })

        it('replaces a sold out order', () => {
            market.orders.order1 = sellOrder(400, 0)
            sellFromTerminal(terminal(2000), RESOURCE_HYDROGEN)
            expect(market.cancelOrder.calledOnceWith('order1')).to.equal(true)
            expect(market.createOrder.firstCall.args[0].totalAmount).to.equal(2000)
        })
    })
})
