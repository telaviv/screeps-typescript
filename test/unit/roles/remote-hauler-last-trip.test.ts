import { Game } from '../mock'
global.Game = Game as any

import { expect } from 'chai'
import { restore, spy, stub, SinonStub } from 'sinon'

// Loaded first: it declares the RoomMemory.scout type that the modules below rely on
import '../../../src/managers/scout-manager'
import * as constructionFeatures from '../../../src/construction-features'
import { RemoteHaulerCreep } from '../../../src/roles/remote-hauler'
import * as travel from '../../../src/utils/travel'
import * as TimeCache from '../../../src/utils/time-cache'

describe('remote hauler at home before another trip', () => {
    let moveToRoom: SinonStub

    beforeEach(() => {
        TimeCache.clearAll()
        ;(global as any).Memory = { rooms: {} }
        ;(global as any).Game.rooms = {}
        // 75 tiles from the storage to the source: a 160 tick round trip
        stub(constructionFeatures, 'getMinePaths').returns({
            'storage:source-W2N1-src': new Array(75).fill({}),
        } as any)
        stub(constructionFeatures, 'getStationaryPointsMine').returns({ sources: {} } as any)
        moveToRoom = stub(travel, 'moveToRoom')
    })

    afterEach(() => restore())

    const run = (ticksToLive: number) => {
        const spawn = {
            structureType: STRUCTURE_SPAWN,
            spawning: null,
            pos: { getRangeTo: () => 1 },
            recycleCreep: spy(),
        }
        const creep = {
            name: 'hauler',
            ticksToLive,
            spawning: false,
            body: new Array(10).fill({ type: CARRY }),
            pos: { isNearTo: () => true, roomName: 'W1N1' },
            room: { name: 'W1N1', find: () => [spawn] },
            store: { getFreeCapacity: () => 500 },
            memory: {
                role: 'remote-hauler',
                home: 'W1N1',
                remote: 'W2N1',
                tasks: [],
                target: null,
                pickupTracker: { src: false },
            },
        }
        new RemoteHaulerCreep(creep as any).run()
        return spawn
    }

    it('recycles itself when it would die before finishing the trip', () => {
        const spawn = run(102)
        expect(spawn.recycleCreep.callCount).to.equal(1)
        expect(moveToRoom.called).to.equal(false)
    })

    it('goes to the mine when it has the ticks for the whole trip', () => {
        const spawn = run(200)
        expect(spawn.recycleCreep.callCount).to.equal(0)
        expect(moveToRoom.calledOnce).to.equal(true)
    })
})
