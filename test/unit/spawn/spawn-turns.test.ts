import { expect } from 'chai'

import { SPAWN_CHECK_MOD } from '../../../src/spawn/strategy/constants'
import { ticksToSpawnCheck } from '../../../src/spawn/strategy/utils'

/* eslint-disable @typescript-eslint/no-explicit-any */

describe('spawns of a room taking turns', () => {
    const makeSpawns = (ids: string[]): StructureSpawn[] => {
        const room: any = {}
        const spawns = ids.map((id) => ({ id, room }))
        room.find = () => spawns
        return spawns as any
    }

    const setTime = (time: number) => {
        ;(global as any).Game = { time, cpu: { getUsed: () => 0 } }
    }

    for (const ids of [['a'], ['b', 'a'], ['c', 'a', 'b']]) {
        it(`never looks for a creep with two on the same tick: ${ids.length} spawn(s)`, () => {
            const spawns = makeSpawns(ids)
            const checks = spawns.map(() => 0)
            for (let time = 100; time < 100 + SPAWN_CHECK_MOD * 5; time++) {
                setTime(time)
                const due = spawns.map((spawn) => ticksToSpawnCheck(spawn) === 0)
                expect(due.filter(Boolean).length).to.be.at.most(1)
                due.forEach((isDue, i) => (checks[i] += isDue ? 1 : 0))
            }
            expect(checks).to.deep.equal(spawns.map(() => 5))
        })
    }

    it('counts down to the next check', () => {
        const [spawn] = makeSpawns(['a'])
        setTime(100)
        const wait = ticksToSpawnCheck(spawn)
        setTime(100 + wait)
        expect(ticksToSpawnCheck(spawn)).to.equal(0)
        setTime(101 + wait)
        expect(ticksToSpawnCheck(spawn)).to.equal(SPAWN_CHECK_MOD - 1)
    })
})
