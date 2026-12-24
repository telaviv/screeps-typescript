import * as Logger from 'utils/logger'
import * as TimeCache from 'utils/time-cache'
import {
    HYDRIDE,
    PLAN_TICKS,
    Way,
    getRecipes,
    listResources,
    planBoosts,
    reactionTicks,
} from 'managers/lab-planner'
import { averageOverDays, getEnergyPrice, getPrices } from 'managers/market-prices'
import { getLabs, getMineral } from 'utils/room'
import { getBudget } from 'managers/lab-funds'
import { getCreeps } from 'utils/creep'
import { isAboveStorageFloor } from 'storage-pacing'
import { isBoosted } from 'utils/boosted-upgrader'
import compact from 'lodash/compact'
import maxBy from 'lodash/maxBy'
import sumBy from 'lodash/sumBy'
import { wrap } from 'utils/profiling'

type LabId = Id<StructureLab>

/** One reaction the labs of a room run until enough of the product is made */
export interface LabBatch {
    product: ResourceConstant
    /** Units still to make */
    left: number
    /** The labs with the first and the second input, then the ones that make the product */
    labs: LabId[]
    /** Tick of the last reaction, or of the start */
    lastReaction: number
    /** The most to pay for the inputs that are bought, transport included */
    maxPrices: Partial<Record<ResourceConstant, number>>
    /** Whether it is made to earn credits: its inputs may then be bought before the budget has them */
    isForSale?: boolean
}

declare global {
    interface RoomMemory {
        labBatch?: LabBatch
        /** What the last look at the market decided, for the trades of the room */
        labPlan?: {
            time: number
            /** Hydride to have in stock, 0 without upgraders to boost */
            hydrideTarget: number
            buysHydride: boolean
            /** The most to pay for a unit of hydride */
            maxHydridePrice: number
            /** Part of the budget to keep for the next batch of hydride, which is cheaper to make */
            keepCredits: number
            /** What the plan needs itself, so it is not for sale */
            keep: ResourceConstant[]
        }
    }
}

/** Something for a hauler to carry between a lab, the terminal and the storage */
export interface LabJob {
    resource: ResourceConstant
    amount: number
    from: Id<AnyStoreStructure>
    to: Id<AnyStoreStructure>
}

/** Most units made before the market is looked at again, with one lab that reacts */
export const BATCH_SIZE = 500
/** The same with several labs that react */
export const MAX_BATCH_SIZE = 1000
/** Upgraders' worth of hydride to keep in stock */
const HYDRIDE_STOCK_UPGRADERS = 2
/** How far a price may rise above the planned one while a batch is made */
const PRICE_MARGIN = 1.1
/** Fewest WORK parts worth a stop at the lab */
const MIN_BOOSTED_PARTS = 5
/** Ticks after spawning in which an upgrader still goes to be boosted */
const BOOST_WINDOW = 150
/** With fewer ticks to live than this, an upgrader's replacement needs its hydride in the lab */
const UPGRADER_DUE_TICKS = 300
/** A batch without a reaction for this long is given up: what it needs cannot be had */
const STALL_TICKS = 750
/** Ticks until the market is looked at again when nothing was worth making */
const REPLAN_TICKS = 300
/** Extra control points from a unit of hydride: 30 units add 0.5 a tick for about 1450 ticks */
const POINTS_PER_HYDRIDE = 24
/** Most hydride put in the lab, for the biggest creep there is */
const MAX_HYDRIDE = MAX_CREEP_SIZE * LAB_BOOST_MINERAL
/** A lab is filled up to the second when it holds less energy than the first */
const LAB_ENERGY = [400, 1000]
/** The same for the terminal, which pays for transport with it */
const TERMINAL_ENERGY = [2000, 5000]

/**
 * The ways to divide the room's labs that let the most of them react: two labs for the inputs,
 * then all labs within range of both. Empty when no lab can react.
 */
