import { expect } from 'chai'
import { stub } from 'sinon'

import { ensureSafeMode } from '../../src/safe-mode'

/* eslint-disable @typescript-eslint/no-explicit-any */

describe('ensureSafeMode()', () => {
    /** Whether safe mode is activated when these are destroyed with those creeps in the room */
    const activates = (destroyed: string[], owners: string[]): boolean => {
        ;(global as any).Game = { time: 1, cpu: { getUsed: () => 0 } }
        const activateSafeMode = stub().returns(OK)
        ensureSafeMode({
            name: 'W1N1',
            controller: { safeModeAvailable: 3, activateSafeMode },
            find: () => owners.map((username) => ({ owner: { username } })),
            getEventLog: () =>
                destroyed.map((type) => ({ event: EVENT_OBJECT_DESTROYED, data: { type } })),
        } as unknown as Room)
        return activateSafeMode.calledOnce
    }

    it('is not used for a road, container or creep', () => {
        const destroyed = [STRUCTURE_ROAD, STRUCTURE_CONTAINER, 'creep']
        expect(activates(destroyed, ['Invader', 'Invader'])).to.equal(false)
        expect(activates(destroyed, ['Player'])).to.equal(false)
    })

    it('is used for a rampart or wall only when a player breaks it', () => {
        for (const type of [STRUCTURE_RAMPART, STRUCTURE_WALL]) {
            expect(activates([type], ['Invader'])).to.equal(false)
            expect(activates([type], ['Invader', 'Player'])).to.equal(true)
        }
    })

    it('is used once when hostiles destroy other structures', () => {
        expect(activates([STRUCTURE_ROAD, STRUCTURE_SPAWN, STRUCTURE_TOWER], ['Invader'])).to.equal(
            true,
        )
        expect(activates([STRUCTURE_EXTENSION], [])).to.equal(false)
    })
})
