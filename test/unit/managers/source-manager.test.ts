import { expect } from 'chai'
import * as sinon from 'sinon'
import SourceManager from '../../../src/managers/source-manager'
import * as constructionFeatures from '../../../src/construction-features'

describe('SourceManager', () => {
    const harvester = (roomName: string, x: number) =>
        ({
            room: { name: roomName },
            memory: { pos: { x, y: 10, roomName } },
            body: Array(11).fill({ type: WORK, hits: 100 }),
            getActiveBodyparts: (type: BodyPartConstant) => (type === WORK ? 11 : 0),
        } as unknown as Creep)

    let manager: SourceManager
    let originalRoomPosition: unknown

    beforeEach(() => {
        originalRoomPosition = (global as any).RoomPosition
        ;(global as any).RoomPosition = class {
            constructor(public x: number, public y: number, public roomName: string) {}
            isEqualTo(x: number, y: number) {
                return this.x === x && this.y === y
            }
            inRangeTo(pos: { x: number; y: number }, range: number) {
                return Math.max(Math.abs(pos.x - this.x), Math.abs(pos.y - this.y)) <= range
            }
        }
        ;(global as any).Game = { time: 1, cpu: { getUsed: () => 0 } }
        ;(global as any).Memory = { rooms: { W1N1: {}, W2N1: {} } }
        sinon.stub(constructionFeatures, 'getStationaryPoints').returns({
            sources: { src: { x: 10, y: 10 } },
        } as any)
        const source = {
            id: 'src',
            energy: 3000,
            pos: new RoomPosition(10, 11, 'W1N1'),
            room: { name: 'W1N1' },
        } as unknown as Source
        manager = SourceManager.createFromSource(source)
        sinon
            .stub(manager, 'getPositions')
            .returns([new RoomPosition(10, 10, 'W1N1'), new RoomPosition(11, 10, 'W1N1')])
        sinon.stub(manager, 'auxHarvesters').get(() => [])
    })

    afterEach(() => {
        ;(global as any).RoomPosition = originalRoomPosition
        sinon.restore()
    })

    it('lets a worker mine while the harvester is still on its way from another room', () => {
        sinon.stub(manager, 'harvesters').get(() => [harvester('W2N1', 10)])
        const pos = manager.getNextAvailableAuxHarvestPosition()
        expect(pos?.x).to.equal(11)
    })

    it('replaces the container harvester before it dies', () => {
        const withLife = (ticksToLive?: number) => {
            const creep: any = harvester('W1N1', 10)
            Object.assign(creep.memory, { role: 'harvester', source: 'src' })
            return Object.assign(creep, { ticksToLive })
        }
        const harvesters = sinon.stub(manager, 'harvesters')
        harvesters.get(() => [withLife(151)])
        expect(manager.hasContainerHarvester()).to.equal(true)
        harvesters.get(() => [withLife(150)])
        expect(manager.hasContainerHarvester()).to.equal(false)
        expect(manager.hasEnoughHarvesters()).to.equal(false)
        // The replacement counts from the moment it is spawning
        harvesters.get(() => [withLife(150), withLife(undefined)])
        expect(manager.hasContainerHarvester()).to.equal(true)
    })

    it('leaves the source to its harvester once it is in the room', () => {
        sinon.stub(manager, 'harvesters').get(() => [harvester('W1N1', 10)])
        expect(manager.getNextAvailableAuxHarvestPosition()).to.equal(null)
    })
})
