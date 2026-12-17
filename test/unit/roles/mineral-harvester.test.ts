import { expect } from 'chai'
import { SinonStub, stub } from 'sinon'
import roleMineralHarvester from '../../../src/roles/mineral-harvester'

const ROOM = 'W57S37'

describe('mineral harvester', () => {
    let harvest: SinonStub
    let originalRoomPosition: unknown

    beforeEach(() => {
        originalRoomPosition = (global as any).RoomPosition
        ;(global as any).RoomPosition = class {
            constructor(public x: number, public y: number, public roomName: string) {}
        }
        harvest = stub().returns(OK)
    })

    afterEach(() => {
        ;(global as any).RoomPosition = originalRoomPosition
    })

    /** Runs a harvester with 18 WORK parts; pass null for no container */
    const run = (freeCapacity: number | null, mineralAmount = 11374, lastHarvest?: number) => {
        ;(global as any).Game = {
            time: 100,
            cpu: { limit: 100, getUsed: () => 0 },
            getObjectById: () => ({ mineralAmount }),
        }
        const container = {
            structureType: STRUCTURE_CONTAINER,
            store: { getFreeCapacity: () => freeCapacity },
        }
        const pos = { x: 12, y: 39, roomName: ROOM }
        roleMineralHarvester.run({
            name: 'mineral-harvester',
            room: { name: ROOM },
            pos: { ...pos, lookFor: () => (freeCapacity === null ? [] : [container]) },
            memory: { pos, mineral: 'mineral', lastHarvest },
            getActiveBodyparts: () => 18,
            harvest,
        } as any)
        return harvest.called
    }

    it('harvests when the whole load fits', () => {
        expect(run(18)).to.equal(true)
    })

    it('waits when part of the load would spill', () => {
        expect(run(17)).to.equal(false)
    })

    it('takes the last of a mineral when that fits', () => {
        expect(run(5, 5)).to.equal(true)
    })

    it('harvests again as soon as the extractor has cooled down', () => {
        expect(run(2000, 11374, 95)).to.equal(false)
        expect(run(2000, 11374, 94)).to.equal(true)
    })

    it('waits when there is no container', () => {
        expect(run(null)).to.equal(false)
    })
})
