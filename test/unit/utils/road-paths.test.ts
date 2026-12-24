import { expect } from 'chai'

import { ROAD_PATH_TTL, astar, buildRoadGraph, findRoadPathTo } from '../../../src/utils/road-graph'
import { RoadGraph } from '../../../src/types'

describe('findRoadPathTo', () => {
    const g = global as any
    const originalGame = g.Game
    /** Two ways from the spawn's end to the storage's end, the lower one longer */
    const plan: any = {
        [STRUCTURE_ROAD]: [
            [1, 5],
            [2, 5],
            [3, 5],
            [4, 5],
            [1, 6],
            [2, 7],
            [3, 7],
            [4, 6],
        ].map(([x, y]) => ({ x, y })),
        [STRUCTURE_STORAGE]: [{ x: 5, y: 4 }],
        [STRUCTURE_SPAWN]: [{ x: 0, y: 4 }],
    }
    let graph: RoadGraph

    beforeEach(() => {
        g.Game = { ...originalGame, time: 5000 }
        graph = buildRoadGraph(plan)
    })
    afterEach(() => (g.Game = originalGame))

    it('gives the same path length as a new search, from every road to every building', () => {
        for (const target of Object.keys(graph.obstacles)) {
            for (const start of Object.keys(graph.nodes)) {
                const searched = astar(graph, start, new Set(graph.obstacles[target].roads))
                const found = findRoadPathTo(graph, start, target)
                expect(found).to.have.length(searched!.length)
                expect(found![0]).to.equal(start)
                expect(graph.obstacles[target].roads).to.include(found![found!.length - 1])
            }
        }
    })

    it('searches once for a whole walk', () => {
        const path = findRoadPathTo(graph, '1,5', '5,4')!
        expect(path).to.deep.equal(['1,5', '2,5', '3,5', '4,5'])
        // With its neighbors gone a new search would find nothing
        Object.values(graph.nodes).forEach((node) => (node.neighbors = []))
        expect(findRoadPathTo(graph, '3,5', '5,4')).to.deep.equal(['3,5', '4,5'])
        expect(findRoadPathTo(graph, '4,5', '5,4')).to.deep.equal(['4,5'])
    })

    it('searches again after a while, and on a new graph', () => {
        findRoadPathTo(graph, '1,5', '5,4')
        const changed = buildRoadGraph({
            ...plan,
            [STRUCTURE_ROAD]: plan[STRUCTURE_ROAD].filter(({ x, y }: any) => x !== 2 || y !== 5),
        })
        expect(findRoadPathTo(changed, '1,5', '5,4')).to.include('2,7')

        Object.values(graph.nodes).forEach((node) => (node.neighbors = []))
        g.Game.time += ROAD_PATH_TTL - 1
        expect(findRoadPathTo(graph, '1,5', '5,4')).to.have.length(4)
        g.Game.time += 1
        expect(findRoadPathTo(graph, '1,5', '5,4')).to.equal(null)
    })

    it('is not changed by what a caller does with a path', () => {
        findRoadPathTo(graph, '1,5', '5,4')!.shift()
        findRoadPathTo(graph, '1,5', '5,4')!.shift()
        expect(findRoadPathTo(graph, '1,5', '5,4')).to.have.length(4)
    })
})
