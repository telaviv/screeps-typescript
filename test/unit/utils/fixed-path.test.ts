import * as cartographer from 'screeps-cartographer'
import { SinonStub, restore, stub } from 'sinon'
import { expect } from 'chai'

import BuildManager from '../../../src/managers/build-manager'
import { MatrixCacheManager } from '../../../src/matrix-cache'
import { ROAD_STUCK_THRESHOLD } from '../../../src/constants'
import { moveAlongFixedPath } from '../../../src/utils/travel'

/* eslint-disable @typescript-eslint/no-explicit-any, no-underscore-dangle */

describe('moveAlongFixedPath()', () => {
    const ROOM = 'W1N1'
    const path = [10, 11, 12, 13].map((x) => ({ x, y: 10 }))
    let moveTo: SinonStub
    let occupied: string[]
    let savedRoomPosition: unknown
    let target: any

    const creepAt = (x: number, y: number, memory: any = {}, fatigue = 0): any => ({
        name: 'hauler',
        room: { name: ROOM },
        memory,
        fatigue,
        body: [{ type: CARRY }, { type: CARRY }, { type: MOVE }],
        getActiveBodyparts: () => 1,
        pos: {
            x,
            y,
            roomName: ROOM,
            getRangeTo: (to: any, ty = to.y) =>
                Math.max(Math.abs((to.x ?? to) - x), Math.abs(ty - y)),
            getDirectionTo: (tx: number) => (tx > x ? RIGHT : LEFT),
        },
        move: stub().returns(OK),
    })

    /** The steps a creep off the path heads for */
    const joins = (creep: any): string[] => {
        moveAlongFixedPath(creep, path, target)
        return moveTo.lastCall.args[1].map((t: any) => `${t.pos.x},${t.pos.y}`)
    }

    beforeEach(() => {
        occupied = []
        savedRoomPosition = (global as any).RoomPosition
        ;(global as any).RoomPosition = class {
            constructor(public x: number, public y: number, public roomName: string) {}
            lookFor() {
                return occupied.includes(`${this.x},${this.y}`) ? [{}] : []
            }
        }
        target = { pos: new RoomPosition(14, 10, ROOM), range: 1 }
        ;(global as any).Game = { time: 1, cpu: { getUsed: () => 0 }, rooms: {}, creeps: {} }
        ;(global as any).Memory = { rooms: {} }
        moveTo = stub(cartographer, 'moveTo').returns(OK)
        stub(MatrixCacheManager, 'getRoomMatrix').returns({} as CostMatrix)
        stub(BuildManager, 'allRoadsBuilt').returns(true)
    })

    afterEach(() => {
        restore()
        ;(global as any).RoomPosition = savedRoomPosition
    })

    it('steps from road to road without a search, both ways', () => {
        const there = creepAt(11, 10)
        moveAlongFixedPath(there, path, target)
        expect(there.move.calledOnceWith(RIGHT)).to.equal(true)

        const back = creepAt(11, 10)
        moveAlongFixedPath(back, [...path].reverse(), target)
        expect(back.move.calledOnceWith(LEFT)).to.equal(true)
        expect(moveTo.called).to.equal(false)
    })

    it('leaves the path only once it is held up', () => {
        const memory = { _dlPos: `11,10,${ROOM}`, _dlWait: ROAD_STUCK_THRESHOLD - 1 }
        const waiting = creepAt(11, 10, memory)
        moveAlongFixedPath(waiting, path, target)
        expect(waiting.move.called).to.equal(true)
        expect(waiting.memory._dlWait).to.equal(ROAD_STUCK_THRESHOLD)

        const heldUp = creepAt(11, 10, memory)
        moveAlongFixedPath(heldUp, path, target)
        expect(heldUp.move.called).to.equal(false)
        expect(moveTo.firstCall.args[1]).to.equal(target)
    })

    it('stays on the path once it moved again', () => {
        const creep = creepAt(12, 10, { _dlPos: `11,10,${ROOM}`, _dlWait: ROAD_STUCK_THRESHOLD })
        moveAlongFixedPath(creep, path, target)
        expect(creep.move.calledOnceWith(RIGHT)).to.equal(true)
    })

    it('is not held up by its own fatigue', () => {
        const creep = creepAt(11, 10, { _dlPos: `11,10,${ROOM}`, _dlWait: 2 }, 4)
        expect(moveAlongFixedPath(creep, path, target)).to.equal(ERR_TIRED)
        expect(creep.memory._dlWait).to.equal(2)
    })

    it('joins the path where it is closest', () => {
        expect(joins(creepAt(9, 13))).to.deep.equal(['12,10', '13,10'])
        expect(joins(creepAt(8, 10))).to.deep.equal(['10,10', '11,10', '12,10', '13,10'])
    })

    it('steps right onto a path next to it, without a search', () => {
        const creep = creepAt(9, 11)
        moveAlongFixedPath(creep, path, target)
        expect(creep.move.calledOnceWith(RIGHT)).to.equal(true)
        expect(moveTo.called).to.equal(false)
    })

    it('does not go back to the creep it went around', () => {
        occupied = ['12,10']
        expect(joins(creepAt(11, 11))).to.deep.equal(['13,10'])
    })
})
