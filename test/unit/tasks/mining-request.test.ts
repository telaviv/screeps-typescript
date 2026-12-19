import { expect } from 'chai'
import * as MiningTask from '../../../src/tasks/mining'

describe('mining makeRequest', () => {
    beforeEach(() => {
        ;(global as any).Game = {
            time: 1000,
            cpu: { limit: 100, getUsed: () => 0 },
            creeps: {},
            rooms: {},
        }
        ;(global as any).Memory = { rooms: { W53S37: {} }, creeps: {} }
    })

    it('makes no request in a room with no planned harvest positions', () => {
        const creep = {
            name: 'logistics:worker:W53S34:1',
            room: { name: 'W53S37', memory: (global as any).Memory.rooms.W53S37 },
            store: { getFreeCapacity: () => 50 },
            memory: { tasks: [] },
        }
        expect(MiningTask.makeRequest(creep as any)).to.equal(false)
        expect(creep.memory.tasks).to.deep.equal([])
    })
})
