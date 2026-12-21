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
import { recordRebalancerIdle } from 'rebalancer-control'

const ROLE = 'rebalancer'

export interface Rebalancer extends ResourceCreep {
    memory: RebalancerMemory
    storageTransfered: boolean
}

interface RebalancerMemory extends ResourceCreepMemory {
    role: 'rebalancer'
    home: string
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
            // Nothing to collect: counted for the rebalancer count, as a base whose rebalancers
            // are often idle keeps fewer
            if (this.creep.room.name === this.creep.memory.home) {
                recordRebalancerIdle(this.creep.room)
            }
            this.moveToIdlePosition()
        }
    }

    /**
     * Collects energy from the sources: piles and containers, never the storage, the container
     * standing in for it, the controller's container, or energy already next to the storage.
     */
    @profile
    collectEnergy(): void {
        if ((this.creep.ticksToLive ?? Infinity) < 50) {
            this.creep.suicide()
        }
        this.creep.say('🟰⚡')
        const home = this.creep.memory.home
        if (
            PickupTask.makeRequest(this.creep, {
                exclude: (resource) => isNextToStorage(resource, home),
            })
        ) {
            return
        }
        const controllerLink = getVirtualControllerLink(home)
        WithdrawTask.makeRequest(this.creep, {
            excludeVirtualStorage: true,
            sortBy: 'amount',
            exclude: (target) => target.id === controllerLink?.id,
        })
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

    /**
     * Brings its energy to the storage, or the container standing in for it. Once that is full, it
     * fills the towers, extensions and spawns instead, and failing those leaves it by the storage.
     */
    @profile
    rebalance(): void {
        this.creep.say('🟰🟰')
        const virtualStorage = getStorageStructures(this.creep.memory.home).find(
            (s) => s.store.getFreeCapacity(RESOURCE_ENERGY) > 0,
        )
        if (virtualStorage && TransferTask.makeRequest(this.creep, { structure: virtualStorage })) {
            return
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
