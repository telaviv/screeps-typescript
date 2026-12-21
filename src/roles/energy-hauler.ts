import sortBy from 'lodash/sortBy'

import * as Logger from 'utils/logger'
import * as PickupTask from 'tasks/pickup'
import * as TaskRunner from 'tasks/runner'
import * as TransferTask from 'tasks/transfer'
import * as WithdrawTask from 'tasks/withdraw'
import { ResourceCreep, ResourceCreepMemory } from 'tasks/types'
import { addMineralWithdrawTask, mineralsToCollect } from 'tasks/mineral-withdraw'
import { getSpawns, getTowers } from 'utils/room'
import { recordHaulerIdle } from 'energy-hauler-control'
import { LogisticsCreep } from './logistics-constants'
import { fromBodyPlan } from 'utils/parts'
import { getRenewInformation, moveOffExitTile } from 'utils/creep'
import { getStorageStructures, getVirtualControllerLink } from '../utils/virtual-storage'
import { isMineralWithdrawTask } from 'tasks/mineral-withdraw/utils'
import { isWithdrawTask } from 'tasks/withdraw/utils'
import { moveWithinRoom } from 'utils/travel'
import { dropAtStorage, isNextToStorage } from 'utils/storage-drop'
import { isLinkedSourceContainer } from 'managers/link-manager'
import { profile } from 'utils/profiling'

const ROLE = 'energy-hauler'
const MAX_CARRY_CAPACITY = 5000
/** Haulers holding less than this count as empty */
const MIN_LOAD = 50
/** Ticks a hauler needs to live to bring minerals back safely */
const MIN_TICKS_FOR_MINERALS = 200
/** Minerals worth a trip, unless the hauler carries less */
const MIN_MINERAL_TRIP = 1500

/**
 * Ticks, on top of its spawn time, before an energy hauler dies that its replacement is spawned:
 * time for the spawn to finish what it is spawning, so the replacement arrives as it dies
 */
export const PRESPAWN_MARGIN = 50

export interface EnergyHauler extends ResourceCreep {
    memory: EnergyHaulerMemory
}

interface EnergyHaulerMemory extends ResourceCreepMemory {
    role: 'energy-hauler'
    home: string
    lastWithdraw?: { id: string; time: number }
    creationCapacity: number
    roadsBuilt: boolean
    autoRenew: boolean
}

export function isEnergyHauler(creep: Creep): creep is EnergyHauler {
    return (creep as LogisticsCreep).memory.role === ROLE
}

function carriedMineral(creep: Creep): ResourceConstant | undefined {
    return (Object.keys(creep.store) as ResourceConstant[]).find(
        (resource) => resource !== RESOURCE_ENERGY && creep.store.getUsedCapacity(resource) > 0,
    )
}

export class EnergyHaulerCreep {
    readonly creep: EnergyHauler

    constructor(creep: EnergyHauler) {
        this.creep = creep
    }

    get memory(): EnergyHaulerMemory {
        return this.creep.memory
    }

    get autoRenew(): boolean {
        return this.memory.autoRenew ?? false
    }

    get energy(): number {
        return this.creep.store.getUsedCapacity(RESOURCE_ENERGY)
    }

    @profile
    run(): void {
        if (this.creep.spawning) {
            return
        }
        if (moveOffExitTile(this.creep)) {
            return
        }
        // Counted for the hauler count: a base whose haulers are often idle keeps fewer
        if (
            this.creep.room.name === this.creep.memory.home &&
            this.creep.memory.tasks.length === 0 &&
            this.isRoomFilled()
        ) {
            recordHaulerIdle(this.creep.room)
        }
        // Before the idle check, which would leave a hauler waiting halfway through a mineral trip
        if (this.haulMinerals()) {
            return
        }
        // Finish a task before idling, or it would keep the hauler from doing anything else
        if (this.creep.memory.tasks.length === 0 && this.nothingToDo()) {
            this.idleNearSpawn()
            return
        }

        if (this.creep.memory.tasks.length > 0) {
            this.runTask()
            return
        }

        const startedEmpty = this.creep.store.getUsedCapacity() < MIN_LOAD
        if (startedEmpty) {
            this.collectEnergy()
        } else {
            this.deliverEnergy()
        }

        if (this.creep.memory.tasks.length > 0) {
            this.runTask()
            return
        }

        if (this.creep.store.getUsedCapacity() > 0) {
            this.deliverEnergy()
        } else if (!startedEmpty) {
            this.collectEnergy()
        }

        if (this.creep.memory.tasks.length > 0) {
            this.runTask(false)
            return
        }

        const spawns = getSpawns(this.creep.room)
        if (spawns.length === 0 || this.autoRenew === false) {
            return
        }
        const sortedSpawns = sortBy(spawns, (spawn) => spawn.pos.getRangeTo(this.creep))
        const closestSpawn = sortedSpawns[0]
        if (!this.creep.pos.isNearTo(closestSpawn)) {
            moveWithinRoom(this.creep, { pos: closestSpawn.pos, range: 1 }, { reusePath: 20 })
        } else if (this.canAutoRenew()) {
            this.autoRenewCreep(closestSpawn)
        }
    }

