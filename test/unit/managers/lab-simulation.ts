import { stub } from 'sinon'

import * as CreepUtils from '../../../src/utils/creep'
import * as roomUtils from '../../../src/utils/room'
import { LabJob, findBoostLab, findLabJob, runLabs } from '../../../src/managers/lab-manager'
import { clearAll } from '../../../src/utils/time-cache'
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

export const makeUpgrader = (room: any, ticksToLive: number | undefined, boosted = 0): any => ({
    ticksToLive,
    room,
    memory: { role: 'static-upgrader' },
    body: Array.from({ length: 20 }, (_, i) => ({ type: WORK, boost: i < boosted ? 'GH' : null })),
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

/** One side of the market for a resource: the price, and units that come in per tick */
type Side = [price: number, perTick: number]
export type Market = Record<string, { ask?: Side; bid?: Side; average?: number }>

/** Runs a base with labs against a market. Returns how each upgrader was boosted. */
export function simulateLabs(opts: {
    market: Market
    ticks: number
    credits?: number
    /** Hydrogen the base mines a tick */
    hydrogen?: number
}): { boosts: number[]; room: any; game: any } {
    const labs = [makeLab('a', 1), makeLab('b', 2), makeLab('c', 3)]
    const room = makeRoom(labs)
    const structures: Record<string, any> = {}
    ;[...labs, room.storage, room.terminal].forEach((s) => (structures[s.id] = s))
    const orders: any[] = []
    for (const [resourceType, { ask, bid }] of Object.entries(opts.market)) {
        for (const [type, side] of [
            [ORDER_SELL, ask],
            [ORDER_BUY, bid],
        ] as const) {
            if (side) {
                const id = `${type}-${resourceType}`
                orders.push({ id, type, resourceType, price: side[0], amount: 1000, side })
            }
        }
    }
    orders.forEach((order) => (order.roomName = 'W2N2'))
    const game: any = {
        ...(global as any).Game,
        time: 100000,
        getObjectById: (id: string) => structures[id] ?? null,
        market: {
            credits: opts.credits ?? 14000000,
            orders: {},
            outgoingTransactions: [] as any[],
            getAllOrders: (filter: any = {}) =>
                orders.filter(
                    (o) =>
                        (!filter.type || o.type === filter.type) &&
                        (!filter.resourceType || o.resourceType === filter.resourceType),
                ),
            getHistory: (resource: string) => [
                {
                    volume: 1000,
                    avgPrice:
                        opts.market[resource]?.average ?? opts.market[resource]?.ask?.[0] ?? 100,
                },
            ],
            calcTransactionCost: (amount: number) => amount * 0.9,
            deal: (id: string, amount: number) => {
                const order = orders.find((o) => o.id === id)
                const { store } = room.terminal
                const sign = order.type === ORDER_SELL ? 1 : -1
                if (amount > order.amount || store.energy < amount * 0.9) {
                    throw new Error('impossible deal')
                }
                order.amount -= amount
                store.energy -= amount * 0.9
                store[order.resourceType] += sign * amount
                if (store[order.resourceType] < 0) {
                    throw new Error('sold more than it had')
                }
                game.market.credits -= sign * amount * order.price
                room.terminal.cooldown = 10
                if (sign < 0) {
                    game.market.outgoingTransactions.unshift({ time: game.time, amount, order })
                }
                return OK
            },
        },
    }
    ;(global as any).Game = game
    ;(global as any).Memory = { rooms: {}, creeps: {} }
    clearPrices()

    let current = makeUpgrader(room, 1500)
    let upgraders = [current]
    const hauler: any = { store: makeStore() }
    stub(CreepUtils, 'getCreeps').callsFake((role) =>
        role === 'static-upgrader' ? upgraders : role === 'energy-hauler' ? [hauler] : [],
    )
    stub(roomUtils, 'getMineral').returns({ mineralType: 'H', mineralAmount: 50000 } as any)
    stub(roomUtils, 'findMyRooms').returns([room])

    const boosts: number[] = []
    let job: LabJob | null = null
    let arrival = 0
    let toBoost = 0
    for (let i = 0; i < opts.ticks; i++) {
        game.time++
        clearAll()
        room.terminal.cooldown = Math.max(room.terminal.cooldown - 1, 0)
        for (const order of orders) {
            order.amount = Math.min(order.amount + order.side[1], 10000)
        }
        // Hydrogen beyond what the labs keep is sold
        const { store } = room.terminal
        store.H += opts.hydrogen ?? 0.7
        if (store.H > 1500) {
            store.H -= 500
            game.market.credits += 500 * 380
            const order = { type: ORDER_SELL, price: 400, resourceType: 'H' }
            // The game shows a transaction one tick after it was made
            game.market.outgoingTransactions.unshift({ time: game.time - 1, amount: 500, order })
        }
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
            job = findLabJob(room)
            arrival = game.time + 20
        } else if (game.time === arrival) {
            const { resource, from, to } = job as LabJob
            if (job.loaded) {
                const lab = structures[to]
                const fits = !lab.runReaction || resource === RESOURCE_ENERGY || !lab.mineralType
                // A lab that holds something else refuses, and it goes to the storage
                const target = fits || lab.mineralType === resource ? lab : room.storage
                target.store[resource] += job.amount
                hauler.store[resource] = 0
                job = null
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
            current = makeUpgrader(room, undefined)
            upgraders.push(current)
            toBoost = game.time + 78
        }
        if (game.time === toBoost) {
            current.ticksToLive = 1490
            const lab: any = findBoostLab(current)
            const parts = lab ? Math.min(20, Math.floor(lab.store.GH / LAB_BOOST_MINERAL)) : 0
            if (lab) {
                lab.store.GH -= parts * LAB_BOOST_MINERAL
                lab.store.energy -= parts * LAB_BOOST_ENERGY
                current.body.slice(0, parts).forEach((part: any) => (part.boost = 'GH'))
            }
            boosts.push(parts)
        }
    }
    return { boosts, room, game }
}
