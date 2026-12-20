import { expect } from 'chai'
import { isClaimBlacklisted } from '../../src/claim-blacklist'

describe('claim blacklist', () => {
    it("leaves Eltee's region to them", () => {
        expect(isClaimBlacklisted('W54S42')).to.equal(true)
        expect(isClaimBlacklisted('W54S41')).to.equal(true)
    })

    it('allows rooms not on it', () => {
        expect(isClaimBlacklisted('W52S38')).to.equal(false)
    })
})
