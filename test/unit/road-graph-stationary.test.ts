import { expect } from 'chai'
import { getRoadGraphObstacleKeys } from '../../src/surveyor'
import { astar, buildRoadGraph } from '../../src/utils/road-graph'

const ROOM = 'W58S33'

describe('road graph around stationary points', () => {
    beforeEach(() => {
        ;(global as any).Game = { time: 1, rooms: {}, cpu: { limit: 100, getUsed: () => 0 } }
        ;(global as any).Memory = {
            rooms: {
                [ROOM]: {
                    constructionFeaturesV3: {
                        version: '1.0.24',
                        type: 'base',
                        features: {},
                        points: {
                            type: 'base',
                            version: '1.2.1',
                            sources: { a: { x: 28, y: 17 }, b: { x: 33, y: 16 } },
                            mineral: { x: 25, y: 11 },
                            controllerLink: { x: 17, y: 32 },
                            storageLink: { x: 33, y: 25 },
                        },
                    },
                },
            },
        }
    })

    it('leaves out the spots where creeps stand for good, but not the storage link', () => {
        const keys = getRoadGraphObstacleKeys(ROOM)
        expect(Array.from(keys).sort()).to.deep.equal(['17,32', '25,11', '28,17', '33,16'])
    })

    it('routes around a harvester on the road', () => {
        // The road north from W58S33's storage: 28,16 - 28,17 - 29,18, with 29,17 next to it
        const features = {
            [STRUCTURE_ROAD]: [
                { x: 28, y: 16 },
                { x: 28, y: 17 },
                { x: 29, y: 17 },
                { x: 29, y: 18 },
            ],
            [STRUCTURE_CONTAINER]: [{ x: 28, y: 17 }],
        } as any
        const graph = buildRoadGraph(features, getRoadGraphObstacleKeys(ROOM))
        expect(graph.nodes['28,17']).to.equal(undefined)
        expect(astar(graph, '29,18', new Set(['28,16']))).to.deep.equal(['29,18', '29,17', '28,16'])
        // The container on the harvester's spot can still be reached from the road next to it
        expect(graph.obstacles['28,17'].roads).to.include('28,16')
    })
})