    /**
     * Brings minerals from their container to storage whenever there is no energy to deliver. One
     * hauler goes at a time, so that the others can keep delivering energy. Returns true if the
     * hauler is busy with minerals.
     */
    @profile
    private haulMinerals(): boolean {
        const { tasks } = this.creep.memory
        if (tasks.length > 0) {
            if (!isMineralWithdrawTask(tasks[0])) {
                return false
            }
            this.runTask()
            return true
        }

        const mineral = carriedMineral(this.creep)
        if (mineral) {
            this.creep.say('🚚💎')
            this.moveToStorage(mineral)
            return true
        }

        if (
            !this.hasMineralsForTrip() ||
            TransferTask.hasUnclaimedDemand(this.creep.room) ||
            (this.creep.ticksToLive ?? 0) < MIN_TICKS_FOR_MINERALS ||
            this.someoneElseHaulsMinerals()
        ) {
            return false
        }
        if (this.energy >= MIN_LOAD) {
            // Make space, because haulers wait with a full load
            this.moveToStorage(RESOURCE_ENERGY)
            return true
        }
        if (!addMineralWithdrawTask(this.creep)) {
            return false
        }
        this.runTask()
        return true
    }

    /** Whether the container has enough minerals to fill the hauler, or 1500 for a big one */
    private hasMineralsForTrip(): boolean {
        const minimum = Math.min(MIN_MINERAL_TRIP, this.creep.store.getCapacity())
        return mineralsToCollect(this.creep.room) >= Math.max(minimum, 1)
    }

    private someoneElseHaulsMinerals(): boolean {
        return this.creep.room
            .find(FIND_MY_CREEPS)
            .some(
                (creep) =>
                    creep.name !== this.creep.name &&
                    isEnergyHauler(creep) &&
                    (creep.memory.tasks.some(isMineralWithdrawTask) || !!carriedMineral(creep)),
            )
    }

    private moveToStorage(resource: ResourceConstant): void {
        const storage = this.creep.room.storage
        const err = storage ? this.creep.transfer(storage, resource) : ERR_NOT_FOUND
        if (storage && err === ERR_NOT_IN_RANGE) {
            moveWithinRoom(this.creep, { pos: storage.pos, range: 1 })
        } else if (err !== OK) {
            // Holding on to it would keep the hauler from delivering energy
            Logger.warning('energy-hauler:move-to-storage:failure', this.creep.name, resource, err)
            this.creep.drop(resource)
        }
    }

    /** Checks if the spawns, extensions and towers have all the energy they need */
    private isRoomFilled(): boolean {
        const towers = getTowers(this.creep.room)
        // Towers must be at least 75% full before the hauler considers them "filled."
        // The old threshold (25%) meant a tower at 26% energy was ignored entirely.
        const towersFilled = towers.every(
            (tower) =>
                tower.store.getFreeCapacity(RESOURCE_ENERGY) <
                tower.store.getCapacity(RESOURCE_ENERGY) * 0.25,
        )
        return (
            towersFilled &&
            this.creep.room.energyAvailable === this.creep.room.energyCapacityAvailable
        )
    }

    @profile
    nothingToDo(): boolean {
        return this.isRoomFilled() && (this.creep.ticksToLive ?? 0) > 1400
    }

    /** Moves to the closest spawn and waits there when genuinely idle. */
    private idleNearSpawn(): void {
        const spawns = getSpawns(this.creep.room)
        if (spawns.length === 0) {
            return
        }
        const sortedSpawns = sortBy(spawns, (spawn) => spawn.pos.getRangeTo(this.creep))
        const closestSpawn = sortedSpawns[0]
        if (!this.creep.pos.isNearTo(closestSpawn)) {
            moveWithinRoom(this.creep, { pos: closestSpawn.pos, range: 1 }, { reusePath: 20 })
        } else if (this.canAutoRenew()) {
            this.autoRenewCreep(closestSpawn)
        }
    }

    canAutoRenew(): boolean {
        const { cost, ticks } = getRenewInformation(this.creep)
        const spawns = getSpawns(this.creep.room)
        return (
            spawns.length > 0 &&
            spawns[0].spawning === null &&
            cost <= this.energy &&
            CREEP_LIFE_TIME - (this.creep.ticksToLive ?? 0) > ticks
        )
    }

    runTask(say = true): void {
        if (this.creep.memory.tasks.length > 0) {
            const task = this.creep.memory.tasks[0]
            if (task.type === 'pickup' || task.type === 'withdraw') {
                if (say) this.creep.say('🚚⚡')
                if (task.type === 'withdraw' && isWithdrawTask(task)) {
                    this.creep.memory.lastWithdraw = { id: task.withdrawId, time: Game.time }
                } else {
                    this.creep.memory.lastWithdraw = undefined
                }
            } else if (task.type === 'transfer') {
                if (say) this.creep.say('🚚🚚')
            } else if (isMineralWithdrawTask(task)) {
                if (say) this.creep.say('🚚💎')
            }
            TaskRunner.run(task, this.creep)
        }
    }

