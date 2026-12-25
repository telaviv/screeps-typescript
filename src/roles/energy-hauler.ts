import { SpawnManager } from 'managers/spawn-manager'
import * as PickupTask from 'tasks/pickup'
import * as TaskRunner from 'tasks/runner'
import * as TransferTask from 'tasks/transfer'
import * as WithdrawTask from 'tasks/withdraw'
import { ResourceCreep, ResourceCreepMemory } from 'tasks/types'
import { addMineralWithdrawTask, hasMineralsToCollect } from 'tasks/mineral-withdraw'
import { addLabHaulTask } from 'tasks/lab-haul'
import { bringToStorage } from 'utils/storage-drop'
import { findBoostJob, findLabJob, isMakingCompounds } from 'managers/lab-manager'
import { getTowers } from 'utils/room'
import { recordHaulerIdle } from 'energy-hauler-control'
import { LogisticsCreep } from './logistics-constants'
import { fromBodyPlan } from 'utils/parts'
import { getCreeps, moveOffExitTile, wander } from 'utils/creep'
import { getStorageStructures, getVirtualControllerLink } from '../utils/virtual-storage'
import { isAvoided } from 'utils/deadlock'
import { isLabHaulTask } from 'tasks/lab-haul/utils'
import { isMineralWithdrawTask } from 'tasks/mineral-withdraw/utils'
import { parkOffRoad } from 'utils/parking'
import { topUpNearby } from 'utils/top-up'
import { PickupTarget } from 'tasks/pickup/target'
import { WithdrawObject } from 'tasks/withdraw/object'
import { isEnergyRestricted } from 'spawn/strategy/utils'
import { profile } from 'utils/profiling'
import { createCreepName } from 'utils/creep-name'

