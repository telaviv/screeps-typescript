import { Game } from '../mock'
global.Game = Game as any

import { expect } from 'chai'
import { SinonStub, stub } from 'sinon'

// Loaded first: it declares the RoomMemory.scout type that the modules below rely on
import '../../../src/managers/scout-manager'
import * as ConstructionFeatures from '../../../src/construction-features'
import * as StorageDrop from '../../../src/utils/storage-drop'
import * as PickupTask from '../../../src/tasks/pickup'
import * as TransferTask from '../../../src/tasks/transfer'
import * as Travel from '../../../src/utils/travel'
import * as VirtualStorage from '../../../src/utils/virtual-storage'
import * as WithdrawTask from '../../../src/tasks/withdraw'
import * as TaskRunner from '../../../src/tasks/runner'
import * as CreepUtils from '../../../src/utils/creep'
import * as LinkManagerModule from '../../../src/managers/link-manager'
import { WithdrawObject } from '../../../src/tasks/withdraw/object'
import roleRebalancer, {
    MAX_CARRY_WITH_LINKS,
    RebalancerCreep,
} from '../../../src/roles/rebalancer'
import { SpawnManager } from '../../../src/managers/spawn-manager'

describe('RebalancerCreep with a full storage', () => {
    const fullStorage = { id: 'storage1', store: { getFreeCapacity: () => 0 } }
    let stubs: SinonStub[]
    let move: SinonStub
    let savedRoomPosition: unknown

    class TestRoomPosition {
        constructor(public x: number, public y: number, public roomName: string) {}
        inRangeTo(pos: { x: number; y: number }, range: number) {
            return Math.max(Math.abs(pos.x - this.x), Math.abs(pos.y - this.y)) <= range
        }
    }

    const makeCreep = (x: number, y: number) => {
        const creep: any = {
            name: 'rebalancer:W1N1:1',
            memory: { role: 'rebalancer', home: 'W1N1', tasks: [] },
            room: { name: 'W1N1', find: () => [] },
            pos: {
                isNearTo: (pos: { x: number; y: number }) =>
                    Math.max(Math.abs(pos.x - x), Math.abs(pos.y - y)) <= 1,
            },
            say: () => OK,
            drop: stub().returns(OK),
        }
        return creep
    }

    beforeEach(() => {
        savedRoomPosition = (global as any).RoomPosition
        ;(global as any).RoomPosition = TestRoomPosition
        ;(global as any).Game = { ...Game, rooms: {} }
        move = stub(Travel, 'moveWithinRoom').returns(OK)
        stubs = [
            stub(LinkManagerModule, 'isAtLinkedSource').returns(false),
            move,
            stub(TransferTask, 'makeRequest').returns(null),
            stub(VirtualStorage, 'getStorageStructures').returns([fullStorage] as any),
            stub(VirtualStorage, 'getVirtualControllerLink').returns(null),
            stub(VirtualStorage, 'getNonVirtualContainers').returns([]),
            stub(ConstructionFeatures, 'getConstructionFeatures').returns({
                [STRUCTURE_STORAGE]: [{ x: 15, y: 17 }],
            } as any),
        ]
    })

    afterEach(() => {
        stubs.forEach((s) => s.restore())
        ;(global as any).RoomPosition = savedRoomPosition
    })

    it('drops its energy next to the storage', () => {
        const creep = makeCreep(16, 18)
        new RebalancerCreep(creep).rebalance()
        expect(creep.drop.calledWith(RESOURCE_ENERGY)).to.equal(true)
    })

    it('walks to the storage first', () => {
        const creep = makeCreep(30, 30)
        new RebalancerCreep(creep).rebalance()
        expect(creep.drop.called).to.equal(false)
        expect(move.calledOnce).to.equal(true)
    })

    it('does not pick its own pile back up', () => {
        const pickup = stub(PickupTask, 'makeRequest').returns(true)
        stubs.push(pickup)
        new RebalancerCreep(makeCreep(30, 30)).collectEnergy()
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const exclude = pickup.firstCall.args[1]?.exclude as (resource: any) => boolean
        expect(exclude({ pos: new TestRoomPosition(16, 17, 'W1N1') })).to.equal(true)
        expect(exclude({ pos: new TestRoomPosition(20, 39, 'W1N1') })).to.equal(false)
    })
})

