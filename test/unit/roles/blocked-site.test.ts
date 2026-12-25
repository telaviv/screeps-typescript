import { expect } from 'chai'
import { restore, stub } from 'sinon'

import * as parking from '../../../src/utils/parking'
import * as pacing from '../../../src/storage-pacing'
import { makeConstructionSite } from '../../../src/utils/room'
import RoleLogistics from '../../../src/roles/logistics'
import BuildManager from '../../../src/managers/build-manager'

/* eslint-disable @typescript-eslint/no-explicit-any */

describe('a builder at a construction site', () => {
    const site = { structureType: STRUCTURE_EXTENSION, pos: { x: 25, y: 25 } }

    const build = (err: ScreepsReturnCode) => {
        const creep = {
            room: {},
            pos: { findClosestByRange: () => site },
            build: stub().returns(err),
        }
        const role = new RoleLogistics(creep as any) as any
        role.getNonWallSites = () => [site]
        role.build()
    }

    beforeEach(() => {
        stub(pacing, 'getWorkInterval').returns(1)
        stub(pacing, 'isWorkTick').returns(true)
    })

    afterEach(() => restore())

    it('has the site cleared only when a creep stands on it, and makes room itself', () => {
        const clearSite = stub(parking, 'clearSite')
        const stepAside = stub(parking, 'stepAside')
        build(OK)
        expect(clearSite.called).to.equal(false)
        expect(stepAside.callCount).to.equal(1)
        build(ERR_INVALID_TARGET)
        expect(clearSite.calledOnceWith(site as any)).to.equal(true)
        expect(stepAside.callCount).to.equal(2)
    })

    describe('that is finished', () => {
        const g = global as any
        const originalGame = g.Game
        const room = { name: 'W1N3', createConstructionSite: () => OK } as any

        /** What a builder with some energy left does next, with nothing to build */
        const nextTask = (time: number) => {
            g.Game = { ...originalGame, time, rooms: { W1N3: room } }
            const creep = {
                room,
                pos: { findClosestByRange: () => null },
                store: {
                    getUsedCapacity: () => 330,
                    getFreeCapacity: () => 20,
                    getCapacity: () => 350,
                },
                memory: { currentTask: 'building' },
            }
            const role = new RoleLogistics(creep as any) as any
            role.getNonWallSites = () => []
            role.build()
            return creep.memory.currentTask
        }
        const order = (time: number, type: BuildableStructureConstant) => {
            g.Game = { ...originalGame, time, rooms: { W1N3: room } }
            makeConstructionSite({ x: 25, y: 25, roomName: 'W1N3' } as RoomPosition, type)
        }

        afterEach(() => (g.Game = originalGame))

        it('waits a tick for the next one with the energy it has left', () => {
            order(500, STRUCTURE_ROAD)
            expect(nextTask(500)).to.equal('building')
            const manager = Object.create(BuildManager.prototype, { room: { value: room } })
            room.find = () => []
            expect(manager.hasNonWallConstructionSites()).to.equal(true)
            // It never showed up
            expect(nextTask(501)).to.equal('collecting')
        })

        it('does not wait for a rampart, which it does not build', () => {
            order(600, STRUCTURE_RAMPART)
            expect(nextTask(600)).to.equal('collecting')
        })
    })
})
