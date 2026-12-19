import { expect } from 'chai'
import { restore, stub } from 'sinon'
import * as RoomPosition from '../../../src/utils/room-position'
import * as PickupTask from '../../../src/tasks/pickup'

/** Every test uses new ids, because the target cache lives for the whole module */
let nextId = 0

describe('pickup makeRequest', () => {
    let piles: Record<string, any>

    const addPile = (amount: number) => {
        const id = `pile-${nextId++}`
        piles[id] = { id, amount, resourceType: RESOURCE_ENERGY, room: { name: 'W53S38' } }
        return id
    }

    const worker = (freeCapacity: number) => ({
        name: `logistics:worker:${nextId++}`,
        room: (global as any).Game.rooms.W53S38,
        pos: {},
        store: { getFreeCapacity: () => freeCapacity },
        memory: { home: 'W53S38', tasks: [] as any[] },
    })

    beforeEach(() => {
        piles = {}
        ;(global as any).Game = {
            time: 5000 + nextId * 10,
            cpu: { limit: 100, getUsed: () => 0 },
            creeps: {},
            rooms: {
                W53S38: {
                    name: 'W53S38',
                    find: (_type: number, opts?: { filter: (r: any) => boolean }) =>
                        Object.values(piles).filter((pile) => !opts || opts.filter(pile)),
                },
            },
            getObjectById: (id: string) => piles[id] ?? null,
        }
        ;(global as any).Memory = { creeps: {}, rooms: {} }
        stub(RoomPosition, 'findClosestByRange').callsFake(
            (_pos: any, targets: any[]) => targets[0],
        )
    })

    afterEach(() => restore())

    it('takes the largest pile when none holds a full load', () => {
        addPile(155)
        const larger = addPile(165)
        const creep = worker(450)
        expect(PickupTask.makeRequest(creep as any)).to.equal(true)
        expect(creep.memory.tasks[0].resourceId).to.equal(larger)
    })

    it('leaves piles too small to be worth a trip', () => {
        addPile(40)
        const creep = worker(450)
        expect(PickupTask.makeRequest(creep as any)).to.equal(false)
    })
})
