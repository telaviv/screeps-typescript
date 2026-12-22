import { Price, Prices, getRecipes } from 'managers/lab-planner'

/** Units a price has to hold for: about a batch */
const PRICE_AMOUNT = 500
/** Orders for less than this are not worth a deal */
export const MIN_DEAL_AMOUNT = 100
/** Reading all orders takes a lot of CPU, so prices are kept this many ticks */
const PRICES_TTL = 300

let cached: { time: number; prices: Prices } | undefined

/** Orders other players have in the market that are big enough to deal with, best price first */
export function findOrders(type: ORDER_BUY | ORDER_SELL, resourceType: ResourceConstant): Order[] {
    return sortOrders(type, Game.market.getAllOrders({ type, resourceType }).filter(isUsable))
}

function isUsable(order: Order): boolean {
    return order.amount >= MIN_DEAL_AMOUNT && !!order.roomName && !Game.market.orders[order.id]
}

function sortOrders(type: string, orders: Order[]): Order[] {
    return orders.sort((a, b) => (type === ORDER_SELL ? a.price - b.price : b.price - a.price))
}

/** The price per unit for PRICE_AMOUNT units, or undefined if the orders hold fewer */
function averagePrice(orders: Order[]): number | undefined {
    let left = PRICE_AMOUNT
    let credits = 0
    for (const order of orders) {
        const amount = Math.min(order.amount, left)
        credits += amount * order.price
        left -= amount
        if (left <= 0) {
            return credits / PRICE_AMOUNT
        }
    }
    return undefined
}

/** Prices of all minerals and compounds, at most PRICES_TTL ticks old */
export function getPrices(): Prices {
    if (cached && Game.time >= cached.time && Game.time - cached.time < PRICES_TTL) {
        return cached.prices
    }
    const recipes = getRecipes()
    const wanted = new Set<string>([...Object.keys(recipes), ...Object.values(recipes).flat()])
    const orders: Record<string, Record<string, Order[]>> = {}
    for (const order of Game.market.getAllOrders()) {
        if (wanted.has(order.resourceType) && isUsable(order)) {
            const sides = (orders[order.resourceType] ??= { [ORDER_BUY]: [], [ORDER_SELL]: [] })
            sides[order.type].push(order)
        }
    }
    const prices: Record<string, Price> = {}
    for (const resource of Object.keys(orders)) {
        const sides = orders[resource]
        prices[resource] = {
            buy: averagePrice(sortOrders(ORDER_SELL, sides[ORDER_SELL])),
            sell: averagePrice(sortOrders(ORDER_BUY, sides[ORDER_BUY])),
        }
    }
    cached = { time: Game.time, prices }
    return cached.prices
}

export function clearPrices(): void {
    cached = undefined
}

/** The average price over the last days of trades, weighted by volume. Null without trades. */
export function averageOverDays(resource: MarketResourceConstant, days: number): number | null {
    const history = Game.market.getHistory(resource)
    // The game returns an object instead of a list for resources without trades
    const last = (Array.isArray(history) ? history : []).slice(-days)
    const volume = last.reduce((sum, day) => sum + day.volume, 0)
    if (volume === 0) {
        return null
    }
    return last.reduce((sum, day) => sum + day.avgPrice * day.volume, 0) / volume
}
