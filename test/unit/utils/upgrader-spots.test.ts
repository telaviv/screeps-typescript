import { expect } from 'chai'
import { restore, stub } from 'sinon'

import * as CreepUtils from '../../../src/utils/creep'
import * as constructionFeatures from '../../../src/construction-features'
import * as labManager from '../../../src/managers/lab-manager'
import * as storageDrop from '../../../src/utils/storage-drop'
import * as virtualStorage from '../../../src/utils/virtual-storage'
import roleStaticUpgrader, {
    StaticUpgraderCreep,
    countWantedUpgraders,
} from '../../../src/roles/static-upgrader'
import { clearUpgraderSpots, getUpgraderSpots } from '../../../src/utils/upgrader-spots'
import { Position } from '../../../src/types'
import { clearAll } from '../../../src/utils/time-cache'

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * The controller of W57S37 (k) in its dead end: l are links, r roads, c a source container. The
 * tiles behind the controller link can only be reached over the planned spot at 42,9.
 */
const LEFT = 34
const TOP_ROW = 7
const MAP = ['...######....###', '......##l...####', '......lr.k######', '......rc########']

/** Tiles above the map that lead from an exit to the open tiles at its top right */
let hasNorthExit = false
const tileAt = (x: number, y: number) =>
    y < TOP_ROW && x === 44 && hasNorthExit ? '.' : MAP[y - TOP_ROW]?.[x - LEFT] ?? '#'
const isOpen = (x: number, y: number) => !'#lk'.includes(tileAt(x, y))
const rangeBetween = (a: Position, b: Position) =>
    Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y))

class TestPosition {
    constructor(public x: number, public y: number, public roomName = 'W1N1') {}
    isEqualTo(x: number, y: number) {
        return this.x === x && this.y === y
    }
    inRangeTo(x: number, y: number, range: number) {
        return rangeBetween(this, { x, y }) <= range
    }
}

