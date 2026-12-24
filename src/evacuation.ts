import * as TimeCache from 'utils/time-cache'
import { findMyRooms, getEnemyCreeps } from 'utils/room'
import { MatrixCacheManager } from 'matrix-cache'
import { accountingRoom } from 'accounting'
import { bringHome } from 'roles/remote-hauler'
import { isLoadedLooter, LooterMemory } from 'roles/looter'
import { moveWithinRoom } from 'utils/travel'
import { parkOffRoad } from 'utils/parking'
import { wrap } from 'utils/profiling'

/**
 * Mines have no tower, so hostiles kill what works there long before a defender arrives, and the
 * mine then stands empty until the spawn gets to replacing it all. So while hostiles that can hurt
 * creeps are in a mine, its creeps go to the base and wait there. NPC invaders do not follow them
 * out of the room.
 */

/** Roles that go to hostiles, or look for them */
const EXEMPT_ROLES = ['attack', 'healer', 'wrecker', 'scout']
/** Ticks after hostiles were last seen in a mine out of sight before its creeps go and look */
const RETURN_TICKS = 100
/** How far from the exits a creep waits, so that defenders get past it */
const EXIT_CLEARANCE = 4
/** Hostiles hit at range 3, and come one tile closer before that */
const HOSTILE_REACH = 4
/** What a tile in reach of a hostile costs more on the way out: a detour is better */
const REACH_COST = 50
/** From this cost on a tile is blocked */
const BLOCKED_COST = 254

/** When hostiles that can hurt creeps were last seen, by mine */
const lastDanger = new Map<string, number>()

function canHurt(creep: Creep): boolean {
    return creep.getActiveBodyparts(ATTACK) > 0 || creep.getActiveBodyparts(RANGED_ATTACK) > 0
}

function getDangerousCreeps(room: Room): Creep[] {
    return getEnemyCreeps(room).filter(canHurt)
}

/** Whether a mine has hostiles that can hurt creeps or, out of sight, had them not long ago */
function isDangerous(mine: string): boolean {
    return TimeCache.get(`evacuation:isDangerous:${mine}`, () => {
        const room = Game.rooms[mine]
        if (room && getDangerousCreeps(room).length > 0) {
            lastDanger.set(mine, Game.time)
        } else if (room) {
            lastDanger.delete(mine)
        }
        const seen = lastDanger.get(mine)
        return seen !== undefined && Game.time - seen <= RETURN_TICKS
    })
}

/**
 * The rooms from the base to each mine, both included, and to each room we loot that is no mine of
 * ours
 */
function getWays(): Map<string, string[]> {
    return TimeCache.get('evacuation:getWays', () => {
        const ways = new Map<string, string[]>()
        for (const base of findMyRooms()) {
            for (const { name, via } of base.memory.mines ?? []) {
                ways.set(name, via ? [base.name, via, name] : [base.name, name])
            }
        }
        for (const base of findMyRooms()) {
            const target = base.memory.loot?.target
            if (target && !ways.has(target)) {
                ways.set(target, [base.name, target])
            }
        }
        return ways
    })
}

/** The matrix to leave a room by: its exits are open, and tiles in reach of hostiles cost more */
function getExitMatrix(room: Room): CostMatrix {
    return TimeCache.get(`evacuation:getExitMatrix:${room.name}`, () => {
        const matrix = MatrixCacheManager.getTravelMatrix(room.name).clone()
        for (const { pos } of getDangerousCreeps(room)) {
            for (let dx = -HOSTILE_REACH; dx <= HOSTILE_REACH; dx++) {
                for (let dy = -HOSTILE_REACH; dy <= HOSTILE_REACH; dy++) {
                    const [x, y] = [pos.x + dx, pos.y + dy]
                    if (x < 0 || y < 0 || x > 49 || y > 49) {
                        continue
                    }
                    const cost = matrix.get(x, y)
                    if (cost < BLOCKED_COST) {
                        matrix.set(x, y, Math.min(cost + REACH_COST, BLOCKED_COST - 1))
                    }
                }
            }
        }
        return matrix
    })
}

/** Moves a creep toward the exits to a neighboring room, around the hostiles */
function leaveTo(creep: Creep, neighbor: string): void {
    const direction = creep.room.findExitTo(neighbor)
    if (direction === ERR_NO_PATH || direction === ERR_INVALID_ARGS) {
        return
    }
    const { path } = PathFinder.search(
        creep.pos,
        creep.room.find(direction).map((pos) => ({ pos, range: 0 })),
        { maxRooms: 1, roomCallback: () => getExitMatrix(creep.room) },
    )
    if (path.length > 0) {
        creep.move(creep.pos.getDirectionTo(path[0]))
    }
}

/** Keeps a creep that waits off the road, and out of the way of defenders at the exits */
function wait(creep: Creep): void {
    const { x, y } = creep.pos
    const { controller } = creep.room
    if (controller && Math.min(x, y, 49 - x, 49 - y) < EXIT_CLEARANCE) {
        moveWithinRoom(creep, { pos: controller.pos, range: 3 })
        return
    }
    parkOffRoad(creep)
}

/**
 * Takes a creep that works in a mine a room back when the one it is in is dangerous, or has it wait
 * while one further on its way is. Returns whether it did: the creep then has nothing else to do
 * this tick.
 */
export const evacuate = wrap((creep: Creep): boolean => {
    if (creep.spawning || EXEMPT_ROLES.includes(creep.memory.role)) {
        return false
    }
    const mine = (creep.memory as LooterMemory).lootRoom ?? accountingRoom(creep.memory)
    const way = getWays().get(mine) ?? []
    const here = way.indexOf(creep.room.name)
    if (here > 0 && isDangerous(creep.room.name)) {
        leaveTo(creep, way[here - 1])
        return true
    }
    if (here === -1 || !way.slice(here + 1).some(isDangerous)) {
        return false
    }
    if (bringHome(creep) || isLoadedLooter(creep)) {
        return false
    }
    wait(creep)
    return true
}, 'evacuation:evacuate')
