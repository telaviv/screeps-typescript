import { expect } from 'chai'
import { SinonStub, restore, stub } from 'sinon'

import * as CreepUtils from '../../../src/utils/creep'
import * as UpgraderSpots from '../../../src/utils/upgrader-spots'
import { StaticUpgraderCreep, calculateParts } from '../../../src/roles/static-upgrader'

/* eslint-disable @typescript-eslint/no-explicit-any */

describe('static upgrader body', () => {
    const roomWith = (stored: number, level = 6) =>
        ({
            controller: { level },
            storage: { store: { getUsedCapacity: () => stored } },
        } as unknown as Room)
    const count = (body: BodyPartConstant[] | null, type: BodyPartConstant) =>
        (body ?? []).filter((part) => part === type).length

    it('is mostly WORK while the storage is above its target', () => {
        const body = calculateParts(2300, roomWith(200000))
        expect([count(body, WORK), count(body, CARRY), count(body, MOVE)]).to.deep.equal([20, 2, 4])
    })

    it('is no bigger than one source can feed below the target', () => {
        expect(count(calculateParts(2300, roomWith(100000)), WORK)).to.equal(10)
    })

    it('does not exceed what an RCL 8 controller takes', () => {
        expect(count(calculateParts(12900, roomWith(900000, 8)), WORK)).to.equal(15)
    })

    it('is not built without WORK', () => {
        expect(calculateParts(300, roomWith(200000))).to.equal(null)
    })
})

describe('StaticUpgraderCreep', () => {
    beforeEach(() => stub(UpgraderSpots, 'getUpgraderSpots').returns([{ x: 1, y: 1 }]))
    afterEach(() => restore())

    const run = (energy: number, linkEnergy = 500, stored?: number, boost?: string) => {
        const link = { store: { getUsedCapacity: () => linkEnergy } }
        const creep: any = {
            name: 'upgrader',
            spawning: false,
            room: {
                name: 'W1N1',
                controller: { level: 6 },
                lookForAt: () => [],
                storage: stored && { store: { getUsedCapacity: () => stored } },
            },
            pos: { isEqualTo: () => true, inRangeTo: () => true },
            memory: { pos: { x: 1, y: 1 }, sourceId: 'link', sinkId: 'controller' },
            store: { getUsedCapacity: () => energy },
            getActiveBodyparts: () => 20,
            body: [{ type: WORK, boost }],
            withdraw: stub().returns(OK),
            upgradeController: stub().returns(OK),
        }
        ;(global as any).Game = {
            ...(global as any).Game,
            time: 1001,
            getObjectById: (id: string) => (id === 'link' ? link : { id }),
        }
        ;(global as any).RoomPosition = class {
            constructor(public x: number, public y: number, public roomName: string) {}
        }
        new StaticUpgraderCreep(creep).run()
        return { withdrew: creep.withdraw.called, upgraded: creep.upgradeController.called }
    }

    it('refills and upgrades in the same tick before it runs out', () => {
        expect(run(20)).to.deep.equal({ withdrew: true, upgraded: true })
    })

    it('only upgrades while it holds enough', () => {
        expect(run(60)).to.deep.equal({ withdrew: false, upgraded: true })
    })

    it('skips ticks while the storage is below half its floor, but still refills', () => {
        expect(run(20, 500, 24999)).to.deep.equal({ withdrew: true, upgraded: false })
        expect(run(20, 500, 25000)).to.deep.equal({ withdrew: true, upgraded: true })
    })

    it('never skips a tick once it is boosted', () => {
        expect(run(60, 500, 24999).upgraded).to.equal(false)
        expect(run(60, 500, 24999, 'GH').upgraded).to.equal(true)
    })

    it('uses up what it holds while the link is empty', () => {
        expect(run(20, 0)).to.deep.equal({ withdrew: false, upgraded: true })
    })
})

describe('StaticUpgraderCreep on its way', () => {
    let move: SinonStub

    beforeEach(() => {
        move = stub(CreepUtils, 'moveToStationaryPoint').returns(OK)
        stub(UpgraderSpots, 'getUpgraderSpots').returns([{ x: 1, y: 1 }])
    })

    afterEach(() => restore())

    const walk = (opts: { near: boolean; ticksToLive: number; there?: string; trip?: number }) => {
        ;(global as any).RoomPosition = class {}
        const memory: any = { role: 'static-upgrader', pos: { x: 1, y: 1 }, tripTicks: opts.trip }
        new StaticUpgraderCreep({
            name: 'upgrader',
            spawning: false,
            ticksToLive: opts.ticksToLive,
            room: {
                name: 'W1N1',
                lookForAt: () => (opts.there ? [{ name: opts.there }] : []),
            },
            pos: {
                isEqualTo: () => false,
                inRangeTo: (_x: number, _y: number, range: number) => opts.near && range >= 1,
            },
            memory,
        } as any).run()
        return { moved: move.called, tripTicks: memory.tripTicks }
    }

    it('times its walk until it is next to its spot', () => {
        expect(walk({ near: false, ticksToLive: 1300 }).tripTicks).to.equal(undefined)
        expect(walk({ near: true, ticksToLive: 1200 }).tripTicks).to.equal(300)
    })

    it('waits beside the old upgrader, without counting the wait', () => {
        const waiting = { near: true, ticksToLive: 1100, there: 'old upgrader', trip: 300 }
        expect(walk(waiting)).to.deep.equal({ moved: false, tripTicks: 300 })
    })

    it('takes the spot once the old upgrader is gone', () => {
        expect(walk({ near: true, ticksToLive: 1050, trip: 300 }).moved).to.equal(true)
    })
})