const ROLE = 'energy-hauler'
const MAX_CARRY_CAPACITY = 5000
/** Haulers holding less than this count as empty */
const MIN_LOAD = 50
/** Ticks a hauler needs to live to bring minerals back safely */
const MIN_TICKS_FOR_MINERALS = 200
/** Share of its load an idle hauler has room for before it goes back to the storage for more */
const MIN_REFILL_SHARE = 0.25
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
        if (this.haulForLabs()) {
            return
        }
        // Before the idle check, which would leave a hauler waiting halfway through a mineral trip
        if (this.haulMinerals()) {
            return
        }
        if (this.creep.memory.tasks.length > 0) {
            this.runTask()
            return
        }

        const startedEmpty = this.creep.store.getUsedCapacity() < MIN_LOAD
        if (startedEmpty) {
            this.collectEnergy()
        } else if (!topUpNearby(this.creep, { containers: false })) {
            // Energy that would decay right next to it is worth a tick before delivering
            this.deliverEnergy()
        }

        if (this.creep.memory.tasks.length > 0) {
            this.runTask()
            return
        }

        // With nothing to collect, a hauler delivers even less than 50 energy
        if (startedEmpty && this.creep.store.getUsedCapacity() > 0) {
            this.deliverEnergy()
        }

        if (this.creep.memory.tasks.length > 0) {
            this.runTask(false)
            return
        }

        this.idle()
    }

    /**
     * With nothing to deliver and no minerals to haul, the hauler gets ready for the next delivery,
     * the most likely job: while energy is abundant it fills up from the storage, once it has room
     * for a quarter of its load, then parks off the road, so that it does not stand in the way. With
     * less room, the walk there and back costs more than it is worth. It is not renewed: that costs
     * as much energy as a new hauler, and would take energy the spawn is waiting for.
     */
    private idle(): void {
        if (this.collectDecayingEnergy()) {
            return
        }
        if (
            this.creep.store.getFreeCapacity() >=
                this.creep.store.getCapacity() * MIN_REFILL_SHARE &&
            this.isEnergyAbundant() &&
            this.requestEnergy()
        ) {
            this.runTask(false)
            return
        }
        if (!parkOffRoad(this.creep)) {
            wander(this.creep)
        }
    }

    /**
     * With no rebalancer to collect it, energy left in piles, tombstones and ruins decays unless a
     * hauler takes it. An idle hauler with room takes it, and a full one first puts its energy in
     * the storage, where it is safe. Returns true if the hauler is busy with that.
     */
    private collectDecayingEnergy(): boolean {
        if (this.hasRebalancer() || !this.hasDecayingEnergy()) {
            return false
        }
        if (this.creep.store.getFreeCapacity() >= MIN_LOAD && this.requestEnergy()) {
            this.runTask(false)
            return true
        }
        const virtualStorage = getStorageStructures(this.creep.memory.home).find(
            (s) => s.store.getFreeCapacity(RESOURCE_ENERGY) >= this.energy,
        )
        if (
            this.energy > 0 &&
            virtualStorage &&
            TransferTask.makeRequest(this.creep, { structure: virtualStorage })
        ) {
            this.runTask(false)
            return true
        }
        return false
    }

    /** Whether the base has unclaimed energy, 50 or more, in a pile, a tombstone or a ruin */
    private hasDecayingEnergy(): boolean {
        const room = this.creep.room
        if (room.name !== this.creep.memory.home) {
            return false
        }
        const piles = room.find(FIND_DROPPED_RESOURCES, {
            filter: (resource) => resource.resourceType === RESOURCE_ENERGY,
        })
        if (
            piles.some(
                (pile) =>
                    !isAvoided(this.creep, pile.id) &&
                    PickupTarget.get(pile.id).resourcesAvailable() > MIN_LOAD,
            )
        ) {
            return true
        }
        return [...room.find(FIND_TOMBSTONES), ...room.find(FIND_RUINS)].some(
            (remains) =>
                !isAvoided(this.creep, remains.id) &&
                WithdrawObject.get(remains.id).resourcesAvailable(RESOURCE_ENERGY) >= MIN_LOAD,
        )
    }

    /** Asks to withdraw energy from one of the room's storage structures */
    private fillFromStorage(): boolean {
        const storageIds = new Set<string>(
            getStorageStructures(this.creep.memory.home).map((s) => s.id),
        )
        return WithdrawTask.makeRequest(this.creep, {
            exclude: (target) => !storageIds.has(target.id),
        })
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
            bringToStorage(this.creep, mineral)
            return true
        }

        if (
            (this.creep.ticksToLive ?? 0) < MIN_TICKS_FOR_MINERALS ||
            !this.hasMineralsForTrip() ||
            TransferTask.hasUnclaimedDemand(this.creep.room) ||
            this.someoneElseHaulsMinerals()
        ) {
            return false
        }
        if (this.energy >= MIN_LOAD) {
            // Make space, because haulers wait with a full load
            bringToStorage(this.creep, RESOURCE_ENERGY)
            return true
        }
        if (!addMineralWithdrawTask(this.creep)) {
            return false
        }
        this.runTask()
        return true
    }

    /**
     * Carries what the labs need, or what has to leave them, whenever there is no energy to
     * deliver. What a boost needs comes before energy. One hauler does it at a time. Returns true if
     * the hauler is busy with that.
     */
    @profile
    private haulForLabs(): boolean {
        const { memory, room } = this.creep
        if (memory.tasks.length > 0) {
            if (!isLabHaulTask(memory.tasks[0])) {
                return false
            }
            this.runTask()
            return true
        }
        if (
            room.name !== memory.home ||
            !isMakingCompounds(room) ||
            carriedMineral(this.creep) ||
            (this.creep.ticksToLive ?? 0) < MIN_TICKS_FOR_MINERALS ||
            getCreeps(ROLE, room).some((creep) =>
                (creep as EnergyHauler).memory.tasks.some(isLabHaulTask),
            )
        ) {
            return false
        }
        const job = TransferTask.hasUnclaimedDemand(room) ? findBoostJob(room) : findLabJob(room)
        if (!job || !addLabHaulTask(this.creep, job)) {
            return false
        }
        this.runTask()
        return true
    }

    /** Whether the container has enough minerals to fill the hauler, or 1500 for a big one */
    private hasMineralsForTrip(): boolean {
        const minimum = Math.min(MIN_MINERAL_TRIP, this.creep.store.getCapacity())
        return hasMineralsToCollect(this.creep.room, Math.max(minimum, 1))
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

    /** Checks if the spawns, extensions and towers have all the energy they need */
    private isRoomFilled(): boolean {
        const { room } = this.creep
        if (room.energyAvailable !== room.energyCapacityAvailable) {
            return false
        }
        // Towers must be at least 75% full before the hauler considers them "filled."
        // The old threshold (25%) meant a tower at 26% energy was ignored entirely.
        return getTowers(room).every(
            (tower) =>
                tower.store.getFreeCapacity(RESOURCE_ENERGY) <
                tower.store.getCapacity(RESOURCE_ENERGY) * 0.25,
        )
    }

    runTask(say = true): void {
        if (this.creep.memory.tasks.length > 0) {
            const task = this.creep.memory.tasks[0]
            if (task.type === 'pickup' || task.type === 'withdraw') {
                if (say) this.creep.say('🚚⚡')
            } else if (task.type === 'transfer') {
                if (say) this.creep.say('🚚🚚')
            } else if (isMineralWithdrawTask(task)) {
                if (say) this.creep.say('🚚💎')
            } else if (isLabHaulTask(task)) {
                if (say) this.creep.say('🚚🧪')
            }
            TaskRunner.run(task, this.creep)
        }
    }

    /** Unless energy is abundant, it collects only while something needs filling */
    @profile
    collectEnergy(): void {
        if ((this.creep.ticksToLive ?? Infinity) < 50) {
            this.creep.suicide()
        }
        if (!this.isEnergyAbundant() && !TransferTask.hasUnclaimedDemand(this.creep.room)) {
            return
        }
        this.requestEnergy()
    }

    /**
     * Asks for energy. While a rebalancer brings energy to the storage, or the container standing
     * in for it, the hauler fills up there only, unless it holds less than 50. Otherwise it takes
     * energy in the usual order: piles, then tombstones and ruins, then the storage and the
     * containers, though never the controller's container, which it delivers to.
     */
    private requestEnergy(): boolean {
        if (this.hasRebalancer() && this.storedEnergy() >= MIN_LOAD) {
            return this.fillFromStorage()
        }
        if (PickupTask.makeRequest(this.creep)) {
            return true
        }
        const controllerLink = getVirtualControllerLink(this.creep.memory.home)
        return WithdrawTask.makeRequest(this.creep, {
            sortBy: 'amount',
            exclude: (target) => target.id === controllerLink?.id,
        })
    }

    private hasRebalancer(): boolean {
        const home = Game.rooms[this.creep.memory.home]
        return !!home && getCreeps('rebalancer', home).length > 0
    }

    /** Energy in the room's storage structures */
    private storedEnergy(): number {
        return getStorageStructures(this.creep.memory.home).reduce(
            (total, structure) => total + structure.store.getUsedCapacity(RESOURCE_ENERGY),
            0,
        )
    }

    /**
     * Fills the towers, extensions and spawns. With none of those to fill it keeps the energy for
     * the next delivery while energy is abundant, unless minerals need the space. Otherwise the
     * energy goes back to the storage, for others to use.
     */
    @profile
    deliverEnergy(): void {
        if (TransferTask.makeRequest(this.creep)) {
            return
        }
        if (this.isEnergyAbundant()) {
            return
        }
        const virtualStorage = getStorageStructures(this.creep.memory.home).find(
            (s) => s.store.getFreeCapacity(RESOURCE_ENERGY) > 0,
        )
        if (virtualStorage) {
            TransferTask.makeRequest(this.creep, { structure: virtualStorage })
        }
    }

    /** Whether the base has energy to spare: only then does an idle hauler hold on to some */
    private isEnergyAbundant(): boolean {
        return !isEnergyRestricted(this.creep.room)
    }
}

const roleEnergyHauler = {
    run(creep: EnergyHauler): void {
        const energyHauler = new EnergyHaulerCreep(creep)
        energyHauler.run()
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

    create(spawnManager: SpawnManager, capacity?: number, roadsBuilt = false): number {
        if (!capacity) {
            capacity = spawnManager.room.energyCapacityAvailable
        }
        const name = createCreepName(ROLE, spawnManager.room.name)
        let maxCopies = MAX_CARRY_CAPACITY / CARRY_CAPACITY
        let bodyPlan = [CARRY, MOVE]
        if (roadsBuilt) {
            maxCopies = MAX_CARRY_CAPACITY / (CARRY_CAPACITY * 2)
            bodyPlan = [CARRY, CARRY, MOVE]
        }
        return spawnManager.spawnCreep(fromBodyPlan(capacity, bodyPlan, { maxCopies }), name, {
            memory: {
                role: ROLE,
                home: spawnManager.room.name,
                tasks: [],
                idleTimestamp: null,
            } as EnergyHaulerMemory,
        })
    },
}

export default roleEnergyHauler
