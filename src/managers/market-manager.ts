import * as Logger from 'utils/logger'
import { findMyRooms, getMineral } from 'utils/room'
import { amountKeptForLabs } from 'managers/lab-manager'
import { averageOverDays } from 'managers/market-prices'
import { wrap } from 'utils/profiling'

/** Ticks between looks at the market */
export const MARKET_INTERVAL = 100
/**
 * Minerals ghodium is made from. A base that mines one keeps SPARE_AMOUNT of it, in case the labs
 * cannot buy what they need.
 */
const SPARE_MINERALS: ResourceConstant[] = [
    RESOURCE_ZYNTHIUM,
    RESOURCE_KEANIUM,
    RESOURCE_UTRIUM,
    RESOURCE_LEMERGIUM,
]
export const SPARE_AMOUNT = 10000
/** Days of market history the price is averaged over */
export const PRICE_DAYS = 3
/** How far an order's price may drift from the market price before it is moved */
export const PRICE_TOLERANCE = 0.02
/** Fewest units put on sale at once: fewer are left for the next look */
export const MIN_ORDER_AMOUNT = 500

/**
 * The market price of a resource: the average price of the last PRICE_DAYS days of trades,
 * weighted by volume. Null with no trades to go by.
 */
export function findMarketPrice(resource: ResourceConstant): number | null {
    const price = averageOverDays(resource, PRICE_DAYS)
    return price === null ? null : Math.round(price * 1000) / 1000
}

/** How much of its mineral a room's terminal keeps instead of selling it */
function findAmountToKeep(room: Room, resource: ResourceConstant): number {
    const spare = SPARE_MINERALS.includes(resource) ? SPARE_AMOUNT : 0
    return Math.max(spare, amountKeptForLabs(room))
}

/**
 * Keeps one sell order for a resource in a terminal, at the market price, for all of it the
 * terminal holds above what it keeps (see findAmountToKeep). An order is only as big as the
 * credits pay the fee for, 5% of its value: the rest waits for the credits the sales bring.
 */
export function sellFromTerminal(terminal: StructureTerminal, resource: ResourceConstant): void {
    const roomName = terminal.room.name
    const price = findMarketPrice(resource)
    if (price === null) {
        Logger.warning('market:sell:no-price', roomName, resource)
        return
    }
    let order = Object.values(Game.market.orders).find(
        (o) => o.type === ORDER_SELL && o.resourceType === resource && o.roomName === roomName,
    )
    if (order && order.remainingAmount === 0) {
        logResult('market:sell:cancel', Game.market.cancelOrder(order.id), roomName, resource)
        order = undefined
    }
    if (order && Math.abs(order.price - price) / price > PRICE_TOLERANCE) {
        // A higher price charges a fee too, so the order grows on the next look
        const err = Game.market.changeOrderPrice(order.id, price)
        logResult('market:sell:price', err, roomName, resource, order.price, price)
        return
    }
    const forSale =
        terminal.store.getUsedCapacity(resource) - findAmountToKeep(terminal.room, resource)
    const unsold = forSale - (order?.remainingAmount ?? 0)
    const affordable = Math.floor(Game.market.credits / (price * MARKET_FEE))
    const amount = Math.min(unsold, affordable)
    if (amount < MIN_ORDER_AMOUNT) {
        return
    }
    if (order) {
        const err = Game.market.extendOrder(order.id, amount)
        logResult('market:sell:extend', err, roomName, resource, amount, price)
        return
    }
    const created = Game.market.createOrder({
        type: ORDER_SELL,
        resourceType: resource,
        price,
        totalAmount: amount,
        roomName,
    })
    logResult('market:sell:create', created, roomName, resource, amount, price)
}

function logResult(event: string, err: ScreepsReturnCode, ...args: unknown[]): void {
    if (err === OK) {
        Logger.info(event, ...args)
    } else {
        Logger.error(`${event}:failed`, err, ...args)
    }
}

/** Every MARKET_INTERVAL ticks, puts the mineral each base mines on sale from its terminal */
export const runMarket = wrap((): void => {
    if (Game.time % MARKET_INTERVAL !== 0) {
        return
    }
    for (const room of findMyRooms()) {
        const terminal = room.terminal
        const mineral = getMineral(room)
        if (terminal?.my && mineral) {
            sellFromTerminal(terminal, mineral.mineralType)
        }
    }
}, 'market:run')
