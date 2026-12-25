import { expect } from 'chai'
import { isTurn, ticksToNextTurn } from '../../../src/utils/stagger'

describe('stagger', () => {
    const g = global as any
    const originalGame = g.Game

    afterEach(() => {
        g.Game = originalGame
    })

    const at = <T>(time: number, look: () => T): T => {
        g.Game = { time }
        return look()
    }

    it('gives a room one tick in every interval', () => {
        const turns: number[] = []
        for (let time = 76000000; time < 76000100; time++) {
            if (at(time, () => isTurn('W57S41', 25))) turns.push(time)
        }
        expect(turns.length).to.equal(4)
        expect(turns.map((time) => time - turns[0])).to.deep.equal([0, 25, 50, 75])
    })

    it('counts the ticks to the next turn, never 0', () => {
        for (let time = 76000000; time < 76000030; time++) {
            const ticks = at(time, () => ticksToNextTurn('W57S41', 25))
            expect(ticks).to.be.within(1, 25)
            expect(at(time + ticks, () => isTurn('W57S41', 25))).to.equal(true)
        }
    })

    it('spreads rooms next to each other over the ticks', () => {
        const rooms: string[] = []
        for (let x = 50; x < 60; x++) {
            for (let y = 35; y < 45; y++) rooms.push(`W${x}S${y}`)
        }
        for (const interval of [5, 11, 13, 25]) {
            const counts = Array.from({ length: interval }, (_, time) =>
                at(time, () => rooms.filter((room) => isTurn(room, interval)).length),
            )
            // 100 rooms at once without it
            expect(Math.max(...counts), `every ${interval}`).to.be.most((100 / interval) * 2.5)
            expect(counts.filter((count) => count === 0).length).to.be.most(interval / 5)
        }
    })
})
