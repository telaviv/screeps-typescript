import { expect } from 'chai'
import { restore, SinonStub, spy, stub } from 'sinon'

import * as constructionFeatures from '../../../src/construction-features'
import * as controllerContainer from '../../../src/utils/controller-container'
import * as strategyUtils from '../../../src/spawn/strategy/utils'
import * as TimeCache from '../../../src/utils/time-cache'
import * as virtualStorage from '../../../src/utils/virtual-storage'
import { linkStrategy, swarmStrategy } from '../../../src/spawn/strategy/rcl-2'
import RoleLogistics from '../../../src/roles/logistics'
import { RoomManager } from '../../../src/managers/room-manager'
import RoomQuery from '../../../src/spawn/room-query'
import SourcesManager from '../../../src/managers/sources-manager'
import roleHarvester from '../../../src/roles/harvester'
import roleLooter from '../../../src/roles/looter'
import { SpawnManager } from '../../../src/managers/spawn-manager'

/* eslint-disable @typescript-eslint/no-explicit-any */

describe('a base with a room to loot', () => {
    let create: SinonStub
    let needed: SinonStub
    let beforeMines: SinonStub
    let mines: SinonStub

    beforeEach(() => {
        ;(global as any).Game = {
            time: 100000,
            creeps: {},
            rooms: {},
            cpu: { getUsed: () => 0 },
        }
        ;(global as any).Memory = { rooms: { W1N1: {} }, creeps: {}, miningEnabled: true }
        TimeCache.clearAll()
        const add = (name: string, role: string, memory: object = {}) => {
            Game.creeps[name] = {
                name,
                room: { name: 'W1N1' },
                memory: { role, home: 'W1N1', tasks: [], ...memory },
                ticksToLive: 1400,
                body: new Array(8).fill({ type: CARRY }),
            } as any
        }
        add('h1', 'energy-hauler')
        add('h2', 'energy-hauler')
        add('r', 'rebalancer')
        add('m', 'mason')
        add('l', 'static-link-hauler')
        add('w', 'logistics', { preference: 'worker' })
        add('u', 'logistics', { preference: 'upgrading' })
        stub(constructionFeatures, 'getStationaryPoints').returns(null)
        stub(controllerContainer, 'getControllerContainer').returns(null)
        stub(virtualStorage, 'getStorageStructures').returns([{ id: 'storage' }] as any)
        stub(SourcesManager.prototype, 'hasAllContainerHarvesters').returns(true)
        stub(SourcesManager.prototype, 'hasEnoughHarvesters').returns(true)
        stub(RoomQuery.prototype, 'allRoadsBuilt').returns(true)
        mines = stub(RoomQuery.prototype, 'getMineManagers').returns([])
        stub(RoomManager.prototype, 'canClaimRoom').returns(false)
        stub(RoomManager.prototype, 'getScoutRoomTasks').returns([])
        stub(strategyUtils, 'shouldOperateAtLimitedCapacity').returns(false)
        stub(strategyUtils, 'isEnergyRestricted').returns(false)
        stub(strategyUtils, 'isLatentWorkerDue').returns(false)
        stub(RoleLogistics, 'createCreep').returns(OK)
        needed = stub(roleLooter, 'isNeeded').returns(true)
        beforeMines = stub(roleLooter, 'isBeforeMines').returns(true)
        create = stub(roleLooter, 'create').returns(OK)
    })

    afterEach(() => restore())

    for (const [name, strategy] of [
        ['swarm', swarmStrategy],
        ['link', linkStrategy],
    ] as const) {
        it(`spawns looters before the creeps for its mines (${name} strategy)`, () => {
            const room = {
                name: 'W1N1',
                energyAvailable: 1300,
                energyCapacityAvailable: 1300,
                controller: { level: 4 },
                memory: {},
                find: () => [],
            }
            const spawn = { room } as unknown as SpawnManager
            strategy(spawn)
            expect(create.calledOnceWith(spawn, 1300)).to.equal(true)
            const looks = mines.callCount

            needed.returns(false)
            strategy(spawn)
            expect(create.calledOnce).to.equal(true)
            // Once for defenders both times, and then for the workers of the mines
            expect(mines.callCount).to.be.greaterThan(2 * looks)
        })

        it(`spawns them after those if the loot is further away (${name} strategy)`, () => {
            beforeMines.returns(false)
            const mine = {
                name: 'W2N1',
                room: undefined,
                needsProtection: () => false,
                isReservedByOther: () => false,
                hasEnoughHarvesters: () => false,
                needsReserverUrgently: () => false,
                haulerShortfallRatio: () => 0,
                needsAttention: stub().returns(true),
                getNextHarvesterTarget: () => ({ source: 'source', pos: { x: 1, y: 1 } }),
            }
            mines.returns([mine])
            const createHarvester = stub(roleHarvester, 'create').returns(OK)
            const room: any = {
                name: 'W1N1',
                energyAvailable: 1300,
                energyCapacityAvailable: 1300,
                controller: { level: 4 },
                memory: { loot: { target: 'W5N1' } },
                find: () => [],
            }
            strategy({ room } as any)
            expect(createHarvester.calledOnce).to.equal(true)
            expect(create.called).to.equal(false)
            mine.needsAttention.returns(false)
            strategy({ room } as any)
            expect(createHarvester.calledOnce).to.equal(true)
            expect(create.calledOnce).to.equal(true)
        })

        it(`does not mine a room while it loots it, but defends it (${name} strategy)`, () => {
            const mine = {
                name: 'W2N1',
                needsProtection: () => false,
                hasEnoughHarvesters: () => false,
                needsReserverUrgently: () => false,
                haulerShortfallRatio: () => 0,
                needsAttention: stub().returns(false),
            }
            mines.returns([mine])
            needed.returns(false)
            const room: any = {
                name: 'W1N1',
                energyAvailable: 1300,
                energyCapacityAvailable: 1300,
                controller: { level: 4 },
                memory: { loot: { target: 'W2N1' } },
                find: () => [],
            }
            strategy({ room } as any)
            expect(mine.needsAttention.called).to.equal(false)
            delete room.memory.loot
            strategy({ room } as any)
            expect(mine.needsAttention.called).to.equal(true)

            room.memory.loot = { target: 'W2N1' }
            const createDefender = spy()
            mines.returns([
                {
                    ...mine,
                    needsProtection: () => true,
                    hasOnlyInvaderCore: () => false,
                    hasEnoughDefenders: () => false,
                    createDefender,
                },
            ])
            strategy({ room } as any)
            expect(createDefender.calledOnce).to.equal(true)
        })

        it(`sends workers for the roads of a mine it loots (${name} strategy)`, () => {
            const mine = {
                name: 'W2N1',
                room: { name: 'W2N1' },
                needsProtection: stub().returns(false),
                isReservedByOther: () => false,
                hasOnlyInvaderCore: () => true,
                hasEnoughHarvesters: () => false,
                needsReserverUrgently: () => false,
                haulerShortfallRatio: () => 0,
                needsAttention: () => false,
                hasEnoughConstructionParts: stub().returns(false),
                getMissingBuildParts: () => 1,
                needsRepairs: stub().returns(false),
                getRepairers: stub().returns([]),
            }
            mines.returns([mine])
            const room: any = {
                name: 'W1N1',
                energyAvailable: 1300,
                energyCapacityAvailable: 1300,
                controller: { level: 4 },
                memory: { loot: { target: 'W2N1' } },
                find: () => [],
            }
            const createCreep = RoleLogistics.createCreep as SinonStub
            const sent = () => {
                createCreep.resetHistory()
                strategy({ room } as any)
                return createCreep.args
                    .filter(([, , opts]) => opts?.home === 'W2N1')
                    .map(([, preference]) => preference)
            }
            // The haulers come first: they bring in the energy
            expect(sent()).to.deep.equal([])
            needed.returns(false)
            expect(sent()).to.deep.equal(['worker'])
            mine.needsProtection.returns(true)
            expect(sent()).to.deep.equal([])
            mine.needsProtection.returns(false)

            mine.hasEnoughConstructionParts.returns(true)
            expect(sent()).to.deep.equal([])
            mine.needsRepairs.returns(true)
            expect(sent()).to.deep.equal(['repairing'])
            mine.getRepairers.returns([{}])
            expect(sent()).to.deep.equal([])
        })
    }
})
