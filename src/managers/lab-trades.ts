import * as Logger from 'utils/logger'
import { BOOST_GOODS, HYDRIDE, WayFinder, getRecipes } from 'managers/lab-planner'
import {
    MIN_DEAL_AMOUNT,
    averageOverDays,
    findOffers,
    getPrices,
    transportEnergy,
} from 'managers/market-prices'
import { LabBatch, countStock, findBatchSize, isMakingCompounds } from 'managers/lab-manager'
import { getBudget, getSpareCredits, recordSales, spendBudget } from 'managers/lab-funds'
import { findMyRooms } from 'utils/room'
import { wrap } from 'utils/profiling'

/** Each room trades once in this many ticks: a terminal rests for 10 after a deal */
export const TRADE_INTERVAL = 25
/** A price this far below the average of DEAL_DAYS days is a deal, which spare credits may buy */
export const DEAL_PRICE = 0.75
export const DEAL_DAYS = 14
/** Most of a resource that deals build up to */
export const DEAL_STOCK = 3000

/** Lets one room trade a tick, because a deal lowers the credits only on the next tick */
export const runLabTrades = wrap((): void => {
    const room = findMyRooms().filter(isMakingCompounds)[Game.time % TRADE_INTERVAL]
    if (room) {
        tradeForLabs(room)
    }
}, 'labs:trade')

/**
 * Makes the first trade that is worth it: sells what the labs made to sell, then buys what the
 * batch needs, then hydride, all from the budget, and then looks for deals.
 */
export function tradeForLabs(room: Room): boolean {
    recordSales()
    const { labBatch: batch, labPlan: plan } = room.memory
    if (!plan || !room.terminal || room.terminal.cooldown > 0) {
        return false
    }
    if (sellCompounds(room, plan.keep)) {
        return true
    }
    if (batch && buyInputs(room, batch)) {
        return true
    }
    const missing = plan.hydrideTarget - countStock(room, HYDRIDE)
    const credits = getBudget() - plan.keepCredits
    if (plan.buysHydride && buy(room, HYDRIDE, missing, plan.maxHydridePrice, credits, true)) {
        return true
    }
    return plan.hydrideTarget > 0 && BOOST_GOODS.some((resource) => buyDeal(room, resource))
}

/**
 * Buys what the batch needs, and one batch ahead: the labs do not have to wait for the next one.
 * For a batch to sell it may use spare credits, because the sale pays them back. With only the
 * budget, a base that has spent it all could never earn again.
 */
function buyInputs(room: Room, { product, left, maxPrices, isForSale }: LabBatch): boolean {
    const credits = isForSale ? getSpareCredits() : getBudget()
    return (Object.keys(maxPrices) as ResourceConstant[]).some((input) => {
        const missing = left + findBatchSize(room, product) - countStock(room, input)
        return buy(room, input, missing, maxPrices[input] ?? 0, credits, true)
    })
}

function buyDeal(room: Room, resource: ResourceConstant): boolean {
    const missing = DEAL_STOCK - countStock(room, resource)
    const average = averageOverDays(resource, DEAL_DAYS)
    return (
        average !== null &&
        buy(room, resource, missing, average * DEAL_PRICE, getSpareCredits(), false)
    )
}

/** Sells compounds that the plan does not need to the best buyer, unless that makes a loss */
function sellCompounds(room: Room, keep: ResourceConstant[]): boolean {
    const terminal = room.terminal
    if (!terminal) {
        return false
    }
    return (Object.keys(terminal.store) as ResourceConstant[]).some((resource) => {
        const held = terminal.store[resource]
        if (
            held < MIN_DEAL_AMOUNT ||
            BOOST_GOODS.includes(resource) ||
            !getRecipes()[resource] ||
            keep.includes(resource)
        ) {
            return false
        }
        const ways = new WayFinder(getPrices(room.name), {}).findMade(resource)
        const cost = Math.min(...ways.map((way) => way.credits))
        const offer = findOffers(ORDER_BUY, resource, room.name)[0]
        if (!offer || offer.price < cost) {
            return false
        }
        return deal(room, offer.order, Math.min(held, offer.order.amount)) > 0
    })
}

/**
 * Buys from the cheapest offer for at most the credits given. The highest price includes transport,
 * which is paid in energy. Everyday buying is taken off the budget, deals are not.
 */
function buy(
    room: Room,
    resource: ResourceConstant,
    missing: number,
    maxPrice: number,
    credits: number,
    isEveryday: boolean,
): boolean {
    if (missing < MIN_DEAL_AMOUNT) {
        return false
    }
    const offer = findOffers(ORDER_SELL, resource, room.name)[0]
    if (!offer || offer.price > maxPrice) {
        return false
    }
    const { order } = offer
    const amount = Math.min(missing, order.amount, Math.floor(Math.max(credits, 0) / order.price))
    const bought = deal(room, order, amount)
    if (isEveryday) {
        spendBudget(bought * order.price)
    }
    return bought > 0
}

/** Deals for as much as the terminal has energy to transport. Returns the amount. */
function deal(room: Room, order: Order, wanted: number): number {
    const energy = room.terminal?.store[RESOURCE_ENERGY] ?? 0
    const energyPerUnit = transportEnergy(room.name, order.roomName ?? room.name)
    const amount = Math.floor(Math.min(wanted, energyPerUnit > 0 ? energy / energyPerUnit : wanted))
    if (amount < MIN_DEAL_AMOUNT) {
        return 0
    }
    const err = Game.market.deal(order.id, amount, room.name)
    if (err !== OK) {
        Logger.error('labs:deal:failed', room.name, order.type, order.resourceType, amount, err)
        return 0
    }
    Logger.info('labs:deal', room.name, order.type, order.resourceType, amount, order.price)
    return amount
}
