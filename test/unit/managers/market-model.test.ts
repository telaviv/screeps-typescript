import { expect } from 'chai'

import { TICKS_PER_DAY, makeRealMarket } from './market-model'

describe('model of the real market', () => {
    const best = (market: ReturnType<typeof makeRealMarket>, type: string, resourceType: string) =>
        market
            .orders({ type, resourceType })
            .map((order) => order.price)
            .sort((a, b) => (type === ORDER_SELL ? a - b : b - a))[0]
    /** Goes through some days, and calls check four times a day */
    const run = (seed: number, days: number, check: (market: any) => void) => {
        const market = makeRealMarket(seed)
        for (let time = 0; time < days * TICKS_PER_DAY; time += TICKS_PER_DAY / 4) {
            market.tick(time)
            check(market)
        }
    }

    it('has prices that change, and are the same on every run with a seed', () => {
        const prices = (seed: number) => {
            const seen: number[] = []
            run(seed, 14, (market) => seen.push(best(market, ORDER_SELL, 'UL')))
            return seen
        }
        expect(prices(1)).to.deep.equal(prices(1))
        expect(prices(1)).to.not.deep.equal(prices(2))
        expect(new Set(prices(1)).size).to.be.above(10)
    })

    it('stays near the prices paid on the last day of the data', () => {
        const seen: Record<string, number[]> = { UL: [], ZK: [] }
        for (let seed = 1; seed <= 5; seed++) {
            run(seed, 14, (market) => {
                for (const resource of Object.keys(seen)) {
                    seen[resource].push(best(market, ORDER_SELL, resource))
                }
            })
        }
        const lastDays = (prices: number[]) => {
            const last = prices.filter((_, i) => i % 56 >= 52)
            return last.reduce((a, b) => a + b, 0) / last.length
        }
        // Bought that day at 572 and 92
        expect(lastDays(seen.UL)).to.be.within(500, 650)
        expect(lastDays(seen.ZK)).to.be.within(80, 105)
    })

    it('does not refill an offer that is used up on the same day', () => {
        const market = makeRealMarket(1)
        market.tick(0)
        const count = () => market.orders({ type: ORDER_SELL, resourceType: 'UL' }).length
        const before = count()
        market.orders({ type: ORDER_SELL, resourceType: 'UL' })[0].amount = 0
        market.tick(1)
        expect(count()).to.be.at.most(before)
        expect(market.orders({ type: ORDER_SELL, resourceType: 'UL' })[0].amount).to.be.above(0)
    })

    it('knows only the prices of the past 14 days', () => {
        run(1, 3, (market) => expect(market.history('UL').length).to.equal(14))
        const market = makeRealMarket(1)
        market.tick(0)
        const first = market.history('UL')
        market.tick(TICKS_PER_DAY)
        expect(market.history('UL').slice(0, 13)).to.deep.equal(first.slice(1))
    })
})
