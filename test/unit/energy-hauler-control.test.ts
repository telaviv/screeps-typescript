import { expect } from 'chai'
import { restore, stub } from 'sinon'

import * as creepUtils from '../../src/utils/creep'
import * as virtualStorage from '../../src/utils/virtual-storage'

import {
    CONTROL_WINDOW,
    energyHaulerTarget,
    estimateHaulerLoad,
    getHaulerLoad,
    nextTarget,
    recordHaulerIdle,
    recordSpawnTick,
} from '../../src/energy-hauler-control'

describe('energy hauler control', () => {
    let stored: number

    beforeEach(() => {
        stored = 1000
        stub(creepUtils, 'getCreeps').returns([{ store: { getCapacity: () => 300 } }] as any)
        stub(virtualStorage, 'getStorageStructures').callsFake(
            () => [{ store: { getUsedCapacity: () => stored } }] as any,
        )
    })

    afterEach(() => restore())

    const control = (target: number, spawnWait: number, haulerIdle: number, energyWait = 0) => ({
        target,
        ticks: 1500,
        spawnWait,
        energyWait,
        haulerTicks: 1500 * target,
        haulerIdle,
    })

    it('adds a hauler when the spawn waits on refills, up to 3', () => {
        expect(nextTarget(control(2, 151, 0))).to.equal(3)
        expect(nextTarget(control(2, 150, 0))).to.equal(2)
        expect(nextTarget(control(3, 300, 0))).to.equal(3)
    })

    it('adds one even with idle haulers, as waiting comes first', () => {
        expect(nextTarget(control(2, 151, 3000))).to.equal(3)
    })

    it('drops a hauler once a whole hauler was idle, down to 2', () => {
        // As in W57S24: the spawn still waits a little, whether or not there is a 3rd
        expect(nextTarget(control(3, 98, 2175))).to.equal(2)
        expect(nextTarget(control(3, 0, 1500))).to.equal(2)
        expect(nextTarget(control(3, 0, 1499))).to.equal(3)
        expect(nextTarget(control(2, 0, 3000))).to.equal(2)
    })

    it('drops a hauler in a base short of energy, down to 2, however long the spawn waits', () => {
        expect(nextTarget(control(3, 300, 0, 151))).to.equal(2)
        expect(nextTarget(control(2, 300, 0, 151))).to.equal(2)
        expect(nextTarget(control(3, 0, 0, 150))).to.equal(3)
    })

    it('blames the wait on energy while less than a hauler load is stored', () => {
        const room = { memory: {}, energyAvailable: 300, energyCapacityAvailable: 650 } as Room
        const idle = { spawning: null } as StructureSpawn
        stored = 299
        recordSpawnTick(room, [idle])
        stored = 300
        recordSpawnTick(room, [idle])
        expect(room.memory.energyHaulerControl).to.deep.include({ spawnWait: 1, energyWait: 1 })
    })

    it('keeps the target but counts afresh with numbers saved before haulers were counted', () => {
        const room = { memory: {}, energyAvailable: 300, energyCapacityAvailable: 650 } as Room
        const saved = { target: 3, ticks: 700, spawnWait: 500, energyWait: 9, haulerIdle: 4 }
        room.memory.energyHaulerControl = saved as any
        stored = 0
        recordSpawnTick(room, [{ spawning: null } as StructureSpawn])
        expect(room.memory.energyHaulerControl).to.deep.equal({
            target: 3,
            ticks: 1,
            spawnWait: 0,
            energyWait: 1,
            haulerTicks: 1,
            haulerIdle: 0,
        })
    })

    it('keeps the count when the spawn waits little and the haulers stay busy', () => {
        expect(nextTarget(control(3, 30, 100))).to.equal(3)
    })

    it('counts a tick as waiting only while a spawn is idle and the extensions are not full', () => {
        const room = { memory: {}, energyAvailable: 500, energyCapacityAvailable: 800 } as Room
        const idle = { spawning: null } as StructureSpawn
        const busy = { spawning: {} } as StructureSpawn
        recordSpawnTick(room, [idle])
        recordSpawnTick(room, [busy])
        room.energyAvailable = 800
        recordSpawnTick(room, [idle])
        recordHaulerIdle(room)
        expect(room.memory.energyHaulerControl).to.deep.include({
            ticks: 3,
            spawnWait: 1,
            haulerIdle: 1,
        })
    })

    it('knows after a window how busy its haulers were', () => {
        const room = { memory: {}, energyAvailable: 800, energyCapacityAvailable: 800 } as Room
        const spawning = { store: { getCapacity: () => 300 }, spawning: true }
        const hauler = { ...spawning, spawning: false }
        ;(creepUtils.getCreeps as any).returns([hauler, hauler, spawning])
        for (let i = 0; i < CONTROL_WINDOW; i++) {
            expect(getHaulerLoad(room)).to.equal(undefined)
            if (i % 2) {
                recordHaulerIdle(room)
            }
            recordSpawnTick(room, [{ spawning: null } as StructureSpawn])
        }
        // Two haulers there, one of them idle half of the time
        expect(getHaulerLoad(room)).to.equal(0.75)
        // 30 energy a tick keeps two haulers busy
        expect(estimateHaulerLoad(room, 6)).to.be.closeTo(0.2, 1e-9)
    })

    it('sets the target at the end of each window', () => {
        const room = { memory: {}, energyAvailable: 0, energyCapacityAvailable: 800 } as Room
        const idle = { spawning: null } as StructureSpawn
        expect(energyHaulerTarget(room)).to.equal(2)
        for (let i = 0; i < CONTROL_WINDOW; i++) {
            recordSpawnTick(room, [idle])
        }
        expect(energyHaulerTarget(room)).to.equal(3)
        expect(room.memory.energyHaulerControl?.ticks).to.equal(0)
    })
})
