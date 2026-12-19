import { expect } from 'chai'
import * as sinon from 'sinon'
import * as roomUtils from '../../src/utils/room'
import * as constructionFeatures from '../../src/construction-features'
import { calculateBuildingDiff, calculateRoomMovement } from '../../src/surveyor'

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

describe('calculateRoomMovement()', () => {
    const features = { [STRUCTURE_ROAD]: [{ x: 10, y: 10 }] } as any
    let featuresV3: Record<string, any>

    const room = (name: string, controller: any) => ({ name, controller } as unknown as Room)

    beforeEach(() => {
        featuresV3 = {
            W1N1: { type: 'base', movement: null },
            W2N2: { type: 'base', movement: null },
        }
        ;(global as any).Game = {
            time: 1,
            cpu: { getUsed: () => 0 },
            rooms: {
                W1N1: room('W1N1', { my: false, owner: { username: 'enemy' } }),
                W2N2: room('W2N2', { my: false }),
            },
        }
        ;(global as any).Memory = { rooms: { W1N1: {}, W2N2: {} } }
        sinon
            .stub(constructionFeatures, 'getConstructionFeaturesV3')
            .callsFake((r: any) => featuresV3[r.name])
        sinon.stub(constructionFeatures, 'getConstructionFeatures').returns(features)
        sinon.stub(roomUtils, 'getBuildableStructures').returns([] as any)
    })

    afterEach(() => {
        sinon.restore()
    })

    it('leaves out rooms another player owns', () => {
        calculateRoomMovement()
        expect(featuresV3.W1N1.movement).to.equal(null)
        expect(featuresV3.W2N2.movement).to.not.equal(null)
    })
})
