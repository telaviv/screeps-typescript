import * as PickupTask from 'tasks/pickup'
import * as TaskRunner from 'tasks/runner'
import * as TransferTask from 'tasks/transfer'
import * as WithdrawTask from 'tasks/withdraw'
import { ResourceCreep, ResourceCreepMemory } from 'tasks/types'
import { dropAtStorage, isNextToStorage } from 'utils/storage-drop'
import {
    getNonVirtualContainers,
    getVirtualControllerLink,
    getStorageStructures,
    isStorageStructure,
} from '../utils/virtual-storage'
import { WithdrawObject } from 'tasks/withdraw/object'
import { profile, wrap } from 'utils/profiling'
import { LogisticsCreep } from './logistics-constants'
import { fromBodyPlan } from 'utils/parts'
import { getLinks } from 'utils/room'
import { moveOffExitTile } from 'utils/creep'
import { moveWithinRoom } from 'utils/travel'

const ROLE = 'rebalancer'

export interface Rebalancer extends ResourceCreep {
    memory: RebalancerMemory
    storageTransfered: boolean
}

interface RebalancerMemory extends ResourceCreepMemory {
    role: 'rebalancer'
    home: string
    tookFromStorage?: boolean
}

export function isRebalancer(creep: Creep): creep is Rebalancer {
    return (creep as LogisticsCreep).memory.role === ROLE
}

export class RebalancerCreep {
    readonly creep: Rebalancer

    constructor(creep: Rebalancer) {
        this.creep = creep
    }

    get memory(): RebalancerMemory {
        return this.creep.memory
    }

    @profile
    run(): void {
        if (this.creep.spawning) {
            return
        }
        if (moveOffExitTile(this.creep)) {
            return
        }
        if (getLinks(this.creep.room).length === 3) {
            this.creep.suicide()
        }

        if (this.creep.memory.tasks.length > 0) {
            const task = this.creep.memory.tasks[0]
            if (task.type === 'pickup' || task.type === 'withdraw') {
                this.creep.say('🟰⚡')
            } else {
                this.creep.say('🟰🟰')
            }
            TaskRunner.run(task, this.creep)
            return
        } else if (this.creep.store.getUsedCapacity() < 50) {
            this.collectEnergy()
        } else if (!this.topUp()) {
            this.rebalance()
        }
        if (this.creep.memory.tasks.length > 0) {
            const task = this.creep.memory.tasks[0]
            TaskRunner.run(task, this.creep)
            return
        } else if (this.creep.store.getUsedCapacity() >= 50) {
            this.collectEnergy()
        } else {
            this.moveToIdlePosition()
        }
    }

    @profile
    collectEnergy(): void {
        if ((this.creep.ticksToLive ?? Infinity) < 50) {
            this.creep.suicide()
        }
        this.creep.say('🟰⚡')

        // Phase 1: Try to collect from non-storage sources (pickup or containers). Energy left next
        // to the storage is already where it belongs.
        let success = PickupTask.makeRequest(this.creep, {
            exclude: (resource) => isNextToStorage(resource, this.creep.memory.home),
        })
        if (success) {
            this.creep.memory.tookFromStorage = false
            return
        }

        success = WithdrawTask.makeRequest(this.creep, {
            excludeVirtualStorage: true,
            sortBy: 'amount',
        })
        if (success) {
            this.creep.memory.tookFromStorage = false
            return
        }

        // Phase 2: No non-storage sources available, check if there are transfer tasks that need filling
        // If so, withdraw from storage to service those tasks
        const hasTransferTasks = this.hasAvailableTransferTasks()
        if (hasTransferTasks) {
            success = WithdrawTask.makeRequest(this.creep, {
                sortBy: 'amount',
            })
            if (success) {
                this.creep.memory.tookFromStorage = true
                return
            }
        }

        // Nothing to do
        this.rebalance()
    }

    /**
     * Before delivering, takes energy within 1 tile while there is room for at least 50 more: one
     * more tick and no more walking. Never from the storage, the container standing in for it, or
     * the controller's container, which it delivers to.
     */
    @profile
    topUp(): boolean {
        if (this.creep.store.getFreeCapacity() < 50) {
            return false
        }
        const home = this.creep.memory.home
        const piles = this.creep.pos.findInRange(FIND_DROPPED_RESOURCES, 1, {
            filter: (resource) =>
                resource.resourceType === RESOURCE_ENERGY && !isNextToStorage(resource, home),
        })
        for (const pile of piles) {
            if (PickupTask.addPickupTask(this.creep, pile)) {
                return true
            }
        }
        const controllerLink = getVirtualControllerLink(home)
        const containers = this.creep.pos.findInRange<StructureContainer>(FIND_STRUCTURES, 1, {
            filter: (structure) =>
                structure.structureType === STRUCTURE_CONTAINER &&
                structure.id !== controllerLink?.id &&
                !isStorageStructure(structure),
        })
        for (const container of containers) {
            if (WithdrawObject.get(container.id).resourcesAvailable(RESOURCE_ENERGY) < 50) {
                continue
            }
            if (WithdrawTask.addWithdrawTask(this.creep, container)) {
                return true
            }
        }
        return false
    }

