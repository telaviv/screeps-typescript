import { getStationaryPointsBase } from 'construction-features'
import { getCreeps } from 'utils/creep'
import { getStorageStructures } from 'utils/virtual-storage'

/**
 * How many rebalancers a base keeps, between MIN_REBALANCERS and MAX_REBALANCERS, set by feedback
 * over windows of CONTROL_WINDOW ticks:
 * - one fewer when the storage was too full for a rebalancer's load for more than
 *   MAX_STORAGE_FULL_SHARE of the window's ticks: what the 2nd one brings would only decay
 * - one more when energy waited at a source, more than a rebalancer can carry, for more than
 *   MAX_SOURCE_WAIT_SHARE of the window's ticks: the rebalancers do not keep up with the harvest
 * - one fewer when the rebalancers had nothing to collect for a whole rebalancer's worth of the
 *   window: one is spare
 * - one fewer when they filled less than MIN_AVERAGE_LOAD of their capacity on average: half as
 *   many can carry that
 * Energy waiting while the storage is full is not counted: another rebalancer could not store it.
 * The count changes only as rebalancers are replaced, so at most one at a time.
 */

declare global {
    interface RoomMemory {
        rebalancerControl?: RebalancerControl
    }
}

export interface RebalancerControl {
    /** Rebalancers the base keeps */
    target: number
    /** Ticks counted in the current window */
    ticks: number
    /** Ticks a source had more energy waiting than a rebalancer carries */
    sourceWait: number
    /** Ticks the storage had no room for what a rebalancer carries */
    storageFull: number
    /** Ticks, summed over the rebalancers, that a rebalancer had nothing to collect */
    rebalancerIdle: number
    /** Deliveries the rebalancers set out on */
    deliveries: number
    /** Sum, over those deliveries, of the share of its capacity the rebalancer had filled */
    loadShare: number
}

export const MIN_REBALANCERS = 1
export const MAX_REBALANCERS = 2
/**
 * Short next to a rebalancer's life, so that a spare one is known before it would be replaced. It
 * still covers about 30 deliveries.
 */
export const CONTROL_WINDOW = 500
/** Share of the window's ticks energy may wait at the sources before another rebalancer comes */
export const MAX_SOURCE_WAIT_SHARE = 0.1
/** Share of the window's ticks the storage may be full before a rebalancer is dropped */
export const MAX_STORAGE_FULL_SHARE = 0.5
/** Average share of their capacity the rebalancers must fill to keep a 2nd one */
export const MIN_AVERAGE_LOAD = 0.5

function getControl(room: Room): RebalancerControl {
    const control = room.memory.rebalancerControl
    // Memory from before the ticks with a full storage were counted lacks them
    if (control?.storageFull !== undefined) {
        return control
    }
    return (room.memory.rebalancerControl = {
        target: MIN_REBALANCERS,
        ticks: 0,
        sourceWait: 0,
        rebalancerIdle: 0,
        deliveries: 0,
        loadShare: 0,
        ...control,
        storageFull: 0,
    })
}

/** Rebalancers the base should keep */
export function rebalancerTarget(room: Room): number {
    return room.memory.rebalancerControl?.target ?? MIN_REBALANCERS
}

/** Energy at a source's harvest point: in its container and on the ground there */
function energyAt(room: Room, x: number, y: number): number {
    const inContainer = room
        .lookForAt(LOOK_STRUCTURES, x, y)
        .filter((s): s is StructureContainer => s.structureType === STRUCTURE_CONTAINER)
        .reduce((total, container) => total + container.store.getUsedCapacity(RESOURCE_ENERGY), 0)
    const onGround = room
        .lookForAt(LOOK_RESOURCES, x, y)
        .filter((resource) => resource.resourceType === RESOURCE_ENERGY)
        .reduce((total, resource) => total + resource.amount, 0)
    return inContainer + onGround
}

/** Whether the storage, or the container standing in for it, has room for a load */
function hasStorageRoom(room: Room, load: number): boolean {
    return getStorageStructures(room.name).some(
        (structure) => structure.store.getFreeCapacity(RESOURCE_ENERGY) >= load,
    )
}

/** Whether energy is waiting at a source: more than a rebalancer carries */
function isEnergyWaiting(room: Room, load: number): boolean {
    const points = getStationaryPointsBase(room)
    if (!points) {
        return false
    }
    return Object.values(points.sources).some((point) => energyAt(room, point.x, point.y) > load)
}

/**
 * Called once a tick for each base: counts the tick, and ends the window when due. Only bases with
 * a rebalancer and a place to store energy are measured: while the storage is being built where its
 * container was, there is none.
 */
export function recordRebalancerTick(room: Room): void {
    const rebalancers = getCreeps('rebalancer', room).filter((creep) => !creep.spawning)
    if (rebalancers.length === 0 || getStorageStructures(room.name).length === 0) {
        return
    }
    const control = getControl(room)
    control.ticks++
    const load = Math.max(...rebalancers.map((creep) => creep.store.getCapacity()))
    if (!hasStorageRoom(room, load)) {
        control.storageFull++
    } else if (isEnergyWaiting(room, load)) {
        control.sourceWait++
    }
    if (control.ticks >= CONTROL_WINDOW) {
        control.target = nextTarget(control)
        control.ticks = 0
        control.sourceWait = 0
        control.storageFull = 0
        control.rebalancerIdle = 0
        control.deliveries = 0
        control.loadShare = 0
    }
}

/** Called each tick a rebalancer of the base has nothing to collect */
export function recordRebalancerIdle(room: Room): void {
    getControl(room).rebalancerIdle++
}

/** Called when a rebalancer of the base sets out to the storage: counts how full it is */
export function recordRebalancerDelivery(room: Room, creep: Creep): void {
    const control = getControl(room)
    control.deliveries++
    control.loadShare += creep.store.getUsedCapacity() / creep.store.getCapacity()
}

/** The target for the next window, from what the last one measured */
export function nextTarget(control: RebalancerControl): number {
    if (control.storageFull > control.ticks * MAX_STORAGE_FULL_SHARE) {
        return Math.max(control.target - 1, MIN_REBALANCERS)
    }
    if (control.sourceWait > control.ticks * MAX_SOURCE_WAIT_SHARE) {
        return Math.min(control.target + 1, MAX_REBALANCERS)
    }
    if (
        control.rebalancerIdle >= control.ticks ||
        control.loadShare < control.deliveries * MIN_AVERAGE_LOAD
    ) {
        return Math.max(control.target - 1, MIN_REBALANCERS)
    }
    return control.target
}
