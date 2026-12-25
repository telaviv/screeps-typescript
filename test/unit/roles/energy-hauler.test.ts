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
import * as StrategyUtils from '../../../src/spawn/strategy/utils'
import * as Parking from '../../../src/utils/parking'
import { WithdrawObject } from '../../../src/tasks/withdraw/object'

describe('EnergyHaulerCreep.deliverEnergy', () => {
    const storage = { id: 'storage1', store: { getFreeCapacity: () => 100 } }
    const controllerContainer = { id: 'controller1', structureType: STRUCTURE_CONTAINER }
    let makeRequest: SinonStub
    let drop: SinonStub
    let stubs: SinonStub[]
    let restricted: boolean

    const deliver = () =>
        new EnergyHaulerCreep({
            room: { name: 'W1N1' },
            memory: { home: 'W1N1', tasks: [] },
        } as any).deliverEnergy()

    const requestsFor = (structure: unknown) =>
        makeRequest.getCalls().filter((call) => call.args[1]?.structure === structure).length

    beforeEach(() => {
        restricted = false
        makeRequest = stub(TransferTask, 'makeRequest').returns(null)
        drop = stub(StorageDrop, 'dropAtStorage')
        stubs = [
            makeRequest,
            drop,
            stub(StrategyUtils, 'isEnergyRestricted').callsFake(() => restricted),
            stub(VirtualStorage, 'getStorageStructures').returns([storage] as any),
            stub(VirtualStorage, 'getVirtualControllerLink').returns(controllerContainer as any),
        ]
    })

    afterEach(() => stubs.forEach((s) => s.restore()))

    it('fills the towers, extensions and spawns first', () => {
        makeRequest.returns({ id: 'extension1' })
        deliver()
        expect(makeRequest.calledOnce).to.equal(true)
        expect(makeRequest.firstCall.args[1]).to.equal(undefined)
    })

    it('leaves the controller container to the controller hauler', () => {
        deliver()
        expect(requestsFor(controllerContainer)).to.equal(0)
    })

    it('keeps its energy for the next delivery while energy is abundant', () => {
        deliver()
        expect(requestsFor(storage)).to.equal(0)
        expect(drop.called).to.equal(false)
    })

    it('brings its energy back to the storage while energy is restricted', () => {
        restricted = true
        deliver()
        expect(requestsFor(storage)).to.equal(1)
    })
})

describe('EnergyHaulerCreep.collectEnergy', () => {
    let stored: number
    let restricted: boolean
    let demand: boolean
    let rebalancers: unknown[]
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
        stored = 1000
        restricted = false
        demand = false
        rebalancers = [{ name: 'rebalancer' }]
        ;(global as any).Game.rooms = { W1N1: { name: 'W1N1' } }
        pickup = stub(PickupTask, 'makeRequest').returns(false)
        withdraw = stub(WithdrawTask, 'makeRequest').returns(true as any)
        stubs = [
            pickup,
            withdraw,
            stub(CreepUtils, 'getCreeps').callsFake(() => rebalancers as any),
            stub(StrategyUtils, 'isEnergyRestricted').callsFake(() => restricted),
            stub(TransferTask, 'hasUnclaimedDemand').callsFake(() => demand),
            stub(VirtualStorage, 'getVirtualControllerLink').returns({ id: 'controller1' } as any),
            stub(VirtualStorage, 'getStorageStructures').callsFake(
                () => [{ id: 'storage1', store: { getUsedCapacity: () => stored } }] as any,
            ),
        ]
    })

    afterEach(() => stubs.forEach((s) => s.restore()))

    it('fills up from the storage only', () => {
        collect()
        expect(pickup.called).to.equal(false)
        const exclude = withdraw.firstCall.args[1].exclude
        expect(exclude({ id: 'storage1' })).to.equal(false)
        expect(exclude({ id: 'container1' })).to.equal(true)
    })

    it('collects nothing while energy is restricted and nothing needs filling', () => {
        restricted = true
        collect()
        expect(pickup.called).to.equal(false)
        expect(withdraw.called).to.equal(false)
    })

    it('collects while energy is restricted when something needs filling', () => {
        restricted = true
        demand = true
        collect()
        expect(withdraw.calledOnce).to.equal(true)
    })

    it('takes piles first, then anything but the controller container, without a rebalancer', () => {
        rebalancers = []
        collect()
        expect(pickup.calledOnce).to.equal(true)
        expect(pickup.calledBefore(withdraw)).to.equal(true)
        const exclude = withdraw.firstCall.args[1].exclude
        expect(exclude({ id: 'storage1' })).to.equal(false)
        expect(exclude({ id: 'tombstone1' })).to.equal(false)
        expect(exclude({ id: 'controller1' })).to.equal(true)
    })

    it('takes energy from anywhere but the controller container with under 50 stored', () => {
        stored = 49
        collect()
        expect(pickup.calledOnce).to.equal(true)
        const exclude = withdraw.firstCall.args[1].exclude
        expect(exclude({ id: 'container1' })).to.equal(false)
        expect(exclude({ id: 'controller1' })).to.equal(true)
    })
})

