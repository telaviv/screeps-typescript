import { expect } from 'chai'

import * as TimeCache from '../../../src/utils/time-cache'
import { getAllHarvesters } from '../../../src/utils/creep'

describe('getAllHarvesters', () => {
    const setTick = (time: number, roles: string[]) => {
        ;(global as any).Game = {
            time,
            cpu: { getUsed: () => 0 },
            creeps: Object.fromEntries(roles.map((role, i) => [`c${i}`, { memory: { role } }])),
        }
    }

    beforeEach(() => TimeCache.clearAll())

    it('finds the harvesters once per tick', () => {
        setTick(1, ['harvester', 'looter', 'harvester'])
        const found = getAllHarvesters()
        expect(found).to.have.length(2)
        expect(getAllHarvesters()).to.equal(found)
        setTick(2, ['harvester'])
        expect(getAllHarvesters()).to.have.length(1)
    })

    it('keeps nothing once the tick is over: old lists filled the memory after a day', () => {
        setTick(1, ['harvester'])
        const found = getAllHarvesters()
        TimeCache.clearAll()
        expect(getAllHarvesters()).to.not.equal(found)
    })
})
