import { expect } from 'chai'
import { restore, stub } from 'sinon'

import * as roomUtils from '../../../src/utils/room'
import * as virtualStorage from '../../../src/utils/virtual-storage'
import { clearAll } from '../../../src/utils/time-cache'
import { makeRequest } from '../../../src/tasks/transfer'

/* eslint-disable @typescript-eslint/no-explicit-any */

describe('what a creep fills first', () => {
    let room: any
    let hostiles: unknown[]

    const structure = (id: string, energy: number, capacity: number) => ({
        id,
        room,
        store: { energy, getFreeCapacity: () => capacity - energy },
    })

    /** What a creep with 50 energy fills, with this much energy in the tower and the spawn */
    const fill = (tower: number, spawn: number, extensions = 500) => {
        room.energyAvailable = spawn + extensions
        const objects = [structure('tower', tower, 1000), structure('spawn', spawn, 300)]
        ;(global as any).Game = {
            time: 1,
            cpu: { getUsed: () => 0 },
            creeps: {},
            getObjectById: (id: string) => objects.find((object) => object.id === id) ?? null,
        }
        clearAll()
        ;(roomUtils.getTowers as any).returns([objects[0]])
        ;(roomUtils.getSpawns as any).returns([objects[1]])
        const creep: any = {
            name: 'worker',
            room,
            pos: { findClosestByRange: ([first]: unknown[]) => first, getRangeTo: () => 1 },
            store: { getUsedCapacity: () => 50 },
            memory: { tasks: [] },
        }
        return makeRequest(creep)?.id
    }

    beforeEach(() => {
        hostiles = []
        room = {
            name: 'W1N1',
            energyCapacityAvailable: 800,
            find: (type: number) => (type === FIND_HOSTILE_CREEPS ? hostiles : []),
        }
        stub(roomUtils, 'getTowers').returns([])
        stub(roomUtils, 'getExtensions').returns([])
        stub(roomUtils, 'getSpawns').returns([])
        stub(virtualStorage, 'getStorageStructures').returns([])
    })

    afterEach(() => restore())

    it('is the spawn, when the tower is at least half full', () => {
        // What W49S42 had: its spawn waited for 760 energy, and the tower got all of it
        expect(fill(819, 250)).to.equal('spawn')
        expect(fill(500, 250)).to.equal('spawn')
    })

    it('is the tower when it is less than half full', () => {
        expect(fill(499, 250)).to.equal('tower')
    })

    it('is the tower with hostiles in the room', () => {
        hostiles = [{}]
        expect(fill(819, 250)).to.equal('tower')
    })

    it('is the spawn while the room is short of energy, whatever the tower has', () => {
        hostiles = [{}]
        expect(fill(0, 50)).to.equal('spawn')
    })

    it('is the tower once the spawn is full', () => {
        expect(fill(819, 300)).to.equal('tower')
        expect(fill(980, 300)).to.equal(undefined)
    })
})
