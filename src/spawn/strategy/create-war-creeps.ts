import { SpawnManager } from 'managers/spawn-manager'
import * as Logger from 'utils/logger'
import { ATTACKERS_COUNT, MAX_USEFUL_ENERGY } from './constants'
import WarDepartment, { WarStatus } from 'war-department'
import { getCreeps, getLogisticsCreeps } from 'utils/creep'
import roleAttacker, { AttackerMemory } from 'roles/attacker'
import { PREFERENCE_WORKER } from 'roles/logistics-constants'
import RoleLogistics from 'roles/logistics'
import SourcesManager from 'managers/sources-manager'
import { isEnergyRestricted } from './utils'
import { isTravelTask } from 'tasks/travel/utils'
import roleClaimer, { ClaimerMemory } from 'roles/claim'
import roleScout from 'roles/scout'
import { wrap } from 'utils/profiling'

/** Counts our creeps of a role sent to a room, so creeps working in the mines do not count. */
function countSentTo(role: string, room: Room, target: string): number {
    return getCreeps(role, room).filter(
        (creep) => (creep.memory as AttackerMemory | ClaimerMemory).roomName === target,
    ).length
}

/**
 * Spawns creeps for war operations based on WarStatus.
 * Handles scouts, attackers/healers (paired), claimers, and remote workers.
 * Returns OK if spawned, null if nothing needed.
 */
export const createImportantWarCreeps = wrap(
    (spawnManager: SpawnManager, warDepartment: WarDepartment): number | null => {
        const room = spawnManager.room
        const status = warDepartment.status
        const capacity = Math.min(MAX_USEFUL_ENERGY, room.energyCapacityAvailable)
        const scouts = getCreeps('scout', room).filter(
            (creep) =>
                creep.memory.tasks.length > 0 &&
                isTravelTask(creep.memory.tasks[0]) &&
                creep.memory.tasks[0].destination === warDepartment.target &&
                creep.memory.tasks[0].permanent,
        )

        if (warDepartment.hasSafeMode() || warDepartment.hasOverwhelmingForce()) {
            Logger.info(
                'create-war-creeps:safe-mode-check:failed',
                warDepartment.hasSafeMode(),
                warDepartment.hasOverwhelmingForce(),
            )
            return null
        }

        if (warDepartment.targetRoom === undefined && warDepartment.status !== WarStatus.ATTACK) {
            if (scouts.length === 0) {
                return roleScout.create(spawnManager, warDepartment.target, true)
            }
            Logger.info('create-war-creeps:scout-check:failed', scouts.length)
            return null
        }

        const attackersSent = countSentTo('attack', room, warDepartment.target)
        if (warDepartment.needsProtection && attackersSent < ATTACKERS_COUNT) {
            return roleAttacker.create(spawnManager, warDepartment.target, capacity)
        }

        if (status === WarStatus.ATTACK) {
            // Attackers carry their own HEAL part, so no healers go with them.
            // A room with defenders or an owner (and so towers) gets twice as many.
            const defended = warDepartment.hasHostiles() || warDepartment.hasHostileController()
            const attackersWanted = defended ? ATTACKERS_COUNT * 2 : ATTACKERS_COUNT
            Logger.info('war-stuff', room.name, attackersSent, attackersWanted)
            if (attackersSent < attackersWanted) {
                return roleAttacker.create(spawnManager, warDepartment.target, capacity)
            } else if (warDepartment.needsAttackClaimer()) {
                const claimersSent = countSentTo('claimer', room, warDepartment.target)
                if (claimersSent === 0) {
                    return roleClaimer.create(spawnManager, warDepartment.target, {
                        attack: true,
                        claim: warDepartment.ownRoom,
                    })
                } else if (
                    warDepartment.claimerSpotsAvailable() > claimersSent &&
                    isEnergyRestricted(room)
                ) {
                    return roleClaimer.create(spawnManager, warDepartment.target, {
                        attack: true,
                        claim: warDepartment.ownRoom,
                    })
                }
            }
        }

        if (!warDepartment.targetRoom) {
            return null
        }
        const remoteWorkers = getLogisticsCreeps({ room: warDepartment.targetRoom })
        for (const creep of remoteWorkers) {
            Logger.info(
                'create-war-creeps:remote-workers',
                creep.name,
                creep.room.name,
                creep.pos.x,
                creep.pos.y,
            )
        }
        const sourcesManager = SourcesManager.create(warDepartment.targetRoom)
        if (!sourcesManager) {
            return null
        }

        if (status === WarStatus.CLAIM || status === WarStatus.CLEAR_OWNER) {
            if (warDepartment.hasStrongInvaderCore()) {
                // A standing core renews its reservation every tick, so claimers would be wasted
                if (warDepartment.hasUndefendedInvaderCore() && attackersSent < ATTACKERS_COUNT) {
                    return roleAttacker.create(spawnManager, warDepartment.target, capacity)
                }
                return null
            }
            const claimersSent = countSentTo('claimer', room, warDepartment.target)
            if (claimersSent === 0) {
                const minimal = warDepartment.canMinimallyClaim()
                // Someone's reservation takes many CLAIM parts to clear, so wait for a full size claimer
                return roleClaimer.create(
                    spawnManager,
                    warDepartment.target,
                    minimal ? { minimal, capacity } : { capacity },
                )
            } else if (
                warDepartment.claimerSpotsAvailable() > claimersSent &&
                !warDepartment.canMinimallyClaim()
            ) {
                return roleClaimer.create(spawnManager, warDepartment.target)
            }
        } else if (status === WarStatus.SPAWN) {
            Logger.info(
                'create-war-creeps',
                'spawn',
                remoteWorkers.length,
                isEnergyRestricted(room),
            )
            if (remoteWorkers.length === 0) {
                Logger.info('create-war-creeps:no-remote-workers')
                return RoleLogistics.createCreep(spawnManager, PREFERENCE_WORKER, {
                    home: warDepartment.target,
                    noSuicide: true,
                })
            }

            if (remoteWorkers.length < 2) {
                Logger.info('create-war-creeps:remote-workers-less-than-2')
                return RoleLogistics.createCreep(spawnManager, PREFERENCE_WORKER, {
                    home: warDepartment.target,
                    noSuicide: true,
                })
            } else if (!sourcesManager.hasAllContainerHarvesters()) {
                Logger.info('create-war-creeps:missing-container-harvesters')
                return sourcesManager.createHarvester(spawnManager, { rescue: true })
            } else if (remoteWorkers.length < 4) {
                Logger.info('create-war-creeps:preference-worker')
                return RoleLogistics.createCreep(spawnManager, PREFERENCE_WORKER, {
                    home: warDepartment.target,
                    noSuicide: true,
                })
            }
        }
        return null
    },
    'createWarCreeps',
)

/**
 * Spawns extra workers for war target room when in SPAWN status (bootstrapping new room).
 * Like the workers createImportantWarCreeps sends, they never suicide when idle: they walk
 * several rooms to get there and wait for harvesters to arrive.
 */
export const createLatentSpawnWorkers = (
    spawnManager: SpawnManager,
    warDepartment: WarDepartment,
): number | null => {
    if (warDepartment.status !== WarStatus.SPAWN) {
        return null
    }
    return RoleLogistics.createCreep(spawnManager, PREFERENCE_WORKER, {
        home: warDepartment.target,
        noSuicide: true,
    })
}
