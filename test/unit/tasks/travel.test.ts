import { expect } from 'chai'
import { SinonStub, restore, stub } from 'sinon'
import * as travelUtils from '../../../src/utils/travel'
import { createTravelTask, run } from '../../../src/tasks/travel'

const TARGET = 'W58S33'

describe('travel task', () => {
    let moveToRoom: SinonStub
    let creep: any

    beforeEach(() => {
        ;(global as any).Game = { time: 1000, cpu: { limit: 100, getUsed: () => 0 }, rooms: {} }
        ;(global as any).Memory = { rooms: {}, creeps: {} }
        moveToRoom = stub(travelUtils, 'moveToRoom').returns(OK)
        creep = { name: 'scout', room: { name: 'W57S37' }, memory: { tasks: [] } }
    })

    afterEach(() => restore())

    const travel = (permanent: boolean) => {
        const task = createTravelTask(creep.name, TARGET, permanent)
        creep.memory.tasks = [task]
        return { task, done: run(task, creep) }
    }

    it('searches far enough to reach rooms within scouting range', () => {
        travel(false)
        // W58S32 is the hardest room near W57S37 and needs 14,631 operations
        expect(moveToRoom.firstCall.args[2].maxOps).to.be.greaterThan(14631)
    })

    it('does not repeat a failed search every tick for a permanent scout', () => {
        moveToRoom.returns(ERR_NO_PATH)
        expect(travel(true).done).to.equal(false)
        Game.time += 1
        travel(true)
        expect(moveToRoom.callCount).to.equal(1)
        Game.time += 50
        travel(true)
        expect(moveToRoom.callCount).to.equal(2)
    })

    it('still gives up on a blocked room when the scout is not permanent', () => {
        moveToRoom.returns(ERR_NO_PATH)
        const { task, done } = travel(false)
        expect(done).to.equal(true)
        expect(task.complete).to.equal(true)
        expect(Memory.pathBlockedRooms).to.have.property(TARGET, 1000)
    })
})
