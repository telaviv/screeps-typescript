import { expect } from 'chai'
import { restore, stub } from 'sinon'

import * as roomUtils from '../../../src/utils/room'
import * as virtualStorage from '../../../src/utils/virtual-storage'
import { clearAll } from '../../../src/utils/time-cache'
import { hasUnclaimedDemand } from '../../../src/tasks/transfer'

describe('energy demand', () => {
    const room: any = { name: 'W57S37', energyAvailable: 2250, energyCapacityAvailable: 2300 }
    let towerSpace: number

    const structure = (id: string, free: number) => ({
        id,
        room,
        store: { getFreeCapacity: () => free },
    })

    /** Sends a creep with the given amount of energy to the extension */
    const deliver = (amount: number) => {
        const task = { type: 'transfer', structureId: 'extension', amount, resourceType: 'energy' }
        Game.creeps.hauler = { name: 'hauler', memory: { tasks: [task] } } as any
    }

    beforeEach(() => {
        towerSpace = 0
        const extension = structure('extension', 50)
        const tower = { ...structure('tower', 0), store: { getFreeCapacity: () => towerSpace } }
        ;(global as any).Game = {
            time: 1,
            cpu: { getUsed: () => 0 },
            creeps: {},
            getObjectById: (id: string) => (id === 'tower' ? tower : extension),
        }
        clearAll()
        stub(roomUtils, 'getTowers').returns([tower] as any)
        stub(roomUtils, 'getExtensions').returns([extension] as any)
        stub(roomUtils, 'getSpawns').returns([])
        stub(virtualStorage, 'getStorageStructures').returns([])
    })

    afterEach(() => restore())

    it('is there while an extension is not full', () => {
        expect(hasUnclaimedDemand(room)).to.equal(true)
    })

    it('is gone once enough energy is on its way', () => {
        deliver(50)
        expect(hasUnclaimedDemand(room)).to.equal(false)
    })

    it('is still there when too little is on its way', () => {
        deliver(20)
        expect(hasUnclaimedDemand(room)).to.equal(true)
    })

    it('ignores towers that only miss a few shots', () => {
        deliver(50)
        towerSpace = 40
        expect(hasUnclaimedDemand(room)).to.equal(false)
    })

    it('includes towers that have room for a delivery', () => {
        deliver(50)
        towerSpace = 60
        expect(hasUnclaimedDemand(room)).to.equal(true)
    })

    it('goes through the creeps once, however many towers there are', () => {
        deliver(50)
        const creeps = Game.creeps
        let scans = 0
        Object.defineProperty(Game, 'creeps', {
            get: () => {
                scans++
                return creeps
            },
        })
        const towers = ['tower', 'tower2', 'tower3'].map((id) => structure(id, 0))
        const extension = structure('extension', 50)
        Game.getObjectById = ((id: string) => towers.find((t) => t.id === id) ?? extension) as any
        ;(roomUtils.getTowers as any).returns(towers)
        expect(hasUnclaimedDemand(room)).to.equal(false)
        expect(scans).to.equal(1)
    })

    it('counts the energy on its way to a tower', () => {
        deliver(50)
        towerSpace = 400
        expect(hasUnclaimedDemand(room)).to.equal(true)
        clearAll()
        const task = { type: 'transfer', structureId: 'tower', amount: 380, resourceType: 'energy' }
        Game.creeps.other = { name: 'other', memory: { tasks: [task] } } as any
        expect(hasUnclaimedDemand(room)).to.equal(false)
    })
})
