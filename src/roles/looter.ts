import { SpawnManager } from 'managers/spawn-manager'
import { canLoot, findPiles, finishLooting } from 'loot'
import RoomQuery from 'spawn/room-query'
import { moveToRoom, moveWithinRoom } from 'utils/travel'
import { fromBodyPlan } from 'utils/parts'
import { getCreeps, recycle } from 'utils/creep'
import { parkOffRoad } from 'utils/parking'
import { wrap } from 'utils/profiling'
import { createCreepName } from 'utils/creep-name'

const ROLE = 'looter'

const SAY_LOOTING = '💀💀'
const SAY_GOING_HOME = '💀🏠'

export interface Looter extends Creep {
    memory: LooterMemory
}

export interface LooterMemory extends CreepMemory {
    role: 'looter'
    home: string
    /** The room it loots */
    lootRoom: string
    /** Ticks it took to its first load: about half a round trip */
    tripTicks?: number
}

/**
 * Hauler between an abandoned room and the storage of its base. It fills up there, from several
 * piles if need be, and brings everything home.
 */
export class LooterCreep {
    readonly creep: Looter

    constructor(creep: Looter) {
        this.creep = creep
    }

    run(): void {
        if (this.creep.spawning) {
            return
        }
        const { home: homeName, lootRoom } = this.creep.memory
        const home = Game.rooms[homeName]
        if (!home) {
            return
        }
        const { store, room } = this.creep
        const isEmpty = store.getUsedCapacity() === 0
        if (room.name === lootRoom && store.getFreeCapacity() > 0 && this.takeLoot(home)) {
            this.creep.say(SAY_LOOTING)
            return
        }
        if (isEmpty && home.memory.loot?.target === lootRoom && this.canMakeTrip(room, home)) {
            this.creep.say(SAY_LOOTING)
            moveToRoom(this.creep, lootRoom)
            return
        }
        this.creep.say(SAY_GOING_HOME)
        if (!isEmpty) {
            this.deliver(home)
        } else if (room.name !== homeName) {
            moveToRoom(this.creep, homeName)
        } else {
            recycle(this.creep)
        }
    }

    /** Takes from the best pile or walks to it. Returns false, and ends the looting, with none. */
    private takeLoot(home: Room): boolean {
        const { loot } = home.memory
        if (loot?.target !== this.creep.room.name) {
            return false
        }
        const pile = findPiles(this.creep.room, loot.what)[0]
        if (!pile) {
            finishLooting(home, this.creep.room)
            return home.memory.loot !== undefined && this.takeLoot(home)
        }
        const { from, resource } = pile
        const err = 'store' in from ? this.creep.withdraw(from, resource) : this.creep.pickup(from)
        if (err === ERR_NOT_IN_RANGE) {
            moveWithinRoom(this.creep, { pos: from.pos, range: 1 })
        } else if (err === OK && this.creep.memory.tripTicks === undefined) {
            this.creep.memory.tripTicks = CREEP_LIFE_TIME - (this.creep.ticksToLive ?? 0)
        }
        return true
    }

    private deliver(home: Room): void {
        if (this.creep.room.name !== home.name) {
            moveToRoom(this.creep, home.name)
            return
        }
        if (!home.storage) {
            parkOffRoad(this.creep)
            return
        }
        const [resource] = Object.keys(this.creep.store) as ResourceConstant[]
        if (this.creep.transfer(home.storage, resource) === ERR_NOT_IN_RANGE) {
            moveWithinRoom(this.creep, { pos: home.storage.pos, range: 1 })
        }
    }

    /** Whether it lives long enough to set out from home and bring something back */
    private canMakeTrip(room: Room, home: Room): boolean {
        const { ticksToLive = CREEP_LIFE_TIME, memory } = this.creep
        return room.name !== home.name || ticksToLive > 2 * (memory.tripTicks ?? 0)
    }
}

/** Whether a creep is a looter with something to bring home, which it may do at any time */
export function isLoadedLooter(creep: Creep): boolean {
    return creep.memory.role === ROLE && creep.store.getUsedCapacity() > 0
}

/** Whether the way is a finished mine road: the room looted is one of the base's own mines */
function hasRoadTo(home: Room, target: string): boolean {
    const isMine = (home.memory.mines ?? []).some(({ name }) => name === target)
    return isMine && new RoomQuery(home).allMineRoadsBuilt(target)
}

const roleLooter = {
    run: wrap((creep: Looter) => {
        new LooterCreep(creep).run()
    }, 'roleLooter:run'),

    /** Whether the base has fewer looters than it wants */
    isNeeded(room: Room): boolean {
        return canLoot(room) && getCreeps(ROLE, room).length < (room.memory.loot?.haulers ?? 0)
    },

    /**
     * Whether looters come before the creeps for the base's mines. From the room next door they bring
     * more for the spawn time than a mine does, from further away less.
     */
    isBeforeMines({ name, memory }: Room): boolean {
        return !!memory.loot && Game.map.getRoomLinearDistance(name, memory.loot.target) <= 1
    },

    /** One MOVE for each CARRY, or for two on the roads of a mine */
    create(spawnManager: SpawnManager, capacity: number): number {
        const { room } = spawnManager
        const loot = room.memory.loot
        if (!loot) {
            return ERR_INVALID_TARGET
        }
        const plan = hasRoadTo(room, loot.target) ? [CARRY, CARRY, MOVE] : [CARRY, MOVE]
        const body = fromBodyPlan(capacity, plan)
        return spawnManager.spawnCreep(body, createCreepName(ROLE, room.name), {
            memory: { role: ROLE, home: room.name, lootRoom: loot.target } as LooterMemory,
        })
    },
}

export default roleLooter
