import { Price, Prices, getRecipes } from 'managers/lab-planner'

/** Units a price has to hold for: about a batch */
const PRICE_AMOUNT = 500
/** Orders for less than this are not worth a deal */
export const MIN_DEAL_AMOUNT = 100
/** Reading all orders takes a lot of CPU, so prices are kept this many ticks */
const PRICES_TTL = 300
/** Days of trades that energy is valued by */
const ENERGY_PRICE_DAYS = 5
/** Units the energy for transport is worked out for: it is rounded up, so not for a single one */
const TRANSPORT_SAMPLE = 1000

/** Another player's order, with what a unit costs or brings here: transport is paid by who deals */
export interface Offer {
    order: Order
    /** Credits per unit, with the energy for transport at its market price */
    price: number
}

const cached = new Map<string, { time: number; prices: Prices }>()

/** What a unit of energy is worth in credits: its average price */
export function getEnergyPrice(): number {
    return averageOverDays(RESOURCE_ENERGY, ENERGY_PRICE_DAYS) ?? 0
}

/** Energy to transport a unit between two rooms, which the one who deals pays */
export function transportEnergy(from: string, to: string): number {
    return Game.market.calcTransactionCost(TRANSPORT_SAMPLE, from, to) / TRANSPORT_SAMPLE
}

/** Orders other players have in the market that are big enough to deal with, best for a room first */
export function findOffers(
    type: ORDER_BUY | ORDER_SELL,
    resourceType: ResourceConstant,
    roomName: string,
): Offer[] {
    return toOffers(type, Game.market.getAllOrders({ type, resourceType }), roomName)
}

function toOffers(type: string, orders: Order[], roomName: string): Offer[] {
    const energyPrice = getEnergyPrice()
    const sign = type === ORDER_SELL ? 1 : -1
    return orders
        .filter(isUsable)
        .map((order) => ({
            order,
            price:
                order.price +
                sign * energyPrice * transportEnergy(roomName, order.roomName ?? roomName),
        }))
        .sort((a, b) => sign * (a.price - b.price))
}

function isUsable(order: Order): boolean {
    return order.amount >= MIN_DEAL_AMOUNT && !!order.roomName && !Game.market.orders[order.id]
}

/** The price per unit for PRICE_AMOUNT units, or undefined if the offers hold fewer */
function averagePrice(offers: Offer[]): number | undefined {
    let left = PRICE_AMOUNT
    let credits = 0
    for (const { order, price } of offers) {
        const amount = Math.min(order.amount, left)
        credits += amount * price
        left -= amount
        if (left <= 0) {
            return credits / PRICE_AMOUNT
        }
    }
    return undefined
}

/** Prices of all minerals and compounds for a room, at most PRICES_TTL ticks old */
export function getPrices(roomName: string): Prices {
    const known = cached.get(roomName)
    if (known && Game.time >= known.time && Game.time - known.time < PRICES_TTL) {
        return known.prices
    }
    const recipes = getRecipes()
    const wanted = new Set<string>([...Object.keys(recipes), ...Object.values(recipes).flat()])
    const orders: Record<string, Record<string, Order[]>> = {}
    for (const order of Game.market.getAllOrders()) {
        if (wanted.has(order.resourceType)) {
            const sides = (orders[order.resourceType] ??= { [ORDER_BUY]: [], [ORDER_SELL]: [] })
            sides[order.type].push(order)
        }
    }
    const prices: Record<string, Price> = {}
    for (const resource of Object.keys(orders)) {
        const sides = orders[resource]
        prices[resource] = {
            buy: averagePrice(toOffers(ORDER_SELL, sides[ORDER_SELL], roomName)),
            sell: averagePrice(toOffers(ORDER_BUY, sides[ORDER_BUY], roomName)),
        }
    }
    cached.set(roomName, { time: Game.time, prices })
    return prices
}

export function clearPrices(): void {
    cached.clear()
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
