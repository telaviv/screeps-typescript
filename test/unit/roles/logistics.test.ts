import { expect } from 'chai'
import { restore, stub, SinonStub } from 'sinon'
import * as energyTask from '../../../src/tasks/usage-utils'
import * as creepUtils from '../../../src/utils/creep'
import * as roomUtils from '../../../src/utils/room'
import * as travel from '../../../src/utils/travel'
import * as virtualStorage from '../../../src/utils/virtual-storage'
import RoleLogistics, { calculateParts } from '../../../src/roles/logistics'
import { LogisticsCreep, TASK_UPGRADING } from '../../../src/roles/logistics-constants'
import EnergySinkManager from '../../../src/managers/energy-sink-manager'
import { getBuildManager } from '../../../src/managers/build-manager'
import { clearAll } from '../../../src/utils/time-cache'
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

        afterEach(() => restore())

        beforeEach(() => {
            stub(virtualStorage, 'getStorageStructures').returns([])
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

        describe('repairing a mine', () => {
            const base = { name: 'base', memory: { mines: [{ name: 'test' }] } }
            let moveToRoom: SinonStub
            let recycle: SinonStub
            let addEnergyTask: SinonStub
            /** Health of the most worn structure in the mine */
            let health: number

            const collect = () => (new RoleLogistics(creep) as any).getResources()

            beforeEach(() => {
                health = 0.95
                room.controller.my = false
                creep.memory.preference = 'repairing'
                creep.memory.currentTask = 'collecting'
                ;(creep as any).suicide = stub()
                stub(EnergySinkManager, 'canRepairNonWalls').callsFake(
                    (_room, threshold = 0.66) => health < threshold,
                )
                stub(EnergySinkManager, 'findRepairTarget').returns(null)
                stub(roomUtils, 'findMyRooms').returns([base] as any)
                stub(creepUtils, 'moveOffExitTile').returns(false)
                addEnergyTask = stub(energyTask, 'addEnergyTask').returns(true)
                moveToRoom = stub(travel, 'moveToRoom').returns(OK)
                recycle = stub(creepUtils, 'recycle')
            })

            afterEach(() => restore())

            it('goes to the base once nothing is worn much', () => {
                collect()
                expect(moveToRoom.calledOnceWithExactly(creep, 'base')).to.equal(true)
                expect(addEnergyTask.called).to.equal(false)
                expect(creep.memory.recycling).to.equal(true)
            })

            it('goes to the base when it has energy left but nothing to repair', () => {
                new RoleLogistics(creep).repair()
                expect(moveToRoom.calledOnceWithExactly(creep, 'base')).to.equal(true)
            })

            it('stays while something is worn', () => {
                health = 0.8
                collect()
                expect(moveToRoom.called).to.equal(false)
                expect(addEnergyTask.calledOnce).to.equal(true)
            })

            it('is recycled at the base, whatever wears in the meantime', () => {
                creep.memory.recycling = true
                health = 0.1
                creep.room = base as any
                new RoleLogistics(creep).run()
                expect(recycle.calledOnceWithExactly(creep)).to.equal(true)
            })

            it('does not start over on its way out of the mine', () => {
                creep.memory.recycling = true
                health = 0.1
                new RoleLogistics(creep).run()
                expect(moveToRoom.calledOnceWithExactly(creep, 'base')).to.equal(true)
            })

            it('dies if the mine was given up', () => {
                ;(roomUtils.findMyRooms as SinonStub).returns([])
                collect()
                expect((creep as any).suicide.calledOnce).to.equal(true)
            })

            it('leaves other workers and repairers in a base alone', () => {
                creep.memory.preference = 'worker'
                collect()
                creep.memory.preference = 'repairing'
                room.controller.my = true
                collect()
                expect(addEnergyTask.calledTwice).to.equal(true)
                expect(moveToRoom.called).to.equal(false)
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

            it('should leave an RCL 8 controller to a boosted upgrader, unless a downgrade is near', () => {
                buildManager.hasNonWallConstructionSites.returns(false)
                room.controller.level = 8
                room.controller.ticksToDowngrade = 150000
                const upgrader: any = {
                    room,
                    memory: { role: 'static-upgrader' },
                    body: [{ type: WORK }],
                }
                Game.creeps = { upgrader }
                clearAll()

                new RoleLogistics(creep).upgrade()
                expect(creep.upgradeController.callCount).to.equal(1)

                upgrader.body[0].boost = 'GH'
                clearAll()
                new RoleLogistics(creep).upgrade()
                expect(creep.upgradeController.callCount).to.equal(1)
                expect(creep.memory.currentTask).to.equal('no-task')

                room.controller.level = 7
                new RoleLogistics(creep).upgrade()
                expect(creep.upgradeController.callCount).to.equal(2)

                room.controller.level = 8
                room.controller.ticksToDowngrade = 1000
                new RoleLogistics(creep).upgrade()
                expect(creep.upgradeController.callCount).to.equal(3)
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

        describe('building while the storage is low', () => {
            let stored: number
            const factory = { structureType: STRUCTURE_FACTORY, pos: { x: 1, y: 1 } }
            const extension = { structureType: STRUCTURE_EXTENSION, pos: { x: 9, y: 9 } }

            /** The site built this tick, with the sites given nearest first */
            const build = (time: number, ...sites: any[]) => {
                const worker: any = creep
                worker.build = stub().returns(OK)
                worker.pos.findClosestByRange = (targets: any[]) => targets[0] ?? null
                Game.time = time
                room.controller.level = 7
                room.storage = { store: { getUsedCapacity: () => stored } }
                const logistics = new RoleLogistics(creep)
                stub(logistics, 'getNonWallSites').returns(sites)
                ;(logistics as any).build()
                return worker.build.called ? worker.build.firstCall.args[0] : null
            }

            it('skips ticks below half the floor', () => {
                stored = 37500
                expect(build(1001, factory)).to.equal(factory)
                stored = 37499
                expect(build(1001, factory)).to.equal(null)
                expect(build(1004, factory)).to.equal(factory)
            })

            it('builds what the room needs to recover first, at full speed', () => {
                stored = 37499
                expect(build(1001, factory, extension)).to.equal(extension)
                stored = 37500
                expect(build(1001, factory, extension)).to.equal(factory)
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
