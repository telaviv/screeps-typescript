import { expect } from 'chai'
import { stub } from 'sinon'

import BuildManager from '../../../src/managers/build-manager'
import { clearAll } from '../../../src/utils/time-cache'

/* eslint-disable @typescript-eslint/no-explicit-any */

describe('BuildManager placing rampart sites', () => {
    const LINK = { x: 20, y: 20 }
    const BESIDE = { x: 21, y: 20 }

    /** Asks for a rampart site while the link under the first one is still being built */
    const placeRampart = (planned: { x: number; y: number }[]) => {
        clearAll()
        ;(global as any).Game = { time: 1, cpu: { getUsed: () => 0 }, rooms: {} }
        ;(global as any).RoomPosition = class {
            constructor(public x: number, public y: number, public roomName: string) {}
        }
        const linkSite = {
            structureType: STRUCTURE_LINK,
            pos: { ...LINK, isEqualTo: (x: number, y: number) => x === LINK.x && y === LINK.y },
        }
        const createConstructionSite = stub().returns(OK)
        const room = {
            name: 'W1N1',
            memory: {},
            controller: { level: 6 },
            find: (type: number, opts?: { filter?: (site: any) => boolean }) =>
                type === FIND_CONSTRUCTION_SITES || type === FIND_MY_CONSTRUCTION_SITES
                    ? [linkSite].filter((site) =>
                          typeof opts?.filter === 'function' ? opts.filter(site) : true,
                      )
                    : [],
            createConstructionSite,
        }
        Game.rooms.W1N1 = room as any
        const manager = new BuildManager(
            room as any,
            { type: 'base', features: { rampart: planned } } as any,
        ) as any
        manager.ensureWallSite()
        return createConstructionSite.args.map(([{ x, y }, type]) => `${type} ${x},${y}`)
    }

    it('goes on to the next tile while a building goes up on the first', () => {
        expect(placeRampart([LINK, BESIDE])).to.deep.equal(['rampart 21,20'])
    })

    it('waits when there is no other', () => {
        expect(placeRampart([LINK])).to.deep.equal([])
    })
})
