import { expect } from 'chai'
import { SinonStub, restore, stub } from 'sinon'
import { PREFERENCE_WORKER, TASK_UPGRADING } from '../../../src/roles/logistics-constants'
import runStrategy, {
    hasGeneralWork,
    needsGeneralWorker,
    needsMobileUpgrader,
} from '../../../src/spawn/strategy/rcl-2'
import * as constructionFeatures from '../../../src/construction-features'
import * as strategyUtils from '../../../src/spawn/strategy/utils'
import * as virtualStorage from '../../../src/utils/virtual-storage'
import DefenseDepartment from '../../../src/defense-department'
import { RoomManager } from '../../../src/managers/room-manager'
import RoomQuery from '../../../src/spawn/room-query'
import roleHarvester from '../../../src/roles/harvester'
import SourcesManager from '../../../src/managers/sources-manager'
import WarDepartment, { WarStatus } from '../../../src/war-department'
import roleControllerHauler from '../../../src/roles/controller-hauler'
import roleStaticLinkHauler from '../../../src/roles/static-link-hauler'
import roleStaticUpgrader from '../../../src/roles/static-upgrader'
import { clearAll } from '../../../src/utils/time-cache'
import { SpawnManager } from '../../../src/managers/spawn-manager'

const ROOM = 'W1N1'

