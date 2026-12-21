import { expect } from 'chai'
import { getCreeps, getLogisticsCreeps } from '../../src/utils/creep'

describe('getCreeps()', () => {
    const creep = (name: string, role: string | undefined, roomName: string, memory = {}) =>
        ({ name, room: { name: roomName }, memory: { role, ...memory } } as unknown as Creep)

    let time = 1

    const setCreeps = (creeps: Creep[]) => {
        time += 1
        ;(global as any).Game = {
            time,
            creeps: Object.fromEntries(creeps.map((c) => [c.name, c])),
        }
    }

    const room = (name: string) => ({ name } as Room)
    const names = (creeps: Creep[]) => creeps.map((c) => c.name)

    it('finds every creep of a role, in Game.creeps order', () => {
        setCreeps([
            creep('a', 'harvester', 'W1N1'),
            creep('b', 'mason', 'W1N1'),
            creep('c', 'harvester', 'W2N1'),
            creep('d', undefined, 'W1N1'),
        ])
        expect(names(getCreeps('harvester'))).to.deep.equal(['a', 'c'])
        expect(names(getCreeps('scout'))).to.deep.equal([])
    })

    it('counts a creep for a room it is in, its home, or any room when it has no home', () => {
        setCreeps([
            creep('home', 'harvester', 'W2N1', { home: 'W1N1' }),
            creep('visiting', 'harvester', 'W1N1', { home: 'W2N1' }),
            creep('away', 'harvester', 'W3N1', { home: 'W2N1' }),
            creep('homeless', 'harvester', 'W3N1'),
        ])
        expect(names(getCreeps('harvester', room('W1N1')))).to.deep.equal([
            'home',
            'visiting',
            'homeless',
        ])
    })

    it('finds logistics creeps by home and preference', () => {
        setCreeps([
            creep('w', 'logistics', 'W1N1', { home: 'W1N1', preference: 'worker', tasks: [] }),
            creep('u', 'logistics', 'W1N1', { home: 'W1N1', preference: 'upgrading', tasks: [] }),
            creep('x', 'logistics', 'W1N1', { home: 'W2N1', preference: 'worker', tasks: [] }),
            creep('m', 'mason', 'W1N1', { home: 'W1N1' }),
        ])
        expect(names(getLogisticsCreeps({ room: room('W1N1') }))).to.deep.equal(['w', 'u'])
        expect(
            names(getLogisticsCreeps({ room: room('W1N1'), preference: 'worker' as any })),
        ).to.deep.equal(['w'])
    })
})
