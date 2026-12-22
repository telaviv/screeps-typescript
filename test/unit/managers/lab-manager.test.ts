import { expect } from 'chai'
import { restore, stub } from 'sinon'

import * as CreepUtils from '../../../src/utils/creep'
import {
    BATCH_SIZE,
    INPUT_STOCK,
    amountKeptForLabs,
    findAmountToBuy,
    findBoostLab,
    findLabJob,
    getLabTrio,
    runLabs,
} from '../../../src/managers/lab-manager'
import { clearAll } from '../../../src/utils/time-cache'

/* eslint-disable @typescript-eslint/no-explicit-any */

/** A store as in the game: 0 for whatever it does not hold */
const makeStore = (contents: Record<string, number> = {}): any =>
    new Proxy({ ...contents }, { get: (target: any, name: string) => target[name] ?? 0 })

const makeLab = (id: string, x: number, contents = {}): any => ({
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
    /** As the engine does it */
    runReaction(a: any, b: any) {
        const product = (REACTIONS as any)[a.mineralType][b.mineralType]
        expect(this.mineralType ?? product).to.equal(product)
        for (const input of [a, b]) {
            expect(input.store[input.mineralType]).to.be.at.least(LAB_REACTION_AMOUNT)
            input.store[input.mineralType] -= LAB_REACTION_AMOUNT
        }
        this.store[product] += LAB_REACTION_AMOUNT
        this.readyAt = Game.time + (REACTION_TIME as any)[product]
        return OK
    },
})

