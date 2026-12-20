import { expect } from 'chai'
import { getLatentWorkerInterval, isLatentWorkerDue } from '../../../src/spawn/strategy/utils'

describe('latent worker pacing', () => {
    let room: any

    beforeEach(() => {
        ;(global as any).Game = { time: 10000 }
        room = {
            name: 'W1N1',
            energyCapacityAvailable: 1300,
            memory: { lastLatentWorker: 10000 },
            controller: { my: true, level: 4 },
        }
    })

    const withStorage = (energy: number) => {
        room.storage = { store: { getUsedCapacity: () => energy } }
    }

    it('waits the interval after the last latent worker', () => {
        withStorage(29999)
        Game.time += getLatentWorkerInterval(room) - 1
        expect(isLatentWorkerDue(room)).to.equal(false)
        Game.time += 1
        expect(isLatentWorkerDue(room)).to.equal(true)
    })

    it('does not wait while storage is above its target', () => {
        withStorage(30000)
        expect(isLatentWorkerDue(room)).to.equal(true)
    })

    it('waits in a room without storage', () => {
        expect(isLatentWorkerDue(room)).to.equal(false)
    })
})
