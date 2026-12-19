import { expect } from 'chai'
import { MAX_DISMANTLE_WALL_HITS, findBigWalls, getBigWallKeys } from '../../../src/utils/big-walls'

describe('big walls', () => {
    it('records walls with more than MAX_DISMANTLE_WALL_HITS, and reads them back', () => {
        const structure = (structureType: string, x: number, y: number, hits: number) => ({
            structureType,
            hits,
            pos: { x, y },
        })
        const room = {
            find: () => [
                structure(STRUCTURE_WALL, 3, 7, MAX_DISMANTLE_WALL_HITS + 1),
                structure(STRUCTURE_WALL, 4, 7, MAX_DISMANTLE_WALL_HITS),
                structure(STRUCTURE_ROAD, 5, 7, 5000),
            ],
        } as unknown as Room
        const walls = findBigWalls(room)
        expect(walls).to.deep.equal([7 * 50 + 3])
        ;(global as any).Memory = { rooms: { W1N1: { scout: { bigWalls: walls } } } }
        expect([...getBigWallKeys('W1N1')]).to.deep.equal(['3,7'])
    })
})
