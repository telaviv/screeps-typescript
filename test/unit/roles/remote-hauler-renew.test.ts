import { Game } from '../mock'
global.Game = Game as any

import { expect } from 'chai'
import { spy } from 'sinon'

// Loaded first: it declares the RoomMemory.scout type that the modules below rely on
import '../../../src/managers/scout-manager'
import { RemoteHaulerCreep } from '../../../src/roles/remote-hauler'

describe('RemoteHaulerCreep.tryAutoRenew next to the spawn', () => {
    const setup = (spawning: { remainingTime: number } | null, ticksToLive = 44) => {
        const spawn = {
            spawning,
            pos: { getRangeTo: () => 1 },
            renewCreep: spy(),
            recycleCreep: spy(),
        }
        const creep = {
            name: 'hauler',
            ticksToLive,
            body: new Array(10).fill({ type: CARRY }),
            pos: { isNearTo: () => true },
            room: { energyAvailable: 1000, find: () => [spawn] },
            say: () => undefined,
            memory: { role: 'remote-hauler', home: 'W1N1', remote: 'W2N1' },
        }
        new RemoteHaulerCreep(creep as any).tryAutoRenew()
        return spawn
    }

    beforeEach(() => {
        ;(global as any).Memory = {}
    })

    it('recycles the hauler when the spawn is busy until after it dies', () => {
        const spawn = setup({ remainingTime: 103 })
        expect(spawn.recycleCreep.callCount).to.equal(1)
        expect(spawn.renewCreep.callCount).to.equal(0)
    })

    it('waits when the spawn frees up before the hauler dies', () => {
        const spawn = setup({ remainingTime: 10 })
        expect(spawn.recycleCreep.callCount).to.equal(0)
        expect(spawn.renewCreep.callCount).to.equal(0)
    })

    it('renews the hauler when the spawn is free', () => {
        const spawn = setup(null)
        expect(spawn.renewCreep.callCount).to.equal(1)
        expect(spawn.recycleCreep.callCount).to.equal(0)
    })
})
