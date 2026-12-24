import { expect } from 'chai'
import { shouldRunEnsureMineSites } from '../../../src/managers/build-manager'

describe('looking for something to build in a mine', () => {
    const g = global as any
    const originalGame = g.Game
    let sites: unknown[]
    const room = { name: 'W1N1', find: () => sites } as unknown as Room

    /** The ticks out of the given ones on which the mine is looked at */
    const looks = (from: number, to: number): number[] => {
        const ticks = []
        for (let time = from; time < to; time++) {
            g.Game = { ...originalGame, time }
            if (shouldRunEnsureMineSites(room)) ticks.push(time)
        }
        return ticks
    }

    beforeEach(() => (sites = []))
    afterEach(() => (g.Game = originalGame))

    it('is done every 13 ticks', () => {
        const ticks = looks(100, 139)
        expect(ticks).to.have.length(3)
        expect(ticks[1] - ticks[0]).to.equal(13)
    })

    it('is not done while there is a site, and once right after the site is finished', () => {
        const [last] = looks(100, 113)
        sites = [{}]
        expect(looks(last, last + 14)).to.deep.equal([])
        sites = []
        // The usual tick is 12 away: the next site must not wait for it
        expect(looks(last + 14, last + 16)).to.deep.equal([last + 14])
    })
})
