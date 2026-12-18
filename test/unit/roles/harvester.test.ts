import { SinonStub, restore, stub } from 'sinon'
import { expect } from 'chai'

import roleHarvester from '../../../src/roles/harvester'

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
