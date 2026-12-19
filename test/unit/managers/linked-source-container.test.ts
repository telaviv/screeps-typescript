import { expect } from 'chai'
import { SinonStub, stub } from 'sinon'

import * as ConstructionFeatures from '../../../src/construction-features'
import { isLinkedSourceContainer } from '../../../src/managers/link-manager'

describe('isLinkedSourceContainer', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const g = global as any
    let links: SinonStub
    let savedRoomPosition: unknown
    let builtLinks: { x: number; y: number }[]

    class TestRoomPosition {
        constructor(public x: number, public y: number, public roomName: string) {}
        isEqualTo(pos: { x: number; y: number }) {
            return pos.x === this.x && pos.y === this.y
        }
    }

    const room = {
        name: 'W1N1',
        find: () =>
            builtLinks.map(({ x, y }) => ({
                structureType: STRUCTURE_LINK,
                pos: new TestRoomPosition(x, y, 'W1N1'),
            })),
    } as unknown as Room

    beforeEach(() => {
        savedRoomPosition = g.RoomPosition
        g.RoomPosition = TestRoomPosition
        builtLinks = []
        links = stub(ConstructionFeatures, 'getCalculatedLinks').returns({
            sourceContainers: [
                { source: 'a', container: { x: 10, y: 10 }, link: { x: 11, y: 11 } },
                { source: 'b', container: { x: 30, y: 30 }, link: { x: 31, y: 31 } },
            ],
        } as any)
    })

    afterEach(() => {
        links.restore()
        g.RoomPosition = savedRoomPosition
    })

    it('is true for a source container whose link is built', () => {
        builtLinks = [{ x: 11, y: 11 }]
        expect(isLinkedSourceContainer(room, { x: 10, y: 10 })).to.equal(true)
    })

    it('is false while the link is only planned', () => {
        builtLinks = [{ x: 11, y: 11 }]
        expect(isLinkedSourceContainer(room, { x: 30, y: 30 })).to.equal(false)
    })

    it('is false for other containers', () => {
        builtLinks = [{ x: 11, y: 11 }]
        expect(isLinkedSourceContainer(room, { x: 20, y: 20 })).to.equal(false)
    })
})
