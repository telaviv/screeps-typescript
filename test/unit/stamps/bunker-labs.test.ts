import { expect } from 'chai'

import bunkerStamp from '../../../src/stamps/bunker'

interface Tile {
    x: number
    y: number
}

describe('labs of the bunker', () => {
    const { lab, road } = bunkerStamp.buildings as Record<string, Tile[]>
    const range = (a: Tile, b: Tile) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y))

    // What levels 6 and 7 allow
    for (const count of [3, 6]) {
        it(`has the first ${count} around one road tile, all in range of each other`, () => {
            const labs = lab.slice(0, count)
            const hubs = road.filter((tile) => labs.every((pos) => range(tile, pos) === 1))
            expect(hubs).to.deep.include({ x: 20, y: 20 })
            expect(labs.every((a) => labs.every((b) => range(a, b) <= 2))).to.equal(true)
        })
    }

    it('has ten different ones', () => {
        expect(new Set(lab.map(({ x, y }) => `${x},${y}`)).size).to.equal(10)
    })
})