export function getLabLayouts(room: Room): StructureLab[][] {
    if ((room.controller?.level ?? 0) < 6) {
        return []
    }
    return TimeCache.get(`lab-layouts:${room.name}`, () => {
        const labs = getLabs(room).sort((a, b) => a.id.localeCompare(b.id))
        const layouts = labs.flatMap((first) =>
            labs
                .filter((second) => second !== first)
                .map((second) => [
                    first,
                    second,
                    ...labs.filter(
                        (lab) =>
                            lab !== first &&
                            lab !== second &&
                            lab.pos.inRangeTo(first, 2) &&
                            lab.pos.inRangeTo(second, 2),
                    ),
                ]),
        )
        const most = Math.max(...layouts.map((layout) => layout.length))
        return layouts.filter((layout) => layout.length > 2 && layout.length === most)
    })
}

/** How many labs of the room can react at the same time */
export function countReactors(room: Room): number {
    return Math.max((getLabLayouts(room)[0]?.length ?? 0) - 2, 0)
}

/**
 * Whether the room makes compounds and boosts: it needs three labs, a terminal and enough stored
 * energy. They take little of it, and a boost adds upgrading without using more energy.
 */
export function isMakingCompounds(room: Room): boolean {
    return !!room.terminal?.my && isAboveStorageFloor(room) && countReactors(room) > 0
}

/** Whether the upgrader has just been spawned and has not been boosted yet */
function isStillToBoost(creep: Creep): boolean {
    return (
        (creep.ticksToLive ?? CREEP_LIFE_TIME) > CREEP_LIFE_TIME - BOOST_WINDOW && !isBoosted(creep)
    )
}

/**
 * Whether the controller takes all that the room's upgraders can give it, leaving out those about to
 * be replaced. At RCL 8 it takes CONTROLLER_MAX_UPGRADE_PER_TICK energy, and what goes over that,
 * from bigger or extra upgraders spawned at RCL 7, would waste a boost.
 */
function canUseBoost(room: Room): boolean {
    if (room.controller?.level !== 8) {
        return true
    }
    const lasting = getCreeps('static-upgrader', room).filter((creep) => !isDue(creep))
    return sumBy(lasting, countWork) * UPGRADE_CONTROLLER_POWER <= CONTROLLER_MAX_UPGRADE_PER_TICK
}

/** Whether the upgrader's replacement is due */
function isDue(creep: Creep): boolean {
    return (creep.ticksToLive ?? CREEP_LIFE_TIME) < UPGRADER_DUE_TICKS
}

/** The lab to boost a new upgrader at, or null if it should go straight to work */
export function findBoostLab(creep: Creep): StructureLab | null {
    const { room } = creep
    if (!isStillToBoost(creep) || !isMakingCompounds(room) || !canUseBoost(room)) {
        return null
    }
    const ready = getLabs(room).filter(
        (lab) =>
            lab.store[HYDRIDE] >= MIN_BOOSTED_PARTS * LAB_BOOST_MINERAL &&
            lab.store[RESOURCE_ENERGY] >= MIN_BOOSTED_PARTS * LAB_BOOST_ENERGY,
    )
    return maxBy(ready, (lab) => lab.store[HYDRIDE]) ?? null
}

/** Roles that carry minerals and compounds */
const CARRIERS = ['energy-hauler', 'static-link-hauler']

/** What the room holds of a resource, with what its haulers carry */
export function countStock(room: Room, resource: ResourceConstant): number {
    const holders = [
        room.storage,
        room.terminal,
        ...getLabs(room),
        ...CARRIERS.flatMap((role) => getCreeps(role, room)),
    ]
    return holders.reduce((sum, holder) => sum + (holder?.store[resource] ?? 0), 0)
}

/**
 * Whether one of the labs is lent out to boost an upgrader, if there is hydride for it: while a
 * new one has not been boosted yet, and shortly before the room is left without any. With several
 * upgraders one is due so often that waiting for each would leave the labs little time to work.
 */
function isBoosting(room: Room): boolean {
    const upgraders = getCreeps('static-upgrader', room)
    return (
        upgraders.length > 0 &&
        (upgraders.some(isStillToBoost) || upgraders.every(isDue)) &&
        canUseBoost(room) &&
        countStock(room, HYDRIDE) >= MIN_BOOSTED_PARTS * LAB_BOOST_MINERAL
    )
}

