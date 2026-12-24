import { stub } from 'sinon'

import * as CreepUtils from '../../../src/utils/creep'
import * as roomUtils from '../../../src/utils/room'
import {
    LabJob,
    countStock,
    findBoostJob,
    findBoostLab,
    findLabJob,
    runLabs,
} from '../../../src/managers/lab-manager'
import { clearAll } from '../../../src/utils/time-cache'
import { MarketModel, makeRandom } from './market-model'
import { clearPrices } from '../../../src/managers/market-prices'
import { runLabTrades } from '../../../src/managers/lab-trades'

/* eslint-disable @typescript-eslint/no-explicit-any */

/** A store as in the game: 0 for whatever it does not hold */
export const makeStore = (contents: Record<string, number> = {}): any =>
    new Proxy({ ...contents }, { get: (target: any, name: string) => target[name] ?? 0 })

export const makeLab = (id: string, x: number, contents = {}): any => ({
    id,
    pos: { x, inRangeTo: (other: any, range: number) => Math.abs(other.pos.x - x) <= range },
    store: makeStore(contents),
    readyAt: 0,
    room: { name: 'W1N1' },
    get cooldown() {
        return Math.max(this.readyAt - Game.time, 0)
    },
    get mineralType() {
        return Object.keys(this.store).find((r) => r !== RESOURCE_ENERGY && this.store[r] > 0)
    },
    /** As the engine does it: throws where it would refuse */
    runReaction(a: any, b: any) {
        const product = (REACTIONS as any)[a.mineralType][b.mineralType]
        if (this.mineralType && this.mineralType !== product) {
            throw new Error(`${this.mineralType} in the lab for ${product}`)
        }
        for (const input of [a, b]) {
            if (input.store[input.mineralType] < LAB_REACTION_AMOUNT) {
                throw new Error('not enough to react')
            }
            input.store[input.mineralType] -= LAB_REACTION_AMOUNT
        }
        this.store[product] += LAB_REACTION_AMOUNT
        this.readyAt = Game.time + (REACTION_TIME as any)[product]
        return OK
    },
})

export const makeUpgrader = (
    room: any,
    ticksToLive: number | undefined,
    boosted = 0,
    work = 20,
): any => ({
    ticksToLive,
    room,
    memory: { role: 'static-upgrader' },
    body: Array.from({ length: work }, (_, i) => ({
        type: WORK,
        boost: i < boosted ? 'GH' : null,
    })),
})

export const makeRoom = (labs: any[]): any => ({
    name: 'W1N1',
    memory: {},
    controller: { my: true, level: 6 },
    storage: {
        id: 'storage',
        store: Object.defineProperty(makeStore({ energy: 200000 }), 'getUsedCapacity', {
            value: () => 200000,
            configurable: true,
        }),
    },
    terminal: { id: 'terminal', my: true, cooldown: 0, store: makeStore({ energy: 5000 }) },
    find: () => labs,
})

/** Hydrogen in a full deposit of density 3, as in W57S37 */
export const DEPOSIT_SIZE = 70000

