import { expect } from 'chai'
import { KEEPER_AVOID_RANGE, avoidKeeperAreas } from '../../../src/utils/travel'
import {
    calculateKeeperCutSides,
    crossesCutKeeperSide,
    getKeeperCutSides,
} from '../../../src/utils/keeper-areas'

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

describe('keeper cut sides', () => {
    // W56S25 is a source keeper room. Its left edge is wall except tiles 8 to 16, next to a source
    const ROOM = 'W56S25'
    let walls: (x: number, y: number) => boolean

    beforeEach(() => {
        walls = (x, y) => x === 0 && (y < 8 || y > 16)
        ;(global as any).Game = {
            map: {
                getRoomTerrain: () => ({
                    get: (x: number, y: number) => (walls(x, y) ? TERRAIN_MASK_WALL : 0),
                }),
            },
        }
        ;(global as any).Memory = {
            rooms: {
                [ROOM]: {
                    scout: {
                        sourcePositions: { a: { x: 4, y: 12 }, b: { x: 35, y: 10 } },
                        mineralPosition: { x: 32, y: 43 },
                    },
                },
            },
        }
    })

    it('finds a side whose exit tiles are all near a keeper', () => {
        expect(calculateKeeperCutSides(ROOM)).to.deep.equal([String(FIND_EXIT_LEFT)])
    })

    it('finds no cut side when a way to the side keeps away from the keepers', () => {
        // Tile 17 opens the left edge past the source's reach
        walls = (x, y) => x === 0 && (y < 8 || y > 17)
        expect(calculateKeeperCutSides(ROOM)).to.deep.equal([])
    })

    it('finds a side cut off from the rest of the room', () => {
        // A wall from top to bottom at x 6, open only next to the source, cuts the left part off.
        // Its top and bottom edges are walls, so it reaches no other side
        walls = (x, y) => (x === 6 && (y < 8 || y > 16)) || (x < 6 && (y === 0 || y === 49))
        expect(calculateKeeperCutSides(ROOM)).to.deep.equal([String(FIND_EXIT_LEFT)])
    })

    it('leaves out a side with no exit tiles', () => {
        walls = (x, y) => x === 0 || y === 0
        expect(calculateKeeperCutSides(ROOM)).to.deep.equal([])
    })

    it('keeps the result with the scout data, and only for keeper rooms', () => {
        expect(getKeeperCutSides(ROOM)).to.deep.equal([String(FIND_EXIT_LEFT)])
        expect((Memory.rooms[ROOM].scout as any).keeperCutSides).to.deep.equal([
            String(FIND_EXIT_LEFT),
        ])
        walls = () => false
        expect(getKeeperCutSides(ROOM)).to.deep.equal([String(FIND_EXIT_LEFT)])
        ;(Memory.rooms as any).W57S25 = Memory.rooms[ROOM]
        expect(getKeeperCutSides('W57S25')).to.deep.equal([])
    })

    it('stops a crossing through the cut side in either direction, and no other', () => {
        // W57S25 lies to the left of W56S25
        expect(crossesCutKeeperSide(ROOM, 'W57S25')).to.equal(true)
        expect(crossesCutKeeperSide('W57S25', ROOM)).to.equal(true)
        expect(crossesCutKeeperSide(ROOM, 'W56S24')).to.equal(false)
        expect(crossesCutKeeperSide('W56S26', ROOM)).to.equal(false)
        expect(crossesCutKeeperSide('W55S25', ROOM)).to.equal(false)
    })
})
