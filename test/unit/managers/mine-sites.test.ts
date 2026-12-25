import { expect } from 'chai'
import {
    shouldRunEnsureConstructionSites,
    shouldRunEnsureMineSites,
} from '../../../src/managers/build-manager'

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

describe('looking for something to build in a base', () => {
    const g = global as any
    const originalGame = g.Game
    let sites: { structureType: string }[]
    const room = {
        name: 'W1N2',
        find: (type: number) =>
            type === FIND_MY_SPAWNS ? [{ id: 'spawn', name: 'Spawn1' }] : sites,
    } as unknown as Room

    const looks = (from: number, to: number): number[] => {
        const ticks = []
        for (let time = from; time < to; time++) {
            g.Game = { ...originalGame, time }
            if (shouldRunEnsureConstructionSites(room)) ticks.push(time)
        }
        return ticks
    }

    beforeEach(() => (sites = []))
    afterEach(() => (g.Game = originalGame))

    it('is done every 13 ticks, and right after a site is finished', () => {
        const [last, ...others] = looks(100, 126)
        expect(others).to.deep.equal([last + 13])
        const next = last + 26
        sites = [{ structureType: STRUCTURE_ROAD }]
        expect(looks(next + 1, next + 5)).to.deep.equal([])
        sites = []
        expect(looks(next + 5, next + 13)).to.deep.equal([next + 5])
    })

    it('does not hurry to the next rampart', () => {
        const [last] = looks(100, 113)
        const next = last + 13
        sites = [{ structureType: STRUCTURE_RAMPART }]
        expect(looks(next + 1, next + 5)).to.deep.equal([])
        sites = []
        expect(looks(next + 5, next + 13)).to.deep.equal([])
    })
})
