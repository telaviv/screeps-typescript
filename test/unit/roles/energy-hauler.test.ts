import { Game } from '../mock'
global.Game = Game as any

import { expect } from 'chai'
import { SinonStub, stub } from 'sinon'

// Loaded first: it declares the RoomMemory.scout type that the modules below rely on
import '../../../src/managers/scout-manager'
import * as PickupTask from '../../../src/tasks/pickup'
import * as TransferTask from '../../../src/tasks/transfer'
import * as WithdrawTask from '../../../src/tasks/withdraw'
import * as StorageDrop from '../../../src/utils/storage-drop'
import * as VirtualStorage from '../../../src/utils/virtual-storage'
import * as CreepUtils from '../../../src/utils/creep'
import * as RoomUtils from '../../../src/utils/room'
import * as Travel from '../../../src/utils/travel'
import { EnergyHaulerCreep } from '../../../src/roles/energy-hauler'

describe('EnergyHaulerCreep.deliverEnergy', () => {
    const withRoom = { getFreeCapacity: () => 100 }
    const storage = { id: 'storage1', store: withRoom }
    const oldStorage = { id: 'oldStorage1', store: withRoom }
    let storages: any[]
    let makeRequest: SinonStub
    let drop: SinonStub
    let stubs: SinonStub[]

    let demand: boolean

    const deliver = (lastWithdraw?: { id: string; time: number }) =>
        new EnergyHaulerCreep({
            room: { name: 'W1N1' },
            memory: { home: 'W1N1', tasks: [], lastWithdraw },
        } as any).deliverEnergy()

    const storageRequests = () =>
        makeRequest.getCalls().filter((call) => call.args[1].structure === storage).length

    beforeEach(() => {
        storages = [storage]
        demand = false
        // Nothing else in the room can take energy right now
        makeRequest = stub(TransferTask, 'makeRequest').returns(null)
        drop = stub(StorageDrop, 'dropAtStorage')
        stubs = [
            makeRequest,
            drop,
            stub(VirtualStorage, 'getStorageStructures').callsFake(() => storages),
            stub(VirtualStorage, 'getVirtualControllerLink').returns(null),
            stub(TransferTask, 'hasUnclaimedDemand').callsFake(() => demand),
        ]
    })

    afterEach(() => stubs.forEach((s) => s.restore()))

    it('keeps energy from the storage while something still needs energy', () => {
        demand = true
        deliver({ id: storage.id, time: Game.time - 500 })
        expect(storageRequests()).to.equal(0)
    })

    it('keeps energy from the storage once nothing needs it, ready for the next delivery', () => {
        deliver({ id: storage.id, time: Game.time - 1 })
        expect(storageRequests()).to.equal(0)
    })

    it('stores energy that was collected elsewhere', () => {
        deliver({ id: 'container1', time: Game.time - 1 })
        expect(storageRequests()).to.equal(1)
    })

    it("moves energy from a moved base's old storage container into the new one", () => {
        storages = [storage, oldStorage]
        deliver({ id: oldStorage.id, time: Game.time - 1 })
        expect(storageRequests()).to.equal(1)
    })

    it('drops energy by a full storage when it came from elsewhere', () => {
        storages = [{ id: storage.id, store: { getFreeCapacity: () => 0 } }]
        deliver({ id: 'container1', time: Game.time - 1 })
        expect(drop.calledOnce).to.equal(true)
    })

    it('keeps energy it took from a full storage', () => {
        storages = [{ id: storage.id, store: { getFreeCapacity: () => 0 } }]
        deliver({ id: storage.id, time: Game.time - 1 })
        expect(drop.called).to.equal(false)
    })
})

