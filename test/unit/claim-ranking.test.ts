import { expect } from 'chai'

import {
    ClaimFigures,
    ClaimPair,
    claimScore,
    compareClaimPairs,
    countMineSources,
    findNewMineral,
} from '../../src/claim'

/** A candidate 4 rooms from the claimer and from our rooms, enemies 6 away, no danger */
const room = (figures: Partial<ClaimFigures>): ClaimFigures => ({
    distance: 4,
    danger: 0,
    ownDistance: 4,
    enemyDistance: 6,
    mineSources: 4,
    newMineral: null,
    ...figures,
})

/** Which of two rooms scores higher, or 'equal' within half a source */
const choose = (a: ClaimFigures, b: ClaimFigures) => {
    const difference = claimScore(a) - claimScore(b)
    if (Math.abs(difference) <= 0.5) return 'equal'
    return difference > 0 ? 'A' : 'B'
}

const pair = (candidate: string, figures: Partial<ClaimFigures>): ClaimPair => {
    const f = room(figures)
    return { candidate, claimer: 'W1N1', ...f, score: claimScore(f) }
}

describe('claim ranking', () => {
    describe('agrees with the quiz answers', () => {
        it('takes a far room with 7 sources over a close one with 3', () => {
            expect(
                choose(room({ mineSources: 3 }), room({ distance: 7, mineSources: 7 })),
            ).to.equal('B')
        })

        it('takes a poor room far from enemies over a rich one 2 from an enemy', () => {
            expect(
                choose(
                    room({ mineSources: 7, enemyDistance: 2 }),
                    room({ mineSources: 3, enemyDistance: 8 }),
                ),
            ).to.equal('B')
        })

        it('takes a packed room with 6 sources over a spread one with 3', () => {
            expect(
                choose(
                    room({ ownDistance: 2, mineSources: 6 }),
                    room({ ownDistance: 4, mineSources: 3 }),
                ),
            ).to.equal('A')
        })

        it('takes an ideal room with 4 danger parts over a safe mediocre one', () => {
            expect(
                choose(
                    room({ danger: 4, mineSources: 6, enemyDistance: 8 }),
                    room({ distance: 7, mineSources: 3, enemyDistance: 4 }),
                ),
            ).to.equal('A')
        })

        it('takes a 9-room trip for double the sources', () => {
            expect(
                choose(room({ mineSources: 3 }), room({ distance: 9, mineSources: 6 })),
            ).to.equal('B')
        })

        it('weighs an enemy at 3 with 8 sources equal to an enemy at 6 with 5', () => {
            expect(
                choose(
                    room({ enemyDistance: 3, mineSources: 8 }),
                    room({ enemyDistance: 6, mineSources: 5 }),
                ),
            ).to.equal('equal')
        })

        it('avoids a room with 6 danger parts even for 8 sources', () => {
            expect(
                choose(
                    room({ danger: 6, mineSources: 8, enemyDistance: 8 }),
                    room({ mineSources: 3, enemyDistance: 8 }),
                ),
            ).to.equal('B')
        })
    })

    it('costs nothing for our rooms or enemies out of reach', () => {
        expect(
            claimScore(room({ ownDistance: null, enemyDistance: null, mineSources: 5 })),
        ).to.equal(5)
    })

    describe('minerals', () => {
        const score = (figures: Partial<ClaimFigures>) => claimScore(room(figures))

        it('adds a source for a mineral we do not have, and two for catalyst', () => {
            expect(score({ newMineral: 'Z' }) - score({})).to.equal(1)
            expect(score({ newMineral: 'X' }) - score({})).to.equal(2)
        })

        it('does not take a room next to an enemy for its mineral', () => {
            expect(
                choose(room({ newMineral: 'X', enemyDistance: 2 }), room({ enemyDistance: 6 })),
            ).to.equal('B')
        })

        it('knows which scouted minerals are new to us', () => {
            const g = global as any
            const saved = g.Memory
            g.Memory = {
                rooms: { W1N1: { scout: { mineralType: 'X' } }, W2N2: { scout: {} } },
            }
            expect(findNewMineral('W1N1', ['H', 'O', undefined])).to.equal('X')
            expect(findNewMineral('W1N1', ['H', 'X'])).to.equal(null)
            // Scouted before the type was saved, and never scouted
            expect(findNewMineral('W2N2', ['H', undefined])).to.equal(null)
            expect(findNewMineral('W3N3', ['H'])).to.equal(null)
            g.Memory = saved
        })
    })

    it('ranks by score, then closeness to the claimer', () => {
        const ranked = [
            pair('low', { mineSources: 2 }),
            pair('far', { mineSources: 5, distance: 5 }),
            pair('near', { mineSources: 5, distance: 3 }),
        ]
            .sort((a, b) => compareClaimPairs(a, b, () => 0))
            .map((p) => p.candidate)
        expect(ranked).to.deep.equal(['near', 'far', 'low'])
    })

    describe('countMineSources', () => {
        const g = global as any
        let saved: unknown[]

        beforeEach(() => {
            saved = [g.Game, g.Memory]
            g.Game = { map: { describeExits: () => ({ 1: 'W2N3', 3: 'W1N2', 5: 'W2N1' }) } }
            g.Memory = {
                rooms: {
                    W2N3: { scout: { sourceCount: 2 } },
                    W1N2: { scout: { sourceCount: 1 } },
                    W2N1: { scout: { sourceCount: 2 } },
                },
            }
        })

        afterEach(() => {
            ;[g.Game, g.Memory] = saved
        })

        it('adds up sources in the exit rooms that can be mined', () => {
            expect(countMineSources('W2N2', (r) => r !== 'W2N1')).to.equal(3)
        })

        it('counts nothing for a room it has no scout record of', () => {
            delete g.Memory.rooms.W1N2
            expect(countMineSources('W2N2', () => true)).to.equal(4)
        })
    })
})
