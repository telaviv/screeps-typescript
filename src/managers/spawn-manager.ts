import * as TimeCache from 'utils/time-cache'
import { SPAWN_CHECK_MOD } from 'spawn/strategy/constants'
import { getSpawns } from 'utils/room'
import hash from 'utils/hash'

declare global {
    interface RoomMemory {
        /** How busy the room's spawns have been, for SpawnManager.getLoad */
        spawnUse?: { ticks: number; share: number }
    }
}

/** Ticks the load is averaged over: a creep's life, in which every creep of a base is replaced */
const LOAD_WINDOW = CREEP_LIFE_TIME

/**
 * The spawns of a room, as one. Everything that makes, renews or recycles a creep goes through
 * here, and so does every question about whether the spawns have time: nothing else needs to know
 * how many there are, or which one does the work. Get it with getSpawnManager.
 */
export class SpawnManager {
    public readonly room: Room
    private readonly spawns: StructureSpawn[]
    /** Whether a creep was ordered this tick */
    private hasOrdered = false

    public constructor(room: Room) {
        this.room = room
        this.spawns = getSpawns(room)
    }

    /** How many spawns the room has */
    public count(): number {
        return this.spawns.length
    }

    /** Whether a spawn can take an order now */
    public hasFreeSpawn(): boolean {
        return this.findFreeSpawns().length > 0
    }

    /** Names of the creeps being spawned */
    public getSpawning(): string[] {
        return this.spawns.flatMap(({ spawning }) => (spawning ? [spawning.name] : []))
    }

    /** Average share of their time the spawns were busy, over about the last LOAD_WINDOW ticks */
    public getLoad(): number {
        return this.room.memory.spawnUse?.share ?? 0
    }

    /**
     * Ticks until the room next looks for a creep to make, 0 if it does so this tick. That is one
     * tick for each spawn in every SPAWN_CHECK_MOD.
     */
    public ticksToCheck(): number {
        const [first] = this.spawns.map(({ id }) => id).sort()
        const turn = (hash(first) + Game.time) % SPAWN_CHECK_MOD
        return turn < this.spawns.length ? 0 : SPAWN_CHECK_MOD - turn
    }

    /**
     * Has a free spawn make a creep. Only one is ordered per tick: creep counts are cached for the
     * tick, so whoever ordered a second one could not know about the first.
     */
    public spawnCreep(
        body: BodyPartConstant[],
        name: string,
        opts?: SpawnOptions,
    ): ScreepsReturnCode {
        const [spawn] = this.findFreeSpawns()
        if (!spawn) {
            return ERR_BUSY
        }
        const err = spawn.spawnCreep(body, name, opts)
        if (err === OK && !opts?.dryRun) {
            this.hasOrdered = true
        }
        return err
    }

    /** Has a free spawn next to the creep renew it. ERR_NOT_IN_RANGE without one */
    public renewCreep(creep: Creep): ScreepsReturnCode {
        const spawn = this.spawns.find((s) => !s.spawning && creep.pos.isNearTo(s))
        return spawn ? spawn.renewCreep(creep) : ERR_NOT_IN_RANGE
    }

    /** Has a spawn next to the creep recycle it, busy or not. ERR_NOT_IN_RANGE without one */
    public recycleCreep(creep: Creep): ScreepsReturnCode {
        const spawn = this.spawns.find((s) => creep.pos.isNearTo(s))
        return spawn ? spawn.recycleCreep(creep) : ERR_NOT_IN_RANGE
    }

    /** Called once a tick: counts how many of the spawns are busy towards the load */
    public recordUse(): void {
        const { ticks, share } = this.room.memory.spawnUse ?? { ticks: 0, share: 0 }
        const busy = this.getSpawning().length / this.spawns.length
        const counted = Math.min(ticks + 1, LOAD_WINDOW)
        this.room.memory.spawnUse = { ticks: counted, share: share + (busy - share) / counted }
    }

    private findFreeSpawns(): StructureSpawn[] {
        return this.hasOrdered ? [] : this.spawns.filter(({ spawning }) => !spawning)
    }
}

/** The room's spawn manager. There is one a tick, so that it knows what was ordered already */
export function getSpawnManager(room: Room): SpawnManager {
    return TimeCache.get(`spawn-manager:${room.name}`, () => new SpawnManager(room))
}
