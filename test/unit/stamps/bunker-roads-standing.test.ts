import { expect } from 'chai'

import { calculateBunkerRoads } from '../../../src/stamps/roads'

/** Open plain, with walls on the room's edges */
const terrain = {
    get: (x: number, y: number) => (x <= 0 || y <= 0 || x >= 49 || y >= 49 ? 1 : 0),
}

describe('bunker roads and the tiles creeps stand on', () => {
    const start = { x: 25, y: 25 }
    // A source straight west of the start: the shortest road to it runs along y = 25
    const source = { x: 10, y: 25 }
    const controller = { x: 40, y: 25 }
    const mineral = { x: 25, y: 40 }
    const keys = (roads: { x: number; y: number }[]) => roads.map((p) => `${p.x},${p.y}`)

    const nextToSource = (p: { x: number; y: number }) =>
        Math.abs(p.x - source.x) <= 1 && Math.abs(p.y - source.y) <= 1

    it('goes around a harvest point instead of through it', () => {
        const plain = calculateBunkerRoads(terrain, new Map(), start, [source], controller, mineral)
        // Make the harvest point the tile the road would otherwise end on
        const harvestPoint = plain.find(nextToSource)
        expect(harvestPoint).to.not.equal(undefined)
        const roads = calculateBunkerRoads(
            terrain,
            new Map(),
            start,
            [source],
            controller,
            mineral,
            [harvestPoint!],
        )
        expect(keys(roads)).to.not.include(`${harvestPoint!.x},${harvestPoint!.y}`)
        // Still reaches the source
        expect(roads.some(nextToSource)).to.equal(true)
    })
})
