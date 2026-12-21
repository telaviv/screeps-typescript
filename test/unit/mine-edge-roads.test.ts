import { expect } from 'chai'
import { restore, stub, SinonStub } from 'sinon'

import * as constructionFeatures from '../../src/construction-features'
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
})
