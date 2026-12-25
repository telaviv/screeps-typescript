import { expect } from 'chai'
import { SinonStub, restore, stub } from 'sinon'

import * as constructionFeatures from '../../../src/construction-features'
import * as travel from '../../../src/utils/travel'
import * as virtualStorage from '../../../src/utils/virtual-storage'
import {
    clearSite,
    findParkingSpot,
    makeWay,
    parkOffRoad,
    stepAside,
} from '../../../src/utils/parking'

describe('parking idle creeps off the road', () => {
    let items: any[]
    let savedRoomPosition: unknown
    let storages: SinonStub

    class TestRoomPosition {
        constructor(public x: number, public y: number, public roomName: string) {}
        lookFor(type: string) {
            return items
                .filter((i) => i.type === type && i.x === this.x && i.y === this.y)
                .map((i) => i.structure ?? i.creep ?? i)
        }
        inRangeTo(pos: TestRoomPosition, range: number) {
            return Math.max(Math.abs(pos.x - this.x), Math.abs(pos.y - this.y)) <= range
        }
        getDirectionTo(target: { x: number }): DirectionConstant {
            return target.x > this.x ? RIGHT : LEFT
        }
    }

    const road = (x: number, y: number) => ({
        type: LOOK_STRUCTURES,
        x,
        y,
        structure: { structureType: STRUCTURE_ROAD },
    })
    /** Roads on every tile within 1 of 25,25, where the creep stands */
    const roadsAround = () => {
        const roads = []
        for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
                roads.push(road(25 + dx, 25 + dy))
            }
        }
        return roads
    }
    const creep = () =>
        ({
            pos: new TestRoomPosition(25, 25, 'W1N1'),
            room: {
                name: 'W1N1',
                // Only what is listed: every other tile is open plain
                lookAtArea: () => items,
            },
        } as any)

    beforeEach(() => {
        savedRoomPosition = (global as any).RoomPosition
        ;(global as any).RoomPosition = TestRoomPosition
        items = roadsAround()
        ;(global as any).Game = { time: 1, rooms: { W1N1: { name: 'W1N1', memory: {} } } }
        ;(global as any).Memory = { rooms: { W1N1: {} } }
        stub(constructionFeatures, 'getStationaryPointsBase').returns(null)
        storages = stub(virtualStorage, 'getStorageStructures').returns([])
    })

    afterEach(() => {
        restore()
        ;(global as any).RoomPosition = savedRoomPosition
    })

    it('picks the closest tile without a road', () => {
        const spot = findParkingSpot(creep())
        expect(Math.max(Math.abs(spot!.x - 25), Math.abs(spot!.y - 25))).to.equal(2)
    })

    it('skips walls, structures, creeps and construction sites, but not a lone rampart', () => {
        // Close every tile 2 away but one, which has only a rampart
        for (let dx = -2; dx <= 2; dx++) {
            for (let dy = -2; dy <= 2; dy++) {
                if (Math.max(Math.abs(dx), Math.abs(dy)) !== 2) continue
                const x = 25 + dx
                const y = 25 + dy
                if (x === 27 && y === 27) {
                    items.push({
                        type: LOOK_STRUCTURES,
                        x,
                        y,
                        structure: { structureType: STRUCTURE_RAMPART },
                    })
                    continue
                }
                const kinds = [
                    { type: LOOK_TERRAIN, terrain: 'wall' },
                    { type: LOOK_STRUCTURES, structure: { structureType: STRUCTURE_EXTENSION } },
                    { type: LOOK_CREEPS },
                    { type: LOOK_CONSTRUCTION_SITES },
                ]
                items.push({ ...kinds[(dx + dy + 8) % kinds.length], x, y })
            }
        }
        const spot = findParkingSpot(creep())
        expect([spot!.x, spot!.y]).to.deep.equal([27, 27])
    })

    it('parks on a swamp only when there is nothing else', () => {
        const swamp = (dx: number, dy: number) => ({
            type: LOOK_TERRAIN,
            terrain: 'swamp',
            x: 25 + dx,
            y: 25 + dy,
        })
        for (let dx = -5; dx <= 5; dx++) {
            for (let dy = -5; dy <= 5; dy++) {
                if (dx !== 5 || dy !== 5) items.push(swamp(dx, dy))
            }
        }
        const spot = findParkingSpot(creep())
        expect([spot!.x, spot!.y]).to.deep.equal([30, 30])

        items.push(swamp(5, 5))
        const last = findParkingSpot(creep())
        expect(Math.max(Math.abs(last!.x - 25), Math.abs(last!.y - 25))).to.equal(2)
    })

    it('parks a waiting creep in range of what it waits for', () => {
        const move = stub(travel, 'moveWithinRoom').returns(OK)
        // Without a limit the first free tile is 2 to the top left, 7 from the target
        const pos = new TestRoomPosition(30, 25, 'W1N1') as any
        parkOffRoad(creep(), { pos, range: 5 })
        const spot = move.firstCall.args[1].pos
        expect(Math.max(Math.abs(spot.x - 30), Math.abs(spot.y - 25))).to.be.at.most(5)
    })

    it('never parks on a point where a creep stands to work', () => {
        for (let dx = -2; dx <= 2; dx++) {
            for (let dy = -2; dy <= 2; dy++) {
                if (Math.max(Math.abs(dx), Math.abs(dy)) !== 2) continue
                if (dx === 2 && dy === 2) continue
                items.push(road(25 + dx, 25 + dy))
            }
        }
        restore()
        stub(constructionFeatures, 'getStationaryPointsBase').returns({
            type: 'base',
            version: '1',
            sources: { s: { x: 27, y: 27 } },
            mineral: { x: 1, y: 1 },
            controllerLink: { x: 1, y: 2 },
            storageLink: { x: 1, y: 3 },
        })
        const spot = findParkingSpot(creep())
        expect(Math.max(Math.abs(spot!.x - 25), Math.abs(spot!.y - 25))).to.equal(3)
    })

    it('moves a creep on a road to the spot', () => {
        const move = stub(travel, 'moveWithinRoom').returns(OK)
        expect(parkOffRoad(creep())).to.equal(true)
        expect(move.calledOnce).to.equal(true)
        expect(move.firstCall.args[1].range).to.equal(0)
    })

    it('takes a working creep off the road only onto a tile in range of its target', () => {
        const worker = () => ({ ...creep(), move: stub().returns(OK) })
        const target = (x: number) => ({
            pos: new TestRoomPosition(x, 25, 'W1N1') as any,
            range: 3,
        })
        // Only 24,25, on the left, has no road
        items = items.filter((i) => !(i.x === 24 && i.y === 25))

        const inRange = worker()
        stepAside(inRange, target(23))
        expect(inRange.move.calledOnceWith(LEFT)).to.equal(true)

        const outOfRange = worker()
        stepAside(outOfRange, target(28))
        expect(outOfRange.move.called).to.equal(false)
    })

    describe('next to the storage and on construction sites', () => {
        /** A creep at 25,25 that can move */
        const mover = () => ({ ...creep(), my: true, memory: {}, move: stub().returns(OK) })
        const storageAt = (x: number, y: number) =>
            storages.returns([{ pos: new TestRoomPosition(x, y, 'W1N1') }])
        const site = (x: number, y: number) =>
            ({
                type: LOOK_CONSTRUCTION_SITES,
                x,
                y,
                pos: new TestRoomPosition(x, y, 'W1N1'),
            } as any)

        beforeEach(() => {
            items = []
        })

        it('takes a working creep away from the storage, for others to get to it', () => {
            storageAt(24, 25)
            const target = { pos: new TestRoomPosition(26, 25, 'W1N1') as any, range: 3 }
            const spot = findParkingSpot(creep(), 1, target)
            expect(spot!.x).to.equal(26)
            const builder = mover()
            stepAside(builder, target)
            expect(builder.move.calledOnceWith(RIGHT)).to.equal(true)

            storageAt(23, 25)
            const farther = mover()
            stepAside(farther, target)
            expect(farther.move.called).to.equal(false)
        })

        it('takes a creep off the site a builder is refused at, once', () => {
            const blocker = mover()
            items = [site(25, 25), { type: LOOK_CREEPS, x: 25, y: 25, creep: blocker }]
            expect(makeWay(blocker)).to.equal(false)

            clearSite(site(25, 25))
            expect(makeWay(blocker)).to.equal(true)
            expect(blocker.move.calledOnce).to.equal(true)
            expect(makeWay(blocker)).to.equal(false)
        })

        it('leaves a creep alone that is off the site by then, and those of others', () => {
            const passing = mover()
            items = [{ type: LOOK_CREEPS, x: 25, y: 25, creep: passing }]
            clearSite(site(25, 25))
            expect(makeWay(passing)).to.equal(false)
            expect(passing.move.called).to.equal(false)

            const stranger = { ...mover(), my: false, memory: undefined }
            items = [{ type: LOOK_CREEPS, x: 25, y: 25, creep: stranger }]
            clearSite(site(25, 25))
        })
    })

    it('leaves a creep that is already off the road where it is', () => {
        items = []
        const move = stub(travel, 'moveWithinRoom').returns(OK)
        expect(parkOffRoad(creep())).to.equal(true)
        expect(move.called).to.equal(false)
    })
})
