import { expect } from 'chai'
import { SinonStub, stub } from 'sinon'
import roleClaimer, { Claimer, calculateMinimalParts } from '../../../src/roles/claim'

const TARGET = 'W56S33'

describe('claimer at the controller', () => {
    let controller: any
    let creep: any
    let claimController: SinonStub
    let reserveController: SinonStub
    let attackController: SinonStub

    beforeEach(() => {
        controller = { my: false, pos: { x: 8, y: 18, roomName: TARGET } }
        const room = { name: TARGET, controller }
        claimController = stub().returns(OK)
        reserveController = stub().returns(OK)
        attackController = stub().returns(OK)
        creep = {
            name: 'claimer:1',
            spawning: false,
            room,
            pos: { inRangeTo: () => true },
            memory: { role: 'claimer', home: 'W58S33', roomName: TARGET, attack: true },
            claimController,
            reserveController,
            attackController,
        }
        ;(global as any).Game = {
            time: 1,
            cpu: { limit: 100, getUsed: () => 0 },
            rooms: { [TARGET]: room },
        }
        ;(global as any).Memory = { rooms: {}, creeps: {} }
    })

    const run = () => roleClaimer.run(creep as Claimer)

    it("attacks someone else's reservation first", () => {
        controller.reservation = { username: 'lucasccmoi', ticksToEnd: 573 }
        creep.memory.claim = true
        run()
        expect(attackController.calledOnce).to.equal(true)
        expect(claimController.called).to.equal(false)
    })

    it('claims the room when the war is to own it', () => {
        creep.memory.claim = true
        run()
        expect(claimController.calledOnce).to.equal(true)
        expect(reserveController.called).to.equal(false)
    })

    it('reserves the room while the GCL allows no more rooms', () => {
        creep.memory.claim = true
        claimController.returns(ERR_GCL_NOT_ENOUGH)
        run()
        expect(reserveController.calledOnce).to.equal(true)
    })

    it('only reserves the room when the war is to clear it', () => {
        run()
        expect(reserveController.calledOnce).to.equal(true)
        expect(claimController.called).to.equal(false)
    })
})

describe('minimal claimer body', () => {
    const moves = (capacity: number) =>
        calculateMinimalParts(capacity).filter((p) => p === MOVE).length

    it('has one CLAIM part and as many MOVE parts as the energy allows', () => {
        const parts = calculateMinimalParts(750)
        expect(parts.filter((p) => p === CLAIM)).to.have.length(1)
        expect(moves(750)).to.equal(3)
    })

    it('stops at the MOVE parts that cross swamps at full speed', () => {
        expect(moves(5000)).to.equal(5)
    })

    it('always has at least one MOVE part', () => {
        expect(moves(650)).to.equal(1)
        expect(moves(600)).to.equal(1)
    })
})
