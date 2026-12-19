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

    it('returns energy to the storage it came from once nothing needs it', () => {
        deliver({ id: storage.id, time: Game.time - 1 })
        expect(storageRequests()).to.equal(1)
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
