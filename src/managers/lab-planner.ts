/**
 * Decides what the labs of a base are best used for, from market prices. The goal is as many
 * boosts for upgraders per PLAN_TICKS as the credits and the lab time allow.
 *
 * Every resource can be had in one or more ways: bought, mined by the base, or made from two
 * others, each of which can be had in its own ways. A way costs credits and lab time. Lab time
 * not spent on hydride can earn credits instead, by making something to sell.
 */

/**
 * What 500 units cost to buy, and what 500 units bring, each on average per unit. Both count the
 * energy for transport.
 */
export interface Price {
    buy?: number
    sell?: number
}

export type Prices = Partial<Record<ResourceConstant, Price>>

export interface Way {
    resource: ResourceConstant
    /** Credits per unit */
    credits: number
    /** Ticks of one reacting lab per unit */
    ticks: number
    from: 'buy' | 'own' | [Way, Way]
}

export interface BoostPlan {
    /** Units of hydride per PLAN_TICKS */
    boosts: number
    /** How the labs make hydride, if they do */
    make: Way | null
    /** Whether hydride is bought too */
    isBuying: boolean
    /** What the labs make to sell, if anything pays */
    earn: Way | null
    /** The share of lab time that is spent on that */
    earnShare: number
}

/** About an upgrader's life */
export const PLAN_TICKS = 1500
/** Ticks in PLAN_TICKS that a lab reacts: the rest goes to hauling and to boosting */
export const PLAN_LAB_TICKS = 1250
/** Steps in which lab time, and hydride, are divided between two uses */
const SHARE_STEPS = 20
/** Plans with a difference in hydride smaller than this count as equal */
const BOOSTS_ROUNDING = 5

export const HYDRIDE = RESOURCE_GHODIUM_HYDRIDE
/** Hydride and what it is made from: never made to sell, so what is bought is not sold again */
export const BOOST_GOODS: ResourceConstant[] = [
    HYDRIDE,
    RESOURCE_ZYNTHIUM_KEANITE,
    RESOURCE_UTRIUM_LEMERGITE,
]
/** Something is made to sell if buyers pay this many times what it costs: prices may drop */
const MIN_PROFIT = 1.25

let recipes: Partial<Record<ResourceConstant, [ResourceConstant, ResourceConstant]>> | undefined

/** The two resources each compound is made from */
export function getRecipes(): Partial<
    Record<ResourceConstant, [ResourceConstant, ResourceConstant]>
> {
    if (!recipes) {
        recipes = {}
        const reactions = REACTIONS as Record<string, Record<string, ResourceConstant>>
        for (const a of Object.keys(reactions)) {
            for (const b of Object.keys(reactions[a])) {
                recipes[reactions[a][b]] = [a, b] as [ResourceConstant, ResourceConstant]
            }
        }
    }
    return recipes
}

/** Ticks of one reacting lab per unit of a compound */
export function reactionTicks(product: ResourceConstant): number {
    return (REACTION_TIME as Record<string, number>)[product] / LAB_REACTION_AMOUNT
}

/** Finds the ways to have a resource. Own minerals cost what selling them would bring. */
export class WayFinder {
    private readonly found = new Map<ResourceConstant, Way[]>()

    constructor(
        private readonly prices: Prices,
        private readonly own: Partial<Record<ResourceConstant, number>>,
    ) {}

    /** All ways worth considering: none is beaten by another on both credits and lab time */
    find(resource: ResourceConstant): Way[] {
        let ways = this.found.get(resource)
        if (!ways) {
            ways = this.findMade(resource)
            const buy = this.prices[resource]?.buy
            if (buy !== undefined) {
                ways.push({ resource, credits: buy, ticks: 0, from: 'buy' })
            }
            const own = this.own[resource]
            if (own !== undefined) {
                ways.push({ resource, credits: own, ticks: 0, from: 'own' })
            }
            ways = dropBeaten(ways)
            this.found.set(resource, ways)
        }
        return ways
    }

    /** The ways to make a resource in the labs */
    findMade(resource: ResourceConstant): Way[] {
        const recipe = getRecipes()[resource]
        if (!recipe) {
            return []
        }
        const [a, b] = recipe.map((input) => this.find(input))
        return a.flatMap((wayA) =>
            b.map(
                (wayB): Way => ({
                    resource,
                    credits: wayA.credits + wayB.credits,
                    ticks: wayA.ticks + wayB.ticks + reactionTicks(resource),
                    from: [wayA, wayB],
                }),
            ),
        )
    }

