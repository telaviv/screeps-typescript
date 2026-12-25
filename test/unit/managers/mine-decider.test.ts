import { expect } from 'chai'
import { SinonStub, restore, stub } from 'sinon'

import * as mineValue from '../../../src/mine-value'
import * as roomUtils from '../../../src/utils/room'
import * as TimeCache from '../../../src/utils/time-cache'
import BuildManager from '../../../src/managers/build-manager'
import { CPU_BUDGET_SHARE } from '../../../src/cpu-budget'
import { MineDecider, MineManager, SPARE_MINE_CPU } from '../../../src/managers/mine-manager'
import RoomQuery from '../../../src/spawn/room-query'
import { World } from '../../../src/utils/world'

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Rooms in a row, W1N1 to W9N1, each next to the ones beside it */
const neighbors = (name: string): string[] => {
    const x = Number(name[1])
    return [x - 1, x + 1].filter((n) => n >= 1 && n <= 9).map((n) => `W${n}N1`)
}

describe('MineDecider', () => {
    const g = global as any
    /** Road length to each room; 60 if not given */
    let distances: Record<string, number>
    /** Energy to build what each mine needs; 0 if not given */
    let setupCosts: Record<string, number>
    let unfinished: string[]
    let bases: any[]

    /** share: of their time the spawns are busy, busy: its two energy haulers */
    const addBase = (name: string, level = 5, share = 0.3, busy = 0.3): any => {
        const memory = {
            spawnUse: { ticks: 1500, share },
            energyHaulerControl: { last: { haulers: 2, busy: 2 * busy } },
        }
        const room = { name, controller: { my: true, level }, memory }
        g.Memory.rooms[name] = memory
        g.Game.rooms[name] = room
        bases.push(room)
        return room
    }
    const addMineRoom = (name: string, sourceCount = 1) => {
        g.Memory.rooms[name] = {
            scout: { sourceCount },
            constructionFeaturesV3: { type: 'mine', version: '1.0.0' },
        }
        g.Game.rooms[name] = { name, controller: {}, memory: g.Memory.rooms[name] }
    }
    const decide = () => {
        TimeCache.clearAll()
        return new MineDecider(bases)
    }

    beforeEach(() => {
        distances = {}
        setupCosts = {}
        unfinished = []
        bases = []
        g.Memory = { rooms: {} }
        g.Game = { time: 1, gcl: { level: 5 }, rooms: {}, creeps: {}, cpu: { getUsed: () => 0 } }
        stub(World.prototype, 'getClosestRooms').callsFake(([name]) =>
            neighbors(name).map((roomName) => ({ roomName, distance: 1 })),
        )
        stub(roomUtils, 'getSpawns').returns([{} as StructureSpawn])
        stub(mineValue, 'findMineRoute').callsFake((_, mine) => ({
            distances: [distances[mine] ?? 60],
            setupCost: setupCosts[mine] ?? 0,
        }))
        stub(mineValue, 'getMineDistances').callsFake((mine) => [distances[mine] ?? 60])
        stub(BuildManager, 'allRoadsBuilt').callsFake(({ name }) => !unfinished.includes(name))
    })

    afterEach(() => restore())

    it('opens all the mines next to a base without any, most sources first', () => {
        const base = addBase('W2N1', 3)
        addMineRoom('W1N1')
        addMineRoom('W3N1', 2)
        decide().assignMines()
        expect(base.memory.mines).to.deep.equal([{ name: 'W3N1' }, { name: 'W1N1' }])
    })

    it('does not open a mine that is too far to be worth it', () => {
        const base = addBase('W2N1')
        addMineRoom('W1N1')
        distances.W1N1 = 150
        decide().assignMines()
        expect(base.memory.mines).to.equal(undefined)
    })

    it('judges a mine by the creeps of RCL 4 while the base is below it', () => {
        const base = addBase('W2N1', 3)
        addMineRoom('W1N1')
        distances.W1N1 = 75
        const now = mineValue.estimateMine([75], 800)
        expect(mineValue.getMineScore(now)).to.be.below(mineValue.MIN_MINE_SCORE)
        decide().assignMines()
        expect(base.memory.mines).to.have.length(1)
    })

    it('opens only the best of them if the spawns have no time for more', () => {
        const base = addBase('W2N1', 5, 0.7)
        addMineRoom('W1N1')
        addMineRoom('W3N1')
        distances.W3N1 = 40
        decide().assignMines()
        expect(base.memory.mines).to.deep.equal([{ name: 'W3N1' }])
    })

    it('opens one although extra upgraders keep the base busy, but not the first one', () => {
        const base = addBase('W2N1', 5, 0.75)
        addMineRoom('W1N1')
        base.memory.mines = [{ name: 'W1N1' }]
        addMineRoom('W3N1')
        const add = (role: string, parts: number) => {
            const name = `${role}${Object.keys(g.Game.creeps).length}`
            const memory = { role, home: 'W2N1', tasks: [] }
            const body = Array(parts).fill({ type: WORK })
            g.Game.creeps[name] = { name, memory, body, room: base }
        }
        add('static-upgrader', 20)
        add('controller-hauler', 18)
        decide().openMines()
        expect(base.memory.mines).to.have.length(1)
        add('static-upgrader', 20)
        add('controller-hauler', 18)
        decide().openMines()
        expect(base.memory.mines).to.have.length(2)
    })

    it('opens none that the energy haulers have no time for, however idle the spawns', () => {
        const base = addBase('W2N1', 7, 0.1, 0.75)
        addMineRoom('W1N1')
        base.memory.mines = [{ name: 'W1N1' }]
        addMineRoom('W3N1')
        decide().openMines()
        expect(base.memory.mines).to.have.length(1)
        // The same work is less for three
        base.memory.energyHaulerControl.last.haulers = 3
        decide().openMines()
        expect(base.memory.mines).to.have.length(2)
    })

    it('waits until it is measured how busy the energy haulers are, unless it has no mines', () => {
        const base = addBase('W2N1')
        delete base.memory.energyHaulerControl
        addMineRoom('W1N1')
        decide().openMines()
        expect(base.memory.mines).to.have.length(1)
        addMineRoom('W3N1')
        decide().openMines()
        expect(base.memory.mines).to.have.length(1)
        base.memory.energyHaulerControl = { last: { haulers: 2, busy: 0.6 } }
        decide().openMines()
        expect(base.memory.mines).to.have.length(2)
    })

    it('keeps the mines a base has, however busy its spawns are', () => {
        const base = addBase('W2N1', 5, 0.99)
        addMineRoom('W1N1')
        distances.W1N1 = 150
        base.memory.mines = [{ name: 'W1N1' }]
        decide().assignMines()
        expect(base.memory.mines).to.deep.equal([{ name: 'W1N1' }])
    })

    it('swaps a mine for a better one when the spawns have no time for both', () => {
        const base = addBase('W2N1', 5, 0.8)
        addMineRoom('W1N1')
        addMineRoom('W3N1')
        base.memory.mines = [{ name: 'W1N1' }]
        distances.W1N1 = 70
        distances.W3N1 = 40
        // Not if building it costs more than the better one brings in a day
        setupCosts.W3N1 = 40000
        decide().openMines()
        expect(base.memory.mines).to.deep.equal([{ name: 'W1N1' }])
        setupCosts.W3N1 = 10000
        decide().openMines()
        expect(base.memory.mines).to.deep.equal([{ name: 'W3N1' }])
        // And not back again
        setupCosts.W1N1 = 10000
        decide().openMines()
        expect(base.memory.mines).to.deep.equal([{ name: 'W3N1' }])
    })

    it('keeps a mine that brings more for its CPU than a bigger one would', () => {
        const base = addBase('W2N1', 5, 0.75)
        addMineRoom('W1N1')
        addMineRoom('W3N1', 2)
        base.memory.mines = [{ name: 'W1N1' }]
        distances.W1N1 = 50
        const route = { distances: [85, 85], setupCost: 0 }
        ;(mineValue.findMineRoute as SinonStub).callsFake(() => route)
        const [small, big] = [[50], [85, 85]].map((d) => mineValue.estimateMine(d, 1800))
        expect(big.net).to.be.above(small.net)
        expect(mineValue.getMineScore(big)).to.be.above(mineValue.MIN_MINE_SCORE)
        decide().openMines()
        expect(base.memory.mines).to.deep.equal([{ name: 'W1N1' }])
    })

    it('keeps the mine that the road to another one goes through', () => {
        const base = addBase('W5N1', 5, 0.8)
        for (const name of ['W4N1', 'W3N1', 'W6N1']) {
            addMineRoom(name)
        }
        base.memory.mines = [{ name: 'W4N1' }, { name: 'W3N1', via: 'W4N1' }]
        distances = { W4N1: 90, W3N1: 80, W6N1: 30 }
        decide().openMines()
        expect(base.memory.mines).to.deep.equal([{ name: 'W4N1' }, { name: 'W6N1' }])
    })

    describe('with CPU history', () => {
        const LIMIT = 100
        const BUDGET = LIMIT * CPU_BUDGET_SHARE

        /** Average CPU a tick, and that of each mine */
        const useCpu = (cpu: number, mines: Record<string, number> = {}) => {
            const ticks = 2000
            const rooms: Record<string, object> = {}
            for (const [name, perTick] of Object.entries(mines)) {
                rooms[name] = { cpu: perTick * ticks }
            }
            const current = { start: 0, ticks, cpu: cpu * ticks, rooms }
            g.Memory.accounting = { current, history: [] }
        }

        beforeEach(() => (g.Game.cpu.limit = LIMIT))

        it('opens a mine only while CPU stays free after it', () => {
            const base = addBase('W2N1')
            addMineRoom('W1N1')
            useCpu(BUDGET - SPARE_MINE_CPU)
            decide().openMines()
            expect(base.memory.mines).to.equal(undefined)
            useCpu(BUDGET - SPARE_MINE_CPU - 2)
            decide().openMines()
            expect(base.memory.mines).to.have.length(1)
        })

        it('counts what a mine still being set up will use', () => {
            const base = addBase('W2N1')
            const other = addBase('W6N1')
            addMineRoom('W1N1')
            addMineRoom('W5N1')
            base.memory.mines = [{ name: 'W1N1' }]
            useCpu(BUDGET - SPARE_MINE_CPU - 2)
            decide().openMines()
            expect(other.memory.mines).to.equal(undefined)
            useCpu(BUDGET - SPARE_MINE_CPU - 2, { W1N1: 1.5 })
            decide().openMines()
            expect(other.memory.mines).to.have.length(1)
        })

        it('closes the worst mine of all once over the budget, one at a time', () => {
            const base = addBase('W2N1')
            const other = addBase('W6N1')
            for (const name of ['W1N1', 'W3N1', 'W5N1']) {
                addMineRoom(name)
            }
            base.memory.mines = [{ name: 'W1N1' }, { name: 'W3N1' }]
            other.memory.mines = [{ name: 'W5N1' }]
            distances = { W1N1: 40, W3N1: 80, W5N1: 90 }
            useCpu(BUDGET - 0.5, { W1N1: 1, W3N1: 1, W5N1: 1 })
            decide().openMines()
            expect(other.memory.mines).to.have.length(1)
            useCpu(BUDGET + 0.5, { W1N1: 1, W3N1: 1, W5N1: 1 })
            decide().openMines()
            expect(other.memory.mines).to.equal(undefined)
            expect(base.memory.mines).to.have.length(2)
            // Its creeps still use CPU, but not for long
            decide().openMines()
            expect(base.memory.mines).to.have.length(2)
        })

        it('gives the CPU of the worst mine to a better one of another base', () => {
            const base = addBase('W2N1')
            const other = addBase('W6N1')
            addMineRoom('W1N1')
            addMineRoom('W5N1')
            base.memory.mines = [{ name: 'W1N1' }]
            distances = { W1N1: 90, W5N1: 30 }
            useCpu(BUDGET - SPARE_MINE_CPU, { W1N1: 1.5 })
            decide().openMines()
            expect(base.memory.mines).to.equal(undefined)
            expect(other.memory.mines).to.deep.equal([{ name: 'W5N1' }])
        })
    })

    describe('what claiming a room would add', () => {
        const net = (length: number) => mineValue.estimateMine([length], 5600).net
        let ways: Record<string, string[] | undefined>

        beforeEach(() => {
            ways = {}
            stub(mineValue, 'findMineDistances').callsFake((_, mine, via) => {
                ways[mine] = via
                return [distances[mine] ?? 60]
            })
        })

        it('counts the mines next to it and two rooms away', () => {
            for (const x of [1, 2, 4, 5, 6]) {
                addMineRoom(`W${x}N1`)
            }
            distances.W5N1 = 80
            const { net: gain, mines } = decide().estimateClaimGain('W3N1')
            expect(mines).to.have.members(['W1N1', 'W2N1', 'W4N1', 'W5N1'])
            expect(gain).to.be.closeTo(3 * net(60) + net(80), 0.001)
            expect(ways.W2N1).to.deep.equal([])
            expect(ways.W5N1).to.deep.equal(['W4N1'])
        })

        it('leaves out mines not worth it, those we have, and those next to our bases', () => {
            for (const x of [1, 2, 4, 5]) {
                addMineRoom(`W${x}N1`)
            }
            distances.W2N1 = 150
            distances.W1N1 = 180
            addBase('W6N1').memory.mines = []
            expect(decide().estimateClaimGain('W3N1').mines).to.deep.equal(['W4N1'])
            g.Memory.rooms.W6N1.mines = [{ name: 'W5N1' }, { name: 'W4N1', via: 'W5N1' }]
            expect(decide().estimateClaimGain('W3N1')).to.deep.equal({ net: 0, mines: [] })
        })

        it('counts rooms that could be claimed too, whether or not we can claim more', () => {
            addMineRoom('W4N1')
            g.Memory.rooms.W4N1.constructionFeaturesV3.type = 'base'
            for (const level of [0, 5]) {
                g.Game.gcl.level = level
                expect(decide().estimateClaimGain('W3N1').mines).to.deep.equal(['W4N1'])
            }
        })

        it('takes off what the room brings as a mine now', () => {
            addMineRoom('W3N1')
            addMineRoom('W4N1')
            addBase('W2N1').memory.mines = [{ name: 'W3N1' }]
            distances.W3N1 = 40
            const { net: gain } = decide().estimateClaimGain('W3N1')
            expect(gain).to.be.closeTo(net(60) - net(40), 0.001)
        })

        it('stops when the spawns would have no time for more', () => {
            for (const x of [1, 2, 4, 5]) {
                addMineRoom(`W${x}N1`)
            }
            distances.W1N1 = 90
            const real = mineValue.estimateMine
            stub(mineValue, 'estimateMine').callsFake((lengths, capacity) => ({
                ...real(lengths, capacity),
                spawnShare: 0.45,
            }))
            // Two spawns: 0.35 for the base, and 0.45 for each of three mines
            expect(decide().estimateClaimGain('W3N1').mines).to.have.members([
                'W2N1',
                'W4N1',
                'W5N1',
            ])
        })
    })

    it('opens mines two rooms away one at a time, once the others are finished', () => {
        const base = addBase('W5N1')
        for (const name of ['W4N1', 'W6N1', 'W3N1', 'W7N1']) {
            addMineRoom(name)
        }
        base.memory.mines = [{ name: 'W4N1' }, { name: 'W6N1' }]
        distances.W7N1 = 50
        unfinished = ['W4N1']
        decide().openMines()
        expect(base.memory.mines).to.have.length(2)

        unfinished = []
        decide().openMines()
        expect(base.memory.mines).to.have.length(3)
        expect(base.memory.mines[2]).to.deep.equal({ name: 'W7N1', via: 'W6N1' })

        // W7N1 has no roads yet
        unfinished = ['W7N1']
        decide().openMines()
        expect(base.memory.mines).to.have.length(3)
        unfinished = []
        decide().openMines()
        expect(base.memory.mines[3]).to.deep.equal({ name: 'W3N1', via: 'W4N1' })

        // It goes no further than two rooms
        addMineRoom('W8N1')
        decide().openMines()
        expect(base.memory.mines).to.have.length(4)
    })

    it('leaves a room next to another base to that base', () => {
        const base = addBase('W5N1')
        const other = addBase('W2N1', 5, 0.9)
        addMineRoom('W4N1')
        addMineRoom('W3N1')
        base.memory.mines = [{ name: 'W4N1' }]
        decide().openMines()
        expect(base.memory.mines).to.have.length(1)

        // Also one mined from further away until now
        base.memory.mines = [{ name: 'W4N1' }, { name: 'W3N1', via: 'W4N1' }]
        other.memory.spawnUse.share = 0.3
        decide().assignMines()
        expect(base.memory.mines).to.deep.equal([{ name: 'W4N1' }])
        expect(other.memory.mines).to.deep.equal([{ name: 'W3N1' }])
    })

    it('gives up a mine with the one its road goes through', () => {
        const base = addBase('W5N1', 5, 0.8)
        addMineRoom('W4N1')
        addMineRoom('W6N1')
        addMineRoom('W3N1')
        base.memory.mines = [{ name: 'W4N1' }, { name: 'W6N1' }, { name: 'W3N1', via: 'W4N1' }]
        g.Memory.rooms.W4N1.scout.controllerOwner = 'someone'
        decide().assignMines()
        expect(base.memory.mines).to.deep.equal([{ name: 'W6N1' }])
    })

    it('does not mine a room we have claimed', () => {
        const base = addBase('W5N1')
        addMineRoom('W4N1')
        base.memory.mines = [{ name: 'W4N1' }]
        g.Game.rooms.W4N1.controller.my = true
        decide().assignMines()
        expect(base.memory.mines).to.equal(undefined)
    })

    it('counts the roads in the mine in between as part of the way', () => {
        const base = addBase('W5N1')
        addMineRoom('W4N1')
        addMineRoom('W3N1')
        base.memory.mines = [{ name: 'W4N1' }, { name: 'W3N1', via: 'W4N1' }]
        const isBuilt = (mine: string) => {
            TimeCache.clearAll()
            return new RoomQuery(base as Room).allMineRoadsBuilt(mine)
        }
        expect(isBuilt('W3N1')).to.equal(true)
        unfinished = ['W3N1']
        expect(isBuilt('W4N1')).to.equal(true)
        expect(isBuilt('W3N1')).to.equal(false)
        unfinished = ['W4N1']
        expect(isBuilt('W3N1')).to.equal(false)
    })

    it('replaces the harvester of a far mine sooner', () => {
        addBase('W5N1')
        const name = 'W4N1'
        const path = Array(130).fill({ roomName: name, x: 1, y: 1 })
        g.RoomPosition = class {
            constructor(public x: number, public y: number, public roomName: string) {}
        }
        g.Memory.rooms[name] = {
            constructionFeaturesV3: {
                version: '99.0.0',
                type: 'mine',
                points: { type: 'mine', sources: { a: { x: 1, y: 1 } } },
                minePaths: { [`storage:source-${name}-a`]: path },
            },
        }
        const harvester = {
            ticksToLive: 160,
            body: Array(14).fill({}),
            memory: { role: 'harvester', source: 'a', pos: { x: 1, y: 1, roomName: name } },
        }
        g.Game.creeps = { harvester }
        const target = () => {
            TimeCache.clearAll()
            return new MineManager(name, bases[0]).getNextHarvesterTarget()
        }
        expect(target()).to.not.equal(null)
        harvester.ticksToLive = 180
        expect(target()).to.equal(null)
    })
})
