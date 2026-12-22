import * as Logger from 'utils/logger'
import { getEnemyCreeps } from 'utils/room'

type RecorderTimes = typeof HOSTILE_WINDOW

/** Memory structure tracking hostile creep body parts over time windows */
type HostileRecorderMemory = {
    [key in RecorderTimes]: {
        time: number
        parts: BodyPartConstant[][]
        /** Whether a player's creep, not only NPCs, was seen in this window */
        player?: boolean
    }
}

declare global {
    interface RoomMemory {
        /** Absent when no hostile with fighting parts was seen in the last HOSTILE_WINDOW ticks */
        hostiles?: HostileRecorderMemory
    }
}

/** Number of ticks to track hostile activity */
const HOSTILE_WINDOW = 1000
/** Owners of NPC creeps: an attack by them ends when they are gone */
const NPC_USERNAMES = ['Invader', 'Source Keeper']

/** The parts that make a creep dangerous: the only ones the record keeps */
function isFightingPart(part: BodyPartConstant): boolean {
    return part === ATTACK || part === RANGED_ATTACK || part === HEAL
}

/** Whether a room's hostile record is older than HOSTILE_WINDOW, and so no longer counts */
function isExpired(record: HostileRecorderMemory): boolean {
    return !record[HOSTILE_WINDOW] || record[HOSTILE_WINDOW].time + HOSTILE_WINDOW < Game.time
}

/** Deletes a room's hostile record once it has expired: it keeps Memory, and its parsing, small */
export function pruneHostileRecord(memory: RoomMemory): void {
    if (memory.hostiles && isExpired(memory.hostiles)) {
        delete memory.hostiles
    }
}

/** The fighting parts of hostile creeps: their ATTACK, RANGED_ATTACK and HEAL parts */
export function dangerOfCreeps(creeps: Creep[]): number {
    return creeps.reduce(
        (acc, creep) =>
            acc +
            creep.body.filter(
                ({ type }) => type === ATTACK || type === RANGED_ATTACK || type === HEAL,
            ).length,
        0,
    )
}

/** Whether a creep belongs to a player rather than an NPC */
export function isPlayerCreep(creep: Creep): boolean {
    return !NPC_USERNAMES.includes(creep.owner.username)
}

/**
 * Records and tracks hostile creep activity in a room over time.
 * Used to assess danger levels for defensive spawning decisions.
 */
export class HostileRecorder {
    private roomName: string

    /**
     * @param roomName - Name of the room to track hostiles for
     */
    constructor(roomName: string) {
        this.roomName = roomName
    }

    get memory(): RoomMemory | undefined {
        return Memory.rooms[this.roomName]
    }

    get room(): Room | null {
        return Game.rooms[this.roomName] ?? null
    }

    /** This window's record, or null when nothing dangerous was seen in it */
    get window(): HostileRecorderMemory[typeof HOSTILE_WINDOW] | null {
        const hostiles = this.memory?.hostiles
        if (!hostiles || isExpired(hostiles)) {
            return null
        }
        return hostiles[HOSTILE_WINDOW]
    }

    /** Records current hostile creeps, keeping the most dangerous configuration seen */
    public record(): void {
        if (!this.room) {
            Logger.warning(`HostileRecorder.record: no vision for ${this.roomName}`)
            return
        }
        const memory = this.memory as RoomMemory
        const hostiles = getEnemyCreeps(this.room)
        const parts = hostiles
            .map((creep) => creep.body.map((part) => part.type).filter(isFightingPart))
            .filter((fighting) => fighting.length > 0)
        const window = this.window
        const playerSeen = hostiles.some(isPlayerCreep)
        if (!window) {
            if (parts.length === 0 && !playerSeen) {
                delete memory.hostiles
                return
            }
            memory.hostiles = { [HOSTILE_WINDOW]: { time: Game.time, parts, player: playerSeen } }
            return
        }
        const player = window.player === true || playerSeen
        if (this.dangerFromParts(parts) >= this.dangerFromParts(window.parts)) {
            memory.hostiles = { [HOSTILE_WINDOW]: { time: Game.time, parts, player } }
        } else {
            window.player = player
        }
    }

    /**
     * Calculates danger score from body parts (counts ATTACK and RANGED_ATTACK).
     * @param parts - Array of body part arrays from hostile creeps
     */
    private dangerFromParts(parts: BodyPartConstant[][]): number {
        return parts.reduce(
            (acc, p) => acc + p.filter((part) => part === ATTACK || part === RANGED_ATTACK).length,
            0,
        )
    }

    /** Returns current danger level including ATTACK, RANGED_ATTACK, and HEAL parts */
    public dangerLevel(): number {
        const window = this.window
        if (!window) {
            return 0
        }
        return window.parts.reduce(
            (acc, parts) =>
                acc +
                parts.filter((part) => part === ATTACK || part === RANGED_ATTACK || part === HEAL)
                    .length,
            0,
        )
    }

    /**
     * Whether a player attacked in the last HOSTILE_WINDOW ticks. A player may come back, so the
     * danger they brought is still defended against after they leave; an NPC attack is not.
     */
    public playerThreat(): boolean {
        return this.window?.player === true && this.dangerLevel() > 0
    }

    /**
     * Static helper to get danger level for a room.
     * @param roomName - Name of the room to check
     */
    public static getDangerLevel(roomName: string): number {
        const recorder = new HostileRecorder(roomName)
        return recorder.dangerLevel()
    }
}
