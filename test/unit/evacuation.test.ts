import { expect } from 'chai'
import { restore, SinonStub, stub } from 'sinon'

import * as parking from '../../src/utils/parking'
import * as roomUtils from '../../src/utils/room'
import * as TimeCache from '../../src/utils/time-cache'
import * as travel from '../../src/utils/travel'
import { MatrixCacheManager } from '../../src/matrix-cache'
import { evacuate } from '../../src/evacuation'

/* eslint-disable @typescript-eslint/no-explicit-any */

describe('evacuate()', () => {
    let hostiles: any[]
    let mine: any
    let base: any
    let park: SinonStub
    let moveInside: SinonStub

    const hostile = (part: BodyPartConstant) => ({
        owner: { username: 'Invader' },
        pos: { x: 25, y: 25 },
        getActiveBodyparts: (type: BodyPartConstant) => (type === part ? 1 : 0),
    })

    const makeCreep = (room: any, memory: any, energy = 0, x = 20) => ({
        spawning: false,
        memory: { home: 'W1N1', ...memory },
        room,
        pos: { x, y: 20, getDirectionTo: () => LEFT },
        store: { getUsedCapacity: () => energy },
        move: stub(),
    })

    const run = (creep: any): boolean => evacuate(creep as Creep)

    const setTime = (time: number, canSeeMine = true) => {
        ;(global as any).Game = {
            time,
            cpu: { getUsed: () => 0 },
            rooms: canSeeMine ? { W1N1: base, W2N1: mine } : { W1N1: base },
        }
        TimeCache.clearAll()
    }

    beforeEach(() => {
        hostiles = [hostile(ATTACK)]
        mine = {
            name: 'W2N1',
            find: (type: number) => (type === FIND_HOSTILE_CREEPS ? hostiles : [{ x: 0, y: 20 }]),
            findExitTo: () => FIND_EXIT_LEFT,
        }
        base = {
            name: 'W1N1',
            memory: { mines: [{ name: 'W2N1' }] },
            controller: { pos: { x: 10, y: 10 } },
        }
        stub(roomUtils, 'findMyRooms').returns([base])
        const matrix = { clone: () => matrix, get: () => 1, set: stub() } as any
        stub(MatrixCacheManager, 'getTravelMatrix').returns(matrix)
        ;(global as any).PathFinder = { search: () => ({ path: [{ x: 19, y: 20 }] }) }
        park = stub(parking, 'parkOffRoad')
        moveInside = stub(travel, 'moveWithinRoom')
        setTime(1000)
    })

    afterEach(() => {
        // Forgets the danger, which is kept from tick to tick
        hostiles = []
        setTime(5000)
        run(makeCreep(mine, { role: 'harvester', pos: { roomName: 'W2N1' } }))
        restore()
    })

    it('takes creeps out of a mine with hostiles that can hurt them', () => {
        const harvester = makeCreep(mine, { role: 'harvester', pos: { roomName: 'W2N1' } })
        expect(run(harvester)).to.equal(true)
        expect(harvester.move.calledOnceWith(LEFT)).to.equal(true)
        // A mine's builder has the mine itself as its home
        expect(run(makeCreep(mine, { role: 'logistics', home: 'W2N1' }))).to.equal(true)
    })

    it('leaves alone those who fight, and mines with harmless hostiles', () => {
        expect(run(makeCreep(mine, { role: 'attack', roomName: 'W2N1' }))).to.equal(false)
        hostiles = [hostile(HEAL)]
        TimeCache.clearAll()
        expect(run(makeCreep(mine, { role: 'claimer', roomName: 'W2N1' }))).to.equal(false)
    })

    it('leaves alone creeps that work in the base', () => {
        expect(run(makeCreep(base, { role: 'energy-hauler' }))).to.equal(false)
    })

    it('keeps creeps at the base until the mine is safe, away from its exits', () => {
        const memory = { role: 'claimer', roomName: 'W2N1' }
        expect(run(makeCreep(base, memory))).to.equal(true)
        expect(park.calledOnce).to.equal(true)
        expect(run(makeCreep(base, memory, 0, 48))).to.equal(true)
        expect(moveInside.calledOnce).to.equal(true)

        hostiles = []
        setTime(1001)
        expect(run(makeCreep(base, memory))).to.equal(false)
    })

    it('sends creeps to look again after a while without sight of the mine', () => {
        const claimer = makeCreep(base, { role: 'claimer', roomName: 'W2N1' })
        run(claimer)
        setTime(1100, false)
        expect(run(claimer)).to.equal(true)
        setTime(1101, false)
        expect(run(claimer)).to.equal(false)
    })

    it('lets a remote hauler deliver what it carries first', () => {
        const memory = { role: 'remote-hauler', remote: 'W2N1' }
        const hauler = makeCreep(base, memory, 50)
        expect(run(hauler)).to.equal(false)
        expect((hauler.memory as any).isLoaded).to.equal(true)
        expect(run(makeCreep(base, memory))).to.equal(true)
    })

    it('keeps looters out of a room we loot, but lets them deliver', () => {
        base.memory = { loot: { target: 'W2N1' } }
        const memory = { role: 'looter', lootRoom: 'W2N1' }
        expect(run(makeCreep(mine, memory, 50))).to.equal(true)
        expect(run(makeCreep(base, memory))).to.equal(true)
        expect(run(makeCreep(base, memory, 50))).to.equal(false)
        hostiles = []
        setTime(1001)
        expect(run(makeCreep(mine, memory))).to.equal(false)
    })

    describe('from a mine two rooms away', () => {
        let far: any
        let farHostiles: any[]
        const memory = { role: 'remote-hauler', remote: 'W3N1' }

        beforeEach(() => {
            farHostiles = []
            far = {
                name: 'W3N1',
                find: (type: number) => (type === FIND_HOSTILE_CREEPS ? farHostiles : [{}]),
                findExitTo: stub().returns(FIND_EXIT_RIGHT),
            }
            mine.findExitTo = stub().returns(FIND_EXIT_RIGHT)
            base.memory = { mines: [{ name: 'W2N1' }, { name: 'W3N1', via: 'W2N1' }] }
            ;(global as any).Game.rooms.W3N1 = far
            TimeCache.clearAll()
        })

        it('has creeps leave a room at a time, and wait before the hostiles', () => {
            hostiles = []
            farHostiles = [hostile(ATTACK)]
            expect(run(makeCreep(far, memory))).to.equal(true)
            expect(far.findExitTo.calledOnceWith('W2N1')).to.equal(true)
            expect(run(makeCreep(mine, memory))).to.equal(true)
            expect(park.calledOnce).to.equal(true)
            expect(run(makeCreep(base, memory))).to.equal(true)
            // The mine in between goes on as usual
            expect(run(makeCreep(mine, { role: 'remote-hauler', remote: 'W2N1' }))).to.equal(false)
        })

        it('keeps creeps out of the mine in between while that is dangerous', () => {
            expect(run(makeCreep(base, memory))).to.equal(true)
            expect(run(makeCreep(mine, memory))).to.equal(true)
            expect(mine.findExitTo.calledOnceWith('W1N1')).to.equal(true)
            expect(run(makeCreep(far, memory))).to.equal(false)
        })
    })
})
