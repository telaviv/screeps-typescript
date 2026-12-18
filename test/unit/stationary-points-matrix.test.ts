import { expect } from 'chai'
import { restore, stub } from 'sinon'

// Loaded first: it declares the RoomMemory.scout type that the modules below rely on
import '../../src/managers/scout-manager'
import * as constructionFeatures from '../../src/construction-features'
import { MatrixCacheManager } from '../../src/matrix-cache'

const ROOM = 'W58S33'
const CONTROLLER_LINK = { x: 17, y: 32 }
const SOURCE = { x: 28, y: 17 }

/** Only what addObstacles uses */
class FakeCostMatrix {
    private costs: Record<string, number> = {}
    get(x: number, y: number): number {
        return this.costs[`${x},${y}`] ?? 0
    }
    set(x: number, y: number, cost: number): void {
        this.costs[`${x},${y}`] = cost
    }
    clone(): FakeCostMatrix {
        return this
    }
}

describe('stationary points in cost matrices', () => {
    const costAt = (
        pos: { x: number; y: number },
        type: 'base' | 'mine',
        controller?: { my: boolean },
    ) => {
        const room = { name: ROOM, controller, memory: {}, find: () => [] }
        ;(global as any).Game = {
            time: 1,
            cpu: { limit: 100, getUsed: () => 0 },
            rooms: { [ROOM]: room },
        }
        stub(constructionFeatures, 'getStationaryPoints').returns({
            type,
            sources: { source: SOURCE },
            controllerLink: CONTROLLER_LINK,
            storageLink: { x: 33, y: 25 },
        } as any)
        const matrix = new MatrixCacheManager(ROOM).addObstacles(new FakeCostMatrix() as any)
        return matrix.get(pos.x, pos.y)
    }

    afterEach(() => restore())

    it('lets a claimer reach the controller of a base that is only planned', () => {
        expect(costAt(CONTROLLER_LINK, 'base', { my: false })).to.equal(0)
    })

    it('keeps them clear in a base that is owned', () => {
        expect(costAt(CONTROLLER_LINK, 'base', { my: true })).to.equal(255)
    })

    it('keeps harvester positions clear in mines', () => {
        expect(costAt(SOURCE, 'mine', { my: false })).to.equal(255)
    })
})
