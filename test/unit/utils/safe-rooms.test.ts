import { expect } from 'chai'

import { findEnemyBaseDistance, isNearEnemyBase, safeRoomCallback } from '../../../src/utils/world'

describe('safeRoomCallback', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const g = global as any
    let savedGame: unknown
    let savedMemory: unknown

    beforeEach(() => {
        savedGame = g.Game
        savedMemory = g.Memory
        g.USERNAME = 'me'
        g.Game = {
            rooms: { W1N1: { name: 'W1N1', controller: { my: true } } },
            map: { getRoomStatus: () => ({ status: 'normal' }) },
        }
        g.Memory = {
            rooms: {
                W2N2: { scout: { enemyThatsMining: 'enemy' } },
                W3N3: { scout: { controllerOwner: 'enemy' } },
            },
        }
    })

    afterEach(() => {
        g.Game = savedGame
        g.Memory = savedMemory
    })

    it('lets creeps cross a room another player only mines', () => {
        expect(safeRoomCallback('W2N2')).to.equal(true)
    })

    it('keeps creeps out of a room another player owns', () => {
        expect(safeRoomCallback('W3N3')).to.equal(false)
    })

    describe('isNearEnemyBase', () => {
        // A row of rooms: W1N1 - W2N1 - W3N1 - W4N1
        const exits: Record<string, ExitsInformation> = {
            W1N1: { 7: 'W2N1' },
            W2N1: { 3: 'W1N1', 7: 'W3N1' },
            W3N1: { 3: 'W2N1', 7: 'W4N1' },
            W4N1: { 3: 'W3N1' },
        }

        beforeEach(() => {
            g.Game.map.describeExits = (room: string) => exits[room]
            g.Memory.rooms = { W3N1: { scout: { controllerOwner: 'enemy' } } }
        })

        it('sees an enemy base next door, though creeps may not enter it', () => {
            expect(safeRoomCallback('W3N1')).to.equal(false)
            expect(isNearEnemyBase('W2N1', 1)).to.equal(true)
            expect(isNearEnemyBase('W4N1', 1)).to.equal(true)
        })

        it('looks only as far as asked', () => {
            expect(isNearEnemyBase('W1N1', 1)).to.equal(false)
            expect(isNearEnemyBase('W1N1', 2)).to.equal(true)
        })

        it('counts the room steps to the nearest enemy base', () => {
            expect(findEnemyBaseDistance('W1N1', 10)).to.equal(2)
            expect(findEnemyBaseDistance('W1N1', 1)).to.equal(null)
        })

        it('does not count our own rooms', () => {
            g.Memory.rooms.W3N1.scout.controllerOwner = 'me'
            expect(isNearEnemyBase('W2N1', 1)).to.equal(false)
        })
    })

    it('looks up each room status once, not for every exit', () => {
        let lookups = 0
        g.Game.time = 777
        g.Game.map.getRoomStatus = () => {
            lookups++
            return { status: 'normal' }
        }
        for (let i = 0; i < 5; i++) {
            safeRoomCallback('W5N5')
            safeRoomCallback('W6N6')
        }
        // W5N5, W6N6 and the owned room W1N1
        expect(lookups).to.equal(3)
    })
})
