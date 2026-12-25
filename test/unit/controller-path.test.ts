import { clearRoadGraph, getRoadGraph } from '../../src/utils/road-graph'
import { restore, stub } from 'sinon'
import { expect } from 'chai'

import BuildManager from '../../src/managers/build-manager'
import { buildFirstRoadGraphs, updateRoadGraphs } from '../../src/surveyor'

describe('the path of controller haulers', () => {
    const ROOM = 'W1N1'
    const roads = [11, 12, 13].map((x) => ({ x, y: 10 }))
    let allBuilt: boolean

    beforeEach(() => {
        clearRoadGraph()
        allBuilt = true
        const room = { name: ROOM, find: () => [] }
        ;(global as any).Game = {
            time: 1,
            rooms: { [ROOM]: room },
            cpu: { limit: 100, getUsed: () => 0 },
        }
        ;(global as any).Memory = {
            rooms: {
                [ROOM]: {
                    constructionFeaturesV3: {
                        version: '1.0.32',
                        type: 'base',
                        features: {
                            [STRUCTURE_STORAGE]: [{ x: 10, y: 10 }],
                            [STRUCTURE_ROAD]: roads,
                        },
                        links: { controller: { x: 14, y: 10 } },
                    },
                },
            },
        }
        stub(BuildManager, 'allRoadsBuilt').callsFake(() => allBuilt)
    })

    afterEach(() => {
        restore()
        clearRoadGraph()
    })

    const graph = () => getRoadGraph(ROOM)

    it('is stored once all roads are built, also with a road graph from before', () => {
        updateRoadGraphs()
        expect(graph()?.controllerPath).to.deep.equal(roads)
        delete graph()?.controllerPath
        updateRoadGraphs()
        expect(graph()?.controllerPath).to.deep.equal(roads)
    })

    it('is there from the first tick after the code is loaded, and built only once', () => {
        ;(global as any).Game.cpu.bucket = 5000
        buildFirstRoadGraphs()
        expect(graph()?.controllerPath).to.deep.equal(roads)
        clearRoadGraph(ROOM)
        buildFirstRoadGraphs()
        expect(graph()).to.equal(undefined)
    })

    it('waits for the survey after a load with a low bucket', () => {
        ;(global as any).Game.cpu.bucket = 1000
        buildFirstRoadGraphs()
        expect(graph()).to.equal(undefined)
        updateRoadGraphs()
        expect(graph()?.controllerPath).to.deep.equal(roads)
    })

    it('goes away with a missing road', () => {
        updateRoadGraphs()
        allBuilt = false
        updateRoadGraphs()
        expect(graph()).to.equal(undefined)
    })
})
