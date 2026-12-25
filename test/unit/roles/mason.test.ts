import { SinonStub, restore, stub } from 'sinon'
import { expect } from 'chai'

import * as virtualStorage from '../../../src/utils/virtual-storage'
import { MasonCreep } from '../../../src/roles/mason'

const ROOM = 'W57S37'

describe('mason repairs', () => {
    beforeEach(() => stub(virtualStorage, 'getStorageStructures').returns([]))
    afterEach(() => restore())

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

    it('goes on doing so well below the storage floor', () => {
        expect(countRepairs(5000)).to.equal(16)
    })

    it('repairs only some ticks while storage is nearly empty', () => {
        expect(countRepairs(4999)).to.equal(4)
    })

    it('repairs only some ticks without storage', () => {
        expect(countRepairs(null)).to.equal(4)
    })
})

describe('mason repair targets', () => {
    beforeEach(() => stub(virtualStorage, 'getStorageStructures').returns([]))
    afterEach(() => restore())

    /** Runs a mason once in an RCL 6 room, where a rampart below 100k hits is fragile */
    const repairedBy = (
        structures: { id: string; structureType: string; hits: number; hitsMax: number }[],
        repairTarget: string | null = null,
        sites: { structureType: string; pos: object }[] = [],
    ) => {
        const repair: SinonStub = stub().returns(OK)
        const build: SinonStub = stub().returns(OK)
        ;(global as any).Memory = { rooms: { [ROOM]: {} } }
        const room: any = {
            name: ROOM,
            memory: (global as any).Memory.rooms[ROOM],
            controller: { my: true, level: 6 },
            storage: { store: { getUsedCapacity: () => 350000 } },
        }
        const objects = structures.map((s) => ({ ...s, pos: { x: 25, y: 25 }, room }))
        room.find = (type: number, opts?: { filter: any }) => {
            if (type === FIND_MY_CONSTRUCTION_SITES) {
                const matches = opts?.filter
                return typeof matches === 'function'
                    ? sites.filter(matches)
                    : sites.filter((s) => !matches || s.structureType === matches.structureType)
            }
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
            build,
        }
        ;(global as any).Game = {
            time: 1,
            cpu: { getUsed: () => 0 },
            rooms: { [ROOM]: room },
            getObjectById: (id: string) => objects.find((o) => o.id === id) ?? null,
        }
        new MasonCreep(creep as any).run()
        return {
            repaired: repair.firstCall?.args[0]?.id,
            target: creep.memory.repairTarget,
            ...(build.called && { built: build.firstCall.args[0].structureType }),
        }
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

    it('puts back a missing rampart before it strengthens the others', () => {
        const site = { structureType: STRUCTURE_RAMPART, pos: { x: 25, y: 25 } }
        const lab = { structureType: STRUCTURE_LAB, pos: { x: 25, y: 25 } }
        expect(repairedBy([rampart(5000)], null, [lab, site]).built).to.equal(STRUCTURE_RAMPART)
        // Those about to go come first, the new one among them, and it stays with that one
        expect(repairedBy([rampart(9000), rampart(1)], null, [site]).repaired).to.equal('rampart1')
        const kept = repairedBy([rampart(9000), rampart(4000)], 'rampart9000', [site])
        expect(kept).to.deep.equal({ repaired: 'rampart9000', target: 'rampart9000' })
        // The labs are not its to build
        expect(repairedBy([rampart(5000)], null, [lab]).repaired).to.equal('rampart5000')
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
