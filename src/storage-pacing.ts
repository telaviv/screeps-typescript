import * as Logger from 'utils/logger'
import { recentPerTick } from 'accounting'
import { getOldStorage } from 'old-storage'

declare global {
    interface RoomMemory {
        /** [tick, stored energy] pairs, oldest first, for rooms with storage */
        storageSamples?: [number, number][]
    }
}

/** Ticks between samples of the stored energy */
export const STORAGE_SAMPLE_INTERVAL = 100
/** Samples kept: enough to cover about 1000 ticks */
const STORAGE_SAMPLE_COUNT = 11
/** The trend is only trusted once the samples cover at least this many ticks */
const MIN_TREND_TICKS = 500

/** Below this much stored energy, nothing optional is spent */
const STORAGE_FLOOR: Record<number, number> = {
    4: 10000,
    5: 25000,
    6: 50000,
    7: 75000,
    8: 100000,
}
/**
 * The floor for a storage another player left. It is there to be used up, and even the target has to
 * be less than MIN_OLD_STOCK: otherwise the base would keep it, and never build its own.
 */
export const OLD_STORAGE_FLOOR = 1000
/** Above this many times the floor, optional spending is not limited */
export const STORAGE_TARGET_MULTIPLIER = 3

/** Ticks between building, repairs or upgrades while the storage is below half the floor */
const EMPTY_STORAGE_INTERVAL = 4

/** Records the room's stored energy about once every STORAGE_SAMPLE_INTERVAL ticks */
export function recordStorage(room: Room): void {
    if (!room.storage || !room.controller?.my) {
        return
    }
    const samples = room.memory.storageSamples ?? []
    const last = samples[samples.length - 1]
    if (last && Game.time - last[0] < STORAGE_SAMPLE_INTERVAL) {
        return
    }
    samples.push([Game.time, room.storage.store.getUsedCapacity(RESOURCE_ENERGY)])
    if (samples.length > STORAGE_SAMPLE_COUNT) {
        samples.splice(0, samples.length - STORAGE_SAMPLE_COUNT)
    }
    room.memory.storageSamples = samples
}

/** Change in stored energy per tick over the samples, or null if they cover too little time */
export function storageTrend(room: Room): number | null {
    const samples = room.memory.storageSamples ?? []
    if (samples.length < 2) {
        return null
    }
    const [firstTime, firstEnergy] = samples[0]
    const [lastTime, lastEnergy] = samples[samples.length - 1]
    if (lastTime - firstTime < MIN_TREND_TICKS) {
        return null
    }
    return (lastEnergy - firstEnergy) / (lastTime - firstTime)
}

/** Stored energy below which nothing optional is spent */
export function storageFloor(room: Room): number {
    if (getOldStorage(room)) {
        return OLD_STORAGE_FLOOR
    }
    return STORAGE_FLOOR[room.controller?.level ?? 0] ?? 0
}

/**
 * Energy a tick the room can put into upgrading for as long as a creep spawned now lives. A guess
 * that goes on as now: what upgrading takes, plus what the storage gains or minus what it loses, and
 * what it holds above the floor spread over that time. 0 while the trend is unknown.
 */
export function forecastUpgradeEnergy(room: Room): number {
    const trend = storageTrend(room)
    if (!room.storage || trend === null) {
        return 0
    }
    const spare = room.storage.store.getUsedCapacity(RESOURCE_ENERGY) - storageFloor(room)
    return recentPerTick(room.name, 'upgradeEnergy') + trend + spare / CREEP_LIFE_TIME
}

/** Whether the room's storage holds more than the floor, so it has energy for optional spending */
export function isAboveStorageFloor(room: Room): boolean {
    return (
        !!room.storage && room.storage.store.getUsedCapacity(RESOURCE_ENERGY) > storageFloor(room)
    )
}

/**
 * Whether the room's storage is below the floor. The room then spawns no creeps it can do without.
 * False without a storage, as such rooms are not paced.
 */
export function isBelowStorageFloor(room: Room): boolean {
    return (
        !!room.storage && room.storage.store.getUsedCapacity(RESOURCE_ENERGY) < storageFloor(room)
    )
}

/**
 * Ticks from one build, repair or upgrade to the next for the creeps that live on the storage: 1,
 * or EMPTY_STORAGE_INTERVAL below half the floor. Spawning does most of the pacing, but creeps spawned
 * in better times live on for up to 1500 ticks: these slow down, so that what is left lasts until
 * they are gone. A room without a storage is not paced.
 */
export function getWorkInterval(room: Room): number {
    if (!room.storage) {
        return 1
    }
    const stored = room.storage.store.getUsedCapacity(RESOURCE_ENERGY)
    return stored >= storageFloor(room) / 2 ? 1 : EMPTY_STORAGE_INTERVAL
}

/** Whether creeps may build, repair or upgrade with the room's energy this tick */
export function isWorkTick(room: Room): boolean {
    return Game.time % getWorkInterval(room) === 0
}

/** Stored energy above which optional spending is not limited */
export function storageTarget(room: Room): number {
    return storageFloor(room) * STORAGE_TARGET_MULTIPLIER
}

/** Whether the room's storage holds at least the target, above which spending is not limited */
export function isAboveStorageTarget(room: Room): boolean {
    const target = storageTarget(room)
    return (
        target > 0 &&
        !!room.storage &&
        room.storage.store.getUsedCapacity(RESOURCE_ENERGY) >= target
    )
}

/**
 * Whether the room may spawn creeps it can do without: extra (latent) workers. It does not change
 * what creeps already spawned do. Paces that spawning by the stored energy:
 * - below the floor: never
 * - between the floor and the target: only while storage has been rising
 * - above the target: always
 * Rooms without storage are not paced.
 */
export function canSpendSurplus(room: Room): boolean {
    if (!room.storage) {
        return true
    }
    if (isAboveStorageTarget(room)) {
        return true
    }
    const stored = room.storage.store.getUsedCapacity(RESOURCE_ENERGY)
    const floor = storageFloor(room)
    if (stored < floor) {
        Logger.debug('storage-pacing:below-floor', room.name, stored, floor)
        return false
    }
    const trend = storageTrend(room)
    return trend !== null && trend > 0
}
