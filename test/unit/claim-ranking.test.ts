import { expect } from 'chai'

import { ClaimPair, claimPenalty, compareClaimPairs } from '../../src/claim'

const pair = (candidate: string, figures: Partial<ClaimPair>): ClaimPair => ({
    candidate,
    claimer: 'W1N1',
    distance: 4,
    danger: 0,
    ownDistance: 4,
    enemyDistance: 6,
    penalty: 0,
    ...figures,
})

const rank = (pairs: ClaimPair[]) =>
    pairs.sort((a, b) => compareClaimPairs(a, b, () => 0)).map((p) => p.candidate)

describe('claim ranking', () => {
    it('costs nothing inside 3 to 5 rooms', () => {
        expect(claimPenalty(3, 3)).to.equal(0)
        expect(claimPenalty(4, 5)).to.equal(0)
    })

    it('costs one per room too close to our rooms or too far from the claimer', () => {
        expect(claimPenalty(1, 2)).to.equal(2)
        expect(claimPenalty(3, 7)).to.equal(2)
        expect(claimPenalty(2, 6)).to.equal(2)
    })

    it('does not count our rooms when none is in reach', () => {
        expect(claimPenalty(null, 5)).to.equal(0)
    })

    it('still ranks rooms when none is in the window', () => {
        expect(
            rank([pair('near', { penalty: 2 }), pair('close-miss', { penalty: 1 })]),
        ).to.deep.equal(['close-miss', 'near'])
    })

    it('puts danger before penalty', () => {
        expect(
            rank([pair('dangerous', { danger: 3 }), pair('penalized', { penalty: 4 })]),
        ).to.deep.equal(['penalized', 'dangerous'])
    })

    it('prefers rooms farther from enemies, with none in reach farthest of all', () => {
        expect(
            rank([
                pair('two', { enemyDistance: 2 }),
                pair('none', { enemyDistance: null }),
                pair('five', { enemyDistance: 5 }),
            ]),
        ).to.deep.equal(['none', 'five', 'two'])
    })

    it('breaks ties by closeness to the claimer', () => {
        expect(rank([pair('far', { distance: 5 }), pair('near', { distance: 3 })])).to.deep.equal([
            'near',
            'far',
        ])
    })
})