describe('upgraders in rooms with links', () => {
    let room: Room
    let creeps: Record<string, unknown>

    const addCreep = (role: string, preference?: string) => {
        const name = `${role}:${Object.keys(creeps).length}`
        creeps[name] = { name, room, memory: { role, preference, home: ROOM, tasks: [] } }
    }

    beforeEach(() => {
        creeps = {}
        room = { name: ROOM, memory: {} } as unknown as Room
        ;(global as any).Game = {
            time: 1,
            cpu: { limit: 100, getUsed: () => 0 },
            creeps,
            rooms: { [ROOM]: room },
        }
        clearAll()
    })

    it('wants a mobile upgrader when there is no controller link', () => {
        addCreep('logistics', PREFERENCE_WORKER)
        expect(needsMobileUpgrader(new RoomQuery(room), false)).to.equal(true)
    })

    it('only wants one', () => {
        addCreep('logistics', TASK_UPGRADING)
        expect(needsMobileUpgrader(new RoomQuery(room), false)).to.equal(false)
    })

    it('leaves upgrading to the static upgrader once there is a controller link', () => {
        expect(needsMobileUpgrader(new RoomQuery(room), true)).to.equal(false)
        addCreep('static-upgrader')
        clearAll()
        expect(needsMobileUpgrader(new RoomQuery(room), false)).to.equal(false)
    })

    it('still replaces the general worker when only an upgrader is left', () => {
        addCreep('logistics', TASK_UPGRADING)
        expect(needsGeneralWorker(new RoomQuery(room))).to.equal(true)
        addCreep('logistics', PREFERENCE_WORKER)
        clearAll()
        expect(needsGeneralWorker(new RoomQuery(room))).to.equal(false)
    })

    describe('hasGeneralWork', () => {
        const roomWith = (found: {
            towers?: number
            sites?: number
            siteType?: string
            fragile?: boolean
            stored?: number
        }) =>
            ({
                name: ROOM,
                controller: { level: 6 },
                storage: { store: { getUsedCapacity: () => found.stored ?? 60000 } },
                find: (type: number, opts?: { filter: unknown }) => {
                    if (type === FIND_MY_CONSTRUCTION_SITES) {
                        return Array(found.sites ?? 0).fill({ structureType: found.siteType })
                    }
                    if (typeof opts?.filter === 'function') {
                        // The fragile rampart check
                        return found.fragile ? [{}] : []
                    }
                    return Array(found.towers ?? 0).fill({ structureType: STRUCTURE_TOWER })
                },
            } as unknown as Room)

        it('has none in a room with a tower and nothing to build', () => {
            expect(hasGeneralWork(roomWith({ towers: 1 }))).to.equal(false)
        })

        it('has some while there is something to build', () => {
            expect(hasGeneralWork(roomWith({ towers: 1, sites: 1 }))).to.equal(true)
            // No worker builds ramparts
            const ramparts = { towers: 1, sites: 2, siteType: STRUCTURE_RAMPART }
            expect(hasGeneralWork(roomWith(ramparts))).to.equal(false)
        })

        it('leaves fragile ramparts to the mason, however little is stored', () => {
            expect(hasGeneralWork(roomWith({ towers: 1, fragile: true }))).to.equal(false)
            const poor = roomWith({ towers: 1, fragile: true, stored: 40000 })
            expect(hasGeneralWork(poor)).to.equal(false)
        })

        it('always has some without a tower to do the repairs', () => {
            expect(hasGeneralWork(roomWith({}))).to.equal(true)
        })
    })

    describe('spawn strategy with three links', () => {
        let spawnCreep: SinonStub
        let canCreateStatic: SinonStub
        let spawn: StructureSpawn

        beforeEach(() => {
            spawnCreep = stub().returns(OK)
            Object.assign(room, {
                energyAvailable: 2300,
                energyCapacityAvailable: 2300,
                controller: { level: 6 },
                storage: { store: { getUsedCapacity: () => 60000 } },
                find: (_type: number, opts?: any) =>
                    opts?.filter?.structureType === STRUCTURE_SPAWN ? [spawn] : [],
            })
            spawn = { id: 'spawn', name: 'Spawn1', room, spawning: null, spawnCreep } as any
            stub(constructionFeatures, 'getStationaryPoints').returns({ sources: { a: 1 } } as any)
            stub(strategyUtils, 'isEnergyRestricted').returns(false)
            stub(strategyUtils, 'shouldOperateAtLimitedCapacity').returns(false)
            stub(virtualStorage, 'getVirtualStorage').returns(null)
            stub(DefenseDepartment.prototype, 'needsDefenders').returns(false)
            stub(DefenseDepartment.prototype, 'needsHealer').returns(false)
            stub(DefenseDepartment.prototype, 'hasOverwhelmingHealing').returns(false)
            stub(RoomManager.prototype, 'getScoutRoomTasks').returns([])
            stub(RoomManager.prototype, 'canClaimRoom').returns(false)
            stub(RoomQuery.prototype, 'linkCount').returns(3)
            stub(RoomQuery.prototype, 'allRoadsBuilt').returns(true)
            stub(SourcesManager.prototype, 'hasAllContainerHarvesters').returns(true)
            stub(SourcesManager.prototype, 'hasEnoughHarvesters').returns(true)
            stub(WarDepartment.prototype, 'status').get(() => WarStatus.NONE)
            stub(roleStaticLinkHauler, 'canCreate').returns(false)
            canCreateStatic = stub(roleStaticUpgrader, 'canCreate').returns(false)
            addCreep('harvester')
            addCreep('energy-hauler')
            addCreep('energy-hauler')
            addCreep('mason')
        })

        afterEach(() => restore())

        /** Runs the strategy over the ticks in which it is throttled */
        const firstSpawned = (): string | undefined => {
            for (let time = 1; time <= 4 && !spawnCreep.called; time++) {
                Game.time = time
                clearAll()
                runStrategy(new SpawnManager(room as any))
            }
            return spawnCreep.called ? spawnCreep.firstCall.args[2].memory.preference : undefined
        }

        it('builds an upgrader', () => {
            addCreep('logistics', PREFERENCE_WORKER)
            expect(firstSpawned()).to.equal(TASK_UPGRADING)
        })

        it('builds the general worker before the upgrader', () => {
            expect(firstSpawned()).to.equal(PREFERENCE_WORKER)
        })

        it('goes without the general worker in a room with a tower and no work for it', () => {
            ;(room as any).find = (_type: number, opts?: { filter?: any }) =>
                opts?.filter?.structureType === STRUCTURE_SPAWN
                    ? [spawn]
                    : opts?.filter?.structureType === STRUCTURE_TOWER
                    ? [{}]
                    : []
            expect(firstSpawned()).to.equal(TASK_UPGRADING)
        })

        it('replaces the general worker while an upgrader is alive', () => {
            addCreep('logistics', TASK_UPGRADING)
            expect(firstSpawned()).to.equal(PREFERENCE_WORKER)
        })

        it('prefers the static upgrader when there is a controller link', () => {
            addCreep('logistics', PREFERENCE_WORKER)
            canCreateStatic.returns(true)
            const create = stub(roleStaticUpgrader, 'create').returns(OK)
            firstSpawned()
            expect(create.called).to.equal(true)
            expect(spawnCreep.called).to.equal(false)
        })

        describe('with a container standing in for the controller link', () => {
            let stored: number
            let createHauler: SinonStub
            let createUpgrader: SinonStub

            beforeEach(() => {
                stored = 20000
                Object.assign(room, {
                    controller: { level: 4 },
                    storage: { store: { getUsedCapacity: () => stored } },
                })
                stub(virtualStorage, 'getStorageStructures').returns([room.storage] as any)
                stub(virtualStorage, 'getVirtualControllerLink').returns({
                    structureType: STRUCTURE_CONTAINER,
                } as any)
                canCreateStatic.returns(true)
                createHauler = stub(roleControllerHauler, 'create').returns(OK)
                createUpgrader = stub(roleStaticUpgrader, 'create').returns(OK)
                addCreep('logistics', PREFERENCE_WORKER)
                addCreep('rebalancer')
            })

            for (const links of [0, 2]) {
                describe(`and ${links} links`, () => {
                    beforeEach(() => {
                        ;(RoomQuery.prototype.linkCount as unknown as SinonStub).returns(links)
                    })

                    it('spawns the hauler first', () => {
                        firstSpawned()
                        expect(createHauler.called).to.equal(true)
                        expect(createUpgrader.called).to.equal(false)
                        expect(spawnCreep.called).to.equal(false)
                    })

                    it('then the static upgrader instead of a mobile one', () => {
                        addCreep('controller-hauler')
                        firstSpawned()
                        expect(createHauler.called).to.equal(false)
                        expect(createUpgrader.called).to.equal(true)
                        expect(spawnCreep.called).to.equal(false)
                    })

                    it('spawns none of them below the storage floor', () => {
                        stored = 9000
                        ;(global as any).Memory = { rooms: {}, creeps: {} }
                        Object.assign(Game, { constructionSites: {} })
                        expect(firstSpawned()).to.equal(undefined)
                        expect(createHauler.called).to.equal(false)
                        expect(createUpgrader.called).to.equal(false)
                    })

                    it('spawns a mobile upgrader there when a downgrade is near', () => {
                        stored = 9000
                        Object.assign(room, { controller: { level: 4, ticksToDowngrade: 4999 } })
                        expect(firstSpawned()).to.equal(TASK_UPGRADING)
                    })
                })
            }
        })

        /** Adds a static upgrader that took 300 ticks to walk to its spot */
        const addStaticUpgrader = (ticksToLive: number) => {
            addCreep('static-upgrader')
            const upgrader = Object.values(creeps).pop() as any
            Object.assign(upgrader, { ticksToLive, body: Array(26).fill({ type: WORK }) })
            upgrader.memory.tripTicks = 300
        }

        it('replaces the static upgrader in time for the walk', () => {
            addCreep('logistics', PREFERENCE_WORKER)
            // 78 ticks to spawn, 300 to walk and 50 to spare
            addStaticUpgrader(427)
            canCreateStatic.returns(true)
            const create = stub(roleStaticUpgrader, 'create').returns(OK)
            firstSpawned()
            expect(create.called).to.equal(true)
        })

        describe('with an upgrader at the link and a mine without a harvester', () => {
            let createUpgrader: SinonStub
            let createHarvester: SinonStub

            beforeEach(() => {
                ;(global as any).Memory = { rooms: {}, creeps: {}, miningEnabled: true }
                addCreep('logistics', PREFERENCE_WORKER)
                addStaticUpgrader(1500)
                canCreateStatic.returns(true)
                stub(roleStaticUpgrader, 'isExtraNeeded').returns(true)
                stub(RoomQuery.prototype, 'getMineManagers').returns([
                    {
                        name: 'W2N1',
                        needsProtection: () => false,
                        hasEnoughHarvesters: () => false,
                        needsReserverUrgently: () => false,
                        haulerShortfallRatio: () => 0,
                        needsAttention: () => true,
                        getNextHarvesterTarget: () => ({ source: 'source', pos: { x: 1, y: 1 } }),
                    },
                ] as any)
                createUpgrader = stub(roleStaticUpgrader, 'create').returns(OK)
                createHarvester = stub(roleHarvester, 'create').returns(OK)
            })

            const store = (energy: number) =>
                Object.assign(room, { storage: { store: { getUsedCapacity: () => energy } } })

            it('spawns another upgrader first with more stored than the target', () => {
                store(200000)
                firstSpawned()
                expect(createUpgrader.called).to.equal(true)
                expect(createHarvester.called).to.equal(false)
            })

            it('sees to the mine first otherwise', () => {
                store(100000)
                firstSpawned()
                expect(createHarvester.called).to.equal(true)
                expect(createUpgrader.called).to.equal(false)
            })
        })

        it('does not replace it earlier than that, nor twice', () => {
            addStaticUpgrader(428)
            expect(roleStaticUpgrader.isNeeded(room)).to.equal(false)
            creeps = {}
            Game.creeps = creeps as any
            clearAll()
            addStaticUpgrader(100)
            addStaticUpgrader(1500)
            expect(roleStaticUpgrader.isNeeded(room)).to.equal(false)
        })
    })
})
