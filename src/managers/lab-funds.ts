/**
 * The credits the labs may spend. The everyday budget is what sales bring in, plus what was not
 * spent of it before. What is needed to make something to sell is bought even without a budget,
 * which is then below 0 until the sales have made up for it. Other than that, all credits above
 * CREDIT_RESERVE may only go to deals far below the usual price. Pixels and CPU unlocks are never
 * sold for this.
 */

declare global {
    interface Memory {
        labFunds?: { budget: number; /** Sales before this tick are counted */ time: number }
    }
}

/** Buying never takes the credits below this */
export const CREDIT_RESERVE = 5000000
/** What the budget starts with, to buy the first ingredients before anything is sold */
export const STARTING_BUDGET = 500000

function getFunds(): { budget: number; time: number } {
    return (Memory.labFunds ??= { budget: STARTING_BUDGET, time: Game.time })
}

/**
 * Adds what was sold since the last call, on the tick of that call included: those sales went
 * through only at its end. Own sell orders have paid a fee.
 */
export function recordSales(): void {
    const funds = getFunds()
    for (const { time, amount, order } of Game.market.outgoingTransactions) {
        if (order && time >= funds.time) {
            const fee = order.type === ORDER_SELL ? MARKET_FEE : 0
            funds.budget += amount * order.price * (1 - fee)
        }
    }
    funds.time = Game.time
}

export function getBudget(): number {
    return Math.min(getFunds().budget, getSpareCredits())
}

/** Credits above the reserve */
export function getSpareCredits(): number {
    return Math.max(Game.market.credits - CREDIT_RESERVE, 0)
}

export function spendBudget(credits: number): void {
    getFunds().budget -= credits
}
