import { expect } from 'chai'
import * as sinon from 'sinon'

import { calculateParts, isRoadWork } from '../../../src/roles/logistics'
import roleMason from '../../../src/roles/mason'
import RoomQuery from '../../../src/spawn/room-query'
import { SpawnManager } from '../../../src/managers/spawn-manager'

describe('road bodies', () => {
    let roadsBuilt: sinon.SinonStub
    let sites: unknown[]
    const room = () =>
        ({ name: 'W1N1', find: () => sites, energyAvailable: 2300 } as unknown as Room)

    beforeEach(() => {
        sites = []
        roadsBuilt = sinon.stub(RoomQuery.prototype, 'allRoadsBuilt').returns(true)
    })

    afterEach(() => sinon.restore())

    const count = (parts: BodyPartConstant[], type: BodyPartConstant) =>
        parts.filter((p) => p === type).length

    it('gives a road worker one MOVE for each WORK and CARRY', () => {
        const parts = calculateParts(2300, true)
        expect(count(parts, WORK)).to.equal(11)
        expect(count(parts, CARRY)).to.equal(11)
        expect(count(parts, MOVE)).to.equal(11)
        expect(count(calculateParts(2300), WORK)).to.equal(9)
    })

    it('uses the road body for an upgrader once the roads are built', () => {
        sites = [{}]
        expect(isRoadWork(room(), 'upgrading', 'W1N1')).to.equal(true)
        roadsBuilt.returns(false)
        expect(isRoadWork(room(), 'upgrading', 'W1N1')).to.equal(false)
    })

    it('uses the road body for a worker only with nothing to build', () => {
        expect(isRoadWork(room(), 'worker', 'W1N1')).to.equal(true)
        sites = [{ structureType: STRUCTURE_EXTENSION }]
        expect(isRoadWork(room(), 'worker', 'W1N1')).to.equal(false)
    })

    it('uses the road body for a worker when only ramparts are left to build', () => {
        sites = [{ structureType: STRUCTURE_RAMPART }]
        expect(isRoadWork(room(), 'worker', 'W1N1')).to.equal(true)
        sites.push({ structureType: STRUCTURE_ROAD })
        expect(isRoadWork(room(), 'worker', 'W1N1')).to.equal(false)
    })

    it('keeps the full body for a creep working in another room', () => {
        expect(isRoadWork(room(), 'worker', 'W2N2')).to.equal(false)
    })

    it('gives a mason the road body once the roads are built', () => {
        ;(global as any).Game = { ...(global as any).Game, time: 1 }
        const spawnCreep = sinon.stub().returns(OK)
        const spawn = { room: room(), spawnCreep } as unknown as SpawnManager
        roleMason.create(spawn, 2300)
        const parts = spawnCreep.firstCall.args[0] as BodyPartConstant[]
        expect(count(parts, MOVE)).to.equal(count(parts, WORK))
        roadsBuilt.returns(false)
        roleMason.create(spawn, 2300)
        const full = spawnCreep.secondCall.args[0] as BodyPartConstant[]
        expect(count(full, MOVE)).to.equal(2 * count(full, WORK))
    })
})