    @profile
    hasAvailableTransferTasks(): boolean {
        // Check if there are structures that need energy (excluding virtual storage)
        const extensions = this.creep.room
            .find(FIND_MY_STRUCTURES)
            .filter(
                (s) =>
                    (s.structureType === STRUCTURE_EXTENSION ||
                        s.structureType === STRUCTURE_SPAWN ||
                        s.structureType === STRUCTURE_TOWER) &&
                    s.store &&
                    s.store.getFreeCapacity(RESOURCE_ENERGY) > 0,
            )

        if (extensions.length > 0) {
            return true
        }

        // Check virtual controller link container
        const virtualControllerLink = getVirtualControllerLink(this.creep.memory.home)
        if (
            virtualControllerLink &&
            virtualControllerLink.structureType === STRUCTURE_CONTAINER &&
            virtualControllerLink.store.getFreeCapacity(RESOURCE_ENERGY) > 0
        ) {
            return true
        }

        return false
    }

    @profile
    rebalance(): void {
        this.creep.say('🟰🟰')

        // Phase 2 behavior: deposit to other structures that need energy
        const virtualControllerLink = getVirtualControllerLink(this.creep.memory.home)
        if (virtualControllerLink && virtualControllerLink.structureType === STRUCTURE_CONTAINER) {
            const structure = TransferTask.makeRequest(this.creep, {
                structure: virtualControllerLink,
            })
            if (structure) {
                this.creep.memory.tookFromStorage = false
                return
            }
        }

        if (this.hasAvailableTransferTasks()) {
            const structure = TransferTask.makeRequest(this.creep)
            if (structure) {
                this.creep.memory.tookFromStorage = false
                return
            }
        }

        // If we withdrew from storage but have nowhere to deliver, wander rather than
        // depositing back to storage and creating a pickup/deposit loop
        if (this.creep.memory.tookFromStorage) {
            this.moveToIdlePosition()
            return
        }

        // Phase 1 behavior: deposit to storage
        const virtualStorage = getStorageStructures(this.creep.memory.home).find(
            (s) => s.store.getFreeCapacity(RESOURCE_ENERGY) > 0,
        )
        if (virtualStorage) {
            const structure = TransferTask.makeRequest(this.creep, { structure: virtualStorage })
            if (structure) {
                return
            }
        }
        if (TransferTask.makeRequest(this.creep)) {
            return
        }
        dropAtStorage(this.creep)
    }

    @profile
    moveToIdlePosition(): void {
        const containers = getNonVirtualContainers(this.creep.room)
        if (containers.length === 0) {
            return
        }
        containers.sort(
            (a, b) =>
                b.store.getUsedCapacity(RESOURCE_ENERGY) - a.store.getUsedCapacity(RESOURCE_ENERGY),
        )
        const container = containers[0]
        if (this.creep.pos.inRangeTo(container, 2)) {
            return
        }
        moveWithinRoom(this.creep, { pos: containers[0].pos, range: 2 }, { reusePath: 20 })
    }
}

const roleRebalancer = {
    run: wrap((creep: Rebalancer) => {
        const rebalancer = new RebalancerCreep(creep)
        rebalancer.run()
    }, 'roleRebalancer:run'),

    /**
     * Creates a rebalancer of up to 12 CARRY parts. Once the room's roads are built it needs only
     * one MOVE for every two CARRY, as energy haulers do.
     */
    create(spawn: StructureSpawn, capacity?: number, roadsBuilt = false): number {
        if (!capacity) {
            capacity = spawn.room.energyAvailable
        }
        const name = `${ROLE}:${spawn.room.name}:${Game.time}`
        const body = roadsBuilt
            ? fromBodyPlan(capacity, [CARRY, CARRY, MOVE], { maxCopies: 6 })
            : fromBodyPlan(capacity, [CARRY, MOVE], { maxCopies: 12 })
        return spawn.spawnCreep(body, name, {
            memory: {
                role: ROLE,
                home: spawn.room.name,
                tasks: [],
                idleTimestamp: null,
            } as RebalancerMemory,
        })
    },
}

export default roleRebalancer