describe('spots for several static upgraders', () => {
    let creeps: any[]
    let room: any
    let stored: number
    let structures: any[]
    let overflow: number[]
    let link: any
    let links: any
    let savedRoomPosition: unknown

    beforeEach(() => {
        savedRoomPosition = (global as any).RoomPosition
        ;(global as any).RoomPosition = TestPosition
        creeps = []
        hasNorthExit = false
        stored = 500000
        overflow = []
        structures = MAP.flatMap((row, dy) =>
            [...row].flatMap((tile, dx) => {
                const types: Record<string, string> = {
                    l: STRUCTURE_LINK,
                    r: STRUCTURE_ROAD,
                    c: STRUCTURE_CONTAINER,
                }
                const pos = new TestPosition(LEFT + dx, TOP_ROW + dy)
                return types[tile] ? [{ structureType: types[tile], pos }] : []
            }),
        )
        link = {
            id: 'link',
            structureType: STRUCTURE_LINK,
            pos: new TestPosition(42, 8),
            store: { getUsedCapacity: () => 800 },
        }
        room = {
            name: 'W1N1',
            memory: {},
            energyCapacityAvailable: 2300,
            controller: { id: 'controller', level: 6, pos: new TestPosition(43, 9) },
            storage: { store: { getUsedCapacity: () => stored } },
            find: () => structures,
            getTerrain: () => ({
                get: (x: number, y: number) => (tileAt(x, y) === '#' ? TERRAIN_MASK_WALL : 0),
            }),
            lookForAt: (_: string, x: number, y: number) =>
                creeps.filter((creep) => creep.pos.isEqualTo(x, y)),
        }
        links = {
            controller: { x: 42, y: 8 },
            storage: { x: 35, y: 17 },
            sourceContainers: [{ link: { x: 40, y: 9 }, container: { x: 41, y: 10 } }],
        }
        ;(global as any).Game = {
            time: 1,
            cpu: { getUsed: () => 0 },
            creeps: {},
            getObjectById: (id: string) => (id === 'link' ? link : room.controller),
        }
        clearAll()
        clearUpgraderSpots()
        stub(constructionFeatures, 'getConstructionFeatures').returns({
            extension: [{ x: 45, y: 8 }],
        } as any)
        stub(constructionFeatures, 'getCalculatedLinks').callsFake(() => links)
        stub(constructionFeatures, 'getStationaryPointsBase').returns({
            type: 'base',
            sources: { source: { x: 41, y: 10 } },
            mineral: { x: 1, y: 1 },
            controllerLink: { x: 42, y: 9 },
            storageLink: { x: 35, y: 10 },
        } as any)
        stub(virtualStorage, 'getVirtualControllerLink').callsFake(() => link)
        stub(storageDrop, 'findStorageOverflow').callsFake(() =>
            overflow.map((amount) => ({ amount } as Resource)),
        )
        stub(labManager, 'findBoostLab').returns(null)
        stub(CreepUtils, 'getCreeps').callsFake(() => creeps)
        stub(CreepUtils, 'moveToStationaryPoint').callsFake(stepTowards)
    })

    afterEach(() => {
        restore()
        clearUpgraderSpots()
        ;(global as any).RoomPosition = savedRoomPosition
    })

    /** Moves one tile along the shortest way that leads over no other creep and no taken spot */
    const stepTowards = ((pos: Position, creep: any, _: Position[], taken: Position[]) => {
        const isFree = (x: number, y: number) =>
            isOpen(x, y) &&
            !creeps.some((other) => other !== creep && other.pos.isEqualTo(x, y)) &&
            !taken.some((spot) => spot.x === x && spot.y === y)
        const seen = new Set([`${pos.x},${pos.y}`])
        const queue = [pos]
        for (const at of queue) {
            if (rangeBetween(at, creep.pos) === 1) {
                if (isFree(at.x, at.y)) {
                    creep.pos = new TestPosition(at.x, at.y)
                }
                return OK
            }
            for (const [dx, dy] of [-1, 0, 1].flatMap((x) => [-1, 0, 1].map((y) => [x, y]))) {
                const next = { x: at.x + dx, y: at.y + dy }
                if (!seen.has(`${next.x},${next.y}`) && isFree(next.x, next.y)) {
                    seen.add(`${next.x},${next.y}`)
                    queue.push(next)
                }
            }
        }
        return ERR_NO_PATH
    }) as any

    const addUpgrader = (name: string, ticksToLive = 1400) => {
        const creep = {
            name,
            room,
            ticksToLive,
            spawning: false,
            body: new Array(26).fill({ type: WORK }),
            pos: new TestPosition(36, 9),
            memory: { role: 'static-upgrader', pos: { x: 42, y: 9 }, sourceId: 'link' },
            store: { getUsedCapacity: () => 60 },
            getActiveBodyparts: () => 20,
            upgradeController: stub().returns(OK),
            withdraw: stub().returns(OK),
        }
        creeps.push(creep)
        return creep as any
    }
    const run = (ticks: number) => {
        for (let i = 0; i < ticks; i++) {
            creeps.forEach((creep) => new StaticUpgraderCreep(creep).run())
        }
    }
    const at = ({ pos }: { pos: Position }) => `${pos.x},${pos.y}`

    it('lists the deepest first, without the road and the planned extension', () => {
        expect(getUpgraderSpots(room)).to.deep.equal([
            { x: 43, y: 7 },
            { x: 43, y: 8 },
            { x: 42, y: 9 },
        ])
    })

    it('leaves out tiles that attackers can get to', () => {
        hasNorthExit = true
        const rampart = (x: number) =>
            structures.push({ structureType: STRUCTURE_RAMPART, pos: new TestPosition(x, 8) })
        rampart(43)
        expect(getUpgraderSpots(room)).to.deep.equal([
            { x: 43, y: 8 },
            { x: 42, y: 9 },
        ])
        // Without the rampart they can come in, and only the planned spot is left
        structures.pop()
        clearUpgraderSpots()
        expect(getUpgraderSpots(room)).to.deep.equal([{ x: 42, y: 9 }])
    })

    it('may use each of the three at a container', () => {
        const deepest = [
            { x: 43, y: 7 },
            { x: 43, y: 8 },
            { x: 42, y: 9 },
        ]
        link.structureType = STRUCTURE_CONTAINER
        expect(getUpgraderSpots(room)).to.deep.equal(deepest)
        // A young base has not closed its walls: the planned spot is no safer than these
        hasNorthExit = true
        clearUpgraderSpots()
        expect(getUpgraderSpots(room)).to.have.length(3)
    })

    it('fills a dead end from the back, so that nobody is shut out', () => {
        const [a, b, c] = ['a', 'b', 'c'].map((name) => {
            const creep = addUpgrader(name)
            run(10)
            return creep
        })
        expect([a, b, c].map(at)).to.deep.equal(['43,7', '43,8', '42,9'])
        // The first one goes on upgrading while it makes way for the next
        a.upgradeController.resetHistory()
        run(1)
        expect(a.upgradeController.calledOnce).to.equal(true)
    })

    it('fills the dead end when all come at once', () => {
        ;['a', 'b', 'c'].forEach((name) => addUpgrader(name))
        run(25)
        expect(creeps.map(at).sort()).to.deep.equal(['42,9', '43,7', '43,8'])
    })

    it('moves up when one dies, and lets the replacement wait outside', () => {
        const [a, b, c] = ['a', 'b', 'c'].map((name) => {
            const creep = addUpgrader(name)
            run(10)
            return creep
        })
        const d = addUpgrader('d')
        run(10)
        expect(rangeBetween(d.pos, c.pos)).to.equal(1)
        expect(at(d)).to.not.equal('42,9')
        creeps = creeps.filter((creep) => creep !== a)
        run(10)
        expect([b, c, d].map(at)).to.deep.equal(['43,7', '43,8', '42,9'])
    })

    describe('how many a room keeps', () => {
        const wanted = () => {
            clearAll()
            clearUpgraderSpots()
            return countWantedUpgraders(room)
        }

        it('is one for each time the storage holds its target of 150,000', () => {
            expect(wanted()).to.equal(3)
            stored = 449999
            expect(wanted()).to.equal(2)
            stored = 299999
            expect(wanted()).to.equal(1)
            stored = 100000
            expect(wanted()).to.equal(1)
        })

        it('is no more than there are spots', () => {
            stored = 900000
            expect(wanted()).to.equal(3)
        })

        it('is no more than the storage link can feed', () => {
            links.storage = { x: 42, y: 24 }
            expect(wanted()).to.equal(2)
        })

        /** What the last 1,000 ticks were like: energy upgraded and gained in the storage, a tick */
        const setPast = (upgraded: number, gained: number) => {
            room.memory.storageSamples = [
                [0, 0],
                [1000, gained * 1000],
            ]
            const rooms = { W1N1: { upgradeEnergy: upgraded * 1000 } }
            ;(global as any).Memory = {
                accounting: { history: [], current: { start: 0, ticks: 1000, cpu: 0, rooms } },
            }
        }

        it('is two at a container that can be fed for as long as they live', () => {
            link.structureType = STRUCTURE_CONTAINER
            link.store = { getUsedCapacity: () => 500, getCapacity: () => 2000 }
            // Two upgraders of 10 WORK use 20 a tick, or 30,000 over 1,500 ticks. The floor is 50,000
            stored = 80000
            setPast(0, 0)
            expect(wanted()).to.equal(2)
            stored = 79999
            expect(wanted()).to.equal(1)
            // It need not be there yet, when the storage gains enough
            stored = 50001
            setPast(0, 20)
            expect(wanted()).to.equal(2)
            // Or when that goes into upgrading already
            setPast(20, 0)
            expect(wanted()).to.equal(2)
            setPast(10, 0)
            expect(wanted()).to.equal(1)
            // Not when the storage loses it
            stored = 80000
            setPast(20, -21)
            expect(wanted()).to.equal(1)
            // Nor before there is a trend to go by
            delete room.memory.storageSamples
            expect(wanted()).to.equal(1)
            // Before RCL 4 there is no storage to pace by
            delete room.storage
            expect(wanted()).to.equal(2)
            link.store.getUsedCapacity = () => 499
            expect(wanted()).to.equal(1)
        })

        it('is three at a container once the storage holds twice its target', () => {
            link.structureType = STRUCTURE_CONTAINER
            link.store = { getUsedCapacity: () => 500, getCapacity: () => 2000 }
            stored = 300000
            setPast(0, 0)
            expect(wanted()).to.equal(3)
            // The haulers do not keep up with those there now
            link.store.getUsedCapacity = () => 499
            expect(wanted()).to.equal(1)
        })

        it('is more at a container without a storage, for energy that decays in its place', () => {
            link.structureType = STRUCTURE_CONTAINER
            link.store = { getUsedCapacity: () => 500, getCapacity: () => 2000 }
            delete room.storage
            // One copy of the body: 5 WORK use 5 energy a tick, which is what 5,000 loses
            room.energyCapacityAvailable = 800
            overflow = [3000, 1999]
            expect(wanted()).to.equal(2)
            overflow = [3000, 2000]
            expect(wanted()).to.equal(3)
            // No more than there are spots
            overflow = [30000]
            expect(wanted()).to.equal(3)
            // Nor while the haulers do not keep up with those there now
            link.store.getUsedCapacity = () => 499
            expect(wanted()).to.equal(1)
        })

        it('is one at RCL 8', () => {
            room.controller.level = 8
            stored = 990000
            expect(wanted()).to.equal(1)
        })

        it('counts only those that outlive the arrival of a replacement', () => {
            addUpgrader('a')
            addUpgrader('b')
            const c = addUpgrader('c')
            expect(roleStaticUpgrader.isExtraNeeded(room)).to.equal(false)
            c.ticksToLive = 50
            expect(roleStaticUpgrader.isExtraNeeded(room)).to.equal(true)
            // The room still has others, so this one does not go before everything else
            expect(roleStaticUpgrader.isNeeded(room)).to.equal(false)
        })
    })
})
