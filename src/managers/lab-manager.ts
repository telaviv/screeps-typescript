import * as Logger from 'utils/logger'
import * as TimeCache from 'utils/time-cache'
import { getCreeps } from 'utils/creep'
import { getLabs } from 'utils/room'
import { isAboveStorageTarget } from 'storage-pacing'
import { wrap } from 'utils/profiling'

/** The labs first make ghodium, then ghodium hydride from it, which boosts upgraders */
export type LabStep = RESOURCE_GHODIUM | RESOURCE_GHODIUM_HYDRIDE

declare global {
    interface RoomMemory {
        /** What the room's labs are making */
        labStep?: LabStep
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

/** Three labs that all reach each other. What each one holds depends on the step. */
interface LabTrio {
    /** Zynthium keanite, then hydrogen */
    first: StructureLab
    /** Utrium lemergite, then the ghodium hydride: upgraders are boosted here */
    second: StructureLab
    /** Ghodium */
    holder: StructureLab
}

type CompoundInput = RESOURCE_ZYNTHIUM_KEANITE | RESOURCE_UTRIUM_LEMERGITE | RESOURCE_HYDROGEN

/** What the labs need from outside */
export const COMPOUND_INPUTS: CompoundInput[] = [
    RESOURCE_ZYNTHIUM_KEANITE,
    RESOURCE_UTRIUM_LEMERGITE,
    RESOURCE_HYDROGEN,
]
/** Ghodium made before the labs turn it into hydride: both take about an upgrader's life */
export const BATCH_SIZE = 500
/** Most of each input a room keeps */
export const INPUT_STOCK = 2 * BATCH_SIZE
/** Fewest WORK parts worth a stop at the lab */
const MIN_BOOSTED_PARTS = 5
/** Ticks after spawning in which an upgrader still goes to be boosted */
const BOOST_WINDOW = 150
/**
 * An upgrader with fewer ticks to live is replaced before the labs could make the next ghodium
 * and turn to hydride again
 */
const TICKS_TO_NEXT_HYDRIDE = 850
/** Most hydride kept in the lab, for the biggest creep there is */
const MAX_HYDRIDE = MAX_CREEP_SIZE * LAB_BOOST_MINERAL
/** The lab that boosts is filled up to the second when it holds less energy than the first */
const LAB_ENERGY = [400, 1000]
/** The same for the terminal, which pays for transport with it */
const TERMINAL_ENERGY = [1000, 2000]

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
                    return { first, second, holder }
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
    const lab = getLabTrio(creep.room)?.second
    const canBoost =
        !!lab &&
        lab.store[RESOURCE_GHODIUM_HYDRIDE] >= MIN_BOOSTED_PARTS * LAB_BOOST_MINERAL &&
        lab.store[RESOURCE_ENERGY] >= MIN_BOOSTED_PARTS * LAB_BOOST_ENERGY
    return lab && canBoost ? lab : null
}

/** Whether the next upgrader comes before the labs could make hydride for it again */
function isBoostDue(room: Room): boolean {
    return getCreeps('static-upgrader', room).every(
        (creep) =>
            isStillToBoost(creep) || (creep.ticksToLive ?? CREEP_LIFE_TIME) < TICKS_TO_NEXT_HYDRIDE,
    )
}

/**
 * Hydride is made once there is a batch of ghodium, until that is used up. The labs then wait
 * with the hydride for the next upgrader, if it is due soon.
 */
function findStep(room: Room, { second, holder }: LabTrio): LabStep {
    const ghodium = holder.store[RESOURCE_GHODIUM]
    if (room.memory.labStep !== RESOURCE_GHODIUM_HYDRIDE) {
        return ghodium >= BATCH_SIZE ? RESOURCE_GHODIUM_HYDRIDE : RESOURCE_GHODIUM
    }
    const hasBoosts =
        second.store[RESOURCE_GHODIUM_HYDRIDE] >= MIN_BOOSTED_PARTS * LAB_BOOST_MINERAL
    return ghodium >= LAB_REACTION_AMOUNT || (hasBoosts && isBoostDue(room))
        ? RESOURCE_GHODIUM_HYDRIDE
        : RESOURCE_GHODIUM
}

/** Runs the reaction of the current step */
export const runLabs = wrap((room: Room): void => {
    const trio = getLabTrio(room)
    if (!trio) {
        return
    }
    const step = findStep(room, trio)
    room.memory.labStep = step
    const { first, second, holder } = trio
    if (step === RESOURCE_GHODIUM) {
        react(holder, step, [first, RESOURCE_ZYNTHIUM_KEANITE], [second, RESOURCE_UTRIUM_LEMERGITE])
    } else {
        react(second, step, [first, RESOURCE_HYDROGEN], [holder, RESOURCE_GHODIUM])
    }
}, 'labs:run')

function react(
    lab: StructureLab,
    product: LabStep,
    ...inputs: [StructureLab, ResourceConstant][]
): void {
    if (
        lab.cooldown > 0 ||
        (lab.mineralType && lab.mineralType !== product) ||
        inputs.some(([input, resource]) => input.store[resource] < LAB_REACTION_AMOUNT)
    ) {
        return
    }
    const err = lab.runReaction(inputs[0][0], inputs[1][0])
    if (err !== OK) {
        Logger.error('labs:react:failed', lab.room.name, product, err)
    }
}

/** What each lab should hold in the current step, and how much of it */
function findWantedContents(
    room: Room,
    { first, second, holder }: LabTrio,
): [StructureLab, MineralConstant | MineralCompoundConstant, number][] {
    const ghodium = holder.store[RESOURCE_GHODIUM]
    if (room.memory.labStep === RESOURCE_GHODIUM_HYDRIDE) {
        return [
            [first, RESOURCE_HYDROGEN, toReactions(Math.floor, ghodium)],
            [second, RESOURCE_GHODIUM_HYDRIDE, MAX_HYDRIDE],
            [holder, RESOURCE_GHODIUM, 0],
        ]
    }
    // Rounded up, or a few units left from the last batch would leave this one just short
    const missing = toReactions(Math.ceil, Math.max(BATCH_SIZE - ghodium, 0))
    return [
        [holder, RESOURCE_GHODIUM, BATCH_SIZE],
        [first, RESOURCE_ZYNTHIUM_KEANITE, missing],
        [second, RESOURCE_UTRIUM_LEMERGITE, missing],
    ]
}

function toReactions(round: (x: number) => number, amount: number): number {
    return round(amount / LAB_REACTION_AMOUNT) * LAB_REACTION_AMOUNT
}

/**
 * The next thing to carry for the room's labs: first what does not belong in them, then what
 * they miss, then energy for boosts and for the terminal. Null if there is nothing to do.
 */
export function findLabJob(room: Room): LabJob | null {
    const trio = getLabTrio(room)
    const { storage, terminal } = room
    if (!trio || !storage || !terminal || !isMakingCompounds(room)) {
        return null
    }
    const wanted = findWantedContents(room, trio)
    for (const [lab, resource] of wanted) {
        if (lab.mineralType && lab.mineralType !== resource) {
            const amount = lab.store[lab.mineralType]
            return { resource: lab.mineralType, amount, from: lab.id, to: storage.id }
        }
    }
    for (const [lab, resource, target] of wanted) {
        const missing = target - lab.store[resource]
        const source = terminal.store[resource] > storage.store[resource] ? terminal : storage
        const amount = Math.min(missing, source.store[resource])
        if (amount > 0) {
            return { resource, amount, from: source.id, to: lab.id }
        }
    }
    return (
        findEnergyJob(storage, trio.second, LAB_ENERGY) ??
        findEnergyJob(storage, terminal, TERMINAL_ENERGY)
    )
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

/** How much of an input to buy: nothing while the room holds a batch, else up to its full stock */
export function findAmountToBuy(room: Room, input: CompoundInput): number {
    const trio = getLabTrio(room)
    if (!trio || !isMakingCompounds(room)) {
        return 0
    }
    const stock = [room.storage, room.terminal, trio.first, trio.second].reduce(
        (sum, structure) => sum + (structure?.store[input] ?? 0),
        0,
    )
    return stock < BATCH_SIZE ? INPUT_STOCK - stock : 0
}

/** How much of a resource stays in a room's terminal for its labs instead of being sold */
export function amountKeptForLabs(room: Room, resource: ResourceConstant): number {
    const isInput = (COMPOUND_INPUTS as ResourceConstant[]).includes(resource)
    return isInput && getLabTrio(room) ? INPUT_STOCK : 0
}
