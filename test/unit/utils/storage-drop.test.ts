import { expect } from 'chai'
import { restore, stub } from 'sinon'

import * as constructionFeatures from '../../../src/construction-features'
import { findStorageOverflow } from '../../../src/utils/storage-drop'

/* eslint-disable @typescript-eslint/no-explicit-any */

describe('findStorageOverflow', () => {
    const g = global as any
    const saved = g.RoomPosition

    beforeEach(() => {
        g.RoomPosition = class {
            constructor(public x: number, public y: number, public roomName: string) {}
        }
        stub(constructionFeatures, 'getConstructionFeatures').returns({
            storage: [{ x: 16, y: 15 }],
        } as any)
    })

    afterEach(() => {
        restore()
        g.RoomPosition = saved
    })

    it('finds the energy next to the storage tile, not elsewhere and not minerals', () => {
        const drop = (x: number, y: number, resourceType: string = RESOURCE_ENERGY) => ({
            resourceType,
            pos: {
                inRangeTo: (pos: any, range: number) =>
                    Math.max(Math.abs(pos.x - x), Math.abs(pos.y - y)) <= range,
            },
        })
        const drops = [drop(15, 15), drop(17, 16), drop(18, 33), drop(16, 16, 'H')]
        const room: any = { name: 'W1N1', find: (_: any, opts: any) => drops.filter(opts.filter) }
        expect(findStorageOverflow(room)).to.deep.equal([drops[0], drops[1]])
    })
})
