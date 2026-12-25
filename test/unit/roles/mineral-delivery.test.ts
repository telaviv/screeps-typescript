import { expect } from 'chai'
import { restore, stub } from 'sinon'
import { PREFERENCE_WORKER, TASK_COLLECTING } from '../../../src/roles/logistics-constants'
import * as mineralManager from '../../../src/managers/mineral-manager'
import * as creepUtils from '../../../src/utils/creep'
import * as energyTask from '../../../src/tasks/usage-utils'
import * as taskRunner from '../../../src/tasks/runner'
import * as PickupTask from '../../../src/tasks/pickup'
import * as TransferTask from '../../../src/tasks/transfer'
import * as WithdrawTask from '../../../src/tasks/withdraw'
import * as travel from '../../../src/utils/travel'
import { clearAll } from '../../../src/utils/time-cache'
import RoleLogistics from '../../../src/roles/logistics'
import roleEnergyHauler from '../../../src/roles/energy-hauler'
import * as roomUtils from '../../../src/utils/room'
import * as virtualStorage from '../../../src/utils/virtual-storage'
import * as strategyUtils from '../../../src/spawn/strategy/utils'
import * as parking from '../../../src/utils/parking'

const HOME = 'W57S37'

/** Minimal Store with a capacity shared between resources, like a creep or container */
class FakeStore {
    [resource: string]: any
    constructor(capacity: number, contents: Record<string, number>) {
        // Like the real Store, only resources show up as keys
        Object.defineProperty(this, 'capacity', { value: capacity })
        Object.assign(this, contents)
    }
    getUsedCapacity(resource?: string): number {
        if (resource) return this[resource] ?? 0
        return (this.energy ?? 0) + (this.H ?? 0)
    }
    getFreeCapacity(): number {
        return this.capacity - this.getUsedCapacity()
    }
    getCapacity(): number {
        return this.capacity
    }
}

