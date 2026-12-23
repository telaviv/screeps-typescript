import { expect } from 'chai'
import * as sinon from 'sinon'
import roleAttacker, { Attacker, calculateParts } from '../../../src/roles/attacker'
import { filter } from 'lodash'
import * as creepUtils from '../../../src/utils/creep'
import * as loot from '../../../src/loot'
import * as parking from '../../../src/utils/parking'
import * as roomPosition from '../../../src/utils/room-position'
import * as travel from '../../../src/utils/travel'

describe('attacker', () => {
    describe('attack()', () => {
        it('heals itself when it has no working ATTACK part', () => {
            const creep = {
                getActiveBodyparts: (type: BodyPartConstant) => (type === HEAL ? 1 : 0),
                attack: sinon.stub().returns(ERR_NO_BODYPART),
                heal: sinon.stub().returns(OK),
            }
            const target = { id: 'hostile' } as unknown as Creep
            const err = roleAttacker.attack(creep as unknown as Attacker, target)
            expect(err).to.equal(ERR_NO_BODYPART)
            expect(creep.heal.calledOnceWith(creep)).to.equal(true)
            expect(creep.attack.called).to.equal(false)
        })

        describe('on the way to its target', () => {
            afterEach(() => sinon.restore())

            /** Whether an unhurt attacker heals itself with a hostile creep at a range */
            const heals = (part: BodyPartConstant, range: number, towerEnergy = 0): boolean => {
                sinon.stub(travel, 'followCreep')
                const hostile = {
                    hits: 100,
                    getActiveBodyparts: (type: BodyPartConstant) => (type === part ? 1 : 0),
                }
                const tower = { structureType: STRUCTURE_TOWER, store: { energy: towerEnergy } }
                const creep = {
                    hits: 100,
                    hitsMax: 100,
                    room: {
                        find: (type: number) =>
                            type === FIND_HOSTILE_CREEPS ? [hostile] : [tower],
                    },
                    pos: {
                        isNearTo: () => range <= 1,
                        inRangeTo: (_: unknown, distance: number) => range <= distance,
                    },
                    getActiveBodyparts: () => 1,
                    attack: () => ERR_NOT_IN_RANGE,
                    heal: sinon.stub(),
                }
                roleAttacker.attack(creep as unknown as Attacker, hostile as unknown as Creep)
                sinon.restore()
                return creep.heal.called
            }

            it('heals itself at full health only when it can be hit this tick', () => {
                expect(heals(RANGED_ATTACK, 3)).to.equal(true)
                expect(heals(RANGED_ATTACK, 4)).to.equal(false)
                expect(heals(ATTACK, 1)).to.equal(true)
                expect(heals(ATTACK, 2)).to.equal(false)
                expect(heals(HEAL, 2)).to.equal(false)
                expect(heals(HEAL, 9, 10)).to.equal(true)
            })
        })
    })

    describe('cleanup() at home', () => {
        afterEach(() => sinon.restore())

        it('waits off the road while a player may come back, then recycles itself', () => {
            const parts = [[RANGED_ATTACK, ATTACK]]
            const hostiles = { 1000: { time: 1000, parts, player: true } }
            ;(global as any).Memory = { rooms: { W1N1: { hostiles } } }
            ;(global as any).Game = { ...(global as any).Game, time: 1600 }
            const park = sinon.stub(parking, 'parkOffRoad')
            const recycle = sinon.stub(creepUtils, 'recycle')
            const creep = {
                memory: { role: 'attack', roomName: 'W1N1', home: 'W1N1' },
                room: { name: 'W1N1' },
            } as unknown as Creep
            roleAttacker.cleanup(creep)
            expect(park.calledOnceWith(creep)).to.equal(true)
            expect(recycle.called).to.equal(false)

            Game.time = 2001
            roleAttacker.cleanup(creep)
            expect(recycle.calledOnceWith(creep)).to.equal(true)
        })
    })

    describe('run()', () => {
        afterEach(() => sinon.restore())

        it('goes home to be recycled once nothing is left to fight in its room', () => {
            const room = { name: 'W1N1', find: () => [], lookForAtArea: () => [] }
            ;(global as any).Game = { ...(global as any).Game, rooms: { W1N1: room } }
            const creep = {
                spawning: false,
                memory: { role: 'attack', roomName: 'W1N1', home: 'W2N2' },
                room,
                pos: { x: 25, y: 25 },
                notifyWhenAttacked: sinon.stub(),
                heal: sinon.stub(),
                getActiveBodyparts: () => 0,
            }
            const cleanup = sinon.stub(roleAttacker, 'cleanup')
            roleAttacker.run(creep as unknown as Attacker)
            expect(cleanup.calledOnceWith(creep as unknown as Creep)).to.equal(true)
        })

        it('leaves the structures of a room we loot standing, but not an invader core', () => {
            const structures: { structureType: string; hits: number }[] = [
                { structureType: STRUCTURE_STORAGE, hits: 10000 },
            ]
            const room = {
                name: 'W1N1',
                find: (type: number) => (type === FIND_HOSTILE_STRUCTURES ? structures : []),
                lookForAtArea: () => [],
            }
            ;(global as any).Game = { ...(global as any).Game, rooms: { W1N1: room } }
            const creep = {
                memory: { role: 'attack', roomName: 'W1N1', home: 'W2N2' },
                room,
                pos: { x: 25, y: 25, getRangeTo: () => 5 },
                notifyWhenAttacked: sinon.stub(),
                heal: sinon.stub(),
                getActiveBodyparts: () => 0,
            } as unknown as Attacker
            const cleanup = sinon.stub(roleAttacker, 'cleanup')
            const attack = sinon.stub(roleAttacker, 'attack')
            const looted = sinon.stub(loot, 'isBeingLooted').returns(true)
            roleAttacker.run(creep)
            expect(attack.called).to.equal(false)
            expect(cleanup.calledOnce).to.equal(true)

            structures.push({ structureType: STRUCTURE_INVADER_CORE, hits: 1000 })
            roleAttacker.run(creep)
            expect(attack.lastCall.args[1]).to.equal(structures[1])

            looted.returns(false)
            structures.pop()
            roleAttacker.run(creep)
            expect(attack.lastCall.args[1]).to.equal(structures[0])
        })

        describe('with nothing to fight', () => {
            const setup = (injured: unknown[], heals: number) => {
                const room = {
                    name: 'W1N1',
                    find: (type: number) => (type === FIND_MY_CREEPS ? injured : []),
                    lookForAtArea: () => [],
                }
                ;(global as any).Game = { ...(global as any).Game, rooms: { W1N1: room } }
                return {
                    name: 'attacker',
                    spawning: false,
                    memory: { role: 'attack', roomName: 'W1N1', home: 'W2N2' },
                    room,
                    pos: {
                        x: 25,
                        y: 25,
                        findClosestByRange: (creeps: Creep[]) => creeps[0],
                        isNearTo: () => true,
                    },
                    notifyWhenAttacked: sinon.stub(),
                    heal: sinon.stub(),
                    getActiveBodyparts: (type: BodyPartConstant) => (type === HEAL ? heals : 0),
                }
            }
            const hurt = { name: 'hurt', hits: 50, hitsMax: 100 }

            it('heals an injured creep of ours instead of going home', () => {
                const creep = setup([hurt], 1)
                const cleanup = sinon.stub(roleAttacker, 'cleanup')
                roleAttacker.run(creep as unknown as Attacker)
                expect(creep.heal.calledOnceWith(hurt)).to.equal(true)
                expect(cleanup.called).to.equal(false)
            })

            it('heals itself only while it is hurt', () => {
                sinon.stub(roleAttacker, 'cleanup')
                const creep = Object.assign(setup([], 1), { hits: 100, hitsMax: 100 })
                roleAttacker.run(creep as unknown as Attacker)
                expect(creep.heal.called).to.equal(false)

                creep.hits = 50
                roleAttacker.run(creep as unknown as Attacker)
                expect(creep.heal.calledOnceWith(creep)).to.equal(true)
            })

            it('goes home if it has no HEAL part', () => {
                const creep = setup([hurt], 0)
                const cleanup = sinon.stub(roleAttacker, 'cleanup')
                roleAttacker.run(creep as unknown as Attacker)
                expect(cleanup.calledOnce).to.equal(true)
            })
        })

        describe('outside its target room', () => {
            const setup = (targetHostiles: unknown[]) => {
                const home = { name: 'W2N2', find: () => [], lookForAtArea: () => [] }
                const target = {
                    name: 'W1N1',
                    find: (type: number) => (type === FIND_HOSTILE_CREEPS ? targetHostiles : []),
                }
                ;(global as any).Game = { ...(global as any).Game, rooms: { W1N1: target } }
                return {
                    spawning: false,
                    memory: { role: 'attack', roomName: 'W1N1', home: 'W2N2' },
                    room: home,
                    pos: { x: 0, y: 25 },
                    notifyWhenAttacked: sinon.stub(),
                    heal: sinon.stub(),
                    getActiveBodyparts: () => 0,
                }
            }

            it('goes home instead of back to a target room with nothing to fight', () => {
                const creep = setup([])
                const cleanup = sinon.stub(roleAttacker, 'cleanup')
                const move = sinon.stub(travel, 'moveToRoom')
                roleAttacker.run(creep as unknown as Attacker)
                expect(cleanup.calledOnce).to.equal(true)
                expect(move.called).to.equal(false)
            })

            it('attacks a hostile next to the exit and steps in past it', () => {
                const hostile = { getActiveBodyparts: () => 1 }
                const creep = setup([hostile]) as any
                const inside = { x: 1, y: 26, lookFor: () => [] }
                creep.room = Game.rooms.W1N1
                creep.pos.findInRange = () => [hostile]
                creep.pos.getDirectionTo = () => BOTTOM_RIGHT
                creep.pos.isNearTo = () => true
                creep.pos.getRangeTo = () => 1
                creep.attack = sinon.stub().returns(OK)
                creep.move = sinon.stub()
                sinon
                    .stub(roomPosition, 'getNonObstacleNeighbors')
                    .returns([{ x: 0, y: 26, lookFor: () => [] }, inside] as any)
                roleAttacker.run(creep as unknown as Attacker)
                expect(creep.attack.calledOnceWith(hostile)).to.equal(true)
                expect(creep.move.calledOnceWith(BOTTOM_RIGHT)).to.equal(true)
            })

            it('stays away from its target room once it saw it empty, even out of sight', () => {
                const creep = setup([])
                sinon.stub(roleAttacker, 'cleanup')
                const move = sinon.stub(travel, 'moveToRoom')
                roleAttacker.run(creep as unknown as Attacker)
                // Leaving the room, it loses sight of it
                ;(global as any).Game = { ...(global as any).Game, rooms: {} }
                roleAttacker.run(creep as unknown as Attacker)
                expect(move.called).to.equal(false)
            })

            it('heads for its target room when out of sight, if it has not seen it empty', () => {
                const creep = setup([])
                ;(global as any).Game = { ...(global as any).Game, rooms: {} }
                const move = sinon.stub(travel, 'moveToRoom')
                roleAttacker.run(creep as unknown as Attacker)
                expect(move.calledOnce).to.equal(true)
            })

            it('heads for a target room with hostiles in it', () => {
                const creep = setup([{ id: 'hostile' }])
                const cleanup = sinon.stub(roleAttacker, 'cleanup')
                const move = sinon.stub(travel, 'moveToRoom')
                roleAttacker.run(creep as unknown as Attacker)
                expect(move.calledOnce).to.equal(true)
                expect(cleanup.called).to.equal(false)
            })
        })
    })

    describe('calculateParts()', () => {
        it('produces bodies with at least one ATTACK part for valid capacities', () => {
            const checks = [
                { capacity: 130, minAttack: 1 }, // Minimum viable attacker: ATTACK + MOVE
                { capacity: 200, minAttack: 1 },
                { capacity: 300, minAttack: 1 },
                { capacity: 500, minAttack: 1 },
                { capacity: 1000, minAttack: 1 },
            ]

            for (const { capacity, minAttack } of checks) {
                const parts = calculateParts(capacity)
                const attacks = filter(parts, (p) => p === ATTACK)
                expect(attacks.length).to.be.at.least(
                    minAttack,
                    `Capacity ${capacity} should have at least ${minAttack} ATTACK parts`,
                )
            }
        })

        it('returns empty array when capacity is too low for ATTACK + MOVE', () => {
            const checks = [60, 100, 129] // Less than ATTACK(80) + MOVE(50) = 130

            for (const capacity of checks) {
                const parts = calculateParts(capacity)
                expect(parts.length).to.equal(
                    0,
                    `Capacity ${capacity} should return empty array (too low for attacker)`,
                )
            }
        })

        it('includes HEAL part when capacity is sufficient', () => {
            // HEAL(250) + ATTACK(80) + MOVE*2(100) = 430
            const capacity = 430
            const parts = calculateParts(capacity)
            const heals = filter(parts, (p) => p === HEAL)
            expect(heals.length).to.be.at.least(1, 'Should include HEAL part at capacity 430')
        })

        it('does not include HEAL part when capacity is insufficient', () => {
            const capacity = 400 // Less than 430
            const parts = calculateParts(capacity)
            const heals = filter(parts, (p) => p === HEAL)
            expect(heals.length).to.equal(0, 'Should not include HEAL part below capacity 430')
        })

        it('respects maxCopies parameter', () => {
            const capacity = 10000
            const maxCopies = 2
            const parts = calculateParts(capacity, maxCopies)
            const attacks = filter(parts, (p) => p === ATTACK)
            // With maxCopies=2, we should have at most 2 ATTACK parts from the main plan
            // (padding might add more TOUGH/MOVE, but ATTACK should be limited)
            expect(attacks.length).to.be.at.most(
                maxCopies + 1,
                'Should respect maxCopies limit (allowing 1 for heal)',
            )
        })

        it('has no more TOUGH parts than ATTACK parts', () => {
            // The attacker seen live: 4 ATTACK wanted, energy for far more
            const parts = calculateParts(2300, 4)
            const count = (type: BodyPartConstant) => filter(parts, (p) => p === type).length
            expect(count(ATTACK)).to.equal(4)
            expect(count(TOUGH)).to.equal(4)
            expect(count(HEAL)).to.equal(1)
            expect(count(MOVE)).to.equal(9)
        })

        it('never produces a body with only TOUGH and MOVE parts', () => {
            // Test various low capacities to ensure we never get TOUGH+MOVE without ATTACK
            const checks = [60, 80, 100, 120, 130, 150, 200]

            for (const capacity of checks) {
                const parts = calculateParts(capacity)
                if (parts.length > 0) {
                    const attacks = filter(parts, (p) => p === ATTACK)
                    const toughs = filter(parts, (p) => p === TOUGH)
                    const moves = filter(parts, (p) => p === MOVE)

                    // If we have TOUGH or MOVE, we must also have ATTACK
                    if (toughs.length > 0 || moves.length > 0) {
                        expect(attacks.length).to.be.at.least(
                            1,
                            `Capacity ${capacity} produced invalid body without ATTACK parts`,
                        )
                    }
                }
            }
        })
    })
})