/** Runs the reaction of the room's batch, and starts the next batch when it is done */
export const runLabs = wrap((room: Room): void => {
    if (countReactors(room) === 0) {
        return
    }
    const batch = room.memory.labBatch
    if (batch && batch.left > 0 && Game.time - batch.lastReaction < STALL_TICKS) {
        react(room, batch)
        return
    }
    if (batch) {
        Logger.info('labs:batch:end', room.name, batch.product, batch.left)
        delete room.memory.labBatch
    } else if (Game.time - (room.memory.labPlan?.time ?? 0) < REPLAN_TICKS) {
        return
    }
    if (isMakingCompounds(room)) {
        startBatch(room)
    }
}, 'labs:run')

function react(room: Room, batch: LabBatch): void {
    const [first, second, ...reactors] = batch.labs.map((id) => Game.getObjectById(id))
    if (!first || !second) {
        return
    }
    const inputs = getInputs(batch.product)
    // The inputs' stores only change at the end of the tick, so the reactions are counted
    let possible = Math.floor(
        Math.min(batch.left, first.store[inputs[0]], second.store[inputs[1]]) / LAB_REACTION_AMOUNT,
    )
    // More product would keep the hydride out of the lab that is lent out
    const lent = batch.product !== HYDRIDE && isBoosting(room) ? reactors[0] : null
    for (const lab of reactors) {
        if (possible <= 0) {
            return
        }
        if (
            !lab ||
            lab === lent ||
            lab.cooldown > 0 ||
            (lab.mineralType && lab.mineralType !== batch.product)
        ) {
            continue
        }
        const err = lab.runReaction(first, second)
        if (err === OK) {
            possible--
            batch.left -= LAB_REACTION_AMOUNT
            batch.lastReaction = Game.time
        } else {
            Logger.error('labs:react:failed', room.name, batch.product, err)
        }
    }
}

function getInputs(product: ResourceConstant): [ResourceConstant, ResourceConstant] {
    const inputs = getRecipes()[product]
    if (!inputs) {
        throw new Error(`labs: no recipe for ${product}`)
    }
    return inputs
}

/**
 * Asks the planner what the labs are best used for, and starts a batch of it. Hydride is made
 * until there is enough in stock, unless the plan spends most lab time on earning credits, which
 * then buy the hydride.
 */
function startBatch(room: Room): void {
    const hydridePerUpgrader = countBoostableParts(room) * LAB_BOOST_MINERAL
    const maxHydridePrice = POINTS_PER_HYDRIDE * getEnergyPrice()
    const { prices, own } = findRoomPrices(room)
    const plan = planBoosts({
        prices,
        own,
        budget: getBudget(),
        needed: hydridePerUpgrader,
        reactors: countReactors(room),
        maxCredits: maxHydridePrice,
    })
    const hydrideTarget = HYDRIDE_STOCK_UPGRADERS * hydridePerUpgrader
    const stock = countStock(room, HYDRIDE)
    // The next upgrader comes first: only then may the labs earn credits instead
    const isMaking =
        plan.make &&
        (!plan.earn || canPayInputs(room, plan.make)) &&
        (stock < hydridePerUpgrader || (stock < hydrideTarget && plan.earnShare <= 0.5))
    const way = isMaking ? plan.make : plan.earn
    room.memory.labPlan = {
        time: Game.time,
        hydrideTarget,
        buysHydride: plan.isBuying,
        maxHydridePrice,
        keepCredits: (plan.make?.credits ?? 0) * findBatchSize(room, HYDRIDE),
        keep: way ? listResources(way).slice(1) : [],
    }
    if (!way) {
        return
    }
    const step = findNextStep(room, way)
    const maxPrices: LabBatch['maxPrices'] = {}
    for (const input of step.from) {
        if (typeof input !== 'string' && input.from === 'buy') {
            maxPrices[input.resource] = input.credits * PRICE_MARGIN
        }
    }
    room.memory.labBatch = {
        product: step.resource,
        left: findBatchSize(room, step.resource),
        labs: assignLabs(room, step.resource),
        lastReaction: Game.time,
        maxPrices,
        isForSale: !isMaking,
    }
    Logger.info('labs:batch:start', room.name, step.resource, 'for', way.resource, plan.boosts)
}

