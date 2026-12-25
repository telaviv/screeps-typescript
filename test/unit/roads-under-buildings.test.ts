import { Game } from './mock'
global.Game = Game

import { expect } from 'chai'
import { stub } from 'sinon'

import { ConstructionFeatures } from '../../src/construction-features'
import BuildManager from '../../src/managers/build-manager'
import { MatrixCacheManager } from '../../src/matrix-cache'
import {
    ROAD_CHECK_INTERVAL,
    astar,
    buildRoadGraph,
    checkRoads,
    clearRoadGraph,
    isRoadGraphCurrent,
} from '../../src/utils/road-graph'
import * as TimeCache from '../../src/utils/time-cache'
import { ticksToNextTurn } from '../../src/utils/stagger'

/**
 * The base layout assumes the first spawn gets moved, so it plans a road where that spawn stands.
 * Until the spawn is moved, creeps must not be routed through it.
 */

class FakeCostMatrix {
    private bits = new Uint8Array(2500)

    static deserialize(data: number[]): FakeCostMatrix {
        const matrix = new FakeCostMatrix()
        matrix.bits = Uint8Array.from(data)
        return matrix
    }

    get(x: number, y: number): number {
        return this.bits[x * 50 + y]
    }

    set(x: number, y: number, value: number): void {
        this.bits[x * 50 + y] = value
    }

    clone(): FakeCostMatrix {
        return FakeCostMatrix.deserialize(this.serialize())
    }

    serialize(): number[] {
        return Array.from(this.bits)
    }
}

const ROOM = 'W1N1'
const SPAWN = { x: 11, y: 10 }
const ROADS = [
    { x: 10, y: 10 },
    SPAWN,
    { x: 12, y: 10 },
    { x: 10, y: 11 },
    { x: 11, y: 12 },
    { x: 12, y: 11 },
]
const FEATURES: ConstructionFeatures = { road: ROADS }

type FakeStructure = { structureType: string; pos: { x: number; y: number } }

function makeRoom(structures: FakeStructure[]): Room {
    return {
        name: ROOM,
        memory: {},
        find: (type: number, opts?: { filter?: (s: FakeStructure) => boolean }) => {
            if (type !== FIND_STRUCTURES) return []
            return typeof opts?.filter === 'function' ? structures.filter(opts.filter) : structures
        },
        getTerrain: () => ({ get: () => 0 }),
    } as unknown as Room
}

const road = (pos: { x: number; y: number }): FakeStructure => ({
    structureType: STRUCTURE_ROAD,
    pos,
})
const spawn: FakeStructure = { structureType: STRUCTURE_SPAWN, pos: SPAWN }

