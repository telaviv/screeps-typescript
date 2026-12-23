import { expect } from 'chai'

import { calculateParts } from '../../../src/roles/wrecker'

describe('wrecker body', () => {
    const count = (capacity: number, type: BodyPartConstant) =>
        calculateParts(capacity).filter((part) => part === type).length

    it('is 25 WORK with a MOVE each at RCL 7', () => {
        expect(calculateParts(5600)).to.have.length(50)
        expect(count(5600, WORK)).to.equal(25)
        expect(count(5600, MOVE)).to.equal(25)
    })

    it('spends what a smaller base has on WORK and MOVE only', () => {
        expect(count(1800, WORK)).to.equal(12)
        expect(count(1800, MOVE)).to.equal(12)
        expect(count(1800, CARRY)).to.equal(0)
    })
})