/** Whether the budget is enough for what the next step of a way still needs */
function canPayInputs(room: Room, way: Way): boolean {
    const step = findNextStep(room, way)
    const cost = sumBy(step.from as Way[], (input) => {
        const missing = findBatchSize(room, step.resource) - countStock(room, input.resource)
        return input.from === 'buy' ? Math.max(missing, 0) * input.credits : 0
    })
    return cost === 0 || cost <= getBudget()
}

/** WORK parts of the room's biggest upgrader: the next one is likely to have as many */
function countBoostableParts(room: Room): number {
    return Math.max(0, ...getCreeps('static-upgrader', room).map(countWork))
}

function countWork(creep: Creep): number {
    return creep.body.filter((part) => part.type === WORK).length
}

/**
 * The market's prices, and what the room's own mineral is worth. While the room can still mine
 * it, it is never bought.
 */
function findRoomPrices(room: Room): Pick<Parameters<typeof planBoosts>[0], 'prices' | 'own'> {
    const prices = { ...getPrices(room.name) }
    const mineral = getMineral(room)
    if (!mineral) {
        return { prices, own: {} }
    }
    const { mineralType } = mineral
    if (mineral.mineralAmount > 0) {
        prices[mineralType] = { sell: prices[mineralType]?.sell }
    }
    const hasStock = countStock(room, mineralType) >= BATCH_SIZE
    const value = (averageOverDays(mineralType, 3) ?? 0) * (1 - MARKET_FEE)
    return { prices, own: hasStock ? { [mineralType]: value } : {} }
}

/** The first thing to make for a way: an input that has to be made and is not in stock, or itself */
function findNextStep(room: Room, way: Way): Way {
    for (const input of way.from) {
        if (
            typeof input !== 'string' &&
            Array.isArray(input.from) &&
            countStock(room, input.resource) < findBatchSize(room, way.resource)
        ) {
            return findNextStep(room, input)
        }
    }
    return way
}

/** Slow reactions get smaller batches, so that no batch takes much longer than PLAN_TICKS */
export function findBatchSize(room: Room, product: ResourceConstant): number {
    const reactors = Math.max(countReactors(room), 1)
    const reactions = Math.floor(
        (PLAN_TICKS * reactors) / reactionTicks(product) / LAB_REACTION_AMOUNT,
    )
    return Math.min(BATCH_SIZE * reactors, MAX_BATCH_SIZE, reactions * LAB_REACTION_AMOUNT)
}

/**
 * Gives each lab the part in the batch that suits what it already holds. The first of those that
 * react is the one to boost at.
 */
function assignLabs(room: Room, product: ResourceConstant): LabBatch['labs'] {
    const inputs = getInputs(product)
    const boostGood = isBoosting(room) ? HYDRIDE : product
    const orders = getLabLayouts(room).map(([first, second, ...reactors]) => {
        const boostLab = reactors.find((lab) => lab.mineralType === boostGood) ?? reactors[0]
        return [first, second, boostLab, ...reactors.filter((lab) => lab !== boostLab)]
    })
    const wanted = [...inputs, boostGood]
    const best = maxBy(
        orders,
        (labs) => labs.filter((lab, i) => lab.mineralType === (wanted[i] ?? product)).length,
    )
    return (best ?? []).map((lab) => lab.id)
}

/**
 * What still has to be carried to boost an upgrader that is due: whatever else is in the lab out
 * of it, then hydride and energy for all its WORK parts into it. Null once that is there, or when
 * no upgrader is due. A new one passes the lab only once, so this does not wait for energy work.
 */
export function findBoostJob(room: Room): LabJob | null {
    const { storage, terminal } = room
    if (!storage || !terminal || !isMakingCompounds(room) || !isBoosting(room)) {
        return null
    }
    const lab = getBoostLab(room)
    if (!lab) {
        return null
    }
    if (lab.mineralType && lab.mineralType !== HYDRIDE) {
        return takeOut(lab, lab.mineralType, storage)
    }
    const parts = countBoostableParts(room)
    if (lab.store[HYDRIDE] < parts * LAB_BOOST_MINERAL) {
        const job = bringIn(room, lab, HYDRIDE, MAX_HYDRIDE)
        if (job) {
            return job
        }
    }
    return findEnergyJob(storage, lab, [parts * LAB_BOOST_ENERGY, LAB_ENERGY[1]])
}

