import { expect } from 'chai'
import { restore, stub } from 'sinon'

import * as parking from '../../../src/utils/parking'
import * as pacing from '../../../src/storage-pacing'
import RoleLogistics from '../../../src/roles/logistics'

/* eslint-disable @typescript-eslint/no-explicit-any */

describe('a builder at a construction site', () => {
    const site = { structureType: STRUCTURE_EXTENSION, pos: { x: 25, y: 25 } }

    const build = (err: ScreepsReturnCode) => {
        const creep = {
            room: {},
            pos: { findClosestByRange: () => site },
            build: stub().returns(err),
        }
        const role = new RoleLogistics(creep as any) as any
        role.getNonWallSites = () => [site]
        role.build()
    }

    beforeEach(() => {
        stub(pacing, 'getWorkInterval').returns(1)
        stub(pacing, 'isWorkTick').returns(true)
    })

    afterEach(() => restore())

    it('has the site cleared only when a creep stands on it, and makes room itself', () => {
        const clearSite = stub(parking, 'clearSite')
        const stepAside = stub(parking, 'stepAside')
        build(OK)
        expect(clearSite.called).to.equal(false)
        expect(stepAside.callCount).to.equal(1)
        build(ERR_INVALID_TARGET)
        expect(clearSite.calledOnceWith(site as any)).to.equal(true)
        expect(stepAside.callCount).to.equal(2)
    })
})
