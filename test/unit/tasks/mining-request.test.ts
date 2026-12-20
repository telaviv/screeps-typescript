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
            getActiveBodyparts: () => 1,
        }
        expect(MiningTask.makeRequest(creep as any)).to.equal(false)
        expect(creep.memory.tasks).to.deep.equal([])
    })

    it('makes no request for a creep whose WORK parts are all damaged', () => {
        ;(global as any).Memory.rooms.W53S37.constructionFeaturesV3 = { points: { sources: {} } }
        const creep = {
            name: 'logistics:worker:W53S37:1',
            room: { name: 'W53S37', memory: (global as any).Memory.rooms.W53S37 },
            store: { getFreeCapacity: () => 50 },
            memory: { tasks: [] },
            getActiveBodyparts: () => 0,
        }
        expect(MiningTask.makeRequest(creep as any)).to.equal(false)
        expect(creep.memory.tasks).to.deep.equal([])
    })
})

describe('mining run', () => {
    beforeEach(() => {
        ;(global as any).Game = {
            time: 1000,
            cpu: { limit: 100, getUsed: () => 0 },
            getObjectById: () => ({ id: 'src' }),
        }
        ;(global as any).Memory = { rooms: {}, creeps: {} }
    })

    it('gives up the task, without harvesting, once the WORK parts are all damaged', () => {
        let harvested = false
        const task = {
            type: 'mining',
            id: '1',
            creep: 'logistics:worker:W53S37:1',
            source: 'src',
            pos: { x: 10, y: 10, roomName: 'W53S37' },
            timestamp: 1000,
            complete: false,
        }
        const creep = {
            name: 'logistics:worker:W53S37:1',
            store: { getFreeCapacity: () => 50 },
            memory: { tasks: [task] },
            getActiveBodyparts: () => 0,
            harvest: () => {
                harvested = true
                return ERR_NO_BODYPART
            },
        }
        MiningTask.run(task as any, creep as any)
        expect(harvested).to.equal(false)
        expect(task.complete).to.equal(true)
    })
})
