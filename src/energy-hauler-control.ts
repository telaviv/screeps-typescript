/**
 * How many energy haulers a base keeps, between MIN_ENERGY_HAULERS and MAX_ENERGY_HAULERS, set by
 * feedback over windows of CONTROL_WINDOW ticks:
 * - one more when the spawn waited on the extensions to be refilled more than MAX_SPAWN_WAIT_SHARE
 *   of the window's ticks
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
    /** Ticks a spawn was idle while the extensions were not full */
    spawnWait: number
    /** Ticks, summed over the haulers, that a hauler had nothing to refill */
    haulerIdle: number
}

export const MIN_ENERGY_HAULERS = 2
export const MAX_ENERGY_HAULERS = 3
export const CONTROL_WINDOW = 1500
/** Share of the window's ticks the spawn may wait on refills before another hauler is added */
export const MAX_SPAWN_WAIT_SHARE = 0.02

function getControl(room: Room): EnergyHaulerControl {
    if (!room.memory.energyHaulerControl) {
        room.memory.energyHaulerControl = {
            target: MIN_ENERGY_HAULERS,
            ticks: 0,
            spawnWait: 0,
            haulerIdle: 0,
        }
    }
    return room.memory.energyHaulerControl
}

/** Energy haulers the base should keep */
export function energyHaulerTarget(room: Room): number {
    return room.memory.energyHaulerControl?.target ?? MIN_ENERGY_HAULERS
}

/** Called once a tick for each base with spawns: counts the tick, and ends the window when due */
export function recordSpawnTick(room: Room, spawns: StructureSpawn[]): void {
    if (spawns.length === 0) {
        return
    }
    const control = getControl(room)
    control.ticks++
    if (
        room.energyAvailable < room.energyCapacityAvailable &&
        spawns.some((spawn) => !spawn.spawning)
    ) {
        control.spawnWait++
    }
    if (control.ticks >= CONTROL_WINDOW) {
        control.target = nextTarget(control)
        control.ticks = 0
        control.spawnWait = 0
        control.haulerIdle = 0
    }
}

/** Called each tick an energy hauler of the base has nothing to refill */
export function recordHaulerIdle(room: Room): void {
    getControl(room).haulerIdle++
}

/** The target for the next window, from what the last one measured */
export function nextTarget(control: EnergyHaulerControl): number {
    if (control.spawnWait > control.ticks * MAX_SPAWN_WAIT_SHARE) {
        return Math.min(control.target + 1, MAX_ENERGY_HAULERS)
    }
    if (control.haulerIdle >= control.ticks) {
        return Math.max(control.target - 1, MIN_ENERGY_HAULERS)
    }
    return control.target
}
