import { expect } from 'chai'
import { restore, stub, SinonStub } from 'sinon'
import * as energyTask from '../../../src/tasks/usage-utils'
import * as travel from '../../../src/utils/travel'
import RoleLogistics, { calculateParts } from '../../../src/roles/logistics'
import { LogisticsCreep, TASK_UPGRADING } from '../../../src/roles/logistics-constants'
import { getBuildManager } from '../../../src/managers/build-manager'
import { filter } from 'lodash'

describe('logistics', () => {
    describe('calculateParts()', () => {
        it('produces the correct amount of parts', () => {
            const checks = [
                { capacity: 300, work: 1, carry: 1, move: 2 },
                { capacity: 350, work: 1, carry: 1, move: 2 },
                { capacity: 400, work: 1, carry: 1, move: 2 },
                { capacity: 450, work: 1, carry: 1, move: 2 },
                { capacity: 500, work: 2, carry: 2, move: 4 },
                { capacity: 550, work: 2, carry: 2, move: 4 },
                { capacity: 600, work: 2, carry: 2, move: 4 },
            ]

            for (const { capacity, work, move, carry } of checks) {
                const parts = calculateParts(capacity)
                const works = filter(parts, (p) => p === WORK)
                const moves = filter(parts, (p) => p === MOVE)
                const carrys = filter(parts, (p) => p === CARRY)
                expect(works.length).to.equal(work)
                expect(moves.length).to.equal(move)
                expect(carrys.length).to.equal(carry)
            }
        })
    })

    describe('RoleLogistics', () => {
        let creep: LogisticsCreep & { upgradeController: SinonStub }
        let buildManager: { hasNonWallConstructionSites: SinonStub }
        let room: any

        beforeEach(() => {
            room = {
                name: 'test',
                controller: {
                    ticksToDowngrade: 10000,
                    my: true,
                },
                find: stub().returns([]),
            }

            creep = {
                name: 'test-creep',
                room,
                memory: {
                    role: 'logistics',
                    home: 'test',
                    preference: 'worker',
                    currentTask: 'upgrading',
                    tasks: [],
                    idleTimestamp: null,
                },
                store: {
                    getUsedCapacity: () => 50,
                    getCapacity: () => 100,
                },
                upgradeController: stub().returns(OK),
                say: stub(),
                pos: { inRangeTo: () => true, lookFor: () => [] },
            } as unknown as LogisticsCreep & { upgradeController: SinonStub }

            buildManager = {
                hasNonWallConstructionSites: stub(),
            }

            global.Game = {
                time: 1001,
                rooms: { test: room },
                cpu: {
                    getUsed: () => 0,
                },
            } as unknown as Game
        })

        describe('signing', () => {
            const canSign = () => (new RoleLogistics(creep) as any).canSign() as boolean

            beforeEach(() => {
                room.memory = {}
                ;(global.Game as any).creeps = {}
                ;(global.Game as any).time = 5000
            })

            it('signs an unsigned home room once in it', () => {
                expect(canSign()).to.equal(true)
            })

            it('waits until it reaches a home room far away', () => {
                creep.room = { name: 'elsewhere' } as any
                expect(canSign()).to.equal(false)
            })
        })

        describe('collecting away from home', () => {
            let moveToRoom: SinonStub

            beforeEach(() => {
                ;(global as any).Memory = { rooms: {}, creeps: {} }
                creep.room = { name: 'W57S27' } as any
                creep.memory.home = 'test'
                stub(energyTask, 'addEnergyTask').returns(false)
                moveToRoom = stub(travel, 'moveToRoom').returns(OK)
            })

            afterEach(() => restore())

            it('keeps going home when there is nothing to collect on the way', () => {
                ;(new RoleLogistics(creep) as any).getResources()
                expect(moveToRoom.calledOnceWith(creep, 'test')).to.equal(true)
            })
        })

        describe('upgrade behavior', () => {
            beforeEach(() => {
                ;(getBuildManager as any) = stub().returns(buildManager)
            })

            it('should interrupt upgrading when construction sites exist', () => {
                // Setup
                buildManager.hasNonWallConstructionSites.returns(true)

                // Execute
                const logistics = new RoleLogistics(creep)
                logistics.upgrade()

                // Verify
                expect(buildManager.hasNonWallConstructionSites.called).to.be.true
                expect(creep.memory.currentTask).to.equal('building')
                expect(creep.upgradeController.called).to.be.false
            })

            it('should continue upgrading when no construction sites exist', () => {
                // Setup
                buildManager.hasNonWallConstructionSites.returns(false)

                // Execute
                const logistics = new RoleLogistics(creep)
                logistics.upgrade()

                // Verify
                expect(buildManager.hasNonWallConstructionSites.called).to.be.true
                expect(creep.upgradeController.called).to.be.true
            })

            it('should skip ticks while the storage is low, unless a downgrade is near', () => {
                buildManager.hasNonWallConstructionSites.returns(false)
                room.controller.my = true
                room.controller.level = 4
                room.controller.ticksToDowngrade = 40000
                room.storage = { store: { getUsedCapacity: () => 4999 } }

                new RoleLogistics(creep).upgrade()
                expect(creep.upgradeController.called).to.be.false

                room.controller.ticksToDowngrade = 1000
                new RoleLogistics(creep).upgrade()
                expect(creep.upgradeController.called).to.be.true
            })

            it('should not check construction sites if controller is missing', () => {
                // Setup
                room.controller = null
                buildManager.hasNonWallConstructionSites.returns(true)

                // Execute
                const logistics = new RoleLogistics(creep)
                logistics.upgrade()

                // Verify
                expect(buildManager.hasNonWallConstructionSites.called).to.be.false
                expect(creep.upgradeController.called).to.be.false
            })

            it('should continue upgrading when preference is upgrading and controller level < 2', () => {
                // Setup
                room.controller.level = 1
                buildManager.hasNonWallConstructionSites.returns(true)
                creep.memory.preference = TASK_UPGRADING

                // Execute
                const logistics = new RoleLogistics(creep)
                logistics.upgrade()

                // Verify
                expect(buildManager.hasNonWallConstructionSites.called).to.be.true
                expect(creep.memory.currentTask).to.equal(TASK_UPGRADING)
                expect(creep.upgradeController.called).to.be.true
            })
        })

        describe('task prioritization', () => {
            beforeEach(() => {
                ;(getBuildManager as any) = stub().returns(buildManager)
            })

            it('should prioritize building when spawn is missing', () => {
                // Setup
                const roomUtils = require('../../../src/utils/room')
                ;(roomUtils.hasNoSpawns as any) = stub().returns(true)
                buildManager.hasNonWallConstructionSites.returns(false)

                // Execute
                const logistics = new RoleLogistics(creep)
                logistics['assignWorkerPreference']()

                // Verify
                expect(creep.memory.currentTask).to.equal('building')
            })
        })
    })
})
