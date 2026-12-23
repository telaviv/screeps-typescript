import { SinonStub, restore, stub } from 'sinon'
import { expect } from 'chai'

import * as CreepUtils from '../../../src/utils/creep'
import * as features from '../../../src/construction-features'
import * as parking from '../../../src/utils/parking'
import * as spawnUtils from '../../../src/utils/spawn'
import BuildManager from '../../../src/managers/build-manager'
import { ROAD_STUCK_THRESHOLD } from '../../../src/constants'
import roleHarvester, { calculateParts } from '../../../src/roles/harvester'

const ROOM = 'W57S36'

describe('harvester while its container is missing', () => {
    let build: SinonStub
    let harvest: SinonStub
    let originalRoomPosition: unknown

    const run = (energy: number) => {
        const pos = { x: 30, y: 14, roomName: ROOM }
        const parts: Record<string, number> = { [WORK]: 6, [CARRY]: 1 }
        const site = { my: true, structureType: STRUCTURE_CONTAINER }
        const lookFor = (type: string) => (type === LOOK_CONSTRUCTION_SITES ? [site] : [])
        ;(global as any).RoomPosition = class {
            x = pos.x
            y = pos.y
            roomName = ROOM
            lookFor = lookFor
        }
        const source = { energy: 3000, ticksToRegeneration: 300 }
        ;(global as any).Game = {
            time: 1,
            cpu: { getUsed: () => 0 },
            getObjectById: () => source,
            rooms: {},
        }
        roleHarvester.run({
            name: 'harvester',
            room: { name: ROOM },
            pos: { ...pos, lookFor, findClosestByRange: () => null },
            memory: { role: 'harvester', pos, source: 'source', tasks: [] },
            store: {
                getUsedCapacity: () => energy,
                getFreeCapacity: () => 50 - energy,
                getCapacity: () => 50,
            },
            getActiveBodyparts: (part: string) => parts[part] ?? 0,
            build,
            harvest,
        } as any)
    }

    beforeEach(() => {
        originalRoomPosition = (global as any).RoomPosition
        build = stub().returns(OK)
        harvest = stub().returns(OK)
    })

    afterEach(() => {
        restore()
        ;(global as any).RoomPosition = originalRoomPosition
    })

    it('goes on harvesting, and leaves the building to others', () => {
        run(50)
        expect(build.called).to.equal(false)
        expect(harvest.called).to.equal(true)
    })
})

describe('harvester arriving before the old one dies', () => {
    let originalRoomPosition: unknown
    let park: SinonStub

    beforeEach(() => {
        originalRoomPosition = (global as any).RoomPosition
    })

    afterEach(() => {
        restore()
        ;(global as any).RoomPosition = originalRoomPosition
    })

    /** Whether it walks to its spot from this many tiles away, with these creeps on the spot */
    const moves = (distance: number, onSpot: string[]): boolean => {
        ;(global as any).RoomPosition = class {
            constructor(public x: number, public y: number, public roomName: string) {}
            lookFor = () => onSpot.map((role) => ({ my: true, memory: { role } }))
        }
        const move = stub(CreepUtils, 'moveToStationaryPoint').returns(OK)
        park = stub(parking, 'parkOffRoad').returns(true)
        roleHarvester.run({
            name: 'harvester',
            room: { name: ROOM },
            pos: {
                x: 30 - distance,
                y: 14,
                roomName: ROOM,
                inRangeTo: (_: unknown, range: number) => distance <= range,
            },
            memory: { role: 'harvester', pos: { x: 30, y: 14, roomName: ROOM }, tasks: [] },
        } as any)
        return move.called
    }

    // Two away as well: if it only waited next to the spot, it would leave a parking tile again
    for (const distance of [1, 2]) {
        it(`waits off the road ${distance} from the spot while the old one is on it`, () => {
            expect(moves(distance, ['harvester'])).to.equal(false)
            const [, near] = park.firstCall.args
            expect([near.pos.x, near.pos.y, near.range]).to.deep.equal([30, 14, 2])
        })
    }

    it('walks up to it, and takes it once the old one is gone', () => {
        expect(moves(3, ['harvester'])).to.equal(true)
        restore()
        expect(moves(1, [])).to.equal(true)
        restore()
        expect(moves(2, [])).to.equal(true)
        expect(park.called).to.equal(false)
    })

    it('does not wait for another creep passing over it', () => {
        expect(moves(1, ['energy-hauler'])).to.equal(true)
    })
})

