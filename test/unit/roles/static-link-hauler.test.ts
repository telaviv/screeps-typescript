import { expect } from 'chai'
import { SinonStub, stub } from 'sinon'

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
