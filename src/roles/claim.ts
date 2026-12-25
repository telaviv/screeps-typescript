import { SpawnManager } from 'managers/spawn-manager'
import includes from 'lodash/includes'

import * as Logger from 'utils/logger'
import { moveToRoom, moveWithinRoom } from 'utils/travel'
import { createCreepName } from 'utils/creep-name'
import { clearConstructionSites } from 'utils/room'
import { getNonObstacleNeighbors } from 'utils/room-position'
import { fromBodyPlanSafe } from 'utils/parts'
import { isOwnedStructure } from './attacker'
import { isStockToKeep } from 'old-storage'
import { wrap } from 'utils/profiling'

const ROLE = 'claimer'

export interface Claimer extends Creep {
    memory: ClaimerMemory
}

export interface ClaimerMemory extends CreepMemory {
    role: 'claimer'
    roomName: string
    attack?: boolean
    /** An attacking claimer that claims the room once nobody else holds it, instead of reserving it */
    claim?: boolean
    reserve?: boolean
}

interface CreateOptions {
    capacity?: number
    minimal?: boolean
    attack?: boolean
    claim?: boolean
    reserve?: boolean
}

const roleClaimer = {
    run: wrap((creep: Claimer) => {
        if (creep.spawning) {
            return
        }

        if (creep.memory.roomName !== creep.room.name) {
            moveToRoom(creep, creep.memory.roomName, { skipMinePath: true })
            return
        }

        const targetRoom = Game.rooms[creep.memory.roomName]
        if (targetRoom && !targetRoom.controller) {
            Logger.info('claimer:no-controller', creep.name)
            return
        }

        if (!targetRoom.controller) {
            Logger.error('claimer:no-controller', creep.name, targetRoom.name)
            return
        }

        if (targetRoom.controller.my) {
            Logger.info('claimer:room-is-mine', creep.name, targetRoom.name)
            clearConstructionSites(targetRoom)
            for (const structure of targetRoom.find(FIND_STRUCTURES)) {
                if ((!isOwnedStructure(structure) || !structure.my) && !isStockToKeep(structure)) {
                    structure.destroy()
                }
            }
            creep.suicide()
            return
        }

        if (targetRoom.controller?.safeMode) {
            return
        }

        if (!creep.pos.inRangeTo(targetRoom.controller.pos, 1)) {
            const availableSpots = getNonObstacleNeighbors(targetRoom.controller.pos).length
            const occupants = targetRoom.controller.pos.findInRange(FIND_MY_CREEPS, 1).length
            if (occupants >= availableSpots) {
                moveWithinRoom(creep, { pos: targetRoom.controller.pos, range: 2 })
                return
            }
        }

        let err
        if (
            targetRoom.controller.owner ||
            (targetRoom.controller.reservation &&
                targetRoom.controller.reservation.username !== global.USERNAME)
        ) {
            err = creep.attackController(targetRoom.controller)
            if (err === ERR_NOT_IN_RANGE) {
                moveWithinRoom(creep, { pos: targetRoom.controller.pos, range: 1 })
            } else if (!includes([OK, ERR_TIRED], err)) {
                Logger.warning('claimer:attack:failed', creep.name, err)
            }
        } else if (creep.memory.attack && !creep.memory.claim) {
            err = creep.reserveController(targetRoom.controller)
            if (err === ERR_NOT_IN_RANGE) {
                moveWithinRoom(creep, { pos: targetRoom.controller.pos, range: 1 })
            } else if (err !== OK) {
                Logger.warning('claimer:reservation:failed', creep.name, err)
            }
        } else if (creep.memory.reserve) {
            err = creep.reserveController(targetRoom.controller)
            if (err === ERR_NOT_IN_RANGE) {
                moveWithinRoom(creep, { pos: targetRoom.controller.pos, range: 1 })
            } else if (err !== OK) {
                Logger.warning('claimer:reservation:failed', creep.name, err)
            }
        } else {
            err = creep.claimController(targetRoom.controller)
            if (err === ERR_NOT_IN_RANGE) {
                err = moveWithinRoom(creep, { pos: targetRoom.controller.pos, range: 1 })
            } else if (err === ERR_GCL_NOT_ENOUGH && creep.memory.attack) {
                // Hold the room until the GCL allows another one
                err = creep.reserveController(targetRoom.controller)
            } else if (err !== OK) {
                Logger.warning('claimer:claim:failed', creep.name, err)
            }
        }
    }, 'runClaimer'),

    canCreate(spawnManager: SpawnManager): boolean {
        const energyAvailable = spawnManager.room.energyAvailable
        const parts = calculateParts(energyAvailable)
        return parts !== null
    },

    create(spawnManager: SpawnManager, roomName: string, opts?: CreateOptions): number {
        const capacity = opts?.capacity ?? spawnManager.room.energyAvailable
        let parts = calculateParts(capacity)
        if (parts === null || parts.length === 0) {
            return ERR_NOT_ENOUGH_ENERGY
        }
        if (opts?.minimal) {
            parts = calculateMinimalParts(capacity)
        }
        const memory = {
            role: ROLE,
            home: spawnManager.room.name,
            roomName,
        } as ClaimerMemory
        if (opts?.attack) {
            memory.attack = true
        }
        if (opts?.claim) {
            memory.claim = true
        }
        if (opts?.reserve) {
            memory.reserve = true
        }

        const err = spawnManager.spawnCreep(parts, createCreepName(ROLE), {
            memory,
        })
        return err
    },
}

export function calculateParts(capacity: number): BodyPartConstant[] | null {
    return fromBodyPlanSafe(capacity, [CLAIM, MOVE])
}

/**
 * MOVE parts a lone CLAIM part needs to cross swamps at full speed: on a swamp it makes 10
 * fatigue a step, and each MOVE part takes away 2 a tick.
 */
const MINIMAL_CLAIMER_MOVES = 5

/**
 * Body for a claimer that needs one CLAIM part: as many MOVE parts as the energy allows, up to
 * MINIMAL_CLAIMER_MOVES, so it reaches far rooms within its 600 ticks.
 * @param capacity - Energy to spend
 */
export function calculateMinimalParts(capacity: number): BodyPartConstant[] {
    const spare = Math.floor((capacity - BODYPART_COST[CLAIM]) / BODYPART_COST[MOVE])
    const moves = Math.max(1, Math.min(MINIMAL_CLAIMER_MOVES, spare))
    return [CLAIM, ...Array<BodyPartConstant>(moves).fill(MOVE)]
}

export default roleClaimer