describe('roads under buildings', () => {
    let structures: FakeStructure[]

    beforeEach(() => {
        TimeCache.clearAll()
        structures = [...ROADS.map(road), spawn]
        const room = makeRoom(structures)
        Object.assign(global, {
            PathFinder: { CostMatrix: FakeCostMatrix },
            RoomPosition: class {
                constructor(public x: number, public y: number, public roomName: string) {}
                lookFor() {
                    return structures.filter((s) => s.pos.x === this.x && s.pos.y === this.y)
                }
            },
            Memory: { rooms: { [ROOM]: {} } },
        })
        Object.assign(Room, {
            Terrain: class {
                get() {
                    return 0
                }
            },
        })
        Game.rooms = { [ROOM]: room }
        global.Game = Game
        MatrixCacheManager.clearCaches(true)
    })

    describe('cost matrices', () => {
        for (const roadPreferred of [false, true]) {
            it(`blocks the spawn tile for room travel (roadPreferred=${roadPreferred})`, () => {
                const matrix = MatrixCacheManager.getTravelMatrix(ROOM, roadPreferred)
                expect(matrix.get(SPAWN.x, SPAWN.y)).to.equal(255)
                expect(matrix.get(10, 10)).to.equal(1)
            })
        }

        it('blocks the spawn tile for mine travel', () => {
            const matrix = MatrixCacheManager.getMineTravelMatrix(ROOM)
            expect(matrix.get(SPAWN.x, SPAWN.y)).to.equal(255)
            expect(matrix.get(10, 10)).to.equal(1)
        })
    })

    describe('road graph', () => {
        const obstacleKeys = new Set([`${SPAWN.x},${SPAWN.y}`])

        it('routes around the spawn', () => {
            const graph = buildRoadGraph(FEATURES, obstacleKeys)
            expect(graph.nodes).to.not.have.property('11,10')
            expect(astar(graph, '10,10', new Set(['12,10']))).to.deep.equal([
                '10,10',
                '10,11',
                '11,12',
                '12,11',
                '12,10',
            ])
        })

        it('is out of date when a building starts or stops covering a road', () => {
            const before = buildRoadGraph(FEATURES)
            const after = buildRoadGraph(FEATURES, obstacleKeys)
            expect(isRoadGraphCurrent(before, FEATURES, obstacleKeys)).to.equal(false)
            expect(isRoadGraphCurrent(after, FEATURES, obstacleKeys)).to.equal(true)
            expect(isRoadGraphCurrent(after, FEATURES, new Set())).to.equal(false)
        })
    })

    describe('road building', () => {
        const allRoadsBuilt = (built: FakeStructure[]): boolean => {
            structures = built
            const manager = Object.create(BuildManager.prototype, {
                room: { value: makeRoom(built) },
                constructionFeatures: { value: FEATURES },
            }) as BuildManager
            return (manager as any).getNextRoad() === undefined
        }
        const otherRoads = ROADS.filter((p) => p !== SPAWN).map(road)

        it('does not wait for a road under the spawn', () => {
            expect(allRoadsBuilt([...otherRoads, spawn])).to.equal(true)
        })

        it('wants the road once the spawn is gone', () => {
            expect(allRoadsBuilt(otherRoads)).to.equal(false)
        })

        it('adds up the work of the roads that are missing and have no site yet', () => {
            const missing = (built: FakeStructure[], swamp: { x: number; y: number }[] = []) => {
                TimeCache.clearAll()
                structures = built
                const room = makeRoom(built) as any
                const find = room.find
                room.find = (type: number, opts?: any) =>
                    find(
                        type,
                        opts?.filter?.structureType && {
                            filter: (s: FakeStructure) =>
                                s.structureType === opts.filter.structureType,
                        },
                    )
                const terrain = (x: number, y: number) =>
                    swamp.some((p) => p.x === x && p.y === y) ? TERRAIN_MASK_SWAMP : 0
                room.getTerrain = () => ({ get: terrain })
                const manager = Object.create(BuildManager.prototype, {
                    room: { value: room },
                    constructionFeatures: { value: FEATURES },
                }) as BuildManager
                return manager.getMissingRoadWork()
            }
            expect(missing([...otherRoads, spawn])).to.equal(0)
            expect(missing([...otherRoads.slice(2), spawn])).to.equal(600)
            // A road takes five times the work on a swamp
            expect(missing([...otherRoads.slice(2), spawn], [ROADS[0]])).to.equal(1800)
        })

        it('looks at the roads only every few ticks, or when they are planned again', () => {
            const look = stub().returns(true)
            clearRoadGraph()
            // The first look is needed right away, and the next one comes on the room's own tick
            const ticks = ticksToNextTurn(ROOM, ROAD_CHECK_INTERVAL)
            for (let i = 0; i < ticks; i++) {
                expect(checkRoads(ROOM, look)).to.equal(true)
                Game.time++
            }
            expect(look.callCount).to.equal(1)
            for (let i = 0; i < ROAD_CHECK_INTERVAL; i++) {
                expect(checkRoads(ROOM, look)).to.equal(true)
                Game.time++
            }
            expect(look.callCount).to.equal(2)
            look.returns(false)
            expect(checkRoads(ROOM, look)).to.equal(false)
            clearRoadGraph(ROOM)
            look.returns(true)
            expect(checkRoads(ROOM, look)).to.equal(true)
        })
    })
})