describe('lab-manager', () => {
    let labs: any[]
    let room: any
    let upgraders: any[]

    const nextTick = () => {
        Game.time++
        clearAll()
    }

    const makeUpgrader = (ticksToLive: number | undefined, boosted = 0): any => ({
        ticksToLive,
        room,
        body: Array.from({ length: 20 }, (_, i) => ({
            type: WORK,
            boost: i < boosted ? 'GH' : undefined,
        })),
    })

    beforeEach(() => {
        labs = [makeLab('a', 1), makeLab('b', 2), makeLab('c', 3)]
        upgraders = []
        room = {
            name: 'W1N1',
            memory: {},
            controller: { level: 6 },
            storage: { id: 'storage', store: makeStore({ energy: 200000 }) },
            terminal: { id: 'terminal', my: true, store: makeStore({ energy: 2000 }) },
            find: () => labs,
        }
        room.storage.store.getUsedCapacity = () => 200000
        ;(global as any).Game = { ...(global as any).Game, time: 1000 }
        clearAll()
        stub(CreepUtils, 'getCreeps').callsFake(() => upgraders)
    })

    afterEach(() => restore())

    it('needs three labs that all reach each other', () => {
        expect(getLabTrio(room)?.holder.id).to.equal('c')
        labs[2] = makeLab('c', 4)
        clearAll()
        expect(getLabTrio(room)).to.equal(null)
    })

    it('takes out what does not belong in a lab before it brings anything', () => {
        labs[1].store.GH = 80
        room.terminal.store.ZK = 1000
        expect(findLabJob(room)).to.deep.equal({
            resource: 'GH',
            amount: 80,
            from: 'b',
            to: 'storage',
        })
        labs[1].store.GH = 0
        expect(findLabJob(room)).to.deep.equal({
            resource: 'ZK',
            amount: BATCH_SIZE,
            from: 'terminal',
            to: 'a',
        })
    })

    it('leaves the labs alone while the storage is below its target', () => {
        room.terminal.store.ZK = 1000
        room.storage.store.getUsedCapacity = () => 100000
        expect(findLabJob(room)).to.equal(null)
        expect(findAmountToBuy(room, 'ZK')).to.equal(0)
    })

    it('buys up to its full stock once it holds less than a batch', () => {
        room.terminal.store.ZK = 300
        labs[0].store.ZK = 200
        expect(findAmountToBuy(room, 'ZK')).to.equal(0)
        labs[0].store.ZK = 195
        expect(findAmountToBuy(room, 'ZK')).to.equal(INPUT_STOCK - 495)
    })

    it('keeps hydrogen for the labs only where there are labs', () => {
        expect(amountKeptForLabs(room, 'H')).to.equal(INPUT_STOCK)
        expect(amountKeptForLabs(room, 'O')).to.equal(0)
        labs.pop()
        clearAll()
        expect(amountKeptForLabs(room, 'H')).to.equal(0)
    })

    it('boosts new upgraders only', () => {
        labs[1].store.GH = 300
        labs[1].store.energy = 400
        expect(findBoostLab(makeUpgrader(1490))?.id).to.equal('b')
        expect(findBoostLab(makeUpgrader(1490, 1))).to.equal(null)
        expect(findBoostLab(makeUpgrader(1000))).to.equal(null)
        labs[1].store.GH = 100
        expect(findBoostLab(makeUpgrader(1490))).to.equal(null)
    })

    it('waits with the hydride for an upgrader that is due soon', () => {
        room.memory.labStep = 'GH'
        labs[1].store.GH = 300
        upgraders = [makeUpgrader(400, 10)]
        runLabs(room)
        expect(room.memory.labStep).to.equal('GH')
        // Just spawned, on its way to the lab
        upgraders = [makeUpgrader(400, 10), makeUpgrader(undefined)]
        runLabs(room)
        expect(room.memory.labStep).to.equal('GH')
        upgraders = [makeUpgrader(1450, 10)]
        runLabs(room)
        expect(room.memory.labStep).to.equal('G')
    })

    it('keeps boosting upgraders for 20000 ticks without getting stuck', () => {
        const structures: Record<string, any> = {}
        ;[...labs, room.storage, room.terminal].forEach((s) => (structures[s.id] = s))
        const boosts: number[] = []
        let job: any = null
        let arrival = 0
        let current = makeUpgrader(1500)
        upgraders = [current]
        for (let i = 0; i < 20000; i++) {
            nextTick()
            runLabs(room)
            // One hauler, 20 ticks for each half of a trip
            if (!job) {
                job = findLabJob(room)
                arrival = Game.time + 20
            } else if (Game.time === arrival) {
                const { resource, from, to } = job
                if (job.loaded) {
                    const held = structures[to].mineralType
                    expect(resource === 'energy' || !held || held === resource).to.equal(true)
                    structures[to].store[resource] += job.amount
                    job = null
                } else {
                    job.amount = Math.min(job.amount, structures[from].store[resource])
                    structures[from].store[resource] -= job.amount
                    job.loaded = true
                    arrival += 20
                }
            }
            if (Game.time % 100 === 0) {
                for (const input of ['ZK', 'UL', 'H'] as const) {
                    // Odd amounts, as offers come
                    const amount = Math.min(findAmountToBuy(room, input), 337)
                    room.terminal.store[input] += amount
                }
            }
            for (const creep of upgraders) {
                creep.ticksToLive--
            }
            upgraders = upgraders.filter((creep) => creep.ticksToLive > 0)
            if (current.ticksToLive < 155) {
                current = makeUpgrader(1500)
                upgraders.push(current)
                const lab = findBoostLab(current)
                const parts = lab ? Math.min(20, Math.floor(lab.store.GH / LAB_BOOST_MINERAL)) : 0
                if (lab) {
                    lab.store.GH -= parts * LAB_BOOST_MINERAL
                    lab.store.energy -= parts * LAB_BOOST_ENERGY
                    current.body.slice(0, parts).forEach((part: any) => (part.boost = 'GH'))
                }
                boosts.push(parts)
            }
        }
        const later = boosts.slice(2)
        expect(later.length).to.be.above(10)
        expect(Math.min(...later)).to.be.above(8)
        expect(later.reduce((a, b) => a + b, 0) / later.length).to.be.above(11)
    })
})
