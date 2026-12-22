import * as Logger from 'utils/logger'
import { amountKeptForLabs } from 'managers/lab-manager'
import { findMyRooms } from 'utils/room'
import { wrap } from 'utils/profiling'

/** Ticks between looks at the market */
export const MARKET_INTERVAL = 100
/** Resources sold from terminals */
export const RESOURCES_TO_SELL: ResourceConstant[] = [RESOURCE_HYDROGEN]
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
    const days = (Game.market.getHistory(resource) ?? []).slice(-PRICE_DAYS)
    const volume = days.reduce((sum, day) => sum + day.volume, 0)
    if (volume === 0) {
        return null
    }
    const price = days.reduce((sum, day) => sum + day.avgPrice * day.volume, 0) / volume
    return Math.round(price * 1000) / 1000
}

/**
 * Keeps one sell order for a resource in a terminal, at the market price, for all of it the
 * terminal holds and the room's labs do not need. An order is only as big as the credits pay the
 * fee for, 5% of its value: the rest waits for the credits the sales bring.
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
    const forSale = terminal.store.getUsedCapacity(resource) - amountKeptForLabs(terminal.room)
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

/** Every MARKET_INTERVAL ticks, puts what the terminals hold to sell on sale */
export const runMarket = wrap((): void => {
    if (Game.time % MARKET_INTERVAL !== 0) {
        return
    }
    for (const room of findMyRooms()) {
        const terminal = room.terminal
        if (!terminal || !terminal.my) {
            continue
        }
        for (const resource of RESOURCES_TO_SELL) {
            sellFromTerminal(terminal, resource)
        }
    }
}, 'market:run')
