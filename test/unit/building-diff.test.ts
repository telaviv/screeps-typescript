import { expect } from 'chai'
import * as sinon from 'sinon'
import * as roomUtils from '../../src/utils/room'
import { calculateBuildingDiff } from '../../src/surveyor'

describe('calculateBuildingDiff() in rooms we do not own', () => {
    const wall = (x: number, y: number) => ({ structureType: STRUCTURE_WALL, pos: { x, y } })
    const road = (x: number, y: number) => ({ structureType: STRUCTURE_ROAD, pos: { x, y } })
    const features = { [STRUCTURE_ROAD]: [{ x: 10, y: 10 }] } as any

    beforeEach(() => {
        ;(global as any).Game = { time: 1, cpu: { getUsed: () => 0 } }
        ;(global as any).Memory = { rooms: { W1N1: {} } }
        sinon
            .stub(roomUtils, 'getBuildableStructures')
            .returns([wall(10, 10), wall(20, 20), road(30, 30)] as any)
    })

    afterEach(() => {
        sinon.restore()
    })

    it('tears down only what stands where something is planned in a room we do not own', () => {
        const room = { name: 'W1N1', controller: { my: false } } as unknown as Room
        const diff = calculateBuildingDiff(room, features, {} as any)
        expect(diff[STRUCTURE_WALL].moveFrom).to.deep.equal([{ x: 10, y: 10 }])
        expect(diff[STRUCTURE_ROAD]).to.equal(undefined)
    })

    it('tears down everything unplanned in a base', () => {
        const room = { name: 'W1N1', controller: { my: true } } as unknown as Room
        const diff = calculateBuildingDiff(room, features, {} as any)
        expect(diff[STRUCTURE_WALL].moveFrom).to.deep.equal([
            { x: 10, y: 10 },
            { x: 20, y: 20 },
        ])
        expect(diff[STRUCTURE_ROAD].moveFrom).to.deep.equal([{ x: 30, y: 30 }])
    })
})
