import { expect } from 'chai'
import {
    STORAGE_SAMPLE_INTERVAL,
    canSpendSurplus,
    getWorkInterval,
    isAboveStorageTarget,
    isBelowStorageFloor,
    isWorkTick,
    recordStorage,
    storageTrend,
} from '../../src/storage-pacing'

describe('storage pacing', () => {
    let room: any
    let stored: number

    /** Records storage over `ticks`, changing it by `perTick` each tick */
    const run = (ticks: number, perTick: number) => {
        for (let i = 0; i < ticks; i++) {
            Game.time += 1
            stored += perTick
            recordStorage(room)
        }
    }

    beforeEach(() => {
        stored = 0
        ;(global as any).Game = { time: 1000 }
        ;(global as any).Memory = {}
        room = {
            name: 'W1N1',
            memory: {},
            controller: { my: true, level: 6 },
            storage: { store: { getUsedCapacity: () => stored } },
        }
    })

    it('samples storage once per interval and keeps about 1000 ticks', () => {
        run(3000, 0)
        const samples = room.memory.storageSamples
        expect(samples).to.have.length(11)
        expect(samples[1][0] - samples[0][0]).to.equal(STORAGE_SAMPLE_INTERVAL)
    })

    it('works out the trend per tick once the samples cover enough time', () => {
        stored = 60000
        run(400, -10)
        expect(storageTrend(room)).to.equal(null)
        run(600, -10)
        expect(storageTrend(room)).to.equal(-10)
    })

    it('is below the floor only with a storage', () => {
        stored = 49999
        expect(isBelowStorageFloor(room)).to.equal(true)
        stored = 50000
        expect(isBelowStorageFloor(room)).to.equal(false)
        room.storage = undefined
        expect(isBelowStorageFloor(room)).to.equal(false)
    })

    it('slows repairs and upgrading below half the floor', () => {
        const intervalAt = (amount: number) => {
            stored = amount
            return getWorkInterval(room)
        }
        expect([49999, 25000, 24999, 0].map(intervalAt)).to.deep.equal([1, 1, 4, 4])
        Game.time = 1000
        expect(isWorkTick(room)).to.equal(true)
        Game.time = 1002
        expect(isWorkTick(room)).to.equal(false)
        room.storage = undefined
        expect(isWorkTick(room)).to.equal(true)
    })

    it('never spends below the floor', () => {
        stored = 40000
        run(1000, 5)
        expect(canSpendSurplus(room)).to.equal(false)
    })

    it('spends between the floor and the target only while storage rises', () => {
        stored = 100000
        run(1000, -5)
        expect(canSpendSurplus(room)).to.equal(false)
        run(1000, 10)
        expect(canSpendSurplus(room)).to.equal(true)
    })

    it('does not spend between the floor and the target before the trend is known', () => {
        stored = 100000
        expect(canSpendSurplus(room)).to.equal(false)
    })

    it('always spends above the target', () => {
        stored = 200000
        run(1000, -20)
        expect(canSpendSurplus(room)).to.equal(true)
    })

    it('is above the target from three times the floor', () => {
        stored = 149999
        expect(isAboveStorageTarget(room)).to.equal(false)
        stored = 150000
        expect(isAboveStorageTarget(room)).to.equal(true)
    })

    it('is never above the target without storage, or below RCL 4', () => {
        delete room.storage
        expect(isAboveStorageTarget(room)).to.equal(false)
        room.storage = { store: { getUsedCapacity: () => 1000000 } }
        room.controller.level = 3
        expect(isAboveStorageTarget(room)).to.equal(false)
    })

    it('does not pace rooms without storage', () => {
        delete room.storage
        expect(canSpendSurplus(room)).to.equal(true)
    })
})
