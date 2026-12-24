import { expect } from 'chai'

import { Position } from '../../src/types'

import {
    MIN_MINE_SCORE,
    clearMineRoutes,
    estimateMine,
    findMineDistances,
    findMineRoute,
    getMineScore,
    getNetAfterSetup,
    SETUP_TICKS,
} from '../../src/mine-value'

const RCL_4 = 1300
const RCL_5 = 1800
const RCL_7 = 5600

describe('what a mine is worth', () => {
    const score = (distances: number[], capacity: number) =>
        getMineScore(estimateMine(distances, capacity))

    // Net energy per CPU measured in the bases' accounts in December 2026
    for (const [name, distances, capacity, measured] of [
        ['W56S33 W56S32', [38, 52], RCL_5, 6.6],
        ['W57S24 W57S23', [30], RCL_5, 5.7],
        ['W55S23 W56S23', [30], RCL_4, 5.7],
        ['W57S37 W58S37', [68, 68], RCL_7, 5.2],
        ['W53S34 W52S34', [64], RCL_5, 4.1],
        ['W51S42 W51S41', [86], RCL_4, 2.3],
    ] as [string, number[], number, number][]) {
        it(`is close to what ${name} brings`, () => {
            expect(score(distances, capacity)).to.be.closeTo(measured, 0.6)
        })
    }

    it('drops with the distance, and grows with the base', () => {
        expect(score([60], RCL_4)).to.be.above(score([80], RCL_4))
        expect(score([60], RCL_5)).to.be.above(score([60], RCL_4))
        expect(score([84], RCL_4)).to.be.above(MIN_MINE_SCORE - 0.1)
        expect(score([100], RCL_4)).to.be.below(MIN_MINE_SCORE)
        expect(score([100], RCL_7)).to.be.above(MIN_MINE_SCORE)
    })

    it('takes about an eighth of a spawn for a source 70 tiles away', () => {
        expect(estimateMine([70], RCL_5).spawnShare).to.be.closeTo(0.13, 0.02)
    })

    describe('findMineRoute()', () => {
        /* eslint-disable @typescript-eslint/no-explicit-any */
        const g = global as any
        let searches: any[]
        let incomplete: boolean
        let route: Position[] | undefined

        beforeEach(() => {
            clearMineRoutes()
            searches = []
            incomplete = false
            route = undefined
            g.Game = {
                map: { getRoomTerrain: () => ({ get: (x: number) => (x === 30 ? 2 : 0) }) },
            }
            g.RoomPosition = class {
                constructor(public x: number, public y: number, public roomName: string) {}
            }
            g.PathFinder = {
                CostMatrix: class {
                    tiles = new Map<string, number>()
                    set(x: number, y: number, cost: number) {
                        this.tiles.set(`${x},${y}`, cost)
                    }
                },
                search: (from: any, goal: any, { roomCallback }: any) => {
                    searches.push({ from, goal, roomCallback })
                    const path = Array.from({ length: 20 }, (_, i) => ({
                        x: from.x + (i < 10 ? 1 : 2),
                        y: 5 + i,
                        roomName: from.roomName,
                    }))
                    return { path: route ?? path, incomplete }
                },
            }
            const step = (roomName: string, x: number) => ({ roomName, x, y: 10 })
            g.Memory = {
                rooms: {
                    W1N1: {
                        constructionFeaturesV3: {
                            version: '99.0.0',
                            type: 'base',
                            points: { type: 'base', storageLink: { x: 25, y: 25 } },
                        },
                    },
                    W2N1: {
                        scout: { sourcePositions: { a: { x: 40, y: 10 } } },
                        constructionFeaturesV3: {
                            version: '99.0.0',
                            type: 'mine',
                            points: { type: 'mine', sources: { a: { x: 41, y: 10 } } },
                            minePaths: {
                                'storage:source-W2N1-a': [
                                    step('W1N1', 1),
                                    step('W1N1', 0),
                                    step('W2N1', 49),
                                    step('W2N1', 48),
                                ],
                            },
                        },
                    },
                    W3N1: {
                        scout: { sourcePositions: { b: { x: 5, y: 5 }, c: { x: 9, y: 9 } } },
                    },
                },
            }
        })

        it('counts from the storage for a mine next door', () => {
            expect(findMineRoute('W1N1', 'W2N1')?.distances).to.deep.equal([20])
            expect(searches[0].from).to.include({ x: 25, y: 25, roomName: 'W1N1' })
        })

        it('counts on from where the road enters the mine in between', () => {
            expect(findMineRoute('W1N1', 'W3N1', 'W2N1')?.distances).to.deep.equal([23, 23])
            const [{ from, roomCallback }] = searches
            expect(from).to.include({ x: 49, y: 10, roomName: 'W2N1' })
            // It goes around the harvester there, and through no other room
            expect(roomCallback('W2N1').tiles.get('41,10')).to.equal(255)
            expect(roomCallback('W1N1')).to.equal(false)
        })

        it('needs no plan of the rooms in between for a base that is not ours yet', () => {
            delete g.Memory.rooms.W2N1.constructionFeaturesV3
            expect(findMineDistances('W1N1', 'W3N1', ['W2N1'])).to.deep.equal([20, 20])
            const [{ from, roomCallback }] = searches
            expect(from).to.include({ x: 25, y: 25, roomName: 'W1N1' })
            expect(roomCallback('W2N1')).to.not.equal(false)
            expect(roomCallback('W2N2')).to.equal(false)
        })

        it('remembers those distances, also where there is no way', () => {
            incomplete = true
            expect(findMineDistances('W1N1', 'W3N1', ['W2N1'])).to.equal(null)
            searches = []
            expect(findMineDistances('W1N1', 'W3N1', ['W2N1'])).to.equal(null)
            expect(searches).to.deep.equal([])
        })

        it('finds a road only once, and nothing without a way', () => {
            incomplete = true
            expect(findMineRoute('W1N1', 'W3N1', 'W2N1')).to.equal(null)
            incomplete = false
            findMineRoute('W1N1', 'W3N1', 'W2N1')
            searches = []
            expect(findMineRoute('W1N1', 'W3N1', 'W2N1')?.distances).to.deep.equal([23, 23])
            expect(searches).to.deep.equal([])
        })

        it('counts what is to be built: containers, and roads that are not there yet', () => {
            const at = (x: number) => ({ x, y: 10, roomName: 'W1N1' })
            // A road that is planned already, a plain, a swamp, an exit, and the harvester's tile
            route = [at(20), at(21), at(30), at(49), at(22)]
            const { constructionFeaturesV3 } = g.Memory.rooms.W1N1
            constructionFeaturesV3.features = { [STRUCTURE_ROAD]: [{ x: 20, y: 10 }] }
            const setupCost = findMineRoute('W1N1', 'W2N1')?.setupCost
            expect(setupCost).to.equal(5000 + 300 + 5 * 300)
            // Planned roads cost the least to walk on
            expect(searches[0].roomCallback('W1N1').tiles.get('20,10')).to.equal(1)
        })

        it('takes that off what the mine brings, spread over a day', () => {
            const estimate = estimateMine([60], RCL_5)
            const paid = getMineScore(estimate)
            expect(getNetAfterSetup(estimate, SETUP_TICKS)).to.be.closeTo(estimate.net - 1, 0.001)
            expect(getMineScore(estimate, SETUP_TICKS)).to.be.below(paid)
        })

        it('has nothing to go by before the mine in between is planned', () => {
            delete g.Memory.rooms.W2N1.constructionFeaturesV3
            expect(findMineRoute('W1N1', 'W3N1', 'W2N1')).to.equal(null)
        })
    })
})
