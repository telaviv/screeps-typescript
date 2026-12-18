import { expect } from 'chai'
import { SinonStub, restore, stub } from 'sinon'
import * as cartographer from 'screeps-cartographer'
import { MinePathEntry } from '../../../src/construction-features'
import { MatrixCacheManager } from '../../../src/matrix-cache'
import { moveTowardMinePath } from '../../../src/utils/travel'

describe('moveTowardMinePath', () => {
    let moveTo: SinonStub
    let originalRoomPosition: unknown

    const path: MinePathEntry[] = [
        { roomName: 'W57S37', x: 34, y: 19, dx: -1, dy: -1, direction: TOP_LEFT },
        { roomName: 'W57S37', x: 33, y: 18, dx: -1, dy: 1, direction: BOTTOM_LEFT },
        { roomName: 'W57S37', x: 32, y: 19, dx: -1, dy: 0, direction: LEFT },
        { roomName: 'W58S37', x: 49, y: 20, dx: -1, dy: 0, direction: LEFT },
    ]

    beforeEach(() => {
        ;(global as any).Game = {
            time: 1000,
            cpu: { limit: 100, getUsed: () => 0 },
            rooms: {},
            creeps: {},
        }
        ;(global as any).Memory = { rooms: {}, creeps: {} }
        originalRoomPosition = (global as any).RoomPosition
        ;(global as any).RoomPosition = class {
            constructor(public x: number, public y: number, public roomName: string) {}
        }
        moveTo = stub(cartographer, 'moveTo').returns(OK)
        stub(MatrixCacheManager, 'getRoomMatrix').returns({} as CostMatrix)
    })

    afterEach(() => {
        restore()
        ;(global as any).RoomPosition = originalRoomPosition
    })

    it('heads for any step of the path in the room, not only the first one', () => {
        // The first step is next to storage, where workers often stand
        const creep = {
            name: 'harvester',
            pos: new RoomPosition(24, 24, 'W57S37'),
            room: { name: 'W57S37' },
            memory: {},
            fatigue: 0,
            body: [{ type: MOVE }, { type: WORK }],
            getActiveBodyparts: (type: BodyPartConstant) => (type === MOVE ? 1 : 1),
        } as unknown as Creep

        expect(moveTowardMinePath(creep, path)).to.equal(OK)

        const targets = moveTo.firstCall.args[1] as { pos: RoomPosition; range: number }[]
        expect(targets.map((t) => `${t.pos.x},${t.pos.y},${t.range}`)).to.deep.equal([
            '34,19,0',
            '33,18,0',
            '32,19,0',
        ])
    })
})
