import { expect } from 'chai'

import {
    CONTROL_WINDOW,
    energyHaulerTarget,
    nextTarget,
    recordHaulerIdle,
    recordSpawnTick,
} from '../../src/energy-hauler-control'

describe('energy hauler control', () => {
    const control = (target: number, spawnWait: number, haulerIdle: number) => ({
        target,
        ticks: 1500,
        spawnWait,
        haulerIdle,
    })

    it('adds a hauler when the spawn waits on refills, up to 3', () => {
        expect(nextTarget(control(2, 31, 0))).to.equal(3)
        expect(nextTarget(control(3, 300, 0))).to.equal(3)
    })

    it('adds one even with idle haulers, as waiting comes first', () => {
        expect(nextTarget(control(2, 31, 3000))).to.equal(3)
    })

    it('drops a hauler once a whole hauler was idle, down to 2', () => {
        expect(nextTarget(control(3, 0, 1500))).to.equal(2)
        expect(nextTarget(control(3, 0, 1499))).to.equal(3)
        expect(nextTarget(control(2, 0, 3000))).to.equal(2)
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