describe('rebalancer deliveries', () => {
    const storage = { id: 'storage1', store: { getFreeCapacity: () => 500 } }
    let stubs: SinonStub[]
    let transfer: SinonStub
    let storageStructures: unknown[]

    const creep = () => ({
        name: 'rebalancer:W1N1:1',
        memory: { role: 'rebalancer', home: 'W1N1', tasks: [] },
        room: { name: 'W1N1' },
        say: () => OK,
    })

    beforeEach(() => {
        storageStructures = [storage]
        transfer = stub(TransferTask, 'makeRequest').returns({ id: 'target' } as any)
        stubs = [
            stub(LinkManagerModule, 'isAtLinkedSource').callsFake(
                (target: any) => target.id === 'linked',
            ),
            transfer,
            stub(VirtualStorage, 'getStorageStructures').callsFake(() => storageStructures as any),
            stub(VirtualStorage, 'getVirtualControllerLink').returns({ id: 'controller1' } as any),
        ]
    })

    afterEach(() => stubs.forEach((s) => s.restore()))

    it('brings its energy to the storage while it has room, and counts how full it is', () => {
        const home: any = { name: 'W1N1', memory: {} }
        ;(global as any).Game = { ...(global as any).Game, rooms: { W1N1: home } }
        const store = { getUsedCapacity: () => 150, getCapacity: () => 600 }
        new RebalancerCreep({ ...creep(), store } as any).rebalance()
        expect(home.memory.rebalancerControl).to.deep.include({ deliveries: 1, loadShare: 0.25 })
        expect(transfer.calledOnce).to.equal(true)
        expect(transfer.firstCall.args[1].structure).to.equal(storage)
    })

    it('fills the extensions and spawns once the storage is full', () => {
        storageStructures = [{ id: 'storage1', store: { getFreeCapacity: () => 0 } }]
        new RebalancerCreep(creep() as any).rebalance()
        expect(transfer.calledOnce).to.equal(true)
        expect(transfer.firstCall.args[1]).to.equal(undefined)
    })

    it('never collects from the storage or the controller container', () => {
        const pickup = stub(PickupTask, 'makeRequest').returns(false)
        const withdraw = stub(WithdrawTask, 'makeRequest').returns(true)
        stubs.push(pickup, withdraw)
        new RebalancerCreep({ ...creep(), ticksToLive: 1000 } as any).collectEnergy()
        expect(withdraw.calledOnce).to.equal(true)
        const opts = withdraw.firstCall.args[1] as any
        expect(opts.excludeVirtualStorage).to.equal(true)
        expect(opts.exclude({ id: 'controller1' })).to.equal(true)
        expect(opts.exclude({ id: 'container1' })).to.equal(false)
    })

    it('leaves the container and pile at a source with a link to its harvester', () => {
        const pickup = stub(PickupTask, 'makeRequest').returns(false)
        const withdraw = stub(WithdrawTask, 'makeRequest').returns(true)
        stubs.push(pickup, withdraw, stub(StorageDrop, 'isNextToStorage').returns(false))
        new RebalancerCreep({ ...creep(), ticksToLive: 1000 } as any).collectEnergy()
        for (const request of [pickup, withdraw]) {
            const { exclude } = request.firstCall.args[1] as any
            expect(exclude({ id: 'linked' })).to.equal(true)
            expect(exclude({ id: 'other' })).to.equal(false)
        }
    })
})

describe('rebalancer body', () => {
    beforeEach(() => {
        ;(global as any).Game = { ...(global as any).Game, creeps: {} }
    })

    const bodyFor = (roadsBuilt: boolean, maxCarry?: number): BodyPartConstant[] => {
        let body: BodyPartConstant[] = []
        const spawn = {
            room: { name: 'W1N1', energyAvailable: 1300 },
            spawnCreep: (parts: BodyPartConstant[]) => {
                body = parts
                return OK
            },
        }
        roleRebalancer.create(spawn as unknown as SpawnManager, 1300, roadsBuilt, maxCarry)
        return body
    }
    const count = (body: BodyPartConstant[], type: BodyPartConstant) =>
        body.filter((part) => part === type).length

    it('has one MOVE for every two CARRY once the roads are built', () => {
        const body = bodyFor(true)
        expect(count(body, CARRY)).to.equal(12)
        expect(count(body, MOVE)).to.equal(6)
    })

    it('is smaller in a base on links', () => {
        const body = bodyFor(true, MAX_CARRY_WITH_LINKS)
        expect(count(body, CARRY)).to.equal(8)
        expect(count(body, MOVE)).to.equal(4)
    })

    it('has a MOVE for each CARRY before the roads are built', () => {
        const body = bodyFor(false)
        expect(count(body, CARRY)).to.equal(12)
        expect(count(body, MOVE)).to.equal(12)
    })
})

