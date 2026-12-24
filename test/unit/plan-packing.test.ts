import { expect } from 'chai'
import { stub } from 'sinon'

import {
    packFeatures,
    packPaths,
    savePacked,
    savePlansUnpacked,
    unpackFeatures,
    unpackPaths,
    unpackPlans,
} from '../../src/plan-packing'

describe('packing room plans', () => {
    const g = global as any
    const originalMemory = g.Memory
    const step = (roomName: string, x: number, y: number, dx: number, dy: number, direction = 1) =>
        ({ roomName, x, y, dx, dy, direction } as any)

    const features = (): any => ({
        [STRUCTURE_SPAWN]: [{ x: 5, y: 10 }],
        [STRUCTURE_TOWER]: [],
        [STRUCTURE_ROAD]: [
            { x: 0, y: 49 },
            { x: 49, y: 0 },
        ],
    })
    const minePaths = (): any => ({
        'storage:source-W1N1-5bbcab': [
            step('W1N2', 10, 48, -1, 1, 6),
            step('W1N2', 9, 49, 0, 1, 5),
            step('W1N1', 9, 0, 0, 0, 5),
        ],
        'source-W1N1-a:source-W1N1-b': [],
    })
    const plan = (): any => ({
        version: '1.0.32',
        type: 'mine',
        features: features(),
        minePaths: minePaths(),
        movement: null,
    })
    const save = () => JSON.stringify(g.Memory)

    beforeEach(() => (g.Memory = { rooms: { W1N1: {}, W2N2: {} } }))
    afterEach(() => (g.Memory = originalMemory))

    it('gives back the same lists', () => {
        expect(unpackFeatures(packFeatures(features()))).to.deep.equal(features())
        expect(unpackPaths(packPaths(minePaths()))).to.deep.equal(minePaths())
        expect(unpackFeatures(packFeatures({}))).to.deep.equal({})
        expect(unpackPaths(packPaths({}))).to.deep.equal({})
    })

    it('gives back every tile and direction', () => {
        const tiles = Array.from({ length: 50 }, (_, i) => ({ x: i, y: 49 - i }))
        expect(unpackFeatures(packFeatures({ road: tiles }))).to.deep.equal({ road: tiles })
        const steps = [-1, 0, 1].flatMap((dx) =>
            [-1, 0, 1].map((dy, i) => step('E10S20', 25, 25, dx, dy, i + 1)),
        )
        expect(unpackPaths(packPaths({ path: steps }))).to.deep.equal({ path: steps })
    })

    it('refuses a tile outside the room instead of saving something else', () => {
        expect(() => packFeatures({ road: [{ x: 50, y: 0 }] })).to.throw('cannot pack')
        expect(() => packFeatures({ road: [{ x: 1.5, y: 0 }] })).to.throw('cannot pack')
    })

    it('saves plans as text, and keeps the usual lists in Memory', () => {
        g.Memory.rooms.W1N1.constructionFeaturesV3 = savePacked(plan())
        const saved = JSON.parse(save()).rooms.W1N1.constructionFeaturesV3
        expect(saved.features).to.be.a('string')
        expect(saved.minePaths).to.be.a('string')
        expect(saved.type).to.equal('mine')
        expect(g.Memory.rooms.W1N1.constructionFeaturesV3).to.deep.equal(plan())
        expect(Object.keys(g.Memory.rooms.W1N1.constructionFeaturesV3.features)).to.deep.equal(
            Object.keys(features()),
        )
    })

    it('reads plans back when Memory is parsed, whether they were packed or not', () => {
        g.Memory.rooms.W1N1.constructionFeaturesV3 = savePacked(plan())
        g.Memory.rooms.W2N2.constructionFeaturesV3 = plan()
        for (let reload = 0; reload < 3; reload++) {
            g.Memory = JSON.parse(save())
            unpackPlans()
            expect(g.Memory.rooms.W1N1.constructionFeaturesV3).to.deep.equal(plan())
            expect(g.Memory.rooms.W2N2.constructionFeaturesV3).to.deep.equal(plan())
        }
        expect(JSON.parse(save()).rooms.W2N2.constructionFeaturesV3.features).to.be.a('string')
    })

    it('leaves rooms without lists alone, and saves changes to the rest of a plan', () => {
        g.Memory.rooms.W1N1.constructionFeaturesV3 = { version: '1.0.32', type: 'none' }
        g.Memory.rooms.W2N2.constructionFeaturesV3 = savePacked(plan())
        unpackPlans()
        g.Memory.rooms.W2N2.constructionFeaturesV3.movement = { road: { moveTo: [], moveFrom: [] } }
        const { rooms } = JSON.parse(save())
        expect(rooms.W1N1.constructionFeaturesV3).to.deep.equal({ version: '1.0.32', type: 'none' })
        expect(rooms.W2N2.constructionFeaturesV3.movement).to.have.property('road')
    })

    it('can go back to plain lists for older code', () => {
        const log = stub(console, 'log')
        g.Memory.rooms.W1N1.constructionFeaturesV3 = savePacked(plan())
        savePlansUnpacked()
        log.restore()
        expect(JSON.parse(save()).rooms.W1N1.constructionFeaturesV3).to.deep.equal(plan())
    })
})
