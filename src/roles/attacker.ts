import { SpawnManager } from 'managers/spawn-manager'
import * as Logger from 'utils/logger'
import { followCreep, moveToRoom, moveWithinRoom } from 'utils/travel'
import { getCreeps, goHome, recycle, wander } from 'utils/creep'
import { fromBodyPlan } from 'utils/parts'
import { getHostileConstructionSites, getInjuredCreeps } from 'utils/room'
import { HostileRecorder } from 'hostiles'
import { isBeingLooted } from 'loot'
import { isStockToKeep } from 'old-storage'
import { getNonObstacleNeighbors, isAtEdge } from 'utils/room-position'
import { parkOffRoad } from 'utils/parking'
import { wrap } from 'utils/profiling'
import { createCreepName } from 'utils/creep-name'

const ROLE = 'attack'

/** Attacker creep with typed memory */
export interface Attacker extends Creep {
    memory: AttackerMemory
}

/** Memory structure for attacker creeps */
export interface AttackerMemory extends CreepMemory {
    role: 'attack'
    roomName: string
    home: string
    asPair?: true | Id<Creep>
    paired: boolean | undefined
    /**
     * Set once the attacker has seen its room with nothing left to do. It then goes home for
     * good: from outside it often can't see the room, and would go back in to look.
     */
    done?: true
}

/**
 * Type guard to check if a target is a creep.
 * @param target - The target to check
 */
function isCreep(target: Creep | Structure): target is Creep {
    return (target as Creep).hits !== undefined
}

/**
 * Type guard to check if a structure is owned.
 * @param obj - The structure to check
 */
export function isOwnedStructure(obj: Structure): obj is OwnedStructure {
    return 'owner' in obj
}

/**
 * Creates a sort function for hostiles prioritizing nearby targets and attack parts.
 * @param pos - Position to calculate range from
 */
const sortHostiles =
    (pos: RoomPosition) =>
    (hostiles: Creep[]): Creep[] => {
        hostiles.sort((a, b) => {
            if (pos.isNearTo(a) && !pos.isNearTo(b)) {
                return -1
            } else if (!pos.isNearTo(a) && pos.isNearTo(b)) {
                return 1
            }
            if (a.getActiveBodyparts(ATTACK) > 0 && b.getActiveBodyparts(ATTACK) === 0) {
                return -1
            } else if (a.getActiveBodyparts(ATTACK) === 0 && b.getActiveBodyparts(ATTACK) > 0) {
                return 1
            }
            const claimDiff = b.getActiveBodyparts(CLAIM) - a.getActiveBodyparts(CLAIM)
            if (claimDiff !== 0) {
                return claimDiff
            }
            return pos.getRangeTo(a) - pos.getRangeTo(b)
        })
        return hostiles
    }

/**
 * The structures an attacker destroys: all but the controller. In a room we loot only an invader
 * core, as the rest holds what our haulers are there for and hurts no one without an owner. A
 * storage our next base will live off is spared too.
 */
function getTargetStructures(room: Room): AnyOwnedStructure[] {
    const isLooted = isBeingLooted(room.name)
    return room
        .find(FIND_HOSTILE_STRUCTURES)
        .filter((s) =>
            isLooted
                ? s.structureType === STRUCTURE_INVADER_CORE
                : s.structureType !== STRUCTURE_CONTROLLER && !isStockToKeep(s),
        )
}

/** Whether a room has anything for an attacker: hostile creeps, construction sites or structures */
function hasTargets(room: Room): boolean {
    return (
        room.find(FIND_HOSTILE_CREEPS).length > 0 ||
        getHostileConstructionSites(room).length > 0 ||
        getTargetStructures(room).length > 0
    )
}

/** Our injured creeps in a room that an attacker can heal: none if it has no working HEAL part */
function injuredToHeal(creep: Attacker, room: Room): Creep[] {
    if (creep.getActiveBodyparts(HEAL) === 0) {
        return []
    }
    return getInjuredCreeps(room).filter((injured) => injured.name !== creep.name)
}

/**
 * Whether an attacker with a working HEAL part is sent to a room. With nothing to fight it heals
 * our injured creeps there, so the room needs no healer of its own.
 */
export function hasHealingAttacker(roomName: string): boolean {
    return getCreeps(ROLE).some(
        (creep) =>
            (creep.memory as AttackerMemory).roomName === roomName &&
            creep.getActiveBodyparts(HEAL) > 0,
    )
}

