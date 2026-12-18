import { expect } from 'chai'
import { restore, stub } from 'sinon'

// Loaded first: it declares the RoomMemory.scout type that the modules below rely on
import '../../src/managers/scout-manager'
import { MatrixCacheManager } from '../../src/matrix-cache'
import { ROOM_MEMORY_EXPIRATION, clearStaleRoomMemory } from '../../src/main'
import SignRunner, { SIGN_RETRY_TIME, SIGN_TIMEOUT, needsSign } from '../../src/tasks/sign'

const setGame = (time: number, rooms: Record<string, unknown> = {}) => {
    ;(global as any).Game = { time, rooms, cpu: { limit: 100, getUsed: () => 0, bucket: 10000 } }
}

describe('memory pruning', () => {
    afterEach(() => restore())

    describe('cached matrices', () => {
        const entry = (time: number) => ({ matrix: '[]', time })

        /** Runs clearCaches over enough ticks that every entry gets its age checked */
        const clearOver = (from: number, ticks: number) => {
            for (let t = from; t < from + ticks; t++) {
                ;(global as any).Game.time = t
                MatrixCacheManager.clearCaches()
            }
        }

        beforeEach(() => {
            setGame(100000)
            ;(global as any).Memory = {
                rooms: {
                    W1N1: {
                        matrixCache: {
                            'default-terrain': entry(1),
                            'road-preferred-terrain:no-edges': entry(1),
                            'base-defense-bounds': entry(1),
                        },
                    },
                    W2N2: { matrixCache: { 'default-terrain': entry(99000) } },
                },
            }
        })

        it('evicts old matrices, default-terrain included', () => {
            clearOver(100000, 1000)
            const cache = Memory.rooms.W1N1.matrixCache as Record<string, unknown>
            expect(cache['default-terrain']).to.equal(undefined)
            expect(cache['road-preferred-terrain:no-edges']).to.equal(undefined)
        })

        it('keeps base defense bounds however old they are', () => {
            clearOver(100000, 1000)
            const cache = Memory.rooms.W1N1.matrixCache as Record<string, unknown>
            expect(cache['base-defense-bounds']).to.not.equal(undefined)
        })

        it('keeps matrices younger than the eviction time', () => {
            clearOver(100000, 1000)
            const cache = Memory.rooms.W2N2.matrixCache as Record<string, unknown>
            expect(cache['default-terrain']).to.not.equal(undefined)
        })
    })

    describe('room memory', () => {
        const NOW = 3000000
        const STALE = NOW - ROOM_MEMORY_EXPIRATION - 1

        beforeEach(() => {
            setGame(NOW, { W9N9: {} })
            ;(global as any).Memory = {
                rooms: {
                    W1N1: { updated: STALE },
                    W2N2: { updated: NOW - 10 },
                    W3N3: { updated: STALE, war: { status: 'spawn', target: 'W4N4' } },
                    W4N4: { updated: STALE, war: { status: 'none', target: '' } },
                    W5N5: { updated: STALE, mines: [{ name: 'W5N6' }] },
                    W6N6: { updated: STALE, scout: { manuallyDenied: true } },
                    W9N9: { updated: STALE },
                },
            }
        })

        it('deletes rooms not seen for a long time', () => {
            clearStaleRoomMemory()
            expect(Memory.rooms.W1N1).to.equal(undefined)
            expect(Memory.rooms.W4N4).to.equal(undefined)
        })

        it('keeps recent, visible, at-war, mining and manually denied rooms', () => {
            clearStaleRoomMemory()
            expect(Object.keys(Memory.rooms).sort()).to.deep.equal([
                'W2N2',
                'W3N3',
                'W5N5',
                'W6N6',
                'W9N9',
            ])
        })

        it('only checks on its interval', () => {
            ;(global as any).Game.time = NOW + 1
            clearStaleRoomMemory()
            expect(Memory.rooms.W1N1).to.not.equal(undefined)
        })
    })

    describe('signing', () => {
        const task = (timestamp: number) => ({
            type: 'sign' as const,
            id: '1',
            timestamp,
            complete: false,
            creep: 'worker',
            source: '' as Id<Source>,
            roomName: 'W1N1',
            message: 'hi',
        })
        let room: any

        beforeEach(() => {
            room = { name: 'W1N1', memory: {}, controller: { pos: { x: 18, y: 33 } } }
            setGame(5000, { W1N1: room })
        })

        it('walks to the controller with the game pathing, which ignores planned points', () => {
            const creep: any = {
                name: 'worker',
                room,
                signController: () => ERR_NOT_IN_RANGE,
                moveTo: stub().returns(OK),
            }
            SignRunner.run(task(4990), creep)
            expect(creep.moveTo.calledOnceWith(room.controller, { range: 1 })).to.equal(true)
        })

        it('gives up after the timeout and waits before trying the room again', () => {
            const creep: any = { name: 'worker', room }
            expect(SignRunner.cleanup(task(5000 - SIGN_TIMEOUT), creep)).to.equal(false)
            expect(SignRunner.cleanup(task(5000 - SIGN_TIMEOUT - 1), creep)).to.equal(true)
            expect(room.memory.signFailed).to.equal(5000)
            expect(needsSign(room)).to.equal(false)
            ;(global as any).Game.time = 5000 + SIGN_RETRY_TIME
            expect(needsSign(room)).to.equal(true)
        })

        it('does not sign a room that is already signed', () => {
            room.memory.signed = true
            expect(needsSign(room)).to.equal(false)
        })
    })
})
