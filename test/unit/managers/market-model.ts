import * as fs from 'fs'
import * as path from 'path'

/* eslint-disable @typescript-eslint/no-explicit-any */

/** A market for the simulation: offers that come and go, and the prices of past days */
export interface MarketModel {
    /** Called every tick before anything trades */
    tick(time: number): void
    orders(filter?: { type?: string; resourceType?: string }): any[]
    history(resource: string): { avgPrice: number; volume: number }[]
    /** What hydrogen sells for now */
    hydrogenPrice(): number
}

/** One side of a fixed market: the price, and units that come in per tick */
type Side = [price: number, perTick: number]
export type FixedMarket = Record<string, { ask?: Side; bid?: Side; average?: number }>

/** A market in which prices never change, to test one situation at a time */
export function makeFixedMarket(market: FixedMarket): MarketModel {
    const orders: any[] = []
    for (const [resourceType, { ask, bid }] of Object.entries(market)) {
        for (const [type, side] of [
            [ORDER_SELL, ask],
            [ORDER_BUY, bid],
        ] as const) {
            if (side) {
                const id = `${type}-${resourceType}`
                const roomName = 'W2N2'
                orders.push({
                    id,
                    type,
                    resourceType,
                    price: side[0],
                    amount: 1000,
                    roomName,
                    side,
                })
            }
        }
    }
    return {
        tick: () => orders.forEach((o) => (o.amount = Math.min(o.amount + o.side[1], 10000))),
        orders: (filter = {}) =>
            orders.filter(
                (o) =>
                    (!filter.type || o.type === filter.type) &&
                    (!filter.resourceType || o.resourceType === filter.resourceType),
            ),
        history: (resource) => [
            {
                volume: 1000,
                avgPrice: market[resource]?.average ?? market[resource]?.ask?.[0] ?? 100,
            },
        ],
        hydrogenPrice: () => 400,
    }
}

/** Average price, standard deviation, units and number of trades of a day */
type Day = [average: number, deviation: number, volume: number, trades: number] | null
interface MarketData {
    days: Record<string, Day[]>
    /** Best offers on the day the data was fetched, as price and amount */
    book: Record<string, { sell: [number, number][]; buy: [number, number][] }>
}

/** At about 4 seconds a tick */
export const TICKS_PER_DAY = 21600
/** Most offers a day for a resource: the market for some has thousands, which only take time */
const MAX_OFFERS = 40
/** Longest that an offer stays before someone else takes it */
const OFFER_TICKS = 10000

/** Random numbers between 0 and 1 that are the same on every run (mulberry32) */
export function makeRandom(seed: number): () => number {
    let state = seed
    return () => {
        state = (state + 0x6d2b79f5) | 0
        let t = Math.imul(state ^ (state >>> 15), 1 | state)
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
}

/**
 * A market made from 14 days of the real one on shard1 (market-data.json), over and over. What is
 * known of a day is the average price, how far trades were from it, and how many there were. So
 * half of a day's trades become offers to buy from, at or above the average, and half become
 * offers to sell to, at or below it. Each is gone once it is used up or someone else takes it.
 * Behind them stand the offers of the day the data was fetched, which are filled up once a day.
 */
export function makeRealMarket(seed: number): MarketModel {
    const file = path.join(__dirname, '../../fixtures/market-data.json')
    const data: MarketData = JSON.parse(fs.readFileSync(file, 'utf8'))
    const random = makeRandom(seed)
    const byResource: Record<string, any[]> = {}
    let start: number | undefined
    let day = 0
    let nextId = 0
    const dayOf = (resource: string, index: number): Day => {
        const days = data.days[resource] ?? []
        return days.length ? days[index % days.length] : null
    }
    /** The size of a normally distributed number, without its sign */
    const deviation = () =>
        Math.abs(Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random()))

    const startDay = (time: number) => {
        for (const [resourceType, book] of Object.entries(data.book)) {
            if (resourceType === RESOURCE_ENERGY) {
                continue
            }
            const list: any[] = []
            const add = (type: string, price: number, amount: number, from: number, to: number) => {
                const id = `${nextId++}`
                const order = { id, type, resourceType, price, amount, roomName: 'W2N2' }
                list.push(Object.assign(order, { from, to }))
            }
            for (const type of [ORDER_SELL, ORDER_BUY] as const) {
                book[type].forEach(([price, amount]) =>
                    add(type, price, amount, time, time + TICKS_PER_DAY),
                )
            }
            const today = dayOf(resourceType, day)
            if (today) {
                const [average, spread, volume, trades] = today
                for (let i = 0; i < Math.min(trades, MAX_OFFERS); i++) {
                    const isSell = i % 2 === 0
                    const away = spread * deviation() * (isSell ? 1 : -1)
                    const from = time + Math.floor(random() * TICKS_PER_DAY)
                    add(
                        isSell ? ORDER_SELL : ORDER_BUY,
                        Math.max(average + away, average / 10),
                        Math.ceil(volume / trades),
                        from,
                        from + Math.ceil(random() * OFFER_TICKS),
                    )
                }
            }
            // Offers of yesterday that are still there
            const old = (byResource[resourceType] ?? []).filter((o) => o.to > time)
            byResource[resourceType] = [...old, ...list]
        }
    }
    let now = 0
    return {
        tick: (time) => {
            now = time
            start ??= time
            if ((time - start) % TICKS_PER_DAY === 0) {
                day = Math.floor((time - start) / TICKS_PER_DAY)
                startDay(time)
            }
        },
        orders: (filter = {}) =>
            (filter.resourceType
                ? byResource[filter.resourceType] ?? []
                : Object.values(byResource).flat()
            ).filter(
                (o) =>
                    o.amount > 0 &&
                    o.from <= now &&
                    o.to > now &&
                    (!filter.type || o.type === filter.type),
            ),
        history: (resource) => {
            const last: { avgPrice: number; volume: number }[] = []
            for (let i = day + 1; i <= day + 14; i++) {
                const known = dayOf(resource, i)
                if (known) {
                    last.push({ avgPrice: known[0], volume: known[2] })
                }
            }
            return last
        },
        hydrogenPrice: () => dayOf(RESOURCE_HYDROGEN, day)?.[0] ?? 0,
    }
}
