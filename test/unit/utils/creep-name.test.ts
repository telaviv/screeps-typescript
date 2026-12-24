import { expect } from 'chai'

import { createCreepName } from '../../../src/utils/creep-name'

describe('creep names', () => {
    beforeEach(() => {
        ;(global as any).Game = { time: 75734353, creeps: {} }
    })

    it('end in three characters for the tick', () => {
        expect(createCreepName('energy-hauler', 'W57S41')).to.equal('energy-hauler:W57S41:901')
        Game.time = 46656 * 3 + 5
        expect(createCreepName('scout')).to.equal('scout:005')
    })

    it('differ for creeps ordered in one tick', () => {
        const names = [1, 2, 3].map(() => {
            const name = createCreepName('scout')
            Game.creeps[name] = {} as Creep
            return name
        })
        expect(new Set(names).size).to.equal(3)
    })

    it('do not repeat within the life of a creep', () => {
        const names = new Set<string>()
        for (let i = 0; i < 5000; i++) {
            names.add(createCreepName('scout'))
            Game.time++
        }
        expect(names.size).to.equal(5000)
    })
})
