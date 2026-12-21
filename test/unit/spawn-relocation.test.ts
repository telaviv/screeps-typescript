import { expect } from 'chai'

import { PREFERENCE_WORKER } from '../../src/roles/logistics-constants'
import { canRelocateSpawn } from '../../src/surveyor'
import * as TimeCache from '../../src/utils/time-cache'

const ROOM = 'W57S37'

describe('spawn relocation', () => {
    let room: any
    let stored: number

    const addWorker = (parts: number, ticksToLive = 1450) => {
        const name = `worker:${Object.keys(Game.creeps).length}`
        Game.creeps[name] = {
            name,
            ticksToLive,
            memory: { role: 'logistics', home: ROOM, preference: PREFERENCE_WORKER, tasks: [] },
            store: { getCapacity: () => parts * CARRY_CAPACITY },
            getActiveBodyparts: () => parts,
        } as any
    }

    beforeEach(() => {
        stored = 300000
        room = { name: ROOM, storage: { store: { getUsedCapacity: () => stored } } }
        ;(global as any).Game = { time: 1, creeps: {}, rooms: { [ROOM]: room } }
        // Every test runs at tick 1, so clear what an earlier test cached for it
        TimeCache.clearAll()
    })

    it('waits when there are no workers', () => {
        expect(canRelocateSpawn(room)).to.equal(false)
    })

    it('does not rely on a single small worker', () => {
        addWorker(3)
        expect(canRelocateSpawn(room)).to.equal(false)
    })

    it('does not rely on a single big worker either', () => {
        addWorker(9)
        expect(canRelocateSpawn(room)).to.equal(false)
    })

    it('goes ahead with several big workers', () => {
        addWorker(9)
        addWorker(9)
        expect(canRelocateSpawn(room)).to.equal(true)
    })

    it('waits when the workers are about to die', () => {
        addWorker(9, 500)
        addWorker(9, 500)
        expect(canRelocateSpawn(room)).to.equal(false)
    })

    it('waits when too little energy is stored', () => {
        addWorker(9)
        addWorker(9)
        stored = 15000
        expect(canRelocateSpawn(room)).to.equal(false)
        delete room.storage
        expect(canRelocateSpawn(room)).to.equal(false)
    })

    it('goes ahead in a room that cannot have a storage yet', () => {
        delete room.storage
        room.controller = { my: true, level: 3 }
        expect(canRelocateSpawn(room)).to.equal(true)
        room.controller.level = 4
        expect(canRelocateSpawn(room)).to.equal(false)
    })
})
