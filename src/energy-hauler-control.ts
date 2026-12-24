import { getCreeps } from 'utils/creep'
import { getStorageStructures } from 'utils/virtual-storage'

/**
 * How many energy haulers a base keeps, between MIN_ENERGY_HAULERS and MAX_ENERGY_HAULERS, set by
 * feedback over windows of CONTROL_WINDOW ticks:
 * - one fewer when the spawn waited while less than a hauler's load was stored, for more than
 *   MAX_ENERGY_WAIT_SHARE of the window's ticks: the base is short of energy, not of haulers
 * - one more when the spawn waited on the extensions to be refilled, with energy stored to do it,
 *   for more than MAX_SPAWN_WAIT_SHARE of the ticks
 * - one fewer when the haulers were idle, with nothing to refill, for a whole hauler's worth of
 *   the window: one is spare
 * A spawn that is idle with its extensions full is pausing on purpose, and is not waiting on the
 * haulers. The count changes only as haulers are replaced, so at most one at a time.
 */

declare global {
    interface RoomMemory {
        energyHaulerControl?: EnergyHaulerControl
    }
}

export interface EnergyHaulerControl {
    /** Energy haulers the base keeps */
    target: number
    /** Ticks counted in the current window */
    ticks: number
    /** Ticks a spawn was idle while the extensions were not full, with energy stored to fill them */
    spawnWait: number
    /** Ticks a spawn was idle while the extensions were not full, with too little stored */
    energyWait: number
    /** Ticks, summed over the haulers, that a hauler was there */
    haulerTicks: number
    /** Ticks, summed over the haulers, that a hauler had nothing to refill */
    haulerIdle: number
    /** Averages of the last whole window: haulers that were there, and those that were busy */
    last?: { haulers: number; busy: number }
}

export const MIN_ENERGY_HAULERS = 2
export const MAX_ENERGY_HAULERS = 3
export const CONTROL_WINDOW = 1500
/**
 * Share of the window's ticks the spawn may wait on refills before another hauler is added. A hauler
 * takes 3 to 5% of the spawn's time itself, and shortens the wait only by a part.
 */
export const MAX_SPAWN_WAIT_SHARE = 0.1
/** Share of the window's ticks the spawn may wait on energy before a hauler is dropped */
export const MAX_ENERGY_WAIT_SHARE = 0.1
/** Energy for creeps that a busy hauler brings to the spawns and extensions a tick, as measured */
const REFILL_PER_HAULER = 15

function getControl(room: Room): EnergyHaulerControl {
    const control = room.memory.energyHaulerControl
    // Memory from before haulerTicks was counted lacks it
    if (control?.haulerTicks !== undefined) {
        return control
    }
    return (room.memory.energyHaulerControl = {
        target: control?.target ?? MIN_ENERGY_HAULERS,
        ticks: 0,
        spawnWait: 0,
        energyWait: 0,
        haulerTicks: 0,
        haulerIdle: 0,
    })
}

/** Whether the base has stored at least what one of its energy haulers carries */
function hasLoadStored(room: Room): boolean {
    const stored = getStorageStructures(room.name).reduce(
        (total, structure) => total + structure.store.getUsedCapacity(RESOURCE_ENERGY),
        0,
    )
    const loads = getCreeps('energy-hauler', room).map((creep) => creep.store.getCapacity())
    return stored > 0 && stored >= Math.max(0, ...loads)
}

/** Energy haulers the base should keep */
export function energyHaulerTarget(room: Room): number {
    return room.memory.energyHaulerControl?.target ?? MIN_ENERGY_HAULERS
}

/** Share of their time the base's energy haulers are busy, or undefined if not measured yet */
export function getHaulerLoad(room: Room): number | undefined {
    const last = room.memory.energyHaulerControl?.last
    return last && last.busy / last.haulers
}

/** How much creeps that cost this much energy a tick add to getHaulerLoad */
export function estimateHaulerLoad(room: Room, energyPerTick: number): number {
    const haulers = room.memory.energyHaulerControl?.last?.haulers ?? MIN_ENERGY_HAULERS
    return energyPerTick / REFILL_PER_HAULER / haulers
}

/** Called once a tick for each base with spawns: counts the tick, and ends the window when due */
export function recordSpawnTick(room: Room, spawns: StructureSpawn[]): void {
    if (spawns.length === 0) {
        return
    }
    const control = getControl(room)
    control.ticks++
    control.haulerTicks += getCreeps('energy-hauler', room).filter((c) => !c.spawning).length
    if (
        room.energyAvailable < room.energyCapacityAvailable &&
        spawns.some((spawn) => !spawn.spawning)
    ) {
        if (hasLoadStored(room)) {
            control.spawnWait++
        } else {
            control.energyWait++
        }
    }
    if (control.ticks >= CONTROL_WINDOW) {
        control.target = nextTarget(control)
        if (control.haulerTicks > 0) {
            control.last = {
                haulers: control.haulerTicks / control.ticks,
                busy: (control.haulerTicks - control.haulerIdle) / control.ticks,
            }
        }
        control.ticks = 0
        control.spawnWait = 0
        control.energyWait = 0
        control.haulerTicks = 0
        control.haulerIdle = 0
    }
}

/** Called each tick an energy hauler of the base has nothing to refill */
export function recordHaulerIdle(room: Room): void {
    getControl(room).haulerIdle++
}

/** The target for the next window, from what the last one measured */
export function nextTarget(control: EnergyHaulerControl): number {
    if (control.energyWait > control.ticks * MAX_ENERGY_WAIT_SHARE) {
        return Math.max(control.target - 1, MIN_ENERGY_HAULERS)
    }
    if (control.spawnWait > control.ticks * MAX_SPAWN_WAIT_SHARE) {
        return Math.min(control.target + 1, MAX_ENERGY_HAULERS)
    }
    if (control.haulerIdle >= control.ticks) {
        return Math.max(control.target - 1, MIN_ENERGY_HAULERS)
    }
    return control.target
}
