import { expect } from 'chai'
import { SinonStub, restore, stub } from 'sinon'
import { PREFERENCE_WORKER, TASK_COLLECTING } from '../../../src/roles/logistics-constants'
import * as mineralManager from '../../../src/managers/mineral-manager'
import * as creepUtils from '../../../src/utils/creep'
import * as energyTask from '../../../src/tasks/usage-utils'
import * as taskRunner from '../../../src/tasks/runner'
import * as travel from '../../../src/utils/travel'
import { clearAll } from '../../../src/utils/time-cache'
import RoleLogistics from '../../../src/roles/logistics'

const HOME = 'W57S37'

/** Minimal Store with a capacity shared between resources, like a creep or container */
class FakeStore {
    [resource: string]: any
    constructor(private capacity: number, contents: Record<string, number>) {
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
    let creep: any
    let travelTicks: number
    let mineralAmount: number

    const move = (from: any, to: any, resource: string, amount: number) => {
        const moved = Math.min(amount, from[resource] ?? 0, to.getFreeCapacity())
        from[resource] -= moved
        to[resource] = (to[resource] ?? 0) + moved
    }

    /** Runs the worker like the main loop does; every trip takes a few ticks */
    const runTicks = (ticks: number) => {
        for (let i = 0; i < ticks; i++) {
            Game.time++
            clearAll()
            RoleLogistics.staticRun(creep)
            taskRunner.cleanup()
        }
    }

    const arrive = () => {
        if (travelTicks-- > 0) return false
        travelTicks = 3
        return true
    }

    beforeEach(() => {
        travelTicks = 3
        mineralAmount = 5000
        room = { name: HOME, memory: { signed: true }, find: () => [] }
        container = { id: 'container', room, pos: {}, store: new FakeStore(2000, { H: 2000 }) }
        storage = { id: 'storage', room, pos: {}, store: new FakeStore(1000000, { energy: 10 }) }
        room.storage = storage
        room.find = (type: number) => (type === FIND_MINERALS ? [{ mineralType: 'H' }] : [])
        creep = {
            name: 'worker',
            room,
            pos: { x: 20, y: 20, roomName: HOME },
            ticksToLive: 1000,
            store: new FakeStore(200, { energy: 0 }),
            say: () => OK,
            memory: {
                role: 'logistics',
                home: HOME,
                preference: PREFERENCE_WORKER,
                currentTask: TASK_COLLECTING,
                tasks: [],
                idleTimestamp: null,
            },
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
        }
        ;(global as any).Game = {
            time: 1,
            cpu: { limit: 100, getUsed: () => 0 },
            creeps: { worker: creep },
            rooms: { [HOME]: room },
            getObjectById: (id: string) => (id === 'container' ? container : null),
        }
        ;(global as any).Memory = { rooms: { [HOME]: room.memory }, creeps: {} }
        stub(mineralManager, 'getMineralManager').returns({
            container,
            id: 'mineral',
            mineralType: 'H',
            get mineralAmount() {
                return mineralAmount
            },
        } as any)
        stub(travel, 'moveWithinRoom').returns(OK)
        stub(creepUtils, 'moveOffExitTile').returns(false)
        stub(creepUtils, 'wander')
        stub(energyTask, 'addEnergyTask').returns(false)
        stub(RoleLogistics.prototype as any, 'assignWorkerPreference')
    })

    afterEach(() => restore())

    it('brings a full load from the container to storage', () => {
        runTicks(12)
        expect(storage.store.H).to.be.at.least(200)
    })

    it('keeps delivering instead of holding on to a load', () => {
        for (let i = 0; i < 10; i++) {
            container.store.H = 2000
            runTicks(10)
        }
        expect(storage.store.H).to.be.at.least(1600)
    })

    it('leaves the minerals alone until the container is nearly full', () => {
        container.store.H = 1499
        runTicks(12)
        expect(container.store.H).to.equal(1499)
        container.store.H = 1500
        runTicks(12)
        expect(container.store.H).to.equal(1300)
    })

    it('collects everything left once the mineral has run out', () => {
        mineralAmount = 0
        container.store.H = 250
        runTicks(30)
        expect(container.store.H).to.equal(0)
        expect(storage.store.H).to.equal(250)
    })

    it('delivers when the worker already carried some energy', () => {
        creep.store.energy = 50
        runTicks(12)
        expect(storage.store.H).to.be.at.least(150)
        expect(creep.store.energy).to.equal(50)
    })
})