/** Runs a base with labs against a market. Returns how each upgrader was boosted. */
export function simulateLabs(opts: {
    market: MarketModel
    ticks: number
    credits?: number
    /** Hydrogen the base mines a tick */
    hydrogen?: number
    /** Hydrogen left in the deposit, which refills MINERAL_REGEN_TIME after it runs out */
    hydrogenLeft?: number
    /** The hauler has other work for up to this many ticks after a trip, half of the time */
    maxWait?: number
    /** Labs, all in range of each other (3) */
    labs?: number
    /** WORK parts of an upgrader (20) */
    work?: number
    /** Decides how long, so that every run with it is the same */
    seed?: number
}): {
    boosts: number[]
    /** Upgraders without a boost although the base had hydride for half of their parts */
    missed: number
    room: any
    game: any
} {
    const labs = Array.from({ length: opts.labs ?? 3 }, (_, i) =>
        makeLab('abcdefghij'[i], 1 + (i % 3)),
    )
    const work = opts.work ?? 20
    const room = makeRoom(labs)
    const structures: Record<string, any> = {}
    ;[...labs, room.storage, room.terminal].forEach((s) => (structures[s.id] = s))
    const { market } = opts
    const random = makeRandom(opts.seed ?? 1)
    const game: any = {
        ...(global as any).Game,
        time: 100000,
        /** Energy spent on transport */
        transported: 0,
        /** Units bought of each resource */
        bought: {},
        getObjectById: (id: string) => structures[id] ?? null,
        market: {
            credits: opts.credits ?? 14000000,
            orders: {},
            outgoingTransactions: [] as any[],
            getAllOrders: market.orders,
            getHistory: market.history,
            calcTransactionCost: (amount: number) => amount * 0.9,
            deal: (id: string, amount: number) => {
                const order = market.orders().find((o) => o.id === id)
                const { store } = room.terminal
                const sign = order.type === ORDER_SELL ? 1 : -1
                if (amount > order.amount || store.energy < amount * 0.9) {
                    throw new Error('impossible deal')
                }
                order.amount -= amount
                store.energy -= amount * 0.9
                game.transported += amount * 0.9
                store[order.resourceType] += sign * amount
                if (store[order.resourceType] < 0) {
                    throw new Error('sold more than it had')
                }
                game.market.credits -= sign * amount * order.price
                room.terminal.cooldown = 10
                if (sign > 0) {
                    const { resourceType } = order
                    game.bought[resourceType] = (game.bought[resourceType] ?? 0) + amount
                } else {
                    game.market.outgoingTransactions.unshift({ time: game.time, amount, order })
                }
                return OK
            },
        },
    }
    ;(global as any).Game = game
    ;(global as any).Memory = { rooms: {}, creeps: {} }
    clearPrices()

    let current = makeUpgrader(room, 1500, 0, work)
    let upgraders = [current]
    const hauler: any = { store: makeStore() }
    stub(CreepUtils, 'getCreeps').callsFake((role) =>
        role === 'static-upgrader' ? upgraders : role === 'energy-hauler' ? [hauler] : [],
    )
    const deposit = { mineralType: 'H', mineralAmount: opts.hydrogenLeft ?? Infinity }
    let refillTime = game.time + MINERAL_REGEN_TIME
    stub(roomUtils, 'getMineral').returns(deposit as any)
    stub(roomUtils, 'findMyRooms').returns([room])

    const boosts: number[] = []
    let missed = 0
    let job: (LabJob & { loaded?: boolean }) | null = null
    let arrival = 0
    let freeAt = 0
    let toBoost = 0
    for (let i = 0; i < opts.ticks; i++) {
        game.time++
        clearAll()
        room.terminal.cooldown = Math.max(room.terminal.cooldown - 1, 0)
        market.tick(game.time)
        // Hydrogen beyond what the labs keep is sold
        const { store } = room.terminal
        if (deposit.mineralAmount > 0) {
            const mined = Math.min(opts.hydrogen ?? 0.7, deposit.mineralAmount)
            store.H += mined
            deposit.mineralAmount -= mined
            refillTime = game.time + MINERAL_REGEN_TIME
        } else if (game.time >= refillTime) {
            deposit.mineralAmount = DEPOSIT_SIZE
        }
        if (store.H > 1500) {
            store.H -= 500
            const price = market.hydrogenPrice()
            game.market.credits += 500 * price * (1 - MARKET_FEE)
            const order = { type: ORDER_SELL, price, resourceType: 'H' }
            // The game shows a transaction one tick after it was made
            game.market.outgoingTransactions.unshift({ time: game.time - 1, amount: 500, order })
        }
        // The base mines more energy than all this takes
        room.storage.store.energy = 200000
        // The link hauler moves minerals from the storage to the terminal
        for (const resource of Object.keys(room.storage.store)) {
            if (resource !== RESOURCE_ENERGY) {
                store[resource] += room.storage.store[resource]
                room.storage.store[resource] = 0
            }
        }
        runLabTrades()
        runLabs(room)

        // One hauler, 20 ticks for each half of a trip
        if (!job) {
            // Other work is a trip of 50 ticks at a time, and what a boost needs goes before the next
            const isBetweenTrips = (freeAt - game.time) % 50 === 0
            job =
                game.time >= freeAt ? findLabJob(room) : isBetweenTrips ? findBoostJob(room) : null
            arrival = game.time + 20
        } else if (game.time === arrival) {
            const { resource, from, to } = job
            if (job.loaded) {
                const lab = structures[to]
                const fits = !lab.runReaction || resource === RESOURCE_ENERGY || !lab.mineralType
                // A lab that holds something else refuses, and it goes to the storage
                const target = fits || lab.mineralType === resource ? lab : room.storage
                target.store[resource] += job.amount
                hauler.store[resource] = 0
                job = null
                if (random() < 0.5) {
                    freeAt = game.time + Math.floor(random() * (opts.maxWait ?? 0))
                }
            } else {
                job.amount = Math.min(job.amount, 1500, structures[from].store[resource])
                structures[from].store[resource] -= job.amount
                hauler.store[resource] = job.amount
                job.loaded = true
                arrival += 20
            }
        }

        upgraders.forEach((creep) => creep.ticksToLive !== undefined && creep.ticksToLive--)
        upgraders = upgraders.filter((creep) => creep.ticksToLive !== 0)
        // Its replacement is spawned for 78 ticks, then passes the lab
        if (current.ticksToLive < 155 && current.ticksToLive !== undefined) {
            current = makeUpgrader(room, undefined, 0, work)
            upgraders.push(current)
            toBoost = game.time + 78
        }
        if (game.time === toBoost) {
            current.ticksToLive = 1490
            const lab: any = findBoostLab(current)
            const parts = lab ? Math.min(work, Math.floor(lab.store.GH / LAB_BOOST_MINERAL)) : 0
            if (lab) {
                lab.store.GH -= parts * LAB_BOOST_MINERAL
                lab.store.energy -= parts * LAB_BOOST_ENERGY
                current.body.slice(0, parts).forEach((part: any) => (part.boost = 'GH'))
            }
            if (parts === 0 && countStock(room, RESOURCE_GHODIUM_HYDRIDE) >= 300) {
                missed++
            }
            boosts.push(parts)
        }
    }
    return { boosts, missed, room, game }
}
