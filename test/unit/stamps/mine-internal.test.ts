import { assert } from 'chai'
import { calculateMineInternal } from '../../../src/stamps/mine-internal'

const BASE = 'E53S30'
const MINE = 'E53S29'
const ENTRANCE = { x: 20, y: 49, roomName: MINE }

/** A route from base storage: two tiles in the base, then the given tiles in the mine */
function route(...mineTiles: [number, number][]) {
    return [
        { x: 20, y: 2, roomName: BASE },
        { x: 20, y: 1, roomName: BASE },
        ...mineTiles.map(([x, y]) => ({ x, y, roomName: MINE })),
    ]
}

const keys = (positions: { x: number; y: number }[]) => positions.map((p) => `${p.x},${p.y}`)

describe('calculateMineInternal', () => {
    it('puts the roads under the source route, and the container at its end', () => {
        const result = calculateMineInternal(
            MINE,
            ENTRANCE,
            { aaa: route([20, 49], [21, 48], [22, 47], [23, 46]) },
            null,
        )!

        assert.deepEqual(keys(result.features[STRUCTURE_ROAD]!), ['20,49', '21,48', '22,47'])
        assert.deepEqual(keys(result.features[STRUCTURE_CONTAINER]!), ['23,46'])
        assert.deepEqual(result.stationary['aaa' as Id<Source>], { x: 23, y: 46 })
        assert.deepEqual(result.pickup['aaa' as Id<Source>], { x: 22, y: 47 })
    })

    it('runs the controller road to the end of its route, next to the controller', () => {
        const result = calculateMineInternal(
            MINE,
            ENTRANCE,
            { aaa: route([20, 49], [20, 48], [20, 47]) },
            route([20, 49], [19, 48], [18, 47], [17, 46]),
        )!

        assert.includeMembers(keys(result.features[STRUCTURE_ROAD]!), ['19,48', '18,47', '17,46'])
    })

    it('plans each road tile once where routes share it', () => {
        const result = calculateMineInternal(
            MINE,
            ENTRANCE,
            {
                aaa: route([20, 49], [20, 48], [19, 47], [18, 46]),
                zzz: route([20, 49], [20, 48], [21, 47], [22, 46]),
            },
            null,
        )!

        const roads = keys(result.features[STRUCTURE_ROAD]!)
        assert.deepEqual(roads, ['20,49', '20,48', '19,47', '21,47'])
        assert.lengthOf(result.features[STRUCTURE_CONTAINER]!, 2)
    })

    it('never plans a road under a container, where the miner stands', () => {
        const result = calculateMineInternal(
            MINE,
            ENTRANCE,
            { aaa: route([20, 49], [20, 48], [20, 47]) },
            route([20, 49], [20, 48], [20, 47], [20, 46]),
        )!

        assert.notInclude(keys(result.features[STRUCTURE_ROAD]!), '20,47')
    })

    it('never plans a road on an edge other than the entrance', () => {
        const result = calculateMineInternal(
            MINE,
            ENTRANCE,
            { aaa: route([20, 49], [21, 49], [22, 48], [23, 47]) },
            null,
        )!

        assert.deepEqual(keys(result.features[STRUCTURE_ROAD]!), ['20,49', '22,48'])
    })

    it('fails when a source route never reaches the mine', () => {
        // The error is logged, which reads Memory
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        ;(global as any).Memory = {}
        assert.isNull(calculateMineInternal(MINE, ENTRANCE, { aaa: route() }, null))
    })
})