describe('rebalancer topping up before it delivers', () => {
    const room = { name: 'W1N1' }
    const storageContainer = { id: 'storage-container', structureType: STRUCTURE_CONTAINER, room }
    const controllerContainer = {
        id: 'controller-container',
        structureType: STRUCTURE_CONTAINER,
        room,
    }
    const container = { id: 'container', structureType: STRUCTURE_CONTAINER, room }
    let stubs: SinonStub[]
    let withdraw: SinonStub
    let available: number

    const makeCreep = (free: number, nearby: unknown[]) => {
        const creep: any = {
            name: 'rebalancer:W1N1:1',
            memory: { role: 'rebalancer', home: 'W1N1', tasks: [] },
            room: { name: 'W1N1' },
            store: { getFreeCapacity: () => free, getUsedCapacity: () => 100 },
            pos: {
                findInRange: (type: number, range: number, opts: { filter: (o: any) => boolean }) =>
                    type === FIND_STRUCTURES ? nearby.filter(opts.filter) : [],
            },
            say: () => OK,
        }
        return creep
    }

    beforeEach(() => {
        available = 400
        withdraw = stub(WithdrawTask, 'addWithdrawTask').callsFake((creep: any, target: any) => {
            const task = { type: 'withdraw', withdrawId: target.id }
            creep.memory.tasks.push(task)
            return task as any
        })
        stubs = [
            stub(LinkManagerModule, 'isAtLinkedSource').returns(false),
            withdraw,
            stub(VirtualStorage, 'getStorageStructures').returns([storageContainer] as any),
            stub(VirtualStorage, 'getVirtualControllerLink').returns(controllerContainer as any),
            stub(VirtualStorage, 'isStorageStructure').callsFake(
                (structure: { id: string }) => structure.id === storageContainer.id,
            ),
            stub(WithdrawObject, 'get').returns({ resourcesAvailable: () => available } as any),
        ]
    })

    afterEach(() => stubs.forEach((s) => s.restore()))

    it('takes from the container next to it', () => {
        const creep = makeCreep(400, [container])
        expect(new RebalancerCreep(creep).topUp()).to.equal(true)
        expect(withdraw.calledOnce).to.equal(true)
        expect(withdraw.firstCall.args[1]).to.equal(container)
    })

    it('never takes from the storage container or the controller container', () => {
        const creep = makeCreep(400, [storageContainer, controllerContainer])
        expect(new RebalancerCreep(creep).topUp()).to.equal(false)
        expect(withdraw.called).to.equal(false)
    })

    it('leaves energy other creeps have claimed', () => {
        available = 30
        const creep = makeCreep(400, [container])
        expect(new RebalancerCreep(creep).topUp()).to.equal(false)
        expect(withdraw.called).to.equal(false)
    })

    it('does not top up with less than 50 room left', () => {
        const creep = makeCreep(40, [container])
        expect(new RebalancerCreep(creep).topUp()).to.equal(false)
        expect(withdraw.called).to.equal(false)
    })

    it('tops up instead of going to deliver', () => {
        const creep = makeCreep(400, [container])
        creep.spawning = false
        ;(global as any).Game = { ...(global as any).Game, rooms: { W1N1: room } }
        const rebalance = stub(RebalancerCreep.prototype, 'rebalance')
        stubs.push(
            rebalance,
            stub(CreepUtils, 'moveOffExitTile').returns(false),
            stub(LinkManagerModule, 'areSourcesLinked').returns(false),
            stub(TaskRunner, 'run').returns(false),
        )
        new RebalancerCreep(creep).run()
        expect(rebalance.called).to.equal(false)
        expect(creep.memory.tasks[0].withdrawId).to.equal('container')
    })
})

describe('rebalancer of a base with a link at every source', () => {
    let stubs: SinonStub[]
    let recycle: SinonStub
    let deliver: SinonStub
    let runTask: SinonStub

    const run = (energy: number, tasks: any[]) => {
        const creep: any = {
            name: 'rebalancer:W1N1:1',
            memory: { role: 'rebalancer', home: 'W1N1', tasks },
            room: { name: 'W1N1', memory: {} },
            store: { getUsedCapacity: () => energy, getCapacity: () => 400 },
            say: () => OK,
            suicide: stub(),
        }
        ;(global as any).Game.rooms = { W1N1: creep.room }
        deliver.callsFake(() => {
            creep.memory.tasks = [{ type: 'transfer' }]
            return true
        })
        new RebalancerCreep(creep).run()
        expect(creep.suicide.called).to.equal(false)
        return creep
    }

    beforeEach(() => {
        recycle = stub(CreepUtils, 'recycle')
        deliver = stub(TransferTask, 'makeRequest')
        runTask = stub(TaskRunner, 'run')
        stubs = [
            recycle,
            deliver,
            runTask,
            stub(CreepUtils, 'moveOffExitTile').returns(false),
            stub(LinkManagerModule, 'areSourcesLinked').returns(true),
            stub(VirtualStorage, 'getStorageStructures').returns([
                { id: 'storage1', store: { getFreeCapacity: () => 500 } },
            ] as any),
        ]
    })

    afterEach(() => stubs.forEach((s) => s.restore()))

    it('recycles once empty, without fetching more', () => {
        const creep = run(0, [{ type: 'withdraw' }])
        expect(recycle.calledOnce).to.equal(true)
        expect(runTask.called).to.equal(false)
        expect(creep.memory.tasks).to.deep.equal([])
    })

    it('delivers what it carries first, even a small load', () => {
        run(30, [{ type: 'pickup' }])
        expect(recycle.called).to.equal(false)
        expect(runTask.firstCall.args[0].type).to.equal('transfer')
    })

    it('finishes a delivery under way', () => {
        const task = { type: 'transfer' }
        run(400, [task])
        expect(deliver.called).to.equal(false)
        expect(runTask.firstCall.args[0]).to.equal(task)
    })
})
