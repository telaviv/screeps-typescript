import { findMyRooms } from 'utils/room'
import { isOtherPlayersRoom } from 'utils/world'

/**
 * Looting: a base sends haulers to an abandoned room and stores what they bring. A storage without
 * an owner's controller keeps what is in it until someone takes it or destroys the storage.
 * Declared from the console, like a war: see global.loot.
 */

declare global {
    interface RoomMemory {
        /** The room this base loots */
        loot?: LootMemory
    }
    namespace NodeJS {
        interface Global {
            loot: {
                declare: (target: string, home: string, what?: Loot, haulers?: number) => void
                cancel: (home: string) => void
                status: () => void
            }
        }
    }
}

/** What to take: everything, every resource that boosts creeps, or one resource */
export type Loot = 'all' | 'boosts' | ResourceConstant

export interface LootMemory {
    target: string
    what: Loot
    /** How many haulers to keep on it */
    haulers: number
}

/** A structure, ruin or dropped resource to loot, and what to take from it first */
export interface LootPile {
    from: AnyStoreStructure | Ruin | Resource
    resource: ResourceConstant
    amount: number
}

const DEFAULT_HAULERS = 4
/** Amounts below this are not worth a trip, like the 50 energy in an extension */
export const MIN_PILE = 200
/** Structures with a store that the game lets no one take from */
const SEALED: StructureConstant[] = [STRUCTURE_NUKER, STRUCTURE_POWER_BANK]
/** Free space the storage keeps for the base's own income */
export const MIN_STORAGE_SPACE = 50000

function isBoost(resource: ResourceConstant): boolean {
    return Object.values(BOOSTS).some((boosts) => resource in boosts)
}

function isWanted(what: Loot, resource: ResourceConstant): boolean {
    return what === 'all' || what === resource || (what === 'boosts' && isBoost(resource))
}

/** What is taken first: energy, then boosts, the strongest of which have the longest names */
function getRank(resource: ResourceConstant): number {
    if (resource === RESOURCE_ENERGY) {
        return Infinity
    }
    return isBoost(resource) ? resource.length : 0
}

/** Whether a hostile rampart keeps us from taking anything from a tile */
function isCovered({ pos }: RoomObject): boolean {
    return pos
        .lookFor(LOOK_STRUCTURES)
        .some((s) => s.structureType === STRUCTURE_RAMPART && !s.my && !s.isPublic)
}

/**
 * Everything worth a trip in a room, the best first. Containers have no owner, so those of a mine
 * we have there are left to its own haulers, and so is energy on the ground. Anything else there
 * fell out of a ruin when that decayed.
 */
export function findPiles(room: Room, what: Loot): LootPile[] {
    const stores = [
        ...room
            .find(FIND_HOSTILE_STRUCTURES)
            .filter((s) => 'store' in s && !SEALED.includes(s.structureType)),
        ...room.find(FIND_RUINS),
    ] as (AnyStoreStructure | Ruin)[]
    const dropped: LootPile[] = room
        .find(FIND_DROPPED_RESOURCES)
        .filter(({ resourceType }) => resourceType !== RESOURCE_ENERGY)
        .map((from) => ({ from, resource: from.resourceType, amount: from.amount }))
    return stores
        .flatMap((from): LootPile[] =>
            (Object.keys(from.store) as ResourceConstant[]).map((resource) => ({
                from,
                resource,
                amount: (from.store as StoreDefinition)[resource],
            })),
        )
        .concat(dropped)
        .filter(({ resource, amount }) => amount >= MIN_PILE && isWanted(what, resource))
        .filter(({ from }) => !isCovered(from))
        .sort((a, b) => {
            const [rankA, rankB] = [getRank(a.resource), getRank(b.resource)]
            return rankA === rankB ? b.amount - a.amount : rankB > rankA ? 1 : -1
        })
}

/**
 * Whether one of our bases loots a room. Attackers and mine crews then leave everything that holds
 * something standing, as a destroyed storage takes its contents with it.
 */
export function isBeingLooted(roomName: string): boolean {
    return findMyRooms().some((room) => room.memory.loot?.target === roomName)
}

/** Whether a base has something to loot, and room for it */
export function canLoot(room: Room): boolean {
    const loot = room.memory.loot
    return (
        !!loot &&
        !!room.storage &&
        room.storage.store.getFreeCapacity() > MIN_STORAGE_SPACE &&
        !isOtherPlayersRoom(loot.target)
    )
}

/**
 * Ends the looting of a room, once a hauler there finds nothing more to take. Boosts left there are
 * taken next, whatever was asked for: after the looting everything still standing is destroyed.
 */
export function finishLooting(home: Room, room: Room): void {
    const { loot } = home.memory
    if (loot && findPiles(room, 'boosts').length > 0) {
        console.log(`[loot] ${home.name} goes on with the boosts in ${loot.target}`)
        loot.what = 'boosts'
        return
    }
    console.log(`[loot] ${home.name} is done with ${loot?.target}`)
    delete home.memory.loot
}

function describeLoot(home: Room, loot: LootMemory): string {
    const haulers = Object.values(Game.creeps).filter(
        ({ memory }) => memory.role === 'looter' && memory.home === home.name,
    ).length
    const target = Game.rooms[loot.target]
    const left = target
        ? findPiles(target, loot.what)
              .map(({ resource, amount }) => `${amount} ${resource}`)
              .join(', ')
        : 'not in sight'
    return (
        `[loot] ${home.name} loots ${loot.target} (${loot.what}): ` +
        `${haulers}/${loot.haulers} haulers, left: ${left}`
    )
}

global.loot = {
    /**
     * Has a base loot an abandoned room until nothing is left. Several bases can loot the same one.
     * loot.declare('W58S41', 'W57S41', 'energy')
     * loot.declare('W58S41', 'W57S37', 'boosts', 2)
     */
    declare: (target, home, what = 'all', haulers = DEFAULT_HAULERS) => {
        const room = Game.rooms[home]
        if (!room?.controller?.my || !room.storage) {
            console.log(`[loot] ${home} is no base of ours with a storage`)
            return
        }
        if (what !== 'all' && what !== 'boosts' && !RESOURCES_ALL.includes(what)) {
            console.log(`[loot] unknown resource ${String(what)}`)
            return
        }
        room.memory.loot = { target, what, haulers }
        console.log(describeLoot(room, room.memory.loot))
    },
    /** Stops the looting of a base. Its haulers bring home what they carry. */
    cancel: (home) => {
        delete Game.rooms[home].memory.loot
        console.log(`[loot] ${home} stops`)
    },
    /** Shows who loots what, and what is left */
    status: () => {
        for (const room of findMyRooms()) {
            if (room.memory.loot) {
                console.log(describeLoot(room, room.memory.loot))
            }
        }
    },
}