/** Whether a hostile creep or tower can damage the attacker this tick, from where they are now */
function canBeHit(creep: Attacker): boolean {
    const byCreep = creep.room
        .find(FIND_HOSTILE_CREEPS)
        .some(
            (hostile) =>
                (hostile.getActiveBodyparts(ATTACK) > 0 && creep.pos.isNearTo(hostile)) ||
                (hostile.getActiveBodyparts(RANGED_ATTACK) > 0 && creep.pos.inRangeTo(hostile, 3)),
        )
    return (
        byCreep ||
        creep.room
            .find(FIND_HOSTILE_STRUCTURES)
            .some(
                (structure) =>
                    structure.structureType === STRUCTURE_TOWER &&
                    structure.store[RESOURCE_ENERGY] >= TOWER_ENERGY_COST,
            )
    )
}

/**
 * Heals the attacker if it is hurt or can be hit this tick: the game applies the damage of a tick
 * before the healing, so a heal at full health makes up for it. Otherwise the intent would cost
 * CPU for nothing. Not for a tick in which the attacker attacks: a heal cancels the attack.
 */
function healSelf(creep: Attacker): void {
    if (creep.hits < creep.hitsMax || canBeHit(creep)) {
        creep.heal(creep)
    }
}

/** Role module for attacker combat creeps */
const roleAttacker = {
    /**
     * Runs attacker behavior: attacks hostiles, structures, and clears construction sites.
     * @param creep - The attacker creep
     */
    run: wrap((creep: Attacker): void => {
        if (creep.spawning) {
            return
        }
        creep.notifyWhenAttacked(false)

        if (creep.memory.asPair === true) {
            wander(creep)
            return
        } else if (creep.memory.paired === false) {
            const partner = Game.getObjectById(creep.memory.asPair as Id<Creep>)
            if (partner && creep.pos.isNearTo(partner)) {
                creep.memory.paired = true
            } else {
                wander(creep)
                return
            }
        }
        const currentHostiles = sortHostiles(creep.pos)(creep.room.find(FIND_HOSTILE_CREEPS))
        if (creep.room.controller?.my && currentHostiles.length > 0) {
            roleAttacker.attack(creep, currentHostiles[0])
            return
        }

        const hostileNeighbor = roleAttacker.getHostileNeighbor(creep)
        if (hostileNeighbor) {
            roleAttacker.attack(creep, hostileNeighbor)
            return
        }

        if (!roleAttacker.isInRoom(creep)) {
            if (roleAttacker.fightAtExit(creep)) {
                return
            }
            // A target room in sight with nothing to fight is not worth going to. Without this the
            // attacker steps back and forth between it and home, which it heads for from there.
            const target = Game.rooms[creep.memory.roomName]
            if (target && !hasTargets(target) && injuredToHeal(creep, target).length === 0) {
                creep.memory.done = true
            }
            if (creep.memory.done) {
                roleAttacker.idle(creep)
                return
            }
            moveToRoom(creep, creep.memory.roomName, { avoidObstacleStructures: false })
            return
        }

        const targetRoom = Game.rooms[creep.memory.roomName]
        if (!targetRoom) {
            return
        }

        const hostiles = sortHostiles(creep.pos)(targetRoom.find(FIND_HOSTILE_CREEPS))
        const constructionSites = getHostileConstructionSites(targetRoom)

        const creepTargets: Creep[] = [...hostiles]
        creepTargets.sort((a, b) => {
            const distance = creep.pos.getRangeTo(a) - creep.pos.getRangeTo(b)
            if (distance !== 0) {
                return distance
            }
            return a.hits - b.hits
        })
        if (creepTargets.length > 0) {
            const creepTarget = creepTargets[0]
            roleAttacker.attack(creep, creepTarget)
            return
        }

        // Prioritize destroying construction sites before attacking structures
        if (constructionSites.length > 0) {
            // Move directly onto construction sites to destroy them
            const site = constructionSites[0]
            if (creep.pos.isEqualTo(site.pos)) {
                // Already on a construction site, move to the next one or wander to step on others
                if (constructionSites.length > 1) {
                    const result = creep.moveTo(constructionSites[1].pos, {
                        ignoreCreeps: false,
                        reusePath: 0,
                    })
                    Logger.info('attacker:on-site:move-to-next', creep.name, result)
                } else {
                    // Only one site, just move randomly to get off it and destroy it
                    const result = wander(creep)
                    Logger.info('attacker:on-site:wander', creep.name, result)
                }
            } else {
                // Use moveTo to path directly to construction site
                const result = creep.moveTo(site.pos, { ignoreCreeps: false, reusePath: 0 })
                Logger.info(
                    'attacker:move-to-site',
                    creep.name,
                    site.structureType,
                    site.pos,
                    result,
                )
            }
            healSelf(creep)
            return
        }

        const structureTargets = getTargetStructures(targetRoom).sort((a, b) => {
            // Prioritize spawns and towers first
            const priority = (struct: Structure): number => {
                if (struct.structureType === STRUCTURE_SPAWN) return 0
                if (struct.structureType === STRUCTURE_TOWER) return 1
                if (struct.structureType === STRUCTURE_EXTENSION) return 2
                if (struct.structureType === STRUCTURE_STORAGE) return 3
                if (struct.structureType === STRUCTURE_TERMINAL) return 4
                return 5
            }

            const priorityDiff = priority(a) - priority(b)
            if (priorityDiff !== 0) return priorityDiff

            // Then by distance
            const distanceDiff = creep.pos.getRangeTo(a) - creep.pos.getRangeTo(b)
            if (distanceDiff !== 0) return distanceDiff

            // Finally by hits (weaker first)
            return a.hits - b.hits
        })

        if (structureTargets.length > 0) {
            const structureTarget = structureTargets[0]
            roleAttacker.attack(creep, structureTarget)
            return
        }

        if (injuredToHeal(creep, targetRoom).length === 0) {
            creep.memory.done = true
        }
        roleAttacker.idle(creep)
    }, 'runAttacker'),

    /**
     * With nothing to fight, an attacker with HEAL parts heals our injured creeps in its room.
     * Once none is left it goes home: the spawn takes back part of its energy, and spawns another
     * attacker, sized to the hostiles, if more come.
     */
    idle(creep: Attacker): void {
        if (roleAttacker.healInjured(creep)) {
            return
        }
        healSelf(creep)
        roleAttacker.cleanup(creep)
    },

    /**
     * Heals the nearest injured creep of ours in the attacker's room, healing from range on the
     * way. Returns false if there is none it can heal.
     */
    healInjured(creep: Attacker): boolean {
        const injured = injuredToHeal(creep, creep.room)
        if (injured.length === 0) {
            return false
        }
        const target = creep.pos.findClosestByRange(injured) as Creep
        if (creep.pos.isNearTo(target)) {
            creep.heal(target)
        } else {
            if (creep.pos.inRangeTo(target, 3)) {
                creep.rangedHeal(target)
            }
            moveWithinRoom(creep, { pos: target.pos, range: 1 })
        }
        return true
    },

    /**
     * Finds a hostile creep or structure adjacent to the attacker.
     * @param creep - The attacker creep
     */
    getHostileNeighbor: (creep: Attacker): Creep | Structure | null => {
        if (!creep.room.controller?.my || creep.room.name !== creep.memory.roomName) {
            return null
        }
        const lookHostiles = creep.room.lookForAtArea(
            LOOK_CREEPS,
            Math.max(creep.pos.x - 1, 0),
            Math.max(creep.pos.y - 1, 0),
            Math.min(creep.pos.x + 1, 49),
            Math.min(creep.pos.y + 1, 49),
            true,
        )
        const hostiles = lookHostiles.map((c) => c.creep).filter((c) => !c.my)
        const sorted = sortHostiles(creep.pos)(hostiles)
        if (sorted.length > 0) {
            return sorted[0]
        }
        const lookEnemyStructures = creep.room.lookForAtArea(
            LOOK_STRUCTURES,
            Math.max(creep.pos.x - 1, 0),
            Math.max(creep.pos.y - 1, 0),
            Math.min(creep.pos.x + 1, 49),
            Math.min(creep.pos.y + 1, 49),
            true,
        )
        const structures = lookEnemyStructures.map((c) => c.structure)
        const hostileBuildable = structures.filter((s) => isOwnedStructure(s) && !s.my)
        hostileBuildable.sort((a, b) => a.hits - b.hits)
        if (hostileBuildable.length > 0) {
            return hostileBuildable[0]
        }
        return null
    },

    /**
     * Checks if the creep is inside the target room (not on edge tiles).
     * @param creep - The attacker creep
     */
    isInRoom: (creep: Attacker): boolean => {
        return (
            creep.room.name === creep.memory.roomName &&
            creep.pos.x > 0 &&
            creep.pos.y > 0 &&
            creep.pos.x < 49 &&
            creep.pos.y < 49
        )
    },

    /**
     * Fights a hostile creep next to the exit the attacker enters its target room by, and steps
     * into the room past it. Without this a hostile in the way sends it back and forth between the
     * rooms, hit each time. Returns false if there is none.
     */
    fightAtExit(creep: Attacker): boolean {
        if (creep.room.name !== creep.memory.roomName) {
            return false
        }
        const [hostile] = sortHostiles(creep.pos)(creep.pos.findInRange(FIND_HOSTILE_CREEPS, 1))
        if (!hostile) {
            return false
        }
        creep.attack(hostile)
        const inside = getNonObstacleNeighbors(creep.pos).find(
            (pos) => !isAtEdge(pos) && pos.lookFor(LOOK_CREEPS).length === 0,
        )
        if (inside) {
            creep.move(creep.pos.getDirectionTo(inside))
        }
        return true
    },

    /**
     * Attacks a target, following creeps or moving to structures.
     * @param creep - The attacker creep
     * @param target - The target to attack
     */
    attack: (creep: Attacker, target: Creep | Structure): ScreepsReturnCode => {
        if (!creep.getActiveBodyparts(ATTACK)) {
            // Healing restores the ATTACK parts, so a creep that lost them can fight again
            creep.heal(creep)
            return ERR_NO_BODYPART
        }
        let err
        if (isCreep(target)) {
            followCreep(creep, target)
            err = creep.attack(target)
        } else {
            err = creep.attack(target)
            if (err === ERR_NOT_IN_RANGE) {
                moveWithinRoom(creep, { pos: target.pos, range: 1 })
            }
        }
        if (err === ERR_NOT_IN_RANGE) {
            healSelf(creep)
        } else if (err !== OK) {
            creep.heal(creep)
            Logger.warning('attacker:attack:failed', creep.name, target, err)
        }
        return err
    },

    /**
     * Cleans up the attacker when no targets remain. While a player may come back, the base wants
     * its defenders: one that recycled itself would only be spawned again.
     * @param creep - The attacker creep
     */
    cleanup(creep: Creep): void {
        if (creep.room.name === creep.memory.home) {
            if (new HostileRecorder(creep.room.name).playerThreat()) {
                parkOffRoad(creep)
                return
            }
            recycle(creep)
            return
        }
        goHome(creep)
        Logger.info('attacker:no-targets', creep.name)
    },

    /**
     * Creates an attacker creep.
     * @param spawnManager - The spawn to create from
     * @param roomName - Target room for the attacker
     * @param capacity - Energy capacity override
     * @param maxAttackParts - Maximum attack parts limit
     * @param asPair - Whether to spawn as a paired attacker
     */
    create(
        spawnManager: SpawnManager,
        roomName: string,
        capacity: number | null = null,
        maxAttackParts: number | null = null,
        asPair = false,
    ): number {
        capacity = capacity ? capacity : spawnManager.room.energyCapacityAvailable
        return spawnAttacker(
            spawnManager,
            roomName,
            calculateParts(capacity, maxAttackParts),
            asPair,
        )
    },

    /**
     * Creates an attacker for an invader core with no creeps guarding it: as many ATTACK parts as
     * the energy allows, each with a MOVE. The core cannot hurt it, so it needs no TOUGH or HEAL,
     * and it destroys the core as fast as it can, then goes home to be recycled.
     */
    createCoreBuster(spawnManager: SpawnManager, roomName: string, capacity: number): number {
        return spawnAttacker(spawnManager, roomName, calculateCoreBusterParts(capacity))
    },
}

