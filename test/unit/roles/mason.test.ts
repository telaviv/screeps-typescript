import { SinonStub, stub } from 'sinon'
import { expect } from 'chai'

import { MasonCreep } from '../../../src/roles/mason'

const ROOM = 'W57S37'

describe('mason repairs', () => {
    /** Runs a mason with 9 WORK parts for 16 ticks and returns how often it repaired */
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
            pos: { inRangeTo: () => true, lookFor: () => [] },
            memory: { role: 'mason', home: ROOM, tasks: [], repairTarget: 'rampart' },
            store: { getUsedCapacity: () => 450 },
            getActiveBodyparts: () => 9,
            say: stub(),
            repair,
        }
        for (let time = 1; time <= 16; time++) {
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
        expect(countRepairs(350000)).to.equal(16)
    })

    it('repairs only some ticks while storage is low', () => {
        expect(countRepairs(50000)).to.equal(16)
    })

    it('slows down further below half the storage floor', () => {
        expect(countRepairs(25000)).to.equal(4)
        expect(countRepairs(24999)).to.equal(1)
    })

    it('repairs only some ticks without storage', () => {
        expect(countRepairs(null)).to.equal(4)
    })
})

describe('mason repair targets', () => {
    /** Runs a mason once in an RCL 6 room, where a rampart below 100k hits is fragile */
    const repairedBy = (
        structures: { id: string; structureType: string; hits: number; hitsMax: number }[],
        repairTarget: string | null = null,
    ) => {
        const repair: SinonStub = stub().returns(OK)
        ;(global as any).Memory = { rooms: { [ROOM]: {} } }
        const room: any = {
            name: ROOM,
            memory: (global as any).Memory.rooms[ROOM],
            controller: { my: true, level: 6 },
            storage: { store: { getUsedCapacity: () => 350000 } },
        }
        const objects = structures.map((s) => ({ ...s, pos: { x: 25, y: 25 }, room }))
        room.find = (type: number, opts?: { filter: any }) => {
            const all: any[] =
                type === FIND_STRUCTURES || type === FIND_MY_STRUCTURES ? objects : []
            const filter = opts?.filter
            if (!filter) return all
            if (typeof filter === 'function') return all.filter(filter)
            return all.filter((o) => Object.keys(filter).every((k) => o[k] === filter[k]))
        }
        const creep = {
            name: 'mason',
            room,
            pos: {
                inRangeTo: () => true,
                lookFor: () => [],
                findClosestByRange: (targets: unknown[]) => targets[0],
            },
            memory: { role: 'mason', home: ROOM, tasks: [], repairTarget },
            store: { getUsedCapacity: () => 450 },
            getActiveBodyparts: () => 9,
            say: stub(),
            repair,
        }
        ;(global as any).Game = {
            time: 1,
            cpu: { getUsed: () => 0 },
            rooms: { [ROOM]: room },
            getObjectById: (id: string) => objects.find((o) => o.id === id) ?? null,
        }
        new MasonCreep(creep as any).run()
        return { repaired: repair.firstCall?.args[0]?.id, target: creep.memory.repairTarget }
    }

    const rampart = (hits: number) => ({
        id: `rampart${hits}`,
        structureType: STRUCTURE_RAMPART,
        hits,
        hitsMax: 10000000,
    })
    const container = (hits: number) => ({
        id: 'container',
        structureType: STRUCTURE_CONTAINER,
        hits,
        hitsMax: 250000,
    })

    it('repairs a damaged container when no wall is fragile', () => {
        const result = repairedBy([rampart(140000), container(125000)])
        expect(result).to.deep.equal({ repaired: 'container', target: 'container' })
    })

    it('repairs a fragile wall before a damaged container', () => {
        expect(repairedBy([rampart(90000), container(125000)]).repaired).to.equal('rampart90000')
    })

    it('tops up the weakest wall when nothing else needs repair', () => {
        expect(repairedBy([rampart(150000), rampart(140000)]).repaired).to.equal('rampart140000')
    })

    it('moves on once its target is fully repaired', () => {
        const result = repairedBy([rampart(140000), container(250000)], 'container')
        expect(result).to.deep.equal({ repaired: 'rampart140000', target: 'rampart140000' })
    })
})
