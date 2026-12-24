import { restore, stub } from 'sinon'

import * as Logger from '../../src/utils/logger'
import * as labManager from '../../src/managers/lab-manager'
import * as labTrades from '../../src/managers/lab-trades'
import { TICKS_PER_DAY, makeRealMarket } from '../unit/managers/market-model'
import { DEPOSIT_SIZE, simulateLabs } from '../unit/managers/lab-simulation'

/* eslint-disable @typescript-eslint/no-explicit-any, no-console */

/**
 * Runs the labs of a base against 14 days of the real market: yarn simulate-labs. Not a test, so
 * it is not in the suite. Set these in the environment to compare settings, one run for each:
 * - DAYS (14), SEED (1): how long, and which random market
 * - WAIT (100): the most ticks the hauler is busy with other work between two trips
 * - HYDROGEN (3), LEFT (70000): what the base mines a tick, and what is left in the deposit
 * - LABS (3), WORK (20): labs of the base, and WORK parts of its upgrader
 * - DEAL_PRICE, DEAL_STOCK, BATCH_SIZE, MAX_BATCH_SIZE: instead of the values in the code
 * - TRACE=1: also lists every batch and trade
 */
const env = process.env

/** Changes an exported constant for this run */
function override(module: any, name: string): void {
    if (env[name]) {
        module[name] = Number(env[name])
    }
}

describe('labs in the real market', () => {
    afterEach(() => restore())

    it('simulated', () => {
        override(labTrades, 'DEAL_PRICE')
        override(labTrades, 'DEAL_STOCK')
        override(labManager, 'BATCH_SIZE')
        override(labManager, 'MAX_BATCH_SIZE')
        if (env.TRACE) {
            stub(Logger, 'info').callsFake((...args: any[]) => {
                const day = (Game.time - 100000) / TICKS_PER_DAY
                console.log(`day ${day.toFixed(2)}`, ...args)
            })
        }
        const days = Number(env.DAYS ?? 14)
        const seed = Number(env.SEED ?? 1)
        const { boosts, missed, room, game } = simulateLabs({
            market: makeRealMarket(seed),
            ticks: days * TICKS_PER_DAY,
            maxWait: Number(env.WAIT ?? 100),
            hydrogen: Number(env.HYDROGEN ?? 3),
            hydrogenLeft: Number(env.LEFT ?? DEPOSIT_SIZE),
            seed,
            labs: Number(env.LABS ?? 3),
            work: Number(env.WORK ?? 20),
        })
        const average = boosts.reduce((a, b) => a + b, 0) / boosts.length
        const unboosted = boosts.filter((parts) => parts === 0).length
        const earned = (game.market.credits - 14000000) / days / 1000
        const { GH, G, UL, ZK } = room.terminal.store
        console.log(`Boosted WORK parts: ${average.toFixed(1)} of ${env.WORK ?? 20} on average`)
        console.log(`Each upgrader: ${boosts.join(' ')}`)
        console.log(`Upgraders without a boost: ${unboosted} of ${boosts.length}`)
        console.log(`Of those, with 300 hydride or more in the base: ${missed}`)
        console.log(`Credits: ${earned.toFixed(0)}k a day`)
        const transported = game.transported / days / 1000
        console.log(`Energy for transport: ${transported.toFixed(0)}k a day`)
        console.log('Left in the terminal:', { GH, G, UL, ZK })
    }).timeout(600000)
})
