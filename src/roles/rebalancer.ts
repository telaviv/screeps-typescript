import { SpawnManager } from 'managers/spawn-manager'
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
} from '../utils/virtual-storage'
import { profile, wrap } from 'utils/profiling'
import { LogisticsCreep } from './logistics-constants'
import { areSourcesLinked, isAtLinkedSource } from 'managers/link-manager'
import { fromBodyPlan } from 'utils/parts'
import { moveOffExitTile, recycle } from 'utils/creep'
import { moveWithinRoom } from 'utils/travel'
import { recordRebalancerDelivery, recordRebalancerIdle } from 'rebalancer-control'
import { topUpNearby } from 'utils/top-up'
import { createCreepName } from 'utils/creep-name'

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
        // With a link at every source there is nothing left for it to carry
        const home = Game.rooms[this.creep.memory.home]
        if (home && areSourcesLinked(home)) {
            this.retire()
            return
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

    /** Delivers what it still carries, then recycles, which returns part of its energy */
    private retire(): void {
        if (this.creep.store.getUsedCapacity() === 0) {
            this.creep.memory.tasks = []
            recycle(this.creep)
            return
        }
        this.creep.memory.tasks = this.creep.memory.tasks.filter(
            (task) => task.type !== 'pickup' && task.type !== 'withdraw',
        )
        if (this.creep.memory.tasks.length === 0) {
            this.rebalance()
        }
        if (this.creep.memory.tasks.length > 0) {
            TaskRunner.run(this.creep.memory.tasks[0], this.creep)
        }
    }

    /**
     * Collects energy from the sources: piles and containers, never the storage, the container
     * standing in for it, the controller's container, or energy already next to the storage. A
     * source with a link is left out too: its harvester puts all its energy in the link.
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
                exclude: (resource) =>
                    isNextToStorage(resource, home) || isAtLinkedSource(resource, home),
            })
        ) {
            return
        }
        const controllerLink = getVirtualControllerLink(home)
        WithdrawTask.makeRequest(this.creep, {
            excludeVirtualStorage: true,
            sortBy: 'amount',
            exclude: (target) => target.id === controllerLink?.id || isAtLinkedSource(target, home),
        })
    }

    /** Before delivering, takes energy within 1 tile, containers included */
    @profile
    topUp(): boolean {
        return topUpNearby(this.creep, { containers: true })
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
            const home = Game.rooms[this.creep.memory.home]
            if (home) {
                recordRebalancerDelivery(home, this.creep)
            }
            return
        }
        if (TransferTask.makeRequest(this.creep)) {
            return
        }
        dropAtStorage(this.creep)
    }

    @profile
    moveToIdlePosition(): void {
        const containers = getNonVirtualContainers(this.creep.room).filter(
            (c) => !isAtLinkedSource(c, this.creep.memory.home),
        )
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

/** CARRY parts of a rebalancer that brings in the energy of all sources */
export const MAX_CARRY = 12
/**
 * CARRY parts in a base on links, which bring in part of the energy: the rebalancers there were
 * about 40% full with 12, so this leaves room for more than they usually carry
 */
export const MAX_CARRY_WITH_LINKS = 8

const roleRebalancer = {
    run: wrap((creep: Rebalancer) => {
        const rebalancer = new RebalancerCreep(creep)
        rebalancer.run()
    }, 'roleRebalancer:run'),

    /**
     * Creates a rebalancer of up to maxCarry CARRY parts. Once the room's roads are built it needs
     * only one MOVE for every two CARRY, as energy haulers do.
     */
    create(
        spawnManager: SpawnManager,
        capacity?: number,
        roadsBuilt = false,
        maxCarry = MAX_CARRY,
    ): number {
        if (!capacity) {
            capacity = spawnManager.room.energyAvailable
        }
        const name = createCreepName(ROLE, spawnManager.room.name)
        const body = roadsBuilt
            ? fromBodyPlan(capacity, [CARRY, CARRY, MOVE], { maxCopies: maxCarry / 2 })
            : fromBodyPlan(capacity, [CARRY, MOVE], { maxCopies: maxCarry })
        return spawnManager.spawnCreep(body, name, {
            memory: {
                role: ROLE,
                home: spawnManager.room.name,
                tasks: [],
                idleTimestamp: null,
            } as RebalancerMemory,
        })
    },
}

export default roleRebalancer
