import { expect } from 'chai'
import { restore, stub } from 'sinon'

import * as roomUtils from '../../../src/utils/room'
import BuildManager from '../../../src/managers/build-manager'
import { clearAll } from '../../../src/utils/time-cache'

/* eslint-disable @typescript-eslint/no-explicit-any */

const PLANNED = [
    { x: 34, y: 17 },
    { x: 36, y: 17 },
    { x: 35, y: 16 },
]

class TestRoomPosition {
    constructor(public x: number, public y: number, public roomName: string) {}
}

describe('build order of a grown base', () => {
    let savedRoomPosition: unknown
    let spawnSite: any
    let otherSite: any

    /** Runs the build order of a base missing everything named, and returns what it places */
    const place = (level: number, spawns: number, missing: string[], towers = 2): string => {
        const built = PLANNED.slice(0, spawns).map((pos) => ({
            structureType: STRUCTURE_SPAWN,
            pos,
        }))
        const room = {
            name: 'W1N1',
            memory: {},
            controller: { level, my: true },
            find: (_type: number, opts: any) =>
                opts?.filter?.structureType === STRUCTURE_TOWER ? Array(towers).fill({}) : built,
            lookForAt: () => [],
        }
        ;(global as any).Game = { time: 1, rooms: { W1N1: room }, cpu: { getUsed: () => 0 } }
        const features = { type: 'base', features: { spawn: PLANNED } }
        const manager = new BuildManager(room as any, features as any) as any
        manager.hasNonWallSite = () => false
        manager.isBuildable = () => true
        for (const check of [
            'SourceContainer',
            'VirtualStorageContainer',
            'ImportantExtension',
            'Tower',
            'Storage',
            'SwampRoad',
            'Links',
            'Road',
            'Terminal',
            'Extension',
            'ControllerContainer',
            'Lab',
            'Extractor',
            'MineralContainer',
            'Factory',
        ]) {
            manager[`canBuild${check}`] = () => missing.includes(check)
        }
        manager.removeLinkAheadOfTurn = () => false
        manager.buildNextStructure = otherSite
        manager.ensureNonWallSite()
        if (spawnSite.called) {
            const pos = spawnSite.firstCall.args[0]
            return `spawn ${pos.x},${pos.y}`
        }
        return otherSite.called ? otherSite.firstCall.args[0] : 'nothing'
    }

    beforeEach(() => {
        savedRoomPosition = (global as any).RoomPosition
        ;(global as any).RoomPosition = TestRoomPosition
        spawnSite = stub(roomUtils, 'makeSpawnConstructionSite').returns(OK)
        otherSite = stub().returns(true)
    })

    afterEach(() => {
        restore()
        ;(global as any).RoomPosition = savedRoomPosition
    })

    it('places the 2nd at level 7, before extensions and labs, on the 2nd planned spot', () => {
        expect(place(7, 1, ['Extension', 'Lab', 'Factory', 'Road'])).to.equal('spawn 36,17')
    })

    it('places the 3rd at level 8, on the last planned spot', () => {
        expect(place(8, 2, ['Extension'])).to.equal('spawn 35,16')
    })

    it('places the first tower before everything but the first extensions', () => {
        expect(place(7, 1, ['Tower', 'Links', 'Extension'], 0)).to.equal(STRUCTURE_TOWER)
    })

    it('places the spawn, then links, then more towers, then extensions', () => {
        const missing = ['Tower', 'Links', 'Extension']
        expect(place(7, 1, missing)).to.equal('spawn 36,17')
        spawnSite.resetHistory()
        expect(place(7, 2, missing)).to.equal(STRUCTURE_LINK)
        otherSite.resetHistory()
        expect(place(7, 2, ['Tower', 'Extension'])).to.equal(STRUCTURE_TOWER)
        otherSite.resetHistory()
        expect(place(7, 2, ['Extension'])).to.equal(STRUCTURE_EXTENSION)
    })

    it('places none the level does not allow', () => {
        expect(place(6, 1, ['Extension'])).to.equal(STRUCTURE_EXTENSION)
        otherSite.resetHistory()
        expect(place(7, 2, ['Extension'])).to.equal(STRUCTURE_EXTENSION)
    })

    it('builds the roads on swamp first, wherever they are in the plan', () => {
        const roadSite = stub(roomUtils, 'makeConstructionSite').returns(OK)
        const isSwamp = (x: number) => x === 12 || x === 14
        const built = new Set<number>()
        class RoadPosition extends TestRoomPosition {
            lookFor() {
                return built.has(this.x) ? [{ structureType: STRUCTURE_ROAD }] : []
            }
        }
        ;(global as any).RoomPosition = RoadPosition
        const room = {
            name: 'W1N1',
            memory: {},
            controller: { level: 2, my: true },
            find: () =>
                [...built].map((x) => ({ structureType: STRUCTURE_ROAD, pos: { x, y: 10 } })),
            getTerrain: () => ({ get: (x: number) => (isSwamp(x) ? TERRAIN_MASK_SWAMP : 0) }),
        }
        ;(global as any).Game = { time: 1, rooms: { W1N1: room }, cpu: { getUsed: () => 0 } }
        const road = [11, 12, 13, 14].map((x) => ({ x, y: 10 }))
        const features = { type: 'base', features: { road } }

        for (let i = 0; i < road.length; i++) {
            clearAll()
            const manager = new BuildManager(room as any, features as any) as any
            for (const name of [
                ...Object.getOwnPropertyNames(BuildManager.prototype),
                ...Object.keys(manager),
            ]) {
                if (name.startsWith('canBuild') && !name.endsWith('Road')) {
                    manager[name] = () => false
                }
            }
            manager.hasNonWallSite = () => false
            manager.removeLinkAheadOfTurn = () => false
            manager.isBuildable = () => true
            manager.isUnderBuilding = () => false
            stub(manager, 'constructionFeatures').value({ road })
            manager.ensureNonWallSite()
            built.add(roadSite.lastCall.args[0].x)
        }
        expect([...built]).to.deep.equal([12, 14, 11, 13])
    })

    for (const [labs, expected] of [
        [5, true],
        [6, false],
    ] as const) {
        it(`${expected ? 'adds a lab to' : 'stops at'} ${labs} labs at level 7`, () => {
            const room = {
                name: 'W1N1',
                memory: {},
                controller: { level: 7 },
                find: () => Array(labs).fill({}),
            }
            const manager = new BuildManager(room as any, { type: 'base' } as any) as any
            expect(manager.canBuildLab()).to.equal(expected)
        })
    }

    it('adds one factory, from level 7 on', () => {
        const canBuild = (level: number, factories: any[]): boolean => {
            const room = {
                name: 'W1N1',
                memory: {},
                controller: { level },
                find: () => factories,
            }
            clearAll()
            const manager = new BuildManager(room as any, { type: 'base' } as any) as any
            return manager.canBuildFactory()
        }
        expect(canBuild(6, [])).to.equal(false)
        expect(canBuild(7, [])).to.equal(true)
        expect(canBuild(7, [{}])).to.equal(false)
    })
})
