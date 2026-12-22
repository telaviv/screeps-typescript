import { SinonStub, restore, stub } from 'sinon'
import { expect } from 'chai'

import * as CreepUtils from '../../../src/utils/creep'
import * as spawnUtils from '../../../src/utils/spawn'
import roleHarvester, { calculateParts } from '../../../src/roles/harvester'

const ROOM = 'W57S36'

describe('harvester container building', () => {
    let build: SinonStub
    let harvest: SinonStub
    let built: boolean
    let energyInSource: number
    let originalRoomPosition: unknown
    let site: unknown

    const run = (energy: number, carryParts = 1) => {
        const pos = { x: 30, y: 14, roomName: ROOM }
        const parts: Record<string, number> = { [WORK]: 6, [CARRY]: carryParts }
        const lookFor = (type: string) => {
            if (type === LOOK_CONSTRUCTION_SITES) {
                return built ? [] : [site]
            }
            if (type === LOOK_STRUCTURES && built) {
                return [{ structureType: STRUCTURE_CONTAINER, hits: 1, hitsMax: 1 }]
            }
            return []
        }
        ;(global as any).RoomPosition = class {
            x = pos.x
            y = pos.y
            roomName = ROOM
            lookFor = lookFor
        }
        const source = { energy: energyInSource, ticksToRegeneration: 300 }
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
                getFreeCapacity: () => carryParts * 50 - energy,
                getCapacity: () => carryParts * 50,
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
        built = false
        energyInSource = 3000
        site = { my: true, structureType: STRUCTURE_CONTAINER }
    })

    afterEach(() => {
        restore()
        ;(global as any).RoomPosition = originalRoomPosition
    })

    it('builds the missing container it stands on', () => {
        run(50)
        expect(build.calledOnceWith(site)).to.equal(true)
        expect(harvest.called).to.equal(false)
    })

    it('harvests until it can build at full power', () => {
        run(29)
        expect(build.called).to.equal(false)
        expect(harvest.called).to.equal(true)
    })

    it('only harvests once the container is there', () => {
        built = true
        run(50)
        expect(build.called).to.equal(false)
        expect(harvest.called).to.equal(true)
    })

    it('only harvests when it cannot carry energy', () => {
        run(0, 0)
        expect(build.called).to.equal(false)
        expect(harvest.called).to.equal(true)
    })
})

describe('harvester arriving before the old one dies', () => {
    let originalRoomPosition: unknown

    beforeEach(() => (originalRoomPosition = (global as any).RoomPosition))

    afterEach(() => {
        restore()
        ;(global as any).RoomPosition = originalRoomPosition
    })

    const moves = (near: boolean, onSpot: string[]): boolean => {
        ;(global as any).RoomPosition = class {
            constructor(public x: number, public y: number, public roomName: string) {}
            lookFor = () => onSpot.map((role) => ({ my: true, memory: { role } }))
        }
        const move = stub(CreepUtils, 'moveToStationaryPoint').returns(OK)
        roleHarvester.run({
            name: 'harvester',
            room: { name: ROOM },
            pos: { x: 29, y: 14, roomName: ROOM, inRangeTo: () => near },
            memory: { role: 'harvester', pos: { x: 30, y: 14, roomName: ROOM }, tasks: [] },
        } as any)
        return move.called
    }

    it('waits next to the spot while the old one is on it', () => {
        expect(moves(true, ['harvester'])).to.equal(false)
    })

    it('walks up to it, and takes it once the old one is gone', () => {
        expect(moves(false, ['harvester'])).to.equal(true)
        restore()
        expect(moves(true, [])).to.equal(true)
    })

    it('does not wait for another creep passing over it', () => {
        expect(moves(true, ['energy-hauler'])).to.equal(true)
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
