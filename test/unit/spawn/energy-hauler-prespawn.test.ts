import { expect } from 'chai'

import roleEnergyHauler, { PRESPAWN_MARGIN } from '../../../src/roles/energy-hauler'
import { countLasting, countLastingEnergyHaulers } from '../../../src/spawn/strategy/rcl-2'

describe('energy hauler pre-spawning', () => {
    /** A hauler of 30 parts: it takes 90 ticks to spawn */
    const hauler = (ticksToLive: number | undefined) =>
        ({ ticksToLive, body: new Array(30).fill({ type: CARRY }) } as unknown as Creep)
    const replaceAt = 30 * CREEP_SPAWN_TIME + PRESPAWN_MARGIN

    it('counts a hauler as dying once a replacement would only just make it', () => {
        expect(roleEnergyHauler.isDying(hauler(replaceAt - 1))).to.equal(true)
        expect(roleEnergyHauler.isDying(hauler(replaceAt))).to.equal(false)
    })

    it('does not count a spawning hauler as dying', () => {
        expect(roleEnergyHauler.isDying(hauler(undefined))).to.equal(false)
    })

    it('leaves dying haulers out of the count, so their replacements spawn in time', () => {
        expect(countLastingEnergyHaulers([hauler(1200), hauler(replaceAt - 1)])).to.equal(1)
        expect(countLastingEnergyHaulers([hauler(1200), hauler(undefined)])).to.equal(2)
    })

    it('counts a rebalancer the same way, so its replacement comes before it dies', () => {
        expect(countLasting([hauler(replaceAt - 1)])).to.equal(0)
        expect(countLasting([hauler(replaceAt), hauler(undefined)])).to.equal(2)
    })
})
