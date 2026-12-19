import { expect } from 'chai'
import { shouldUseLowerMineCapacity } from '../../../src/spawn/strategy/rcl-2'

describe('shouldUseLowerMineCapacity()', () => {
    it('waits for the reservation at a base that can reserve', () => {
        expect(shouldUseLowerMineCapacity(3, 0, 0)).to.equal(true)
        expect(shouldUseLowerMineCapacity(6, 1000, 0)).to.equal(true)
        expect(shouldUseLowerMineCapacity(6, 1001, 0)).to.equal(false)
    })

    it('does not wait for a reservation a base below RCL 3 can never make', () => {
        expect(shouldUseLowerMineCapacity(2, 0, 0)).to.equal(false)
    })

    it('still lowers capacity while energy piles up on the ground', () => {
        expect(shouldUseLowerMineCapacity(2, 0, 1000)).to.equal(true)
        expect(shouldUseLowerMineCapacity(6, 5000, 1000)).to.equal(true)
    })
})
