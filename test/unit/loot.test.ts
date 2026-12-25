import { expect } from 'chai'
import { restore, SinonStub, spy, stub } from 'sinon'

import '../../src/managers/scout-manager'
import BuildManager from '../../src/managers/build-manager'
import * as creepUtils from '../../src/utils/creep'
import * as roomUtils from '../../src/utils/room'
import * as TimeCache from '../../src/utils/time-cache'
import * as travel from '../../src/utils/travel'
import { canLoot, findPiles, isBeingLooted } from '../../src/loot'
import roleLooter, { LooterCreep } from '../../src/roles/looter'
import { calculateBuildingDiff } from '../../src/surveyor'

/* eslint-disable @typescript-eslint/no-explicit-any */

describe('looting', () => {
    let home: any
    let target: any
    let structures: any[]
    let ruins: any[]
    let drops: any[]
    let toRoom: SinonStub
    let within: SinonStub
    let recycle: SinonStub

    const pile = (structureType: string, store: object, extra: object = {}) => ({
        structureType,
        store,
        pos: { x: 17, y: 19, lookFor: () => [] },
        ...extra,
    })

    const makeCreep = (room: any, carried: Record<string, number> = {}, opts: any = {}): any => {
        const used = Object.values(carried).reduce((sum, amount) => sum + amount, 0)
        const store = Object.assign(Object.create({}), carried)
        Object.defineProperty(store, 'getUsedCapacity', { value: () => used })
        Object.defineProperty(store, 'getFreeCapacity', { value: () => 650 - used })
        return {
            room,
            store,
            ticksToLive: opts.ttl ?? 1000,
            memory: { role: 'looter', home: 'W1N1', lootRoom: 'W2N1', ...opts.memory },
            withdraw: stub().returns(opts.err ?? OK),
            transfer: stub().returns(opts.err ?? OK),
            pickup: stub().returns(opts.err ?? OK),
            say: spy(),
        }
    }

    const run = (creep: any) => {
        new LooterCreep(creep).run()
        return creep
    }

    beforeEach(() => {
        structures = [
            pile(STRUCTURE_STORAGE, { energy: 832000, XLHO2: 14900, KO: 5900, O: 15000 }),
            pile(STRUCTURE_TERMINAL, { energy: 7000, GH2O: 2200 }),
            pile(STRUCTURE_EXTENSION, { energy: 50 }),
            pile(STRUCTURE_NUKER, { energy: 300000 }),
            { structureType: STRUCTURE_RAMPART },
        ]
        ruins = []
        drops = []
        target = {
            name: 'W2N1',
            find: (type: number) =>
                ((
                    {
                        [FIND_HOSTILE_STRUCTURES]: structures,
                        [FIND_RUINS]: ruins,
                        [FIND_DROPPED_RESOURCES]: drops,
                    } as Record<number, any[]>
                )[type] ?? []),
        }
        home = {
            name: 'W1N1',
            controller: { my: true, level: 4 },
            memory: { loot: { target: 'W2N1', what: 'all', haulers: 2 } },
            storage: { pos: { x: 21, y: 12 }, store: { getFreeCapacity: () => 900000 } },
        }
        ;(global as any).Game = {
            time: 1,
            cpu: { getUsed: () => 0 },
            creeps: {},
            rooms: { W1N1: home, W2N1: target },
        }
        ;(global as any).Memory = { rooms: { W1N1: home.memory, W2N1: {} } }
        ;(global as any).USERNAME = 'me'
        TimeCache.clearAll()
        stub(roomUtils, 'findMyRooms').returns([home])
        toRoom = stub(travel, 'moveToRoom').returns(OK)
        within = stub(travel, 'moveWithinRoom').returns(OK)
        recycle = stub(creepUtils, 'recycle')
        stub(console, 'log')
    })

    afterEach(() => restore())

    describe('findPiles()', () => {
        const list = (what: any) => findPiles(target, what).map((p) => `${p.resource}${p.amount}`)

        it('takes energy first, then the strongest boosts, then the rest', () => {
            expect(list('all')).to.deep.equal([
                'energy832000',
                'energy7000',
                'XLHO214900',
                'GH2O2200',
                'KO5900',
                'O15000',
            ])
        })

        it('takes only what it was sent for', () => {
            expect(list('boosts')).to.deep.equal(['XLHO214900', 'GH2O2200', 'KO5900'])
            expect(list('energy')).to.deep.equal(['energy832000', 'energy7000'])
            expect(list('O')).to.deep.equal(['O15000'])
        })

        it('leaves what is under a rampart of someone else, unless it is public', () => {
            const rampart = { structureType: STRUCTURE_RAMPART, my: false, isPublic: false }
            structures[0].pos.lookFor = () => [rampart]
            expect(list('energy')).to.deep.equal(['energy7000'])
            rampart.isPublic = true
            expect(list('energy')).to.have.length(2)
        })

        it('takes from ruins too', () => {
            structures = []
            ruins = [pile('ruin', { energy: 500 })]
            expect(list('energy')).to.deep.equal(['energy500'])
        })

        it('takes what fell out of a ruin, but not the energy a mine leaves on the ground', () => {
            structures = []
            const drop = (resourceType: string, amount: number) => ({
                resourceType,
                amount,
                pos: { x: 17, y: 19, lookFor: () => [] },
            })
            drops = [drop('energy', 900), drop('KO', 5900), drop('XLHO2', 14000)]
            expect(list('all')).to.deep.equal(['XLHO214000', 'KO5900'])
            const creep = run(makeCreep(target))
            expect(creep.pickup.calledOnceWith(drops[2])).to.equal(true)
            expect(creep.withdraw.called).to.equal(false)
        })
    })

    describe('a looter', () => {
        it('goes to the room, loads up there and brings it to the storage', () => {
            run(makeCreep(home))
            expect(toRoom.lastCall.args[1]).to.equal('W2N1')

            const loading = run(makeCreep(target))
            expect(loading.withdraw.calledOnceWith(structures[0], 'energy')).to.equal(true)

            run(makeCreep(target, { energy: 650 }))
            expect(toRoom.lastCall.args[1]).to.equal('W1N1')

            const unloading = run(makeCreep(home, { energy: 650 }))
            expect(unloading.transfer.calledOnceWith(home.storage, 'energy')).to.equal(true)
        })

        it('says whether it gets loot or goes home', () => {
            const said = (creep: any) => run(creep).say.args.flat()
            expect(said(makeCreep(home))).to.deep.equal(['💀💀'])
            expect(said(makeCreep(target))).to.deep.equal(['💀💀'])
            expect(said(makeCreep(target, { energy: 650 }))).to.deep.equal(['💀🏠'])
            expect(said(makeCreep(home, { energy: 650 }))).to.deep.equal(['💀🏠'])
            delete home.memory.loot
            expect(said(makeCreep(target))).to.deep.equal(['💀🏠'])
        })

        it('walks to what is out of reach', () => {
            run(makeCreep(target, {}, { err: ERR_NOT_IN_RANGE }))
            expect(within.lastCall.args[1].pos).to.equal(structures[0].pos)
            run(makeCreep(home, { energy: 650 }, { err: ERR_NOT_IN_RANGE }))
            expect(within.lastCall.args[1].pos).to.equal(home.storage.pos)
        })

        it('tops up from another pile, and goes home with what it has once there is none', () => {
            structures = [structures[1]]
            const creep = run(makeCreep(target, { energy: 300 }))
            expect(creep.withdraw.called).to.equal(true)
            structures = []
            run(makeCreep(target, { energy: 300 }))
            expect(home.memory.loot).to.equal(undefined)
            expect(toRoom.lastCall.args[1]).to.equal('W1N1')
        })

        it('goes on with the boosts once the energy it was sent for is gone', () => {
            home.memory.loot.what = 'energy'
            structures = [pile(STRUCTURE_STORAGE, { XLHO2: 14900, O: 15000 })]
            const creep = run(makeCreep(target))
            expect(creep.withdraw.calledOnceWith(structures[0], 'XLHO2')).to.equal(true)
            expect(home.memory.loot.what).to.equal('boosts')
            structures = [pile(STRUCTURE_STORAGE, { O: 15000 })]
            run(makeCreep(target))
            expect(home.memory.loot).to.equal(undefined)
        })

        it('does not set out on a trip it cannot finish', () => {
            const creep = run(makeCreep(target, {}, { ttl: 1400 }))
            expect(creep.memory.tripTicks).to.equal(100)
            run(makeCreep(home, {}, { ttl: 201, memory: { tripTicks: 100 } }))
            expect(recycle.called).to.equal(false)
            run(makeCreep(home, {}, { ttl: 200, memory: { tripTicks: 100 } }))
            expect(recycle.calledOnce).to.equal(true)
        })

        it('goes home to be recycled once the looting is called off', () => {
            global.loot.cancel('W1N1')
            run(makeCreep(target))
            expect(toRoom.lastCall.args[1]).to.equal('W1N1')
            run(makeCreep(home))
            expect(recycle.calledOnce).to.equal(true)
        })
    })

    describe('declaring it', () => {
        beforeEach(() => delete home.memory.loot)

        it('takes everything with 4 haulers unless told otherwise', () => {
            global.loot.declare('W2N1', 'W1N1')
            expect(home.memory.loot).to.deep.equal({ target: 'W2N1', what: 'all', haulers: 4 })
            global.loot.declare('W2N1', 'W1N1', 'boosts', 2)
            expect(home.memory.loot).to.deep.equal({ target: 'W2N1', what: 'boosts', haulers: 2 })
        })

        it('needs a base with a storage and a known resource', () => {
            global.loot.declare('W2N1', 'W1N1', 'gold' as any)
            delete home.storage
            global.loot.declare('W2N1', 'W1N1')
            global.loot.declare('W2N1', 'W9N9')
            expect(home.memory.loot).to.equal(undefined)
        })
    })

    describe('spawning', () => {
        it('keeps as many haulers as asked for', () => {
            const add = (name: string) => {
                Game.creeps[name] = {
                    name,
                    room: home,
                    memory: { role: 'looter', home: 'W1N1' },
                } as any
                TimeCache.clearAll()
            }
            expect(roleLooter.isNeeded(home)).to.equal(true)
            add('a')
            expect(roleLooter.isNeeded(home)).to.equal(true)
            add('b')
            expect(roleLooter.isNeeded(home)).to.equal(false)
        })

        it('stops while the storage is full or someone else has taken the room', () => {
            expect(canLoot(home)).to.equal(true)
            ;(Memory.rooms.W2N1 as any).scout = { controllerOwner: 'someone' }
            expect(canLoot(home)).to.equal(false)
            ;(Memory.rooms.W2N1 as any).scout = {}
            home.storage.store.getFreeCapacity = () => 50000
            expect(canLoot(home)).to.equal(false)
        })

        it('goes before the mines only for loot next door', () => {
            const distance = stub().returns(1)
            ;(global as any).Game.map = { getRoomLinearDistance: distance }
            expect(roleLooter.isBeforeMines(home)).to.equal(true)
            expect(distance.lastCall.args).to.deep.equal(['W1N1', 'W2N1'])
            distance.returns(2)
            expect(roleLooter.isBeforeMines(home)).to.equal(false)
        })

        it('has a MOVE for each CARRY', () => {
            const spawnCreep = spy()
            roleLooter.create({ room: home, spawnCreep } as any, 1300)
            const [body, , { memory }] = spawnCreep.firstCall.args
            expect(body.filter((part: string) => part === CARRY)).to.have.length(13)
            expect(body.filter((part: string) => part === MOVE)).to.have.length(13)
            expect(memory).to.deep.equal({ role: 'looter', home: 'W1N1', lootRoom: 'W2N1' })
        })

        it('has a MOVE for two CARRY once the roads of a mine lead there', () => {
            const unfinished = new Set<string>()
            stub(BuildManager, 'allRoadsBuilt').callsFake((room) => !unfinished.has(room.name))
            const countCarry = () => {
                TimeCache.clearAll()
                const spawnCreep = spy()
                roleLooter.create({ room: home, spawnCreep } as any, 1300)
                return spawnCreep.firstCall.args[0].filter((part: string) => part === CARRY).length
            }
            // Finished roads say nothing about the way to a room that is not a mine of the base
            home.memory.mines = [{ name: 'W1N2' }]
            expect(countCarry()).to.equal(13)
            home.memory.mines.push({ name: 'W2N1' })
            expect(countCarry()).to.equal(16)
            for (const name of ['W1N1', 'W2N1']) {
                unfinished.add(name)
                expect(countCarry()).to.equal(13)
                unfinished.clear()
            }
            // Out of sight: whether its roads are finished is not known
            delete Game.rooms.W2N1
            expect(countCarry()).to.equal(13)
        })
    })

    it('keeps what holds loot off the teardown list of a mine until it is done', () => {
        const storage = { structureType: STRUCTURE_STORAGE, store: {}, pos: { x: 17, y: 19 } }
        stub(roomUtils, 'getBuildableStructures').returns([storage] as any)
        const planned = { [STRUCTURE_ROAD]: [{ x: 17, y: 19 }] } as any
        expect(isBeingLooted('W2N1')).to.equal(true)
        expect(calculateBuildingDiff(target, planned)).to.deep.equal({})
        delete home.memory.loot
        expect(calculateBuildingDiff(target, planned)).to.have.property(STRUCTURE_STORAGE)
    })
})
