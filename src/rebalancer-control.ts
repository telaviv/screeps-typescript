import { getStationaryPointsBase } from 'construction-features'
import { getCreeps } from 'utils/creep'
import { getStorageStructures } from 'utils/virtual-storage'

/**
 * How many rebalancers a base keeps, between MIN_REBALANCERS and MAX_REBALANCERS, set by feedback
 * over windows of CONTROL_WINDOW ticks:
 * - one more when energy waited at a source, more than a rebalancer can carry, for more than
 *   MAX_SOURCE_WAIT_SHARE of the window's ticks: the rebalancers do not keep up with the harvest
 * - one fewer when the rebalancers had nothing to collect for a whole rebalancer's worth of the
 *   window: one is spare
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
    /** Ticks, summed over the rebalancers, that a rebalancer had nothing to collect */
    rebalancerIdle: number
}

export const MIN_REBALANCERS = 1
export const MAX_REBALANCERS = 2
export const CONTROL_WINDOW = 1500
/** Share of the window's ticks energy may wait at the sources before another rebalancer comes */
export const MAX_SOURCE_WAIT_SHARE = 0.1

function getControl(room: Room): RebalancerControl {
    if (!room.memory.rebalancerControl) {
        room.memory.rebalancerControl = {
            target: MIN_REBALANCERS,
            ticks: 0,
            sourceWait: 0,
            rebalancerIdle: 0,
        }
    }
    return room.memory.rebalancerControl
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

/**
 * Whether energy is waiting at a source: more than a rebalancer carries, while the storage has
 * room for it
 */
export function isEnergyWaiting(room: Room, load: number): boolean {
    const points = getStationaryPointsBase(room)
    if (!points) {
        return false
    }
    const storageHasRoom = getStorageStructures(room.name).some(
        (structure) => structure.store.getFreeCapacity(RESOURCE_ENERGY) >= load,
    )
    return (
        storageHasRoom &&
        Object.values(points.sources).some((point) => energyAt(room, point.x, point.y) > load)
    )
}

/**
 * Called once a tick for each base: counts the tick, and ends the window when due. Only bases with
 * a rebalancer are measured.
 */
export function recordRebalancerTick(room: Room): void {
    const rebalancers = getCreeps('rebalancer', room).filter((creep) => !creep.spawning)
    if (rebalancers.length === 0) {
        return
    }
    const control = getControl(room)
    control.ticks++
    const load = Math.max(...rebalancers.map((creep) => creep.store.getCapacity()))
    if (isEnergyWaiting(room, load)) {
        control.sourceWait++
    }
    if (control.ticks >= CONTROL_WINDOW) {
        control.target = nextTarget(control)
        control.ticks = 0
        control.sourceWait = 0
        control.rebalancerIdle = 0
    }
}

/** Called each tick a rebalancer of the base has nothing to collect */
export function recordRebalancerIdle(room: Room): void {
    getControl(room).rebalancerIdle++
}

/** The target for the next window, from what the last one measured */
export function nextTarget(control: RebalancerControl): number {
    if (control.sourceWait > control.ticks * MAX_SOURCE_WAIT_SHARE) {
        return Math.min(control.target + 1, MAX_REBALANCERS)
    }
    if (control.rebalancerIdle >= control.ticks) {
        return Math.max(control.target - 1, MIN_REBALANCERS)
    }
    return control.target
}