function spawnAttacker(
    spawnManager: SpawnManager,
    roomName: string,
    parts: BodyPartConstant[],
    asPair = false,
): number {
    const memory = {
        role: ROLE,
        home: spawnManager.room.name,
        roomName,
    } as AttackerMemory
    if (asPair) {
        memory.asPair = true
        memory.paired = false
    }
    return spawnManager.spawnCreep(parts, createCreepName(ROLE), { memory })
}

/** Body of an attacker for an unguarded invader core: [ATTACK, MOVE] for all the energy */
export function calculateCoreBusterParts(capacity: number): BodyPartConstant[] {
    return fromBodyPlan(capacity, [ATTACK, MOVE])
}

/** Energy for the smallest attacker: one ATTACK and one MOVE part */
export function minAttackerCost(): number {
    return BODYPART_COST[ATTACK] + BODYPART_COST[MOVE]
}

/**
 * Calculates body parts for an attacker with optional heal part.
 * @param capacity - Available energy capacity
 * @param maxCopies - Maximum number of body part copies
 */
export function calculateParts(
    capacity: number,
    maxCopies: number | null = null,
): BodyPartConstant[] {
    maxCopies = maxCopies ? maxCopies : 50
    const fixed =
        capacity >= BODYPART_COST[HEAL] + BODYPART_COST[ATTACK] + BODYPART_COST[MOVE] * 2
            ? [HEAL, MOVE]
            : []
    const SORT_ORDER = [TOUGH, MOVE, ATTACK, HEAL]
    const parts = fromBodyPlan(capacity, [ATTACK, MOVE], {
        maxCopies,
        fixed,
        // At most one TOUGH per ATTACK: armor and the MOVE to carry it cost spawn time
        padding: { plan: [TOUGH, MOVE], cap: 1 },
    })
    parts.sort(
        (a, b) =>
            SORT_ORDER.indexOf(a as TOUGH | MOVE | ATTACK | HEAL) -
            SORT_ORDER.indexOf(b as TOUGH | MOVE | ATTACK | HEAL),
    )

    // Validate that we have at least one ATTACK part
    const hasAttackPart = parts.some((part) => part === ATTACK)
    if (!hasAttackPart) {
        Logger.warning('attacker:calculateParts:no-attack-parts', capacity, parts)
        return []
    }

    return parts
}

export default roleAttacker