describe('EnergyHaulerCreep.collectEnergy', () => {
    let storageFree: number
    let demand: boolean
    let pickup: SinonStub
    let withdraw: SinonStub
    let stubs: SinonStub[]

    const collect = () =>
        new EnergyHaulerCreep({
            ticksToLive: 1000,
            room: { name: 'W1N1' },
            memory: { home: 'W1N1', tasks: [] },
        } as any).collectEnergy()

    beforeEach(() => {
        storageFree = 0
        demand = false
        pickup = stub(PickupTask, 'makeRequest').returns(false)
        withdraw = stub(WithdrawTask, 'makeRequest').returns(true as any)
        stubs = [
            pickup,
            withdraw,
            stub(TransferTask, 'hasUnclaimedDemand').callsFake(() => demand),
            stub(VirtualStorage, 'getStorageStructures').callsFake(
                () => [{ id: 'storage1', store: { getFreeCapacity: () => storageFree } }] as any,
            ),
        ]
    })

    afterEach(() => stubs.forEach((s) => s.restore()))

    it('leaves a full storage and the energy by it alone when nothing needs energy', () => {
        collect()
        expect(pickup.firstCall.args[1]?.exclude).to.be.a('function')
        expect(withdraw.firstCall.args[1].excludeVirtualStorage).to.equal(true)
        expect(withdraw.firstCall.args[1].exclude).to.be.a('function')
    })

    it('takes from anywhere when something needs energy', () => {
        demand = true
        collect()
        expect(pickup.firstCall.args[1]).to.equal(undefined)
        expect(withdraw.firstCall.args[1].excludeVirtualStorage).to.equal(false)
        expect(withdraw.firstCall.args[1].exclude).to.equal(undefined)
    })

    it('leaves a storage with room alone too when nothing needs energy', () => {
        storageFree = 100
        collect()
        expect(withdraw.firstCall.args[1].excludeVirtualStorage).to.equal(true)
        expect(withdraw.firstCall.args[1].exclude).to.be.a('function')
    })
})

describe('EnergyHaulerCreep idling', () => {
    let withdraw: SinonStub
    let wander: SinonStub
    let move: SinonStub
    let stubs: SinonStub[]
    const spawn = { id: 'spawn1', spawning: null, pos: { getRangeTo: () => 5 } }

    const idle = (freeCapacity: number, autoRenew: boolean) => {
        const creep = {
            name: 'hauler',
            room: { name: 'W1N1', energyAvailable: 1000 },
            pos: { isNearTo: () => false },
            ticksToLive: 1000,
            body: new Array(10).fill({ type: CARRY }),
            store: { getFreeCapacity: () => freeCapacity, getUsedCapacity: () => 500 },
            memory: { home: 'W1N1', tasks: [], autoRenew },
        }
        ;(new EnergyHaulerCreep(creep as any) as any).idle()
    }

    beforeEach(() => {
        withdraw = stub(WithdrawTask, 'makeRequest').returns(true)
        wander = stub(CreepUtils, 'wander')
        move = stub(Travel, 'moveWithinRoom')
        stubs = [
            withdraw,
            wander,
            move,
            stub(VirtualStorage, 'getStorageStructures').returns([{ id: 'storage1' }] as any),
            stub(RoomUtils, 'getSpawns').returns([spawn] as any),
            stub(CreepUtils, 'getRenewInformation').returns({ cost: 100, ticks: 60 } as any),
        ]
    })

    afterEach(() => stubs.forEach((s) => s.restore()))

    it('fills up from the storage only', () => {
        idle(200, false)
        expect(withdraw.calledOnce).to.equal(true)
        const exclude = withdraw.firstCall.args[1].exclude
        expect(exclude({ id: 'storage1' })).to.equal(false)
        expect(exclude({ id: 'container1' })).to.equal(true)
        expect(wander.called).to.equal(false)
    })

    it('wanders off once full', () => {
        idle(0, false)
        expect(withdraw.called).to.equal(false)
        expect(wander.calledOnce).to.equal(true)
    })

    it('goes to renew once full, when it renews itself', () => {
        idle(0, true)
        expect(wander.called).to.equal(false)
        expect(move.firstCall.args[1].pos).to.equal(spawn.pos)
    })
})
