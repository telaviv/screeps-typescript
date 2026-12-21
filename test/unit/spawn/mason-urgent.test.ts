import { expect } from 'chai'
import { isMasonUrgent } from '../../../src/spawn/strategy/rcl-2'

describe('isMasonUrgent()', () => {
    /** An RCL 6 room, where a rampart below 100k hits is fragile */
    const roomWith = (rampartHits: number[], sites: string[] = []) => {
        const room: any = { controller: { level: 6 } }
        const ramparts = rampartHits.map((hits) => ({
            structureType: STRUCTURE_RAMPART,
            hits,
            hitsMax: 10000000,
            pos: { x: 25, y: 25 },
            room,
        }))
        const siteObjects = sites.map((structureType) => ({ structureType }))
        room.find = (type: number, opts?: { filter: (o: unknown) => boolean }) => {
            const all: unknown[] = type === FIND_STRUCTURES ? ramparts : siteObjects
            return opts ? all.filter(opts.filter) : all
        }
        return room as Room
    }

    beforeEach(() => {
        ;(global as any).Game = { time: 1, cpu: { getUsed: () => 0 } }
    })

    it('is not urgent when every rampart is above the fragile limit', () => {
        expect(isMasonUrgent(roomWith([140000, 185000]))).to.equal(false)
    })

    it('is urgent when a rampart is below the fragile limit', () => {
        expect(isMasonUrgent(roomWith([140000, 99000]))).to.equal(true)
    })

    it('is urgent when a rampart is waiting to be built', () => {
        expect(isMasonUrgent(roomWith([140000], [STRUCTURE_RAMPART]))).to.equal(true)
    })

    it('is not urgent for a construction site that is not a wall', () => {
        expect(isMasonUrgent(roomWith([140000], [STRUCTURE_ROAD]))).to.equal(false)
    })
})
