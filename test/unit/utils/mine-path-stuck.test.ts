import { expect } from 'chai'
import { restore, stub } from 'sinon'
import BuildManager from '../../../src/managers/build-manager'
import { clearRoadGraph, setRoadGraph } from '../../../src/utils/road-graph'
import { moveTowardMinePathAvoidingStuck } from '../../../src/utils/travel'

describe('moveTowardMinePathAvoidingStuck', () => {
    const ROOM = 'W1N1'
    // A mine path along y=10, and a side road at (11,11) that goes around (11,10)
    const path = [10, 11, 12, 13].map((x) => ({ x, y: 10, roomName: ROOM, direction: RIGHT }))
    const roads = ['10,10', '11,10', '12,10', '13,10', '11,11']

    const creepAt = (name: string, x: number, y: number, dlWait = 0) => ({
        name,
        room: { name: ROOM },
        memory: { _dlWait: dlWait },
        pos: {
            x,
            y,
            roomName: ROOM,
            getDirectionTo: (to: { x: number; y: number }) => {
                const dx = Math.sign(to.x - x)
                const dy = Math.sign(to.y - y)
                const dirs: Record<string, DirectionConstant> = {
                    '0,-1': TOP,
                    '1,-1': TOP_RIGHT,
                    '1,0': RIGHT,
                    '1,1': BOTTOM_RIGHT,
                    '0,1': BOTTOM,
                    '-1,1': BOTTOM_LEFT,
                    '-1,0': LEFT,
                    '-1,-1': TOP_LEFT,
                }
                return dirs[`${dx},${dy}`]
            },
        },
        move: stub().returns(OK),
    })

    beforeEach(() => {
        const nodes: Record<string, any> = {}
        for (const key of roads) {
            const [x, y] = key.split(',').map(Number)
            nodes[key] = {
                x,
                y,
                structures: [],
                neighbors: roads.filter((other) => {
                    const [ox, oy] = other.split(',').map(Number)
                    return other !== key && Math.max(Math.abs(ox - x), Math.abs(oy - y)) === 1
                }),
            }
        }
        ;(global as any).Memory = { rooms: { [ROOM]: {} } }
        setRoadGraph(ROOM, { nodes, obstacles: {} })
        ;(global as any).RoomPosition = class {
            constructor(public x: number, public y: number, public roomName: string) {}
        }
        stub(BuildManager, 'allRoadsBuilt').returns(true)
    })

    afterEach(() => {
        restore()
        clearRoadGraph()
    })

    it('goes around a stuck creep on the next step instead of waiting where it stands', () => {
        const hauler = creepAt('hauler', 10, 10, 2)
        const blocker = creepAt('blocker', 11, 10, 5)
        ;(global as any).Game = {
            time: 1,
            cpu: { getUsed: () => 0 },
            rooms: { [ROOM]: {} },
            creeps: { hauler, blocker },
        }
        moveTowardMinePathAvoidingStuck(hauler as any, path as any)
        expect(hauler.move.calledOnceWith(BOTTOM_RIGHT)).to.equal(true)
    })

    it('steps ahead along the path when nothing is stuck there', () => {
        const hauler = creepAt('hauler', 10, 10, 2)
        ;(global as any).Game = {
            time: 1,
            cpu: { getUsed: () => 0 },
            rooms: { [ROOM]: {} },
            creeps: { hauler },
        }
        moveTowardMinePathAvoidingStuck(hauler as any, path as any)
        expect(hauler.move.calledOnceWith(RIGHT)).to.equal(true)
    })
})
