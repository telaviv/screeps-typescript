import { expect } from 'chai'
import { stub } from 'sinon'

import * as transferTask from '../../../src/tasks/transfer'
import * as roomUtils from '../../../src/utils/room'
import { clearAll } from '../../../src/utils/time-cache'
import { TransferStructure } from '../../../src/tasks/transfer/structure'

/* eslint-disable @typescript-eslint/no-explicit-any */

describe('whether anything in a room needs energy', () => {
    let objects: any[]
    let room: any
    let find: any

    const add = (structureType: string, energy: number, capacity: number) => {
        const structure = {
            id: `${structureType}${objects.length}`,
            room,
            structureType,
            store: { getFreeCapacity: () => capacity - energy },
        }
        objects.push(structure)
        return structure
    }

    const isNeeded = () => {
        clearAll()
        ;(global as any).Game.time++
        const all = objects.filter(({ structureType }) => structureType !== STRUCTURE_TOWER)
        room.energyCapacityAvailable = 1000
        room.energyAvailable =
            1000 - all.reduce((free, { store }) => free + store.getFreeCapacity(), 0)
        return transferTask.hasUnclaimedDemand(room)
    }

    beforeEach(() => {
        objects = []
        find = stub().callsFake((_: number, { filter }: any) =>
            objects.filter(({ structureType }) => structureType === filter.structureType),
        )
        room = { name: 'W1N1', memory: {}, find }
        ;(global as any).Memory = { rooms: {} }
        ;(global as any).Game = {
            time: 1,
            cpu: { getUsed: () => 0 },
            creeps: {},
            rooms: { W1N1: room },
            getObjectById: (id: string) => objects.find((object) => object.id === id) ?? null,
        }
    })

    it('is so for a spawn, an extension, or a tower with room for 50', () => {
        add(STRUCTURE_SPAWN, 300, 300)
        add(STRUCTURE_EXTENSION, 50, 50)
        add(STRUCTURE_TOWER, 951, 1000)
        expect(isNeeded()).to.equal(false)
        for (const [type, energy, capacity] of [
            [STRUCTURE_SPAWN, 299, 300],
            [STRUCTURE_EXTENSION, 0, 50],
            [STRUCTURE_TOWER, 950, 1000],
        ] as [string, number, number][]) {
            add(type, energy, capacity)
            expect(isNeeded(), type).to.equal(true)
            objects.pop()
        }
    })

    it('is not so once a creep brings all of it', () => {
        const extension = add(STRUCTURE_EXTENSION, 0, 50)
        const task = {
            type: 'transfer',
            id: '1',
            creep: 'hauler',
            structureId: extension.id,
            amount: 50,
            resourceType: RESOURCE_ENERGY,
            timestamp: 1,
            complete: false,
        }
        ;(global as any).Game.creeps.hauler = {
            name: 'hauler',
            memory: { tasks: [task], idleTimestamp: null },
        }
        expect(isNeeded()).to.equal(false)
        expect(TransferStructure.getAllStructures()[extension.id as any]).to.not.equal(undefined)
        task.amount = 49
        expect(isNeeded()).to.equal(true)
    })

    it('looks for the structures once a tick, however many ask', () => {
        const spawn = add(STRUCTURE_SPAWN, 300, 300)
        const first = roomUtils.getSpawns(room)
        expect(first).to.deep.equal([spawn])
        first.pop()
        expect(roomUtils.getSpawns(room)).to.deep.equal([spawn])
        expect(find.callCount).to.equal(1)
        ;(global as any).Game.time++
        objects.pop()
        expect(roomUtils.getSpawns(room)).to.deep.equal([])
        expect(find.callCount).to.equal(2)
    })
})
