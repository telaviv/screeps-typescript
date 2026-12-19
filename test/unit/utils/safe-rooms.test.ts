import { expect } from 'chai'

import { safeRoomCallback } from '../../../src/utils/world'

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
})