/** The lab to boost at: the first that makes the batch's product, else one that holds hydride */
function getBoostLab(room: Room): StructureLab | null {
    const batch = room.memory.labBatch
    if (batch) {
        return Game.getObjectById(batch.labs[2])
    }
    return maxBy(getLabLayouts(room)[0], (lab) => lab.store[HYDRIDE]) ?? null
}

/**
 * The next thing to carry for the room's labs: first what a boost needs, then what does not
 * belong in them, then what they miss, then finished goods, then energy for boosts and for the
 * terminal. Null if there is nothing to do.
 */
export function findLabJob(room: Room): LabJob | null {
    const { storage, terminal } = room
    if (!storage || !terminal || !isMakingCompounds(room)) {
        return null
    }
    const boostJob = findBoostJob(room)
    if (boostJob) {
        return boostJob
    }
    const batch = room.memory.labBatch
    const boostLab = isBoosting(room) ? getBoostLab(room) : null
    const wanted: [StructureLab, ResourceConstant, number][] = []
    if (boostLab) {
        wanted.push([boostLab, HYDRIDE, MAX_HYDRIDE])
    }
    const [first, second, ...reactors] = (batch?.labs ?? []).map((id) => Game.getObjectById(id))
    if (batch && first && second) {
        const inputs = getInputs(batch.product)
        wanted.push([first, inputs[0], batch.left], [second, inputs[1], batch.left])
        for (const lab of reactors) {
            if (lab && lab !== boostLab) {
                wanted.push([lab, batch.product, 0])
            }
        }
    }
    for (const [from, resource] of wanted) {
        if (from.mineralType && from.mineralType !== resource) {
            return takeOut(from, from.mineralType, storage)
        }
    }
    for (const [to, resource, target] of wanted) {
        const job = bringIn(room, to, resource, target)
        if (job) {
            return job
        }
    }
    const full = reactors.find((lab) => lab && batch && lab.store[batch.product] >= BATCH_SIZE)
    if (batch && full && batch.product !== HYDRIDE) {
        return takeOut(full, batch.product, storage)
    }
    return (
        getLabLayouts(room)[0]
            .map((to) => findEnergyJob(storage, to, LAB_ENERGY))
            .find((job) => job) ?? findEnergyJob(storage, terminal, TERMINAL_ENERGY)
    )
}

/**
 * Brings a resource from where there is most of it, up to a target. Null if there is none. Hydride
 * also comes straight from the labs that made it.
 */
function bringIn(
    room: Room,
    to: StructureLab,
    resource: ResourceConstant,
    target: number,
): LabJob | null {
    const worthTrip = MIN_BOOSTED_PARTS * LAB_BOOST_MINERAL
    const labs =
        resource === HYDRIDE
            ? getLabs(room).filter((lab) => lab.id !== to.id && lab.store[HYDRIDE] >= worthTrip)
            : []
    const holders = compact<AnyStoreStructure>([room.storage, room.terminal, ...labs])
    const from = maxBy(holders, (holder) => holder.store[resource])
    const amount = Math.min(target - to.store[resource], from?.store[resource] ?? 0)
    return from && amount > 0 ? { resource, amount, from: from.id, to: to.id } : null
}

function takeOut(lab: StructureLab, resource: ResourceConstant, to: StructureStorage): LabJob {
    return { resource, amount: lab.store[resource], from: lab.id, to: to.id }
}

function findEnergyJob(
    storage: StructureStorage,
    to: StructureLab | StructureTerminal,
    [minimum, target]: number[],
): LabJob | null {
    const energy = to.store[RESOURCE_ENERGY]
    return energy < minimum
        ? { resource: RESOURCE_ENERGY, amount: target - energy, from: storage.id, to: to.id }
        : null
}

/** How much of its mineral a room's terminal keeps for its labs instead of selling it: 2 batches */
export function amountKeptForLabs(room: Room): number {
    return countReactors(room) > 0 ? 2 * findBatchSize(room, HYDRIDE) : 0
}
