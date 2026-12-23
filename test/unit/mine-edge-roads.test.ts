import { expect } from 'chai'
import { restore, stub, SinonStub } from 'sinon'

import * as constructionFeatures from '../../src/construction-features'
import * as loot from '../../src/loot'
import BuildManager from '../../src/managers/build-manager'
import * as roomUtils from '../../src/utils/room'
import * as TimeCache from '../../src/utils/time-cache'

/**
 * A mine's road plan can start on the room's edge, where the game builds nothing. That tile must
 * not keep the rest of the road from being built.
 */
describe('mine roads with an edge tile in the plan', () => {
    let makeSite: SinonStub

    beforeEach(() => {
        TimeCache.clearAll()
        Object.assign(global, {
            Game: { time: 1, rooms: {}, constructionSites: {}, cpu: { getUsed: () => 0 } },
            Memory: { rooms: { W1N1: {} } },
            RoomPosition: class {
                constructor(public x: number, public y: number, public roomName: string) {}
                lookFor() {
                    return []
                }
            },
            USERNAME: 'me',
        })
        stub(constructionFeatures, 'getStationaryPoints').returns({ sources: {} } as any)
        makeSite = stub(roomUtils, 'makeConstructionSite').returns(OK)
    })

    afterEach(() => restore())

    it('places a site on the first road tile the game allows', () => {
        const room = {
            name: 'W1N1',
            memory: {},
            controller: { reservation: { username: 'me' } },
            find: () => [],
            getTerrain: () => ({ get: () => 0 }),
        } as unknown as Room
        const plan = {
            type: 'mine',
            features: {
                road: [
                    { x: 0, y: 15 },
                    { x: 20, y: 20 },
                ],
            },
            points: { sources: {} },
        }
        const manager = new BuildManager(room, plan as any)
        expect(manager.ensureMineConstructionSites()).to.equal(true)
        const pos = makeSite.firstCall.args[0]
        expect([pos.x, pos.y]).to.deep.equal([20, 20])
    })

    describe('in a room someone else left', () => {
        /** What is placed first in a mine without containers, with a site of theirs on (20, 20) */
        const placeNext = () => {
            const site = {
                my: false,
                structureType: STRUCTURE_CONTAINER,
                pos: { x: 20, y: 20, isEqualTo: (x: number, y: number) => x === 20 && y === 20 },
            }
            const room = {
                name: 'W1N1',
                memory: { construction: { paused: false } },
                controller: {},
                find: (type: number) => (type === FIND_CONSTRUCTION_SITES ? [site] : []),
                getTerrain: () => ({ get: () => 0 }),
            } as unknown as Room
            const points = { type: 'mine', sources: { source: { x: 30, y: 30 } } }
            const road = [
                { x: 20, y: 20 },
                { x: 21, y: 20 },
            ]
            const manager = new BuildManager(room, {
                type: 'mine',
                features: { road },
                points,
            } as any)
            ;(constructionFeatures.getStationaryPoints as SinonStub).returns(points)
            manager.ensureMineConstructionSites()
            const [pos, type] = makeSite.firstCall.args
            return `${type} ${pos.x},${pos.y}`
        }

        it('builds the containers of the mine despite their construction sites', () => {
            stub(loot, 'isBeingLooted').returns(false)
            expect(placeNext()).to.equal('container 30,30')
        })

        it('starts with the roads while we loot it, on a tile without a site', () => {
            stub(loot, 'isBeingLooted').returns(true)
            expect(placeNext()).to.equal('road 21,20')
        })
    })
})
