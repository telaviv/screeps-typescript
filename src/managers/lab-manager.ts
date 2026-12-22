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
import { averageOverDays, getPrices } from 'managers/market-prices'
import { getLabs, getMineral } from 'utils/room'
import { getBudget } from 'managers/lab-funds'
import { getCreeps } from 'utils/creep'
import { isAboveStorageTarget } from 'storage-pacing'
import sumBy from 'lodash/sumBy'
import { wrap } from 'utils/profiling'

type LabId = Id<StructureLab>

/** One reaction the labs of a room run until enough of the product is made */
export interface LabBatch {
    product: ResourceConstant
    /** Units still to make */
    left: number
    /** The labs with the first input, the second input and the product */
    labs: [LabId, LabId, LabId]
    /** Tick of the last reaction, or of the start */
    lastReaction: number
    /** The most to pay for the inputs that are bought */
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
    /** Whether the hauler has what it came for, and is on its way to deliver it */
    loaded?: boolean
}

type LabTrio = [StructureLab, StructureLab, StructureLab]

/** Most units made before the market is looked at again */
export const BATCH_SIZE = 500
/** How much of its own mineral a room keeps for the labs instead of selling it */
export const INPUT_STOCK = 2 * BATCH_SIZE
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

/** The first three labs, by id, that are all within range of each other. Null without them. */
export function getLabTrio(room: Room): LabTrio | null {
    if ((room.controller?.level ?? 0) < 6) {
        return null
    }
    return TimeCache.get(`lab-trio:${room.name}`, () => {
        const labs = getLabs(room).sort((a, b) => a.id.localeCompare(b.id))
        for (const first of labs) {
            const near = labs.filter((lab) => lab.id > first.id && first.pos.inRangeTo(lab, 2))
            for (const second of near) {
                const holder = near.find(
                    (lab) => lab.id > second.id && second.pos.inRangeTo(lab, 2),
                )
                if (holder) {
                    return [first, second, holder]
                }
            }
        }
        return null
    })
}

/** Whether the room makes compounds: it needs three labs, a terminal and energy to spare */
export function isMakingCompounds(room: Room): boolean {
    return !!room.terminal?.my && isAboveStorageTarget(room) && getLabTrio(room) !== null
}

/** Whether the upgrader has just been spawned and has not been boosted yet */
function isStillToBoost(creep: Creep): boolean {
    return (
        (creep.ticksToLive ?? CREEP_LIFE_TIME) > CREEP_LIFE_TIME - BOOST_WINDOW &&
        !creep.body.some((part) => part.boost)
    )
}

/** The lab to boost a new upgrader at, or null if it should go straight to work */
export function findBoostLab(creep: Creep): StructureLab | null {
    if (!isStillToBoost(creep) || !isMakingCompounds(creep.room)) {
        return null
    }
    return (
        getLabTrio(creep.room)?.find(
            (lab) =>
                lab.store[HYDRIDE] >= MIN_BOOSTED_PARTS * LAB_BOOST_MINERAL &&
                lab.store[RESOURCE_ENERGY] >= MIN_BOOSTED_PARTS * LAB_BOOST_ENERGY,
        ) ?? null
    )
}

/** Roles that carry minerals and compounds */
const CARRIERS = ['energy-hauler', 'static-link-hauler']

/** What the room holds of a resource, with what its haulers carry */
export function countStock(room: Room, resource: ResourceConstant): number {
    const holders = [
        room.storage,
        room.terminal,
        ...(getLabTrio(room) ?? []),
        ...CARRIERS.flatMap((role) => getCreeps(role, room)),
    ]
    return holders.reduce((sum, holder) => sum + (holder?.store[resource] ?? 0), 0)
}

/**
 * Whether the product lab is lent out to boost an upgrader, if there is hydride for it: while a
 * new one has not been boosted yet, and shortly before the room is left without any. With several
 * upgraders one is due so often that waiting for each would leave the labs little time to work.
 */
function isBoosting(room: Room): boolean {
    const upgraders = getCreeps('static-upgrader', room)
    return (
        upgraders.length > 0 &&
        (upgraders.some(isStillToBoost) ||
            upgraders.every(
                (creep) => (creep.ticksToLive ?? CREEP_LIFE_TIME) < UPGRADER_DUE_TICKS,
            )) &&
        countStock(room, HYDRIDE) >= MIN_BOOSTED_PARTS * LAB_BOOST_MINERAL
    )
}

/** Runs the reaction of the room's batch, and starts the next batch when it is done */
export const runLabs = wrap((room: Room): void => {
    const trio = getLabTrio(room)
    if (!trio) {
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
        startBatch(room, trio)
    }
}, 'labs:run')

