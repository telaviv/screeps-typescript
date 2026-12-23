import { expect } from 'chai'
import { stub } from 'sinon'

import { SpawnManager, getSpawnManager } from '../../../src/managers/spawn-manager'
import { SPAWN_CHECK_MOD } from '../../../src/spawn/strategy/constants'
import { clearAll } from '../../../src/utils/time-cache'

/* eslint-disable @typescript-eslint/no-explicit-any */

describe('SpawnManager', () => {
    const makeSpawn = (id: string, busy = false): any => ({
        id,
        spawning: busy ? { name: `creep-${id}` } : null,
        spawnCreep: stub().returns(OK),
        renewCreep: stub().returns(OK),
        recycleCreep: stub().returns(OK),
    })

    const makeRoom = (spawns: any[]): any => ({ name: 'W1N1', memory: {}, find: () => spawns })

    const manage = (...spawns: any[]) => new SpawnManager(makeRoom(spawns))

    /** A creep next to the given spawns only */
    const creepNextTo = (...near: any[]): any => ({
        pos: { isNearTo: (target: any) => near.includes(target) },
    })

    const setTime = (time: number) => {
        ;(global as any).Game = { time, cpu: { getUsed: () => 0 } }
        clearAll()
    }

    beforeEach(() => setTime(100))

    describe('checks', () => {
        for (const ids of [['a'], ['b', 'a'], ['c', 'a', 'b']]) {
            it(`come once per spawn in every ${SPAWN_CHECK_MOD} ticks: ${ids.length}`, () => {
                const manager = manage(...ids.map((id) => makeSpawn(id)))
                let checks = 0
                for (let time = 100; time < 100 + SPAWN_CHECK_MOD * 5; time++) {
                    setTime(time)
                    checks += manager.ticksToCheck() === 0 ? 1 : 0
                }
                expect(checks).to.equal(ids.length * 5)
            })
        }

        it('are counted down to', () => {
            const manager = manage(makeSpawn('a'))
            const wait = manager.ticksToCheck()
            setTime(100 + wait)
            expect(manager.ticksToCheck()).to.equal(0)
            setTime(101 + wait)
            expect(manager.ticksToCheck()).to.equal(SPAWN_CHECK_MOD - 1)
        })
    })

    describe('orders', () => {
        it('go to a free spawn', () => {
            const [busy, free] = [makeSpawn('a', true), makeSpawn('b')]
            expect(manage(busy, free).spawnCreep([MOVE], 'x')).to.equal(OK)
            expect(busy.spawnCreep.called).to.equal(false)
            expect(free.spawnCreep.calledOnceWith([MOVE], 'x')).to.equal(true)
        })

        it('are refused while every spawn is busy', () => {
            const manager = manage(makeSpawn('a', true), makeSpawn('b', true))
            expect(manager.hasFreeSpawn()).to.equal(false)
            expect(manager.spawnCreep([MOVE], 'x')).to.equal(ERR_BUSY)
        })

        it('are taken once a tick, even with another spawn free', () => {
            const [a, b] = [makeSpawn('a'), makeSpawn('b')]
            const room = makeRoom([a, b])
            expect(getSpawnManager(room).spawnCreep([MOVE], 'x')).to.equal(OK)
            expect(getSpawnManager(room).spawnCreep([MOVE], 'y')).to.equal(ERR_BUSY)
            expect(b.spawnCreep.called).to.equal(false)
            setTime(101)
            expect(getSpawnManager(room).spawnCreep([MOVE], 'y')).to.equal(OK)
        })

        it('count only when a creep is really made', () => {
            const spawn = makeSpawn('a')
            const manager = manage(spawn)
            manager.spawnCreep([MOVE], 'x', { dryRun: true })
            expect(manager.hasFreeSpawn()).to.equal(true)
            spawn.spawnCreep.returns(ERR_NOT_ENOUGH_ENERGY)
            expect(manager.spawnCreep([MOVE], 'x')).to.equal(ERR_NOT_ENOUGH_ENERGY)
            expect(manager.hasFreeSpawn()).to.equal(true)
        })
    })

    it('renews with a free spawn next to the creep', () => {
        const [busy, far, near] = [makeSpawn('a', true), makeSpawn('b'), makeSpawn('c')]
        const manager = manage(busy, far, near)
        expect(manager.renewCreep(creepNextTo(busy, near))).to.equal(OK)
        expect(near.renewCreep.calledOnce).to.equal(true)
        expect(manager.renewCreep(creepNextTo(busy))).to.equal(ERR_NOT_IN_RANGE)
    })

    it('recycles with any spawn next to the creep, even a busy one', () => {
        const [busy, far] = [makeSpawn('a', true), makeSpawn('b')]
        const manager = manage(busy, far)
        expect(manager.recycleCreep(creepNextTo(busy))).to.equal(OK)
        expect(manager.recycleCreep(creepNextTo())).to.equal(ERR_NOT_IN_RANGE)
        expect(far.recycleCreep.called).to.equal(false)
    })

    it('averages how busy the spawns are', () => {
        const [a, b] = [makeSpawn('a', true), makeSpawn('b')]
        const manager = manage(a, b)
        manager.recordUse()
        expect(manager.getLoad()).to.equal(0.5)
        a.spawning = null
        manager.recordUse()
        expect(manager.getLoad()).to.equal(0.25)
        for (let i = 0; i < CREEP_LIFE_TIME * 6; i++) {
            manager.recordUse()
        }
        expect(manager.getLoad()).to.be.lessThan(0.01)
    })
})
