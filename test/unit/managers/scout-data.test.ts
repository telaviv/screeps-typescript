import { expect } from 'chai'
import { safeRoomCallback } from '../../../src/utils/world'
import { SCOUT_RECORD_INTERVAL, ScoutManager } from '../../../src/managers/scout-manager'

const ROOM = 'W58S34'

describe('scout data for a room whose state changed', () => {
    let room: any

    beforeEach(() => {
        const home = { name: 'W57S37', controller: { my: true }, find: () => [] }
        room = {
            name: ROOM,
            memory: {},
            find: () => [],
            getTerrain: () => ({ get: () => 0 }),
            controller: { pos: { x: 25, y: 25, roomName: ROOM } },
        }
        ;(global as any).USERNAME = 'me'
        ;(global as any).RoomPosition = class {
            constructor(public x: number, public y: number, public roomName: string) {}
            lookFor = () => []
        }
        ;(global as any).Game = {
            time: 1000,
            cpu: { limit: 100, getUsed: () => 0 },
            rooms: { W57S37: home },
            map: { getRoomStatus: () => ({ status: 'normal' }) },
        }
        ;(global as any).Memory = { rooms: { [ROOM]: room.memory }, creeps: {} }
    })

    const record = () =>
        (new ScoutManager({} as any, new Map(), {}, Game.time) as any).recordScoutData(room)

    it('allows a room again once its owner has left', () => {
        room.controller.owner = { username: 'enemy' }
        record()
        expect(safeRoomCallback(ROOM)).to.equal(false)
        room.controller.owner = undefined
        record()
        expect(safeRoomCallback(ROOM)).to.equal(true)
    })

    it('stops treating an enemy room as safe once its safe mode ends', () => {
        room.controller.owner = { username: 'enemy' }
        room.controller.safeMode = 500
        record()
        expect(safeRoomCallback(ROOM)).to.equal(true)
        room.controller.safeMode = undefined
        record()
        expect(safeRoomCallback(ROOM)).to.equal(false)
    })

    it('does not avoid our own room because someone mined it before we claimed it', () => {
        room.memory.scout = { enemyThatsMining: 'enemy' }
        room.controller.owner = { username: 'me' }
        record()
        expect(safeRoomCallback(ROOM)).to.equal(true)
    })
    it('saves where the mineral is and which one it is', () => {
        const mineral = { pos: { x: 10, y: 20 }, mineralType: 'X' }
        room.find = (type: number) => (type === FIND_MINERALS ? [mineral] : [])
        record()
        expect(room.memory.scout.mineralPosition).to.deep.equal({ x: 10, y: 20 })
        expect(room.memory.scout.mineralType).to.equal('X')
    })

    describe('how often a visible room is recorded', () => {
        const needs = () =>
            (new ScoutManager({} as any, new Map(), {}, Game.time) as any).needsScoutRecord(room)

        it('records a room with no scout data at once', () => {
            expect(needs()).to.equal(true)
        })

        it('waits the record interval before recording a room again', () => {
            record()
            Game.time += SCOUT_RECORD_INTERVAL - 1
            expect(needs()).to.equal(false)
            Game.time += 1
            expect(needs()).to.equal(true)
        })

        it('records again at once when the data is from an older version', () => {
            record()
            room.memory.scout.version = '0.0.1'
            expect(needs()).to.equal(true)
        })
    })
})