function react(room: Room, batch: LabBatch): void {
    if (batch.product !== HYDRIDE && isBoosting(room)) {
        // More product would keep the hydride out of the lab
        return
    }
    const [first, second, lab] = batch.labs.map((id) => Game.getObjectById(id))
    if (
        !first ||
        !second ||
        !lab ||
        lab.cooldown > 0 ||
        (lab.mineralType && lab.mineralType !== batch.product)
    ) {
        return
    }
    const inputs = getInputs(batch.product)
    if ([first, second].some((input, i) => input.store[inputs[i]] < LAB_REACTION_AMOUNT)) {
        return
    }
    const err = lab.runReaction(first, second)
    if (err === OK) {
        batch.left -= LAB_REACTION_AMOUNT
        batch.lastReaction = Game.time
    } else {
        Logger.error('labs:react:failed', lab.room.name, batch.product, err)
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
function startBatch(room: Room, trio: LabTrio): void {
    const hydridePerUpgrader = countBoostableParts(room) * LAB_BOOST_MINERAL
    const maxHydridePrice = POINTS_PER_HYDRIDE * (averageOverDays(RESOURCE_ENERGY, 5) ?? 0)
    const { prices, own } = findRoomPrices(room)
    const plan = planBoosts({
        prices,
        own,
        budget: getBudget(),
        needed: hydridePerUpgrader,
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
        keepCredits: (plan.make?.credits ?? 0) * BATCH_SIZE,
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
        left: findBatchSize(step.resource),
        labs: assignLabs(room, trio, step.resource),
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
        const missing = findBatchSize(step.resource) - countStock(room, input.resource)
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
    const prices = { ...getPrices() }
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
            countStock(room, input.resource) < findBatchSize(way.resource)
        ) {
            return findNextStep(room, input)
        }
    }
    return way
}

/** Slow reactions get smaller batches, so that no batch takes much longer than PLAN_TICKS */
export function findBatchSize(product: ResourceConstant): number {
    const reactions = Math.floor(PLAN_TICKS / reactionTicks(product) / LAB_REACTION_AMOUNT)
    return Math.min(BATCH_SIZE, reactions * LAB_REACTION_AMOUNT)
}

/** Gives each lab the part in the batch that suits what it already holds */
function assignLabs(room: Room, [a, b, c]: LabTrio, product: ResourceConstant): LabBatch['labs'] {
    const [first, second] = getInputs(product)
    const wanted = [first, second, isBoosting(room) ? HYDRIDE : product]
    const orders = [
        [a, b, c],
        [a, c, b],
        [b, a, c],
        [b, c, a],
        [c, a, b],
        [c, b, a],
    ]
    const count = (labs: StructureLab[]) =>
        labs.filter((lab, i) => lab.mineralType === wanted[i]).length
    const best = orders.reduce((x, y) => (count(y) > count(x) ? y : x))
    return [best[0].id, best[1].id, best[2].id]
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
    const lab = getProductLab(room)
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

/** The lab that the batch's product is made in, which is also the one to boost at */
function getProductLab(room: Room): StructureLab | null {
    const batch = room.memory.labBatch
    return batch ? Game.getObjectById(batch.labs[2]) : getLabTrio(room)?.[2] ?? null
}

/**
 * The next thing to carry for the room's labs: first what a boost needs, then what does not
 * belong in them, then what they miss, then finished goods, then energy for boosts and for the
 * terminal. Null if there is nothing to do.
 */
export function findLabJob(room: Room): LabJob | null {
    const trio = getLabTrio(room)
    const { storage, terminal } = room
    if (!trio || !storage || !terminal || !isMakingCompounds(room)) {
        return null
    }
    const boostJob = findBoostJob(room)
    if (boostJob) {
        return boostJob
    }
    const batch = room.memory.labBatch
    const [first, second, lab] = batch ? batch.labs.map((id) => Game.getObjectById(id)) : trio
    if (!first || !second || !lab) {
        return null
    }
    const wanted: [StructureLab, ResourceConstant, number][] = []
    if (isBoosting(room)) {
        wanted.push([lab, HYDRIDE, MAX_HYDRIDE])
    } else if (batch) {
        wanted.push([lab, batch.product, 0])
    }
    if (batch) {
        const inputs = getInputs(batch.product)
        wanted.push([first, inputs[0], batch.left], [second, inputs[1], batch.left])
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
    if (batch && batch.product !== HYDRIDE && lab.store[batch.product] >= BATCH_SIZE) {
        return takeOut(lab, batch.product, storage)
    }
    return (
        trio.map((to) => findEnergyJob(storage, to, LAB_ENERGY)).find((job) => job) ??
        findEnergyJob(storage, terminal, TERMINAL_ENERGY)
    )
}

/** Brings a resource from where there is more of it, up to a target. Null if there is none. */
function bringIn(
    { storage, terminal }: Room,
    to: StructureLab,
    resource: ResourceConstant,
    target: number,
): LabJob | null {
    const inTerminal = terminal?.store[resource] ?? 0
    const inStorage = storage?.store[resource] ?? 0
    const from = inTerminal > inStorage ? terminal : storage
    const amount = Math.min(target - to.store[resource], Math.max(inTerminal, inStorage))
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

/** How much of its mineral a room's terminal keeps for its labs instead of selling it */
export function amountKeptForLabs(room: Room): number {
    return getLabTrio(room) ? INPUT_STOCK : 0
}
