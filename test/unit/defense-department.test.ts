import { expect } from 'chai'
import * as sinon from 'sinon'
import DefenseDepartment from '../../src/defense-department'
import { HostileRecorder } from '../../src/hostiles'

describe('DefenseDepartment.needsDefenders()', () => {
    let hostiles: Partial<Creep>[]
    let room: Room

    beforeEach(() => {
        ;(global as any).Game = { time: 1000, creeps: {}, cpu: { getUsed: () => 0 } }
        ;(global as any).Memory = { rooms: { W1N1: {} } }
        hostiles = []
        room = {
            name: 'W1N1',
            controller: { my: true },
            energyCapacityAvailable: 550,
            find: (type: FindConstant) => {
                if (type === FIND_HOSTILE_CREEPS) return hostiles
                if (type === FIND_MY_SPAWNS) return [{}]
                return []
            },
        } as unknown as Room
        sinon.stub(HostileRecorder, 'getDangerLevel').returns(2)
    })

    afterEach(() => {
        sinon.restore()
    })

    it('spawns defenders while a hostile is in the room', () => {
        hostiles = [{ getActiveBodyparts: () => 1, body: [] }]
        expect(new DefenseDepartment(room).needsDefenders()).to.equal(true)
    })

    it('spawns no defenders once NPC hostiles are gone, though the danger is remembered', () => {
        expect(new DefenseDepartment(room).needsDefenders()).to.equal(false)
    })

    it('keeps defending after a player attack, in case the player comes back', () => {
        sinon.stub(HostileRecorder.prototype, 'playerThreat').returns(true)
        expect(new DefenseDepartment(room).needsDefenders()).to.equal(true)
    })
})
