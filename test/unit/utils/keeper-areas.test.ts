import { expect } from 'chai'
import { KEEPER_AVOID_RANGE, avoidKeeperAreas } from '../../../src/utils/travel'

describe('avoidKeeperAreas', () => {
    const matrix = () => {
        const costs = new Map<string, number>()
        return {
            set: (x: number, y: number, cost: number) => costs.set(`${x},${y}`, cost),
            get: (x: number, y: number) => costs.get(`${x},${y}`) ?? 0,
        }
    }

    beforeEach(() => {
        ;(global as any).Memory = {
            rooms: {
                W55S36: {
                    scout: {
                        sourcePositions: { a: { x: 10, y: 10 } },
                        mineralPosition: { x: 47, y: 2 },
                    },
                },
            },
        }
    })

    it('blocks the tiles near each source and the mineral', () => {
        const costs = avoidKeeperAreas('W55S36', matrix() as any)
        expect(costs.get(10, 10)).to.equal(255)
        expect(costs.get(10 + KEEPER_AVOID_RANGE, 10 - KEEPER_AVOID_RANGE)).to.equal(255)
        expect(costs.get(10 + KEEPER_AVOID_RANGE + 1, 10)).to.equal(0)
        expect(costs.get(49, 0)).to.equal(255)
        expect(costs.get(41, 2)).to.equal(0)
    })

    it('leaves a room it has no scouting record for open', () => {
        const costs = avoidKeeperAreas('W54S36', matrix() as any)
        expect(costs.get(10, 10)).to.equal(0)
    })
})
