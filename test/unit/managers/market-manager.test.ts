import { expect } from 'chai'
import { SinonStub, stub } from 'sinon'
import {
    MIN_ORDER_AMOUNT,
    SPARE_AMOUNT,
    findMarketPrice,
    runMarket,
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

        it('keeps a spare stock of the minerals ghodium is made from', () => {
            for (const mineral of [
                RESOURCE_ZYNTHIUM,
                RESOURCE_KEANIUM,
                RESOURCE_UTRIUM,
                RESOURCE_LEMERGIUM,
            ]) {
                market.createOrder.resetHistory()
                sellFromTerminal(terminal(SPARE_AMOUNT + 2000), mineral)
                expect(market.createOrder.firstCall.args[0].totalAmount).to.equal(2000)
            }
        })
    })

    describe('runMarket', () => {
        const base = (name: string, mineralType: MineralConstant, isTerminalOurs = true) => ({
            name,
            controller: { my: true },
            find: (type: number) => (type === FIND_MINERALS ? [{ mineralType }] : []),
            terminal: {
                my: isTerminalOurs,
                room: { name },
                store: { getUsedCapacity: () => 3000 },
            },
        })

        it('sells the mineral each base mines', () => {
            const rooms = { W1N1: base('W1N1', 'O'), W2N1: base('W2N1', 'X') }
            ;(global as any).Game.rooms = rooms
            runMarket()
            const sold = market.createOrder.args.map(([o]) => [o.roomName, o.resourceType])
            expect(sold).to.deep.equal([
                ['W1N1', 'O'],
                ['W2N1', 'X'],
            ])
        })

        it('leaves out a base without a terminal of ours', () => {
            const rooms = {
                W1N1: { ...base('W1N1', 'O'), terminal: undefined },
                W2N1: base('W2N1', 'X', false),
            }
            ;(global as any).Game.rooms = rooms
            runMarket()
            expect(market.createOrder.called).to.equal(false)
        })
    })
})
