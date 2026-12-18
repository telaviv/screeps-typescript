import { SinonStub, stub } from 'sinon'
import { expect } from 'chai'

import { MasonCreep } from '../../../src/roles/mason'

const ROOM = 'W57S37'

describe('mason repairs', () => {
    /** Runs a mason with 9 WORK parts for 8 ticks and returns how often it repaired */
    const countRepairs = (storedEnergy: number | null): number => {
        const repair: SinonStub = stub().returns(OK)
        const rampart = { id: 'rampart', structureType: STRUCTURE_RAMPART, hits: 1, hitsMax: 300 }
        const room = {
            name: ROOM,
            memory: {},
            controller: { my: true, level: 6 },
            find: () => [],
            storage:
                storedEnergy === null
                    ? undefined
                    : { store: { getUsedCapacity: () => storedEnergy } },
        }
        const creep = {
            name: 'mason',
            room,
            pos: { inRangeTo: () => true },
            memory: { role: 'mason', home: ROOM, tasks: [], repairTarget: 'rampart' },
            store: { getUsedCapacity: () => 450 },
            getActiveBodyparts: () => 9,
            say: stub(),
            repair,
        }
        for (let time = 1; time <= 8; time++) {
            ;(global as any).Game = {
                time,
                cpu: { getUsed: () => 0 },
                rooms: { [ROOM]: room },
                getObjectById: () => rampart,
            }
            new MasonCreep(creep as any).run()
        }
        return repair.callCount
    }

    it('repairs every tick while there is plenty of energy in storage', () => {
        expect(countRepairs(350000)).to.equal(8)
    })

    it('repairs only some ticks while storage is low', () => {
        expect(countRepairs(49999)).to.equal(2)
    })

    it('repairs only some ticks without storage', () => {
        expect(countRepairs(null)).to.equal(2)
    })
})