describe('harvester walking to its mine', () => {
    // The end of a road into the mine: the spot is at 16,14, next to its last tile
    const road = [9, 10, 11, 12, 13, 14, 15].map((x) => ({ x, y: 14, roomName: ROOM }))
    const base = { x: 48, y: 14, roomName: 'W57S37' }
    let originalRoomPosition: unknown
    let search: SinonStub
    let allRoadsBuilt: SinonStub

    beforeEach(() => {
        originalRoomPosition = (global as any).RoomPosition
        ;(global as any).RoomPosition = class {
            constructor(public x: number, public y: number, public roomName: string) {}
            // Haulers are all over the road
            lookFor = () => [{ my: true, memory: { role: 'remote-hauler' } }]
        }
        ;(global as any).Game = {
            time: 1,
            cpu: { getUsed: () => 0 },
            rooms: { [ROOM]: {} },
        }
        allRoadsBuilt = stub(BuildManager, 'allRoadsBuilt')
        search = stub(CreepUtils, 'moveToStationaryPoint').returns(OK)
        stub(features, 'getMinePaths').returns({
            [`storage:source-${ROOM}-source`]: [base, ...road],
        } as any)
    })

    afterEach(() => {
        restore()
        ;(global as any).RoomPosition = originalRoomPosition
    })

    /** The tile it steps to from this one, or null when it searches for a path */
    const step = (x: number, memory = {}, roadsBuilt = true): string | null => {
        allRoadsBuilt.returns(roadsBuilt)
        const move = stub().returns(OK)
        roleHarvester.run({
            name: 'harvester',
            room: { name: ROOM },
            fatigue: 0,
            pos: {
                x,
                y: 14,
                roomName: ROOM,
                inRangeTo: (to: any, range: number) => Math.abs(to.x - x) <= range,
                getDirectionTo: (toX: number, toY: number) => `${toX},${toY}`,
            },
            memory: {
                role: 'harvester',
                pos: { x: 16, y: 14, roomName: ROOM },
                source: 'source',
                tasks: [],
                ...memory,
            },
            move,
        } as any)
        expect(move.called).to.equal(!search.called)
        return move.called ? move.firstCall.args[0] : null
    }

    it('stays on the road behind the haulers', () => {
        expect(step(9)).to.equal('10,14')
        expect(step(13)).to.equal('14,14')
    })

    it('goes around a creep that holds it up', () => {
        const waited = (ticks: number) => ({ _dlPos: `11,14,${ROOM}`, _dlWait: ticks })
        expect(step(11, waited(ROAD_STUCK_THRESHOLD - 1))).to.equal('12,14')
        expect(step(11, waited(ROAD_STUCK_THRESHOLD))).to.equal(null)
    })

    it('leaves the road at its spot, where haulers load', () => {
        expect(step(14)).to.equal(null)
    })

    it('searches for a path while the road is not built', () => {
        expect(step(9, {}, false)).to.equal(null)
    })
})

describe('harvester body', () => {
    const countParts = (capacity: number, { roadsBuilt = false, inMine = true } = {}) => {
        const parts = calculateParts(capacity, roadsBuilt, inMine)
        return [WORK, CARRY, MOVE].map((type) => parts.filter((part) => part === type).length)
    }

    it('can repair its container in a mine from the extensions of RCL 2 on', () => {
        for (let capacity = 550; capacity <= 1300; capacity += 50) {
            expect(countParts(capacity)[1], `${capacity} energy`).to.equal(1)
            expect(
                countParts(capacity, { roadsBuilt: true })[1],
                `${capacity} energy, roads`,
            ).to.equal(1)
        }
    })

    it('grows with the extensions', () => {
        expect(countParts(550)).to.deep.equal([3, 1, 3])
        expect(countParts(650)).to.deep.equal([4, 1, 4])
        expect(countParts(800)).to.deep.equal([5, 1, 5])
        expect(countParts(800, { roadsBuilt: true })).to.deep.equal([6, 1, 3])
    })

    it('has no CARRY part for a new base that another base helps', () => {
        const spawnCreep = stub(spawnUtils, 'spawnCreep').returns(OK)
        const spawn = { room: { name: 'W57S37', energyAvailable: 800 } } as any
        const pos = { x: 1, y: 1, roomName: 'W57S41' } as any
        const countCarry = () => spawnCreep.lastCall.args[1].filter((part) => part === CARRY).length

        roleHarvester.create(spawn, 'source' as any, pos, { rescue: true })
        expect(countCarry()).to.equal(0)
        roleHarvester.create(spawn, 'source' as any, pos, { capacity: 800, inMine: true })
        expect(countCarry()).to.equal(1)
        restore()
    })

    it('keeps its WORK parts in a base', () => {
        expect(countParts(600, { inMine: false })).to.deep.equal([4, 0, 4])
        expect(countParts(800, { inMine: false })).to.deep.equal([5, 0, 5])
        expect(countParts(950, { inMine: false })).to.deep.equal([6, 1, 6])
    })

    it('is all WORK and MOVE when there is hardly any energy', () => {
        expect(countParts(300)).to.deep.equal([2, 0, 2])
    })
})