    @profile
    collectEnergy(): void {
        if ((this.creep.ticksToLive ?? Infinity) < 50) {
            this.creep.suicide()
        }
        // With nothing to fill, the storage and the energy left by it stay put: the hauler brings
        // energy to the storage from elsewhere instead. Containers at sources with a link are left
        // alone too, as their energy gets to the storage through the link
        const home = this.creep.memory.home
        const demand = TransferTask.hasUnclaimedDemand(this.creep.room)
        const success = PickupTask.makeRequest(
            this.creep,
            demand ? undefined : { exclude: (resource) => isNextToStorage(resource, home) },
        )
        if (success) {
            return
        }

        WithdrawTask.makeRequest(this.creep, {
            sortBy: 'amount',
            excludeVirtualStorage: !demand,
            exclude: !demand
                ? (target) =>
                      'structureType' in target &&
                      target.structureType === STRUCTURE_CONTAINER &&
                      isLinkedSourceContainer(target.room, target.pos)
                : undefined,
        })
    }

    /**
     * Whether the energy being carried came from this structure. This must not expire: an
     * empty hauler withdraws from storage again, so returning it there just loops forever.
     */
    private lastWithdrewFrom(id: string): boolean {
        return this.creep.memory.lastWithdraw?.id === id
    }

    @profile
    deliverEnergy(): void {
        const success = TransferTask.makeRequest(this.creep, { excludeVirtualStorage: true })
        if (success) {
            return
        }
        const virtualStorage = getStorageStructures(this.creep.memory.home).find(
            (s) => s.store.getFreeCapacity(RESOURCE_ENERGY) > 0,
        )
        if (virtualStorage) {
            // Energy from the storage goes back once nothing needs it, so the hauler can go fetch
            // energy from elsewhere. It cannot loop: collectEnergy only takes from the storage
            // when something needs energy.
            if (
                this.lastWithdrewFrom(virtualStorage.id) &&
                TransferTask.hasUnclaimedDemand(this.creep.room)
            ) {
                return
            }
            const transferred = TransferTask.makeRequest(this.creep, { structure: virtualStorage })
            if (transferred) {
                return
            }
        }

        // Try virtual controller link container
        const virtualControllerLink = getVirtualControllerLink(this.creep.memory.home)
        if (virtualControllerLink && virtualControllerLink.structureType === STRUCTURE_CONTAINER) {
            if (this.lastWithdrewFrom(virtualControllerLink.id)) {
                return
            }
            if (TransferTask.makeRequest(this.creep, { structure: virtualControllerLink })) {
                return
            }
        }

        // Energy taken from the storage waits for something to need it
        if (this.tookFromStorage()) {
            return
        }
        dropAtStorage(this.creep)
    }

    /** Whether the energy being carried came from one of the room's storage structures */
    private tookFromStorage(): boolean {
        const id = this.creep.memory.lastWithdraw?.id
        return (
            id !== undefined &&
            getStorageStructures(this.creep.memory.home).some((s) => s.id === id)
        )
    }

    @profile
    autoRenewCreep(spawn: StructureSpawn): void {
        spawn.renewCreep(this.creep)
        this.creep.say('🚚⏳')
    }
}

const roleEnergyHauler = {
    run(creep: EnergyHauler): void {
        const energyHauler = new EnergyHaulerCreep(creep)
        energyHauler.run()
    },

    shouldCancelAutoRenew(creep: EnergyHauler, capacity: number, roadsBuilt: boolean): boolean {
        return (
            (creep.memory.autoRenew && creep.memory.creationCapacity < capacity) ||
            !!roadsBuilt !== !!creep.memory.roadsBuilt
        )
    },

    cancelAutoRenew(creep: EnergyHauler): void {
        creep.memory.autoRenew = false
    },

    /**
     * Whether a hauler dies before a replacement started now could be spawned, with
     * PRESPAWN_MARGIN ticks to spare. A spawning hauler has no ticksToLive and is not dying.
     */
    isDying(creep: Creep): boolean {
        return (
            creep.ticksToLive !== undefined &&
            creep.ticksToLive < creep.body.length * CREEP_SPAWN_TIME + PRESPAWN_MARGIN
        )
    },

    create(spawn: StructureSpawn, capacity?: number, roadsBuilt = false): number {
        if (!capacity) {
            capacity = spawn.room.energyCapacityAvailable
        }
        const name = `${ROLE}:${spawn.room.name}:${Game.time}`
        let maxCopies = MAX_CARRY_CAPACITY / CARRY_CAPACITY
        let bodyPlan = [CARRY, MOVE]
        if (roadsBuilt) {
            maxCopies = MAX_CARRY_CAPACITY / (CARRY_CAPACITY * 2)
            bodyPlan = [CARRY, CARRY, MOVE]
        }
        return spawn.spawnCreep(fromBodyPlan(capacity, bodyPlan, { maxCopies }), name, {
            memory: {
                role: ROLE,
                home: spawn.room.name,
                tasks: [],
                idleTimestamp: null,
                creationCapacity: capacity,
                roadsBuilt,
                autoRenew: true,
            } as EnergyHaulerMemory,
        })
    },
}

export default roleEnergyHauler
