import { expect } from 'chai'
import { SinonStub, restore, stub } from 'sinon'
import * as constructionFeatures from '../../../src/construction-features'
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

    describe("in another player's room", () => {
        beforeEach(() => {
            ;(global as any).USERNAME = 'me'
            Memory.rooms[TARGET] = { scout: { controllerOwner: 'enemy' } } as any
        })

        it('aims for any tile of it, since walls may keep creeps from the middle', () => {
            travel(false)
            expect(moveToRoom.firstCall.args[2].anyTile).to.equal(true)
        })

        it('is reached on its edge', () => {
            creep.room = { name: TARGET }
            creep.pos = { inRangeTo: () => false }
            expect(travel(false).done).to.equal(true)
            expect(moveToRoom.callCount).to.equal(0)
        })
    })

    describe('for a permanent scout that has arrived', () => {
        const road = { structureType: STRUCTURE_ROAD }
        let built: string[]

        /** Where a scout at (48, 14) goes, with the roads planned there */
        const settle = (planned: { x: number; y: number }[]) => {
            stub(constructionFeatures, 'getConstructionFeaturesV3').returns({ type: 'mine' } as any)
            stub(constructionFeatures, 'getConstructionFeatures').returns({
                [STRUCTURE_ROAD]: planned,
            })
            creep.move = stub()
            creep.pos = { x: 48, y: 14, inRangeTo: () => true }
            creep.room = {
                name: TARGET,
                getTerrain: () => ({ get: () => 0 }),
                lookForAt: (_: string, x: number, y: number) =>
                    built.includes(`${x},${y}`) ? [road] : [],
            }
            expect(travel(true).done).to.equal(false)
            return creep.move
        }

        beforeEach(() => (built = []))

        it('steps off a road, built or only planned, onto a tile without one', () => {
            const planned = [
                { x: 48, y: 14 },
                { x: 48, y: 13 },
            ]
            // The first way out, up, is the planned road itself
            expect(settle(planned).calledOnceWith(BOTTOM)).to.equal(true)
            restore()
            built = ['48,14', '48,13', '48,15']
            expect(settle([]).calledOnceWith(BOTTOM_LEFT)).to.equal(true)
        })

        it('stays where it is off the road', () => {
            expect(settle([{ x: 47, y: 14 }]).called).to.equal(false)
        })
    })

    it('aims near the middle of a room no other player owns', () => {
        travel(false)
        expect(moveToRoom.firstCall.args[2].anyTile).to.equal(false)
    })
})
