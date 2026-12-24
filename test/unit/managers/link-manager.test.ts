import { expect } from 'chai'
import { SinonStub, stub } from 'sinon'

import * as ConstructionFeatures from '../../../src/construction-features'
import LinkManager, {
    areSourcesLinked,
    findLinkAheadOfTurn,
    getLinkBuildOrder,
    isAtLinkedSource,
    isControllerLinkAllowed,
    isControllerLinkNext,
} from '../../../src/managers/link-manager'
import { clearAll } from '../../../src/utils/time-cache'

/* eslint-disable @typescript-eslint/no-explicit-any */

describe('link planning', () => {
    const g = global as any
    let savedRoomPosition: unknown
    let links: SinonStub
    let built: { x: number; y: number }[]

    class TestRoomPosition {
        constructor(public x: number, public y: number, public roomName: string) {}
        isEqualTo(pos: { x: number; y: number }) {
            return pos.x === this.x && pos.y === this.y
        }
    }

    const storage = { x: 25, y: 25 }
    const controller = { x: 10, y: 40 }
    const near = { x: 30, y: 25 }
    const far = { x: 45, y: 25 }
    const room = {
        name: 'W1N1',
        find: () =>
            built.map(({ x, y }) => ({
                structureType: STRUCTURE_LINK,
                pos: new TestRoomPosition(x, y, 'W1N1'),
            })),
    } as unknown as Room

    beforeEach(() => {
        savedRoomPosition = g.RoomPosition
        g.RoomPosition = TestRoomPosition
        built = []
        links = stub(ConstructionFeatures, 'getCalculatedLinks')
        plan(controller)
    })

    const plan = (controllerLink: { x: number; y: number }) =>
        links.returns({
            storage,
            controller: controllerLink,
            sourceContainers: [
                { source: 'a', container: { x: 31, y: 25 }, link: near },
                { source: 'b', container: { x: 46, y: 25 }, link: far },
            ],
        } as any)

    afterEach(() => {
        links.restore()
        g.RoomPosition = savedRoomPosition
    })

    it('builds the storage link first, then the farthest from it', () => {
        expect(getLinkBuildOrder(room)).to.deep.equal([storage, far, controller, near])
        plan({ x: 2, y: 25 })
        expect(getLinkBuildOrder(room)).to.deep.equal([storage, { x: 2, y: 25 }, far, near])
        plan({ x: 24, y: 24 })
        expect(getLinkBuildOrder(room)).to.deep.equal([storage, far, near, { x: 24, y: 24 }])
    })

    it('counts a link already built as the first, so none has to move', () => {
        built = [storage, near]
        expect(getLinkBuildOrder(room)).to.deep.equal([storage, near, far, controller])
    })

    it('has the controller wait for its link as long as its distance says', () => {
        const allowedAt = (level: number) =>
            isControllerLinkAllowed(Object.assign(Object.create(room), { controller: { level } }))
        expect([4, 5, 6, 7].map(allowedAt)).to.deep.equal([false, false, true, true])
        plan({ x: 2, y: 25 })
        expect([4, 5, 6, 7].map(allowedAt)).to.deep.equal([false, true, true, true])
        plan({ x: 24, y: 24 })
        expect([4, 5, 6, 7].map(allowedAt)).to.deep.equal([false, false, false, true])
    })

    it('keeps the controller container until its link is the next one', () => {
        plan({ x: 2, y: 25 })
        const atFive = Object.assign(Object.create(room), { controller: { level: 5 } })
        expect(isControllerLinkNext(atFive)).to.equal(false)
        built = [storage]
        expect(isControllerLinkNext(atFive)).to.equal(true)
        built = [storage, { x: 2, y: 25 }]
        expect(isControllerLinkNext(atFive)).to.equal(false)
    })

    describe('a link ahead of its turn', () => {
        const ahead = (allowed: number) => {
            const found = findLinkAheadOfTurn(room, allowed)
            return found && { link: { x: found.link.pos.x, y: found.link.pos.y }, ...found.missing }
        }

        it('is the nearest one while the storage link is missing', () => {
            built = [controller, near, far]
            expect(ahead(3)).to.deep.equal({ link: near, ...storage })
        })

        it('is none while the controller link is missing: a container stands in for it', () => {
            built = [storage, near, far]
            expect(ahead(3)).to.equal(null)
        })

        it('is none while the room may build another link', () => {
            built = [storage, near, far]
            expect(ahead(4)).to.equal(null)
        })

        it('is none once the links are the first in the order', () => {
            built = [storage, far, controller]
            expect(ahead(3)).to.equal(null)
            built = [storage, near]
            expect(ahead(2)).to.equal(null)
        })

        it('is none without a plan', () => {
            built = [storage, near, far]
            links.returns(null)
            expect(ahead(3)).to.equal(null)
        })
    })

    it('knows what lies at a linked source, in the base only', () => {
        built = [far]
        g.Game = { ...g.Game, rooms: { W1N1: room } }
        const at = (x: number, y: number, name = 'W1N1') =>
            isAtLinkedSource({ pos: new TestRoomPosition(x, y, name) as any }, 'W1N1')
        expect(at(46, 25)).to.equal(true)
        expect(at(31, 25)).to.equal(false)
        expect(at(46, 25, 'W2N1')).to.equal(false)
    })

    it('wants a rebalancer until every source has its link', () => {
        built = [storage, far, controller]
        expect(areSourcesLinked(room)).to.equal(false)
        built = [storage, far, controller, near]
        expect(areSourcesLinked(room)).to.equal(true)
    })

    it('does not take a base without a plan for a linked one', () => {
        links.returns(null)
        expect(areSourcesLinked(room)).to.equal(false)
    })
})

