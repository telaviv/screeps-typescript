import { expect } from 'chai'
import { SinonStub, restore, stub } from 'sinon'

import * as constructionFeatures from '../../src/construction-features'
import DefenseDepartment from '../../src/defense-department'
import { runTower } from '../../src/tower'
import { isTurn } from '../../src/utils/stagger'

const ROOM = 'W57S41'

/* eslint-disable @typescript-eslint/no-explicit-any */

describe('a tower', () => {
    let hostile: unknown
    let tower: any

    const run = (energy: number) => {
        tower = {
            room: { name: ROOM, find: () => [] },
            store: { energy },
            pos: {
                findClosestByRange: (type: number) =>
                    type === FIND_HOSTILE_CREEPS ? hostile : { structureType: STRUCTURE_ROAD },
            },
            attack: stub(),
            repair: stub(),
        }
        runTower(tower)
    }

    beforeEach(() => {
        hostile = null
        ;(global as any).Game = { time: 100, cpu: { getUsed: () => 0 } }
        // The tick on which this room's towers look for repairs
        while (!isTurn(ROOM, 5)) Game.time++
        stub(DefenseDepartment.prototype, 'hasOverwhelmingHealing').returns(false)
        stub(constructionFeatures, 'isMarkedForTeardown').returns(false)
    })

    afterEach(() => restore())

    it('repairs roads with at least half its energy', () => {
        run(500)
        expect((tower.repair as SinonStub).calledOnce).to.equal(true)
    })

    it('keeps the other half for hostiles', () => {
        run(499)
        expect((tower.repair as SinonStub).called).to.equal(false)
        hostile = {}
        run(499)
        expect((tower.attack as SinonStub).calledOnceWith(hostile)).to.equal(true)
    })
})
