import { expect } from 'chai'
import { SinonStub, stub } from 'sinon'

import LinkManager from '../../../src/managers/link-manager'
import * as RoomUtils from '../../../src/utils/room'
import { StaticLinkHaulerCreep } from '../../../src/roles/static-link-hauler'

describe('StaticLinkHaulerCreep renewing', () => {
    let spawns: SinonStub
    let spawn: any

    const hauler = (opts: { ttl?: number; energy?: number; roomEnergy?: number; parts?: number }) =>
        new StaticLinkHaulerCreep({
            ticksToLive: opts.ttl ?? 1000,
            body: Array(opts.parts ?? 10).fill({ type: CARRY }),
            store: { getUsedCapacity: () => opts.energy ?? 0 },
            room: { energyAvailable: opts.roomEnergy ?? 1000 },
            pos: { isNearTo: (target: any) => target === spawn },
            memory: {},
        } as any)

    beforeEach(() => {
        spawn = { spawning: null }
        spawns = stub(RoomUtils, 'getSpawns').callsFake(() => [spawn])
    })

    afterEach(() => spawns.restore())

    it('renews while carrying nothing, from the room energy', () => {
        expect(hauler({ energy: 0 }).getRenewingSpawn()).to.equal(spawn)
    })

    it('waits while the spawn is busy', () => {
        spawn.spawning = { name: 'other' }
        expect(hauler({}).getRenewingSpawn()).to.equal(null)
    })

    it('waits until a renew would add its full ticks', () => {
        expect(hauler({ ttl: 1450 }).getRenewingSpawn()).to.equal(null)
    })

    it('waits while the room is short of the renew cost', () => {
        expect(hauler({ roomEnergy: 10 }).getRenewingSpawn()).to.equal(null)
    })

    it('leaves a smaller hauler to be replaced at full size', () => {
        expect(hauler({ parts: 6 }).getRenewingSpawn()).to.equal(null)
    })
})

describe('StaticLinkHaulerCreep stocking the terminal', () => {
    const storeOf = (contents: Record<string, number>, free = 1000) => ({
        ...contents,
        getFreeCapacity: () => free,
        getUsedCapacity: (resource: string) => contents[resource] ?? 0,
    })

    const setup = (opts: { carrying?: Record<string, number>; nearTerminal?: boolean }) => {
        const storage = { store: storeOf({ energy: 5000, H: 3000 }) }
        const terminal = { store: storeOf({}) }
        const link = { store: storeOf({ energy: 0 }) }
        const creep: any = {
            name: 'hub',
            spawning: false,
            ticksToLive: 1000,
            body: [],
            pos: {
                isEqualTo: () => true,
                isNearTo: (target: any) => target !== terminal || opts.nearTerminal !== false,
            },
            room: { name: 'W1N1', storage, terminal, energyAvailable: 0 },
            store: storeOf(opts.carrying ?? {}, 450),
            memory: { pos: { x: 1, y: 1 }, sourceId: 'link', sinkId: 'storage' },
            withdraw: stub().returns(OK),
            transfer: stub().returns(OK),
        }
        ;(global as any).Game = {
            ...(global as any).Game,
            getObjectById: (id: string) => (({ link, storage } as any)[id]),
        }
        ;(global as any).RoomPosition = class {
            constructor(public x: number, public y: number, public roomName: string) {}
        }
        return { hauler: new StaticLinkHaulerCreep(creep), creep, storage, terminal }
    }

    it('takes a mineral from the storage while the link is empty', () => {
        const { hauler, creep, storage } = setup({})
        hauler.run()
        expect(creep.withdraw.calledOnceWith(storage, 'H', 450)).to.equal(true)
    })

    it('puts the mineral it carries in the terminal first', () => {
        const { hauler, creep, terminal } = setup({ carrying: { H: 450 } })
        hauler.run()
        expect(creep.transfer.calledOnceWith(terminal, 'H')).to.equal(true)
    })

    it('leaves the minerals in the storage when the terminal is out of reach', () => {
        const { hauler, creep } = setup({ nearTerminal: false })
        hauler.run()
        expect(creep.withdraw.called).to.equal(false)
    })
})

describe('StaticLinkHaulerCreep feeding the controller link', () => {
    let manager: SinonStub
    const storage = { id: 'storage', store: { getFreeCapacity: () => 1000 } }

    const run = (opts: { isFeeding: boolean; energy: number; linkFree?: number }) => {
        const link = {
            id: 'link',
            store: { getUsedCapacity: () => 100, getFreeCapacity: () => opts.linkFree ?? 700 },
        }
        const store = { energy: opts.energy }
        const creep: any = {
            name: 'hub',
            room: { name: 'W1N1', energyAvailable: 0 },
            pos: { isEqualTo: () => true },
            body: [],
            store: Object.defineProperties(store, {
                getUsedCapacity: { value: () => opts.energy },
                getFreeCapacity: { value: () => 450 - opts.energy },
            }),
            memory: { pos: { x: 1, y: 1 }, sourceId: 'link', sinkId: 'storage' },
            withdraw: stub().returns(OK),
            transfer: stub().returns(OK),
        }
        ;(global as any).Game = {
            ...(global as any).Game,
            getObjectById: (id: string) => (({ link, storage } as any)[id]),
        }
        manager = stub(LinkManager, 'createFromRoom').returns({
            isFeedingController: opts.isFeeding,
        } as any)
        new StaticLinkHaulerCreep(creep).run()
        return [creep.withdraw, creep.transfer]
            .filter((call) => call.called)
            .map((call) => call.firstCall.args[0].id)
    }

    afterEach(() => manager.restore())

    it('carries from the storage to the link while feeding', () => {
        expect(run({ isFeeding: true, energy: 0 })).to.deep.equal(['storage'])
        manager.restore()
        expect(run({ isFeeding: true, energy: 450 })).to.deep.equal(['link'])
    })

    it('puts its energy back in the storage when the link is full', () => {
        expect(run({ isFeeding: true, energy: 450, linkFree: 0 })).to.deep.equal(['storage'])
    })

    it('carries from the link to the storage otherwise', () => {
        expect(run({ isFeeding: false, energy: 0 })).to.deep.equal(['link'])
        manager.restore()
        expect(run({ isFeeding: false, energy: 450 })).to.deep.equal(['storage'])
    })
})
