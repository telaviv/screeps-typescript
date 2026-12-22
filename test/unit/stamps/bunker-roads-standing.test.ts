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
        // Ends next to the harvest point instead
        expect(
            roads.some(
                (p) =>
                    Math.max(Math.abs(p.x - harvestPoint!.x), Math.abs(p.y - harvestPoint!.y)) ===
                    1,
            ),
        ).to.equal(true)
    })

    it('reaches a source whose only open tile is its harvest point', () => {
        const harvestPoint = { x: 11, y: 25 }
        // Walls all around the source but on the harvest point
        const enclosed = {
            get: (x: number, y: number) => {
                if (terrain.get(x, y) === 1) return 1
                const nearSource = Math.abs(x - source.x) <= 1 && Math.abs(y - source.y) <= 1
                const isHarvestPoint = x === harvestPoint.x && y === harvestPoint.y
                return nearSource && !isHarvestPoint ? 1 : 0
            },
        }
        const roads = calculateBunkerRoads(
            enclosed,
            new Map(),
            start,
            [source],
            controller,
            mineral,
            [harvestPoint],
        )
        expect(keys(roads)).to.not.include('11,25')
        expect(
            roads.some(
                (p) =>
                    Math.max(Math.abs(p.x - harvestPoint.x), Math.abs(p.y - harvestPoint.y)) === 1,
            ),
        ).to.equal(true)
    })

    describe('to the controller link', () => {
        const link = { x: 40, y: 25 }
        const upgrader = { x: 39, y: 25 }
        const isNear = (a: { x: number; y: number }, b: { x: number; y: number }) =>
            Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) === 1
        const roadsOn = (ground: typeof terrain) =>
            calculateBunkerRoads(
                ground,
                new Map([['link', [link]]]),
                start,
                [source],
                link,
                mineral,
                [upgrader],
            )

        it('ends beside the link, for the hauler that fills the container there', () => {
            const roads = roadsOn(terrain)
            expect(roads.some((p) => isNear(p, link))).to.equal(true)
            expect(keys(roads)).to.not.include('39,25')
            expect(keys(roads)).to.not.include('40,25')
        })

        it('ends beside the upgrader when that has the only tile next to the link', () => {
            const roads = roadsOn({
                get: (x, y) =>
                    isNear({ x, y }, link) && !(x === upgrader.x && y === upgrader.y)
                        ? 1
                        : terrain.get(x, y),
            })
            expect(roads.some((p) => isNear(p, link))).to.equal(false)
            expect(roads.some((p) => isNear(p, upgrader))).to.equal(true)
        })
    })
})