describe('EnergyHaulerCreep idling', () => {
    let withdraw: SinonStub
    let wander: SinonStub
    let move: SinonStub
    let park: SinonStub
    let stubs: SinonStub[]
    let restricted: boolean
    const spawn = { id: 'spawn1', spawning: null, pos: { getRangeTo: () => 5 } }

    const idle = (freeCapacity: number, autoRenew: boolean) => {
        const creep = {
            name: 'hauler',
            room: { name: 'W1N1', energyAvailable: 1000 },
            pos: { isNearTo: () => false },
            ticksToLive: 1000,
            body: new Array(10).fill({ type: CARRY }),
            store: {
                getFreeCapacity: () => freeCapacity,
                getUsedCapacity: () => 500,
                getCapacity: () => 800,
            },
            memory: { home: 'W1N1', tasks: [], autoRenew },
        }
        ;(new EnergyHaulerCreep(creep as any) as any).idle()
    }

    beforeEach(() => {
        restricted = false
        ;(global as any).Game.rooms = { W1N1: { name: 'W1N1' } }
        withdraw = stub(WithdrawTask, 'makeRequest').returns(true)
        wander = stub(CreepUtils, 'wander')
        move = stub(Travel, 'moveWithinRoom')
        park = stub(Parking, 'parkOffRoad').returns(true)
        stubs = [
            withdraw,
            wander,
            move,
            park,
            stub(CreepUtils, 'getCreeps').returns([{ name: 'rebalancer' }] as any),
            stub(StrategyUtils, 'isEnergyRestricted').callsFake(() => restricted),
            stub(VirtualStorage, 'getStorageStructures').returns([
                { id: 'storage1', store: { getUsedCapacity: () => 1000 } },
            ] as any),
            stub(RoomUtils, 'getSpawns').returns([spawn] as any),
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

    it('does not fill up while energy is restricted', () => {
        restricted = true
        idle(200, false)
        expect(withdraw.called).to.equal(false)
        expect(park.calledOnce).to.equal(true)
    })

    it('stays parked until it has room for a quarter of its load', () => {
        idle(199, false)
        expect(withdraw.called).to.equal(false)
        expect(park.calledOnce).to.equal(true)
    })

    it('parks off the road once full', () => {
        idle(0, false)
        expect(withdraw.called).to.equal(false)
        expect(park.calledOnce).to.equal(true)
        expect(wander.called).to.equal(false)
    })

    it('wanders when there is nowhere to park', () => {
        park.returns(false)
        idle(0, false)
        expect(wander.calledOnce).to.equal(true)
    })

    it('does not renew, even a hauler made to renew itself before', () => {
        idle(0, true)
        expect(move.called).to.equal(false)
        expect(park.calledOnce).to.equal(true)
    })
})

describe('EnergyHaulerCreep idling without a rebalancer', () => {
    let tombstoneEnergy: number
    let transfer: SinonStub
    let withdraw: SinonStub
    let park: SinonStub
    let stubs: SinonStub[]
    const storage = { id: 'storage1', store: { getFreeCapacity: () => 100000 } }

    const idle = (energy: number, capacity = 1000) => {
        const creep = {
            name: 'hauler',
            room: {
                name: 'W1N1',
                find: (type: number) => (type === FIND_TOMBSTONES ? [{ id: 'tombstone1' }] : []),
            },
            pos: { isNearTo: () => false },
            ticksToLive: 1000,
            store: {
                getFreeCapacity: () => capacity - energy,
                getUsedCapacity: () => energy,
                getCapacity: () => capacity,
            },
            memory: { home: 'W1N1', tasks: [] },
        }
        ;(new EnergyHaulerCreep(creep as any) as any).idle()
    }

    beforeEach(() => {
        tombstoneEnergy = 800
        ;(global as any).Game.rooms = { W1N1: { name: 'W1N1' } }
        transfer = stub(TransferTask, 'makeRequest').returns({ id: 'storage1' } as any)
        withdraw = stub(WithdrawTask, 'makeRequest').returns(true)
        park = stub(Parking, 'parkOffRoad').returns(true)
        stubs = [
            transfer,
            withdraw,
            park,
            stub(PickupTask, 'makeRequest').returns(false),
            stub(CreepUtils, 'getCreeps').returns([]),
            stub(StrategyUtils, 'isEnergyRestricted').returns(false),
            stub(VirtualStorage, 'getStorageStructures').returns([storage] as any),
            stub(VirtualStorage, 'getVirtualControllerLink').returns(null),
            stub(WithdrawObject, 'get').callsFake(
                () => ({ resourcesAvailable: () => tombstoneEnergy } as any),
            ),
        ]
    })

    afterEach(() => stubs.forEach((s) => s.restore()))

    it('puts a full load in the storage to go for a tombstone', () => {
        idle(1000)
        expect(transfer.calledOnce).to.equal(true)
        expect(transfer.firstCall.args[1]!.structure).to.equal(storage)
        expect(park.called).to.equal(false)
    })

    it('goes for the tombstone when it has room', () => {
        idle(0)
        expect(withdraw.calledOnce).to.equal(true)
        expect(transfer.called).to.equal(false)
    })

    it('keeps its load when what is left is under 50', () => {
        tombstoneEnergy = 49
        idle(1000)
        expect(transfer.called).to.equal(false)
        expect(park.calledOnce).to.equal(true)
    })
})

describe('EnergyHaulerCreep.run with nothing to deliver', () => {
    let deliver: SinonStub
    let collect: SinonStub
    let stubs: SinonStub[]

    const run = (energy: number) => {
        const hauler = new EnergyHaulerCreep({
            name: 'hauler',
            room: { name: 'W2N2', find: () => [] },
            pos: { findInRange: () => [] },
            store: { getUsedCapacity: () => energy, getFreeCapacity: () => 0 },
            memory: { home: 'W1N1', tasks: [] },
        } as any)
        deliver = stub(hauler, 'deliverEnergy')
        collect = stub(hauler, 'collectEnergy')
        stub(hauler as any, 'haulMinerals').returns(false)
        stub(hauler as any, 'idle')
        hauler.run()
    }

    beforeEach(() => {
        stubs = [stub(CreepUtils, 'moveOffExitTile').returns(false)]
    })

    afterEach(() => stubs.forEach((s) => s.restore()))

    it('looks for a delivery once a tick with a load', () => {
        run(500)
        expect(deliver.calledOnce).to.equal(true)
        expect(collect.called).to.equal(false)
    })

    it('delivers less than 50 energy when there is nothing to collect', () => {
        run(20)
        expect(collect.calledOnce).to.equal(true)
        expect(deliver.calledOnce).to.equal(true)
    })

    it('only collects when empty', () => {
        run(0)
        expect(collect.calledOnce).to.equal(true)
        expect(deliver.called).to.equal(false)
    })
})
