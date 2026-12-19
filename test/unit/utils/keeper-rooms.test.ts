import { expect } from 'chai'
import { SinonStub, restore, stub } from 'sinon'
import * as cartographer from 'screeps-cartographer'
import {
    MAX_SEARCH_ROOMS,
    NO_PATH_RETRY_TICKS,
    PATH_ALERT_INTERVAL,
    moveToRoom,
} from '../../../src/utils/travel'

type RouteCallback = (fromRoom: string, toRoom: string) => number | undefined

describe('moveToRoom and source keeper rooms', () => {
    let moveTo: SinonStub
    let originalRoomPosition: unknown

    const scout = (roomName: string) =>
        ({
            name: 'scout',
            pos: { x: 25, y: 25, roomName },
            room: { name: roomName },
            memory: {},
            fatigue: 0,
        } as unknown as Creep)

    const routeCallback = (call: number): RouteCallback =>
        (moveTo.getCall(call).args[2] as { routeCallback: RouteCallback }).routeCallback

    beforeEach(() => {
        ;(global as any).Game = {
            time: 1000,
            cpu: { limit: 100, getUsed: () => 0 },
            rooms: { W57S37: { name: 'W57S37', controller: { my: true } } },
            creeps: {},
            map: {
                getRoomStatus: () => ({ status: 'normal' }),
                findRoute: () => ERR_NO_PATH,
            },
            notify: stub(),
        }
        ;(global as any).Memory = { rooms: {}, creeps: {} }
        originalRoomPosition = (global as any).RoomPosition
        ;(global as any).RoomPosition = class {
            constructor(public x: number, public y: number, public roomName: string) {}
        }
        moveTo = stub(cartographer, 'moveTo').returns(OK)
    })

    afterEach(() => {
        restore()
        ;(global as any).RoomPosition = originalRoomPosition
    })

    it('keeps the route out of keeper rooms, including corners next to the start', () => {
        moveToRoom(scout('W56S37'), 'W53S37')
        const callback = routeCallback(0)
        // W55S36 is a source keeper room; cartographer asks about a corner room first
        expect(callback('W55S36', 'W56S37')).to.equal(Infinity)
        expect(callback('W56S37', 'W55S36')).to.equal(Infinity)
        expect(callback('W56S37', 'W55S37')).to.equal(undefined)
        expect(callback('W55S37', 'W54S37')).to.equal(undefined)
    })

    it('goes through keeper rooms when there is no other way', () => {
        moveTo.onFirstCall().returns(ERR_NO_PATH)
        expect(moveToRoom(scout('W56S37'), 'W53S37')).to.equal(OK)
        expect(moveTo.callCount).to.equal(2)
        expect(routeCallback(1)('W55S36', 'W56S37')).to.equal(undefined)
    })

    it('keeps the search to the route and a few rooms around it', () => {
        moveToRoom(scout('W57S37'), 'W53S38')
        expect((moveTo.getCall(0).args[2] as { maxRooms: number }).maxRooms).to.equal(
            MAX_SEARCH_ROOMS,
        )
    })

    it('can still travel to a keeper room', () => {
        moveToRoom(scout('W56S37'), 'W55S36')
        expect(routeCallback(0)('W56S37', 'W55S36')).to.equal(undefined)
    })
    describe('when there is no path', () => {
        it('does not search again until the retry time is up', () => {
            moveTo.returns(ERR_NO_PATH)
            const creep = scout('W56S37')
            expect(moveToRoom(creep, 'W53S37')).to.equal(ERR_NO_PATH)
            const searches = moveTo.callCount
            Game.time += NO_PATH_RETRY_TICKS - 1
            expect(moveToRoom(creep, 'W53S37')).to.equal(ERR_NO_PATH)
            expect(moveTo.callCount).to.equal(searches)
            Game.time += 1
            moveToRoom(creep, 'W53S37')
            expect(moveTo.callCount).to.be.greaterThan(searches)
        })

        it('still searches at once for a different room', () => {
            moveTo.returns(ERR_NO_PATH)
            const creep = scout('W56S37')
            moveToRoom(creep, 'W53S37')
            const searches = moveTo.callCount
            moveTo.returns(OK)
            expect(moveToRoom(creep, 'W54S37')).to.equal(OK)
            expect(moveTo.callCount).to.be.greaterThan(searches)
        })

        it('stays quiet when no room route exists either', () => {
            moveTo.returns(ERR_NO_PATH)
            moveToRoom(scout('W56S37'), 'W53S37')
            expect((Game.notify as SinonStub).called).to.equal(false)
        })

        it('emails once a day when a room route exists but the search failed', () => {
            moveTo.returns(ERR_NO_PATH)
            Game.map.findRoute = (() => [
                { exit: FIND_EXIT_LEFT, room: 'W55S37' },
                { exit: FIND_EXIT_LEFT, room: 'W54S37' },
            ]) as any
            const notify = Game.notify as SinonStub
            const creep = scout('W56S37')
            moveToRoom(creep, 'W53S37')
            expect(notify.callCount).to.equal(1)
            expect(notify.firstCall.args[0]).to.contain('W56S37 > W55S37 > W54S37')
            const firstAlert = Game.time
            Game.time += NO_PATH_RETRY_TICKS
            moveToRoom(creep, 'W53S37')
            expect(notify.callCount).to.equal(1)
            Game.time = firstAlert + PATH_ALERT_INTERVAL
            moveToRoom(creep, 'W53S37')
            expect(notify.callCount).to.equal(2)
        })

        it('forgets the failure once a path is found', () => {
            moveTo.returns(ERR_NO_PATH)
            const creep = scout('W56S37')
            moveToRoom(creep, 'W53S37')
            Game.time += NO_PATH_RETRY_TICKS
            moveTo.returns(OK)
            moveToRoom(creep, 'W53S37')
            expect((creep.memory as CreepMemory)._noPath).to.equal(undefined)
        })
    })
})