describe('LinkManager feeding the controller link from the storage', () => {
    const g = global as any
    let stored: number
    const upgrader: any = { room: { name: 'W1N1' }, memory: { role: 'static-upgrader' } }

    const room = {
        name: 'W1N1',
        controller: { level: 6 },
        get storage() {
            return { store: { getUsedCapacity: () => stored } }
        },
    }

    const makeLink = (energy: number, cooldown = 0) =>
        ({
            id: `link${energy}`,
            room,
            cooldown,
            store: { getUsedCapacity: () => energy, getFreeCapacity: () => 800 - energy },
            transferEnergy: stub().returns(OK),
        } as any)

    beforeEach(() => {
        stored = 200000
        upgrader.body = [{ type: WORK }]
        g.Game = { ...g.Game, creeps: { upgrader } }
        clearAll()
    })

    it('sends what the storage link holds while the controller link runs low', () => {
        const storageLink = makeLink(450)
        const controllerLink = makeLink(300)
        new LinkManager(storageLink, controllerLink, []).run()
        expect(storageLink.transferEnergy.calledOnceWith(controllerLink, 450)).to.equal(true)
    })

    it('sends no more than fits next to what the sources sent this tick', () => {
        const storageLink = makeLink(750)
        const controllerLink = makeLink(300)
        const sourceLink = makeLink(100)
        new LinkManager(storageLink, controllerLink, [sourceLink]).run()
        expect(sourceLink.transferEnergy.calledOnceWith(controllerLink)).to.equal(true)
        expect(storageLink.transferEnergy.calledOnceWith(controllerLink, 400)).to.equal(true)
    })

    it('leaves the storage its energy below the target', () => {
        stored = 100000
        const storageLink = makeLink(450)
        new LinkManager(storageLink, makeLink(300), [makeLink(0)]).run()
        expect(storageLink.transferEnergy.called).to.equal(false)
    })

    it('feeds it down to the floor when no source has a link', () => {
        stored = 60000
        const storageLink = makeLink(450)
        new LinkManager(storageLink, makeLink(300), []).run()
        expect(storageLink.transferEnergy.called).to.equal(true)
        stored = 50000
        const atFloor = makeLink(450)
        new LinkManager(atFloor, makeLink(300), []).run()
        expect(atFloor.transferEnergy.called).to.equal(false)
    })

    it('feeds a boosted upgrader for as long as the storage has energy', () => {
        const feeds = (energy: number) => {
            stored = energy
            const storageLink = makeLink(450)
            new LinkManager(storageLink, makeLink(300), [makeLink(0)]).run()
            return storageLink.transferEnergy.called
        }
        expect(feeds(1000)).to.equal(false)
        upgrader.body[0].boost = 'GH'
        clearAll()
        expect(feeds(1000)).to.equal(true)
        expect(feeds(0)).to.equal(false)
    })

    it('waits while the controller link has plenty, or the storage link cools down', () => {
        const storageLink = makeLink(450)
        new LinkManager(storageLink, makeLink(500), []).run()
        expect(storageLink.transferEnergy.called).to.equal(false)
        const cooling = makeLink(450, 3)
        new LinkManager(cooling, makeLink(300), []).run()
        expect(cooling.transferEnergy.called).to.equal(false)
    })
})
