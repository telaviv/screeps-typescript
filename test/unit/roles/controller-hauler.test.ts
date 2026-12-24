import { expect } from 'chai'
import { SinonStub, restore, stub } from 'sinon'

import * as Parking from '../../../src/utils/parking'
import * as StorageDrop from '../../../src/utils/storage-drop'
import * as Travel from '../../../src/utils/travel'
import * as VirtualStorage from '../../../src/utils/virtual-storage'
import roleControllerHauler, { ControllerHaulerCreep } from '../../../src/roles/controller-hauler'
import { StaticUpgraderCreep } from '../../../src/roles/static-upgrader'
import { WithdrawObject } from '../../../src/tasks/withdraw/object'
import { clearAll } from '../../../src/utils/time-cache'
import { clearRoadGraph, setRoadGraph } from '../../../src/utils/road-graph'

/* eslint-disable @typescript-eslint/no-explicit-any */

describe('controller hauler', () => {
    let stored: number
    let free: number
    let container: any
    let room: any
    let park: SinonStub
    let piles: any[]
    let move: SinonStub

    beforeEach(() => {
        stored = 20000
        free = 2000
        piles = []
        container = {
            id: 'container',
            structureType: STRUCTURE_CONTAINER,
            pos: { x: 37, y: 23 },
            store: { getFreeCapacity: () => free },
        }
        room = {
            name: 'W1N1',
            memory: {},
            energyCapacityAvailable: 1300,
            controller: { level: 4, my: true },
            storage: {
                pos: { x: 21, y: 12, getRangeTo: () => 16 },
                store: { getUsedCapacity: () => stored },
            },
        }
        ;(global as any).Game = {
            time: 1,
            cpu: { getUsed: () => 0 },
            creeps: {},
            rooms: { W1N1: room },
            getObjectById: () => null,
        }
        ;(global as any).Memory = { rooms: {} }
        clearAll()
        stub(VirtualStorage, 'getVirtualControllerLink').callsFake(() => container)
        stub(StorageDrop, 'findStorageOverflow').callsFake(() => piles)
        park = stub(Parking, 'parkOffRoad').returns(true)
        move = stub(Travel, 'moveWithinRoom').returns(OK)
    })

    afterEach(() => {
        restore()
        clearRoadGraph()
    })

    const run = (opts: { energy?: number; near?: boolean; ttl?: number } = {}) => {
        const err = opts.near === false ? ERR_NOT_IN_RANGE : OK
        const creep: any = {
            name: 'hauler',
            room,
            ticksToLive: opts.ttl ?? 1000,
            pos: {
                x: 25,
                y: 25,
                inRangeTo: () => opts.near !== false,
                isNearTo: ({ near }: any) => near,
            },
            store: { getUsedCapacity: () => opts.energy ?? 0, getFreeCapacity: () => 500 },
            pickup: stub().returns(OK),
            memory: { home: 'W1N1', tasks: [] },
            withdraw: stub().returns(err),
            transfer: stub().returns(err),
            suicide: stub().returns(OK),
            say: stub().returns(OK),
        }
        new ControllerHaulerCreep(creep).run()
        return creep
    }

    it('loads up at the storage', () => {
        expect(run().withdraw.calledWith(room.storage, RESOURCE_ENERGY)).to.equal(true)
        run({ near: false })
        expect(move.firstCall.args[1].pos).to.equal(room.storage.pos)
    })

    it('takes a pile next to it first, if that fills it', () => {
        piles = [
            { amount: 9000, near: false },
            { amount: 499, near: true },
        ]
        expect(run().withdraw.called).to.equal(true)
        piles.push({ amount: 500, near: true })
        const creep = run()
        expect(creep.pickup.calledOnceWith(piles[2])).to.equal(true)
        expect(creep.withdraw.called).to.equal(false)
    })

    it('shows whether it is getting energy or bringing it', () => {
        expect(run().say.calledOnceWith('🤖⚡')).to.equal(true)
        expect(run({ energy: 500 }).say.calledOnceWith('🤖🚚')).to.equal(true)
    })

    it('waits while the storage has no more than its floor', () => {
        stored = 10000
        const creep = run()
        expect(creep.withdraw.called).to.equal(false)
        expect(park.called).to.equal(true)
    })

    it('keeps a boosted upgrader fed below the floor', () => {
        stored = 10000
        Game.creeps.upgrader = {
            room,
            memory: { role: 'static-upgrader', home: 'W1N1' },
            body: [{ type: WORK, boost: 'GH', hits: 100 }],
        } as any
        clearAll()
        expect(run().withdraw.called).to.equal(true)
    })

    describe('before the base has a storage', () => {
        let standIn: any

        beforeEach(() => {
            delete room.storage
            room.controller.level = 3
            standIn = {
                pos: { x: 21, y: 12, getRangeTo: () => 16 },
                store: { getUsedCapacity: () => stored, getCapacity: () => 2000 },
            }
            stub(VirtualStorage, 'getVirtualStorage').callsFake(() => standIn)
        })

        it('takes from the container in its place, down to half', () => {
            stored = 1001
            expect(run().withdraw.calledWith(standIn, RESOURCE_ENERGY)).to.equal(true)
            stored = 1000
            expect(run().withdraw.called).to.equal(false)
        })

        it('waits while the storage is being built in its place', () => {
            standIn = null
            const creep = run()
            expect(creep.suicide.called).to.equal(false)
            expect(park.called).to.equal(true)
        })

        it('is sized for the small upgrader of that level', () => {
            room.energyCapacityAvailable = 800
            const spawnCreep = stub().returns(OK)
            roleControllerHauler.create({ room, spawnCreep } as any, 800, true)
            // 5 energy a tick over 48 ticks takes 5 CARRY, in pairs
            expect(spawnCreep.lastCall.args[0].length).to.equal(9)
        })
    })

    it('brings its load to the container', () => {
        expect(run({ energy: 500 }).transfer.calledWith(container, RESOURCE_ENERGY)).to.equal(true)
        run({ energy: 500, near: false })
        expect(move.firstCall.args[1].pos).to.equal(container.pos)
    })

    it('follows the stored path there and back once all roads are built', () => {
        const path = [
            { x: 22, y: 13 },
            { x: 36, y: 22 },
        ]
        setRoadGraph('W1N1', { nodes: {}, obstacles: {}, controllerPath: path })
        const follow = stub(Travel, 'moveAlongFixedPath').returns(OK)
        run({ energy: 500, near: false })
        expect(follow.firstCall.args[1]).to.deep.equal(path)
        expect(follow.firstCall.args[2]).to.deep.equal({ pos: container.pos, range: 1 })
        run({ near: false })
        expect(follow.secondCall.args[1]).to.deep.equal([path[1], path[0]])
        expect(follow.secondCall.args[2]).to.deep.equal({ pos: room.storage.pos, range: 1 })
        expect(move.called).to.equal(false)
    })

    it('waits near the container until its whole load fits', () => {
        free = 499
        const creep = run({ energy: 500 })
        expect(creep.transfer.called).to.equal(false)
        expect(park.called).to.equal(true)
        // Any further away it would walk back to the container, and park again, over and over
        expect(park.firstCall.args[1]).to.deep.equal({ pos: container.pos, range: 5 })
    })

    it('ends when a link has replaced the container', () => {
        container.structureType = STRUCTURE_LINK
        expect(run({ energy: 500 }).suicide.called).to.equal(true)
    })

    it('does not start a trip it cannot finish', () => {
        const creep = run({ ttl: 40 })
        expect(creep.withdraw.called).to.equal(false)
        expect(creep.suicide.called).to.equal(true)
    })

    it('carries what the upgrader uses over the distance', () => {
        const spawnCreep = stub().returns(OK)
        const carry = () =>
            spawnCreep.lastCall.args[0].filter((part: BodyPartConstant) => part === CARRY).length
        // 10 energy a tick over 48 ticks
        roleControllerHauler.create({ room, spawnCreep } as any, 1300, true)
        expect(carry()).to.equal(10)
        expect(spawnCreep.lastCall.args[0].length).to.equal(15)
        room.storage.pos.getRangeTo = () => 7
        roleControllerHauler.create({ room, spawnCreep } as any, 1300, false)
        expect(carry()).to.equal(5)
    })

    it('is sized for the real length of its path once that is stored', () => {
        const spawnCreep = stub().returns(OK)
        const carryFor = (tiles: number) => {
            const controllerPath = Array.from({ length: tiles }, (_, i) => ({ x: i, y: 1 }))
            setRoadGraph('W1N1', { nodes: {}, obstacles: {}, controllerPath })
            roleControllerHauler.create({ room, spawnCreep } as any, 1300, true)
            return spawnCreep.lastCall.args[0].filter((p: BodyPartConstant) => p === CARRY).length
        }
        // 10 energy a tick over 2 x 16 ticks and a tenth: 352 energy, in pairs of CARRY
        expect(carryFor(16)).to.equal(8)
        // A winding path takes more, whatever the range
        expect(carryFor(31)).to.equal(14)
    })

    it('has the container to itself: nobody else takes energy from it', () => {
        const others = { id: 'other', structureType: STRUCTURE_CONTAINER }
        room.find = (type: number, opts?: any) =>
            type === FIND_STRUCTURES ? [container, others].filter(opts.filter) : []
        const get = stub(WithdrawObject, 'get').callsFake((id: any) => id)
        expect(WithdrawObject.getTargetsInRoom(room)).to.deep.equal(['other'])
        get.restore()
    })

    it('leaves an upgrader that goes on to use the link', () => {
        container = { structureType: STRUCTURE_LINK, store: { getUsedCapacity: () => 800 } }
        const creep: any = {
            name: 'upgrader',
            room,
            memory: { sourceId: 'gone' },
            withdraw: stub().returns(OK),
        }
        new StaticUpgraderCreep(creep).getEnergy()
        expect(creep.withdraw.calledWith(container)).to.equal(true)
    })
})
