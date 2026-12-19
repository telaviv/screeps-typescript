import { expect } from 'chai'
import { SinonStub, stub } from 'sinon'

import PickupRunner from '../../../src/tasks/pickup'
import * as TaskRunner from '../../../src/tasks/runner'
import { AVOID_TICKS, isAvoided } from '../../../src/utils/deadlock'

describe('a creep stuck on its task', () => {
    let pickup: SinonStub

    const creep = (dlWait: number) =>
        ({
            name: 'worker',
            memory: {
                tasks: [{ type: 'pickup', resourceId: 'pile1', creep: 'worker', amount: 50 }],
                _dlWait: dlWait,
            },
        } as any)

    beforeEach(() => {
        ;(global as any).Game = { time: 1000, cpu: { getUsed: () => 0 } }
        pickup = stub(PickupRunner, 'run').returns(false)
    })

    afterEach(() => pickup.restore())

    it('keeps at it while it can still move', () => {
        const worker = creep(49)
        TaskRunner.run(worker.memory.tasks[0], worker)
        expect(pickup.calledOnce).to.equal(true)
        expect(worker.memory.tasks).to.have.length(1)
    })

    it('gives the task up after 50 ticks without moving', () => {
        const worker = creep(50)
        expect(TaskRunner.run(worker.memory.tasks[0], worker)).to.equal(false)
        expect(pickup.called).to.equal(false)
        expect(worker.memory.tasks).to.have.length(0)
        expect(worker.memory._dlWait).to.equal(0)
    })

    it('stays away from what it gave up on for a while', () => {
        const worker = creep(50)
        TaskRunner.run(worker.memory.tasks[0], worker)
        expect(isAvoided(worker, 'pile1')).to.equal(true)
        expect(isAvoided(worker, 'pile2')).to.equal(false)
        ;(global as any).Game.time += AVOID_TICKS
        expect(isAvoided(worker, 'pile1')).to.equal(false)
    })
})
