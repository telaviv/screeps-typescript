import { expect } from 'chai'
import { safeRoomCallback } from '../../../src/utils/world'
import { ScoutManager } from '../../../src/managers/scout-manager'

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
})