    /** What earns the most credits per tick of lab time, or null if nothing makes a profit */
    findBestEarner(): Way | null {
        let best: Way | null = null
        let bestRate = 0
        for (const resource of Object.keys(getRecipes()) as ResourceConstant[]) {
            const sell = this.prices[resource]?.sell
            if (sell === undefined || BOOST_GOODS.includes(resource)) {
                continue
            }
            for (const way of this.findMade(resource)) {
                const rate = (sell - way.credits) / way.ticks
                if (rate > bestRate && sell >= way.credits * MIN_PROFIT) {
                    best = way
                    bestRate = rate
                }
            }
        }
        return best
    }
}

function dropBeaten(ways: Way[]): Way[] {
    const sorted = [...ways].sort((a, b) => a.ticks - b.ticks || a.credits - b.credits)
    const kept: Way[] = []
    for (const way of sorted) {
        if (kept.every((other) => other.credits > way.credits)) {
            kept.push(way)
        }
    }
    return kept
}

/**
 * The plan with the most hydride for the budget, up to what is needed. Tries every split of the
 * lab time between earning and making hydride, and every mix of two ways to have hydride. A way
 * that costs more than maxCredits per unit is never used.
 */
export function planBoosts(opts: {
    prices: Prices
    own: Partial<Record<ResourceConstant, number>>
    budget: number
    needed: number
    maxCredits: number
    /** Labs that react at the same time */
    reactors: number
}): BoostPlan {
    const planLabTicks = PLAN_LAB_TICKS * opts.reactors
    const earn = new WayFinder(opts.prices, opts.own).findBestEarner()
    const ways = new WayFinder(withoutBuying(earn, opts.prices), opts.own)
        .find(HYDRIDE)
        .filter((way) => way.credits <= opts.maxCredits)
    const sell = earn ? opts.prices[earn.resource]?.sell ?? 0 : 0
    const earnRate = earn ? (sell - earn.credits) / earn.ticks : 0

    let best: BoostPlan = { boosts: 0, make: null, isBuying: false, earn, earnShare: earn ? 1 : 0 }
    let bestLeft = -Infinity
    let bestSize = 0
    for (let step = 0; step <= (earn ? SHARE_STEPS : 0); step++) {
        const earnShare = step / SHARE_STEPS
        const budget = opts.budget + planLabTicks * earnShare * earnRate
        const labTicks = planLabTicks * (1 - earnShare)
        for (const a of ways) {
            for (const b of ways) {
                for (let mix = 0; mix <= SHARE_STEPS; mix++) {
                    const share = mix / SHARE_STEPS
                    const credits = a.credits * share + b.credits * (1 - share)
                    const ticks = a.ticks * share + b.ticks * (1 - share)
                    const boosts = Math.min(
                        opts.needed,
                        budget / credits,
                        ticks > 0 ? labTicks / ticks : Infinity,
                    )
                    const left = budget - boosts * credits
                    // With about as many boosts, the plan that leaves more credits
                    const size = Math.round(boosts / BOOSTS_ROUNDING)
                    if (size > bestSize || (size === bestSize && size > 0 && left > bestLeft)) {
                        const used = [...(share > 0 ? [a] : []), ...(share < 1 ? [b] : [])]
                        best = {
                            boosts,
                            make: used.find((way) => Array.isArray(way.from)) ?? null,
                            isBuying: used.some((way) => way.from === 'buy'),
                            earn,
                            earnShare,
                        }
                        bestLeft = left
                        bestSize = size
                    }
                }
            }
        }
    }
    return best
}

/**
 * What the labs make to sell is never bought: buying costs more than selling brings, so the labs
 * had better keep what they make.
 */
function withoutBuying(earn: Way | null, prices: Prices): Prices {
    return earn ? { ...prices, [earn.resource]: { sell: prices[earn.resource]?.sell } } : prices
}

/** All resources a way goes through, itself first */
export function listResources(way: Way): ResourceConstant[] {
    return [way.resource, ...(Array.isArray(way.from) ? way.from.flatMap(listResources) : [])]
}