describe('mineral delivery', () => {
    let room: any
    let container: any
    let storage: any
    let hauler: any
    let needsEnergy: boolean
    let said: string[]
    let startTime = 0

    const move = (from: any, to: any, resource: string, amount: number) => {
        const moved = Math.min(amount, from[resource] ?? 0, to.getFreeCapacity())
        from[resource] -= moved
        to[resource] = (to[resource] ?? 0) + moved
    }

    /** Adds a creep that needs three ticks to reach whatever it withdraws from or transfers to */
    const addCreep = (name: string, capacity: number, energy: number, memory: any) => {
        let travelTicks = 3
        const arrive = () => {
            if (travelTicks-- > 0) return false
            travelTicks = 3
            return true
        }
        const creep: any = {
            name,
            room,
            pos: { x: 20, y: 20, roomName: HOME, isNearTo: () => true, getRangeTo: () => 1 },
            ticksToLive: 1450,
            store: new FakeStore(capacity, { energy }),
            say: (message: string) => said.push(message),
            memory: { home: HOME, tasks: [], idleTimestamp: null, ...memory },
            withdraw: (target: any, resource: string, amount: number) => {
                if (!arrive()) return ERR_NOT_IN_RANGE
                move(target.store, creep.store, resource, amount)
                return OK
            },
            transfer: (target: any, resource: string) => {
                if (!creep.store[resource]) return ERR_NOT_ENOUGH_RESOURCES
                if (!arrive()) return ERR_NOT_IN_RANGE
                move(creep.store, target.store, resource, Infinity)
                return OK
            },
            drop: (resource: string) => {
                creep.store[resource] = 0
                return OK
            },
        }
        Game.creeps[name] = creep
        return creep
    }
    const addHauler = (name: string, capacity: number, energy = 0) =>
        addCreep(name, capacity, energy, { role: 'energy-hauler' })

    /** Runs every creep like the main loop does */
    const runTicks = (ticks: number) => {
        for (let i = 0; i < ticks; i++) {
            Game.time++
            clearAll()
            for (const creep of Object.values(Game.creeps) as any[]) {
                if (creep.memory.role === 'logistics') RoleLogistics.staticRun(creep)
                else roleEnergyHauler.run(creep)
            }
            taskRunner.cleanup()
        }
    }

    beforeEach(() => {
        needsEnergy = false
        said = []
        room = {
            name: HOME,
            memory: { signed: true },
            controller: { my: true, level: 6 },
            energyAvailable: 2300,
            energyCapacityAvailable: 2300,
            find: (type: number) => (type === FIND_MY_CREEPS ? Object.values(Game.creeps) : []),
        }
        container = { id: 'container', room, pos: {}, store: new FakeStore(2000, { H: 2000 }) }
        storage = { id: 'storage', room, pos: {}, store: new FakeStore(1000000, { energy: 10 }) }
        room.storage = storage
        // Claims are kept by tick, so no two tests may run in the same ones
        startTime += 1000
        ;(global as any).Game = {
            time: startTime,
            cpu: { limit: 100, getUsed: () => 0 },
            creeps: {},
            rooms: { [HOME]: room },
            getObjectById: (id: string) => (id === 'container' ? container : null),
        }
        ;(global as any).Memory = { rooms: { [HOME]: room.memory }, creeps: {} }
        hauler = addHauler('hauler', 1000)
        stub(mineralManager, 'getMineralManager').returns({
            container,
            id: 'mineral',
            mineralType: 'H',
        } as any)
        stub(travel, 'moveWithinRoom').returns(OK)
        stub(creepUtils, 'moveOffExitTile').returns(false)
        stub(creepUtils, 'wander')
        stub(energyTask, 'addEnergyTask').returns(false)
        stub(roomUtils, 'getTowers').returns([])
        stub(roomUtils, 'getSpawns').returns([])
        stub(virtualStorage, 'getVirtualStorage').returns(null)
        stub(virtualStorage, 'getVirtualControllerLink').returns(null)
        stub(TransferTask, 'hasUnclaimedDemand').callsFake(() => needsEnergy)
        stub(strategyUtils, 'isEnergyRestricted').returns(false)
        stub(parking, 'parkOffRoad').returns(true)
        stub(PickupTask, 'makeRequest').returns(null as any)
        stub(WithdrawTask, 'makeRequest').returns(null as any)
        stub(RoleLogistics.prototype as any, 'assignWorkerPreference')
    })

    afterEach(() => restore())

    it('brings a full load from the container to storage', () => {
        container.store.H = 1000
        runTicks(12)
        expect(storage.store.H).to.equal(1000)
        expect(hauler.store.H).to.equal(0)
    })

    it('shows a diamond on the way there and back', () => {
        runTicks(8)
        expect(said).to.deep.equal(Array(8).fill('🚚💎'))
    })

    it('makes space first when the hauler is full of energy', () => {
        hauler.store.energy = 1000
        runTicks(16)
        expect(storage.store.energy).to.equal(1010)
        expect(storage.store.H).to.equal(1000)
    })

    it('finishes the trip when the room needs energy again halfway', () => {
        runTicks(5)
        expect(hauler.store.H).to.equal(1000)
        needsEnergy = true
        runTicks(6)
        expect(storage.store.H).to.equal(1000)
    })

    it('delivers energy first when something needs it', () => {
        needsEnergy = true
        hauler.store.energy = 1000
        runTicks(12)
        expect(container.store.H).to.equal(2000)
        expect(storage.store.energy).to.equal(10)
    })

    it('does not wait for a filled room when everything missing is on its way', () => {
        room.energyAvailable = 300
        runTicks(12)
        expect(storage.store.H).to.equal(1000)
    })

    it('waits until the container can fill it', () => {
        container.store.H = 999
        hauler.store.energy = 1000
        runTicks(16)
        expect(hauler.store.energy).to.equal(1000)
        expect(container.store.H).to.equal(999)
    })

    it('finishes an energy task instead of idling with it', () => {
        hauler.memory.tasks = [{ type: 'withdraw', withdrawId: 'storage' }]
        const run = stub(taskRunner, 'run').callsFake(() => {
            hauler.memory.tasks = []
            return true
        })
        runTicks(1)
        expect(run.calledOnce).to.equal(true)
        run.restore()
        runTicks(12)
        expect(storage.store.H).to.equal(1000)
    })

    it('keeps its energy when there are no minerals to collect', () => {
        container.store.H = 0
        hauler.store.energy = 1000
        runTicks(12)
        expect(hauler.store.energy).to.equal(1000)
    })

    it('sends one hauler at a time', () => {
        const other = addHauler('other-hauler', 500, 500)
        runTicks(5)
        expect(hauler.store.H).to.equal(1000)
        expect(container.store.H).to.equal(1000)
        expect(other.store.energy).to.equal(500)
    })

    it('leaves the trip to a hauler that will live long enough', () => {
        hauler.ticksToLive = 150
        hauler.store.energy = 1000
        addHauler('small-hauler', 500)
        runTicks(12)
        expect(hauler.store.energy).to.equal(1000)
        expect(storage.store.H).to.equal(500)
    })

    it('does not look for minerals below the level that allows an extractor', () => {
        room.controller.level = 5
        runTicks(12)
        expect(container.store.H).to.equal(2000)
        expect((mineralManager.getMineralManager as any).called).to.equal(false)
    })

    it('does not collect when storage is full', () => {
        storage.store = new FakeStore(1000, { energy: 1000 })
        runTicks(12)
        expect(container.store.H).to.equal(2000)
    })

    it('is not done by workers', () => {
        Game.creeps = {}
        addCreep('worker', 200, 0, {
            role: 'logistics',
            preference: PREFERENCE_WORKER,
            currentTask: TASK_COLLECTING,
        })
        runTicks(12)
        expect(container.store.H).to.equal(2000)
    })
})
