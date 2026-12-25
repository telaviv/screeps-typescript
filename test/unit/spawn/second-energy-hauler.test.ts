import { expect } from 'chai'
import { restore, stub, SinonStub } from 'sinon'

import * as constructionFeatures from '../../../src/construction-features'
import roleEnergyHauler from '../../../src/roles/energy-hauler'
import RoleLogistics from '../../../src/roles/logistics'
import SourcesManager from '../../../src/managers/sources-manager'
import RoomQuery from '../../../src/spawn/room-query'
import { linkStrategy, swarmStrategy } from '../../../src/spawn/strategy/rcl-2'
import { RoomManager } from '../../../src/managers/room-manager'
import roleStaticLinkHauler from '../../../src/roles/static-link-hauler'
import roleStaticUpgrader from '../../../src/roles/static-upgrader'
import roleRebalancer, { MAX_CARRY, MAX_CARRY_WITH_LINKS } from '../../../src/roles/rebalancer'
import * as linkManager from '../../../src/managers/link-manager'
import * as virtualStorage from '../../../src/utils/virtual-storage'
import * as strategyUtils from '../../../src/spawn/strategy/utils'
import * as TimeCache from '../../../src/utils/time-cache'
import { SpawnManager } from '../../../src/managers/spawn-manager'

describe('swarm strategy: the 2nd energy hauler', () => {
    let createHauler: SinonStub
    let createWorker: SinonStub

    beforeEach(() => {
        const hauler = {
            name: 'h',
            room: { name: 'W1N1' },
            memory: { role: 'energy-hauler', home: 'W1N1', tasks: [] },
            ticksToLive: 1400,
            body: new Array(10).fill({ type: CARRY }),
        }
        ;(global as any).Game = {
            time: 1,
            creeps: { h: hauler },
            rooms: {},
            cpu: { getUsed: () => 0 },
        }
        ;(global as any).Memory = { rooms: { W1N1: {} } }
        TimeCache.clearAll()
        stub(constructionFeatures, 'getStationaryPoints').returns({ sources: {} } as any)
        stub(SourcesManager.prototype, 'hasAllContainerHarvesters').returns(true)
        stub(SourcesManager.prototype, 'hasEnoughHarvesters').returns(true)
        stub(RoomQuery.prototype, 'allRoadsBuilt').returns(true)
        stub(strategyUtils, 'shouldOperateAtLimitedCapacity').returns(false)
        stub(strategyUtils, 'isEnergyRestricted').returns(false)
        createHauler = stub(roleEnergyHauler, 'create').returns(OK)
        createWorker = stub(RoleLogistics, 'createCreep').returns(OK)
    })

    afterEach(() => restore())

    it('comes before workers and upgraders, with only one hauler', () => {
        const room = {
            name: 'W1N1',
            energyAvailable: 800,
            energyCapacityAvailable: 800,
            memory: {},
            find: () => [],
        }
        swarmStrategy({ room } as unknown as SpawnManager)
        expect(createHauler.calledOnce).to.equal(true)
        expect(createWorker.called).to.equal(false)
    })

    it('spawns a 3rd once the base keeps 3, before workers and upgraders', () => {
        const game = (global as any).Game
        game.creeps.h2 = { ...game.creeps.h, name: 'h2' }
        TimeCache.clearAll()
        const room = {
            name: 'W1N1',
            energyAvailable: 800,
            energyCapacityAvailable: 800,
            memory: { energyHaulerControl: { target: 3, ticks: 0, spawnWait: 0, haulerIdle: 0 } },
            find: () => [],
        }
        swarmStrategy({ room } as unknown as SpawnManager)
        expect(createHauler.calledOnce).to.equal(true)
        expect(createWorker.called).to.equal(false)
    })

    it('is followed by a worker only while there is something to build', () => {
        const game = (global as any).Game
        game.creeps.h2 = { ...game.creeps.h, name: 'h2' }
        stub(roleStaticUpgrader, 'canCreate').returns(false)
        const spawnNext = (sites: string[], towers = 1) => {
            TimeCache.clearAll()
            createWorker.resetHistory()
            const structures = new Array(towers).fill({ structureType: STRUCTURE_TOWER, my: true })
            const room = {
                name: 'W1N1',
                energyAvailable: 800,
                energyCapacityAvailable: 800,
                memory: {},
                find: (type: number, opts?: { filter: { structureType: string } }) => {
                    if (type === FIND_MY_CONSTRUCTION_SITES) {
                        return sites.map((structureType) => ({ structureType }))
                    }
                    if (type !== FIND_MY_STRUCTURES) return []
                    return structures.filter(
                        (s) => !opts || s.structureType === opts.filter.structureType,
                    )
                },
            }
            ;(global as any).Memory.rooms.W1N1 = room.memory
            swarmStrategy({ room } as unknown as SpawnManager)
            return createWorker.args[0]?.[1]
        }
        expect(spawnNext([STRUCTURE_ROAD])).to.equal('worker')
        expect(spawnNext([], 0)).to.equal('worker')
        expect(spawnNext([])).to.equal('upgrading')
        expect(spawnNext([STRUCTURE_RAMPART])).to.equal('upgrading')
    })

    describe('in a base on links', () => {
        const runLinkStrategy = (secondHaulerTicks: number, canCreateUpgrader = false) => {
            const game = (global as any).Game
            game.creeps.h2 = { ...game.creeps.h, name: 'h2', ticksToLive: secondHaulerTicks }
            game.creeps.w = {
                name: 'w',
                room: { name: 'W1N1' },
                memory: { role: 'logistics', preference: 'worker', home: 'W1N1', tasks: [] },
            }
            TimeCache.clearAll()
            stub(RoomManager.prototype, 'canClaimRoom').returns(false)
            stub(RoomManager.prototype, 'getScoutRoomTasks').returns([])
            stub(roleStaticLinkHauler, 'canCreate').returns(false)
            stub(roleStaticUpgrader, 'canCreate').returns(canCreateUpgrader)
            const room = {
                name: 'W1N1',
                energyAvailable: 2300,
                energyCapacityAvailable: 2300,
                memory: {
                    energyHaulerControl: { target: 3, ticks: 0, spawnWait: 0, haulerIdle: 0 },
                },
                find: () => [],
            }
            ;(global as any).Memory.rooms.W1N1 = room.memory
            linkStrategy({ room } as unknown as SpawnManager)
        }

        it('keeps 2, even when the control asks for 3', () => {
            runLinkStrategy(1400)
            expect(createHauler.called).to.equal(false)
        })

        it('keeps a small rebalancer, or as many as the control asks for without source links', () => {
            const createRebalancer = stub(roleRebalancer, 'create').returns(OK)
            stub(virtualStorage, 'getStorageStructures').returns([{ id: 'storage1' }] as any)
            const linked = stub(linkManager, 'hasLinkedSource').returns(true)
            const game = (global as any).Game
            runLinkStrategy(1400)
            expect(createRebalancer.lastCall.args[3]).to.equal(MAX_CARRY_WITH_LINKS)
            game.creeps.r = {
                ...game.creeps.h,
                name: 'r',
                memory: { home: 'W1N1', tasks: [], role: 'rebalancer' },
            }
            const run = () => {
                createRebalancer.resetHistory()
                TimeCache.clearAll()
                const memory = {
                    rebalancerControl: { target: 2, ticks: 0, sourceWait: 0, rebalancerIdle: 0 },
                }
                ;(global as any).Memory.rooms.W1N1 = memory
                const room = {
                    name: 'W1N1',
                    energyAvailable: 2300,
                    energyCapacityAvailable: 2300,
                    memory,
                    find: () => [],
                }
                linkStrategy({ room } as unknown as SpawnManager)
                return createRebalancer
            }
            expect(run().called).to.equal(false)
            linked.returns(false)
            expect(run().lastCall.args[3]).to.equal(MAX_CARRY)
        })

        it('spawns an extra static upgrader rather than latent workers', () => {
            const createUpgrader = stub(roleStaticUpgrader, 'create').returns(OK)
            stub(roleStaticUpgrader, 'isExtraNeeded').returns(true)
            stub(roleStaticUpgrader, 'isNeeded').returns(false)
            stub(strategyUtils, 'isLatentWorkerDue').returns(true)
            stub(linkManager, 'hasLinkedSource').returns(true)
            stub(linkManager.default, 'hasControllerLink').returns(true)
            runLinkStrategy(1400, true)
            expect(createUpgrader.calledOnce).to.equal(true)
            expect(createWorker.called).to.equal(false)
        })

        it('spawns a replacement for one about to die, so 3 for a while', () => {
            runLinkStrategy(10)
            expect(createHauler.calledOnce).to.equal(true)
        })
    })

    it('keeps a rebalancer while the storage is being built where its container was', () => {
        const game = (global as any).Game
        const creep = (name: string, memory: object) => ({
            ...game.creeps.h,
            name,
            memory: { home: 'W1N1', tasks: [], ...memory },
        })
        game.creeps.h2 = creep('h2', { role: 'energy-hauler' })
        game.creeps.w = creep('w', { role: 'logistics', preference: 'worker' })
        game.creeps.u = creep('u', { role: 'logistics', preference: 'upgrading' })
        game.creeps.b = creep('b', { role: 'logistics', preference: 'building' })
        stub(virtualStorage, 'getStorageStructures').returns([])
        stub(roleStaticUpgrader, 'canCreate').returns(false)
        // Ends the strategy at the step after the rebalancers
        stub(RoomManager.prototype, 'canClaimRoom').returns(true)
        stub(RoomManager.prototype, 'claimRoom')
        const createRebalancer = stub(roleRebalancer, 'create').returns(OK)
        const spawnNext = (site: string) => {
            TimeCache.clearAll()
            createRebalancer.resetHistory()
            const room = {
                name: 'W1N1',
                energyAvailable: 800,
                energyCapacityAvailable: 800,
                memory: {},
                find: (type: number) =>
                    type === FIND_MY_CONSTRUCTION_SITES ? [{ structureType: site }] : [],
            }
            ;(global as any).Memory.rooms.W1N1 = room.memory
            swarmStrategy({ room } as unknown as SpawnManager)
            return createRebalancer.callCount
        }
        expect(spawnNext(STRUCTURE_STORAGE)).to.equal(1)
        // Before RCL 4, without the container either, there is nowhere to bring energy to
        expect(spawnNext(STRUCTURE_ROAD)).to.equal(0)
    })

    it('spawns a 2nd rebalancer once the rebalancer control asks for 2', () => {
        const game = (global as any).Game
        const creep = (name: string, memory: object) => ({
            ...game.creeps.h,
            name,
            memory: { home: 'W1N1', tasks: [], ...memory },
        })
        game.creeps.h2 = creep('h2', { role: 'energy-hauler' })
        game.creeps.w = creep('w', { role: 'logistics', preference: 'worker' })
        game.creeps.u = creep('u', { role: 'logistics', preference: 'upgrading' })
        game.creeps.r = creep('r', { role: 'rebalancer' })
        TimeCache.clearAll()
        stub(virtualStorage, 'getStorageStructures').returns([{ id: 'storage1' }] as any)
        stub(roleStaticUpgrader, 'canCreate').returns(false)
        const createRebalancer = stub(roleRebalancer, 'create').returns(OK)
        const room = {
            name: 'W1N1',
            energyAvailable: 800,
            energyCapacityAvailable: 800,
            memory: {
                rebalancerControl: { target: 2, ticks: 0, sourceWait: 0, rebalancerIdle: 0 },
            },
            find: () => [],
        }
        ;(global as any).Memory.rooms.W1N1 = room.memory
        swarmStrategy({ room } as unknown as SpawnManager)
        expect(createHauler.called).to.equal(false)
        expect(createWorker.called).to.equal(false)
        expect(createRebalancer.calledOnce).to.equal(true)
    })
})
