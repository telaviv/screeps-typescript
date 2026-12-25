import { expect } from 'chai'
import { SinonStub, restore, stub } from 'sinon'

import * as constructionFeatures from '../../../src/construction-features'
import * as controllerContainer from '../../../src/utils/controller-container'
import * as strategyUtils from '../../../src/spawn/strategy/utils'
import * as TimeCache from '../../../src/utils/time-cache'
import * as virtualStorage from '../../../src/utils/virtual-storage'
import RoleLogistics from '../../../src/roles/logistics'
import RoomQuery from '../../../src/spawn/room-query'
import { RoomManager } from '../../../src/managers/room-manager'
import SourcesManager from '../../../src/managers/sources-manager'
import roleControllerHauler from '../../../src/roles/controller-hauler'
import roleLooter from '../../../src/roles/looter'
import roleStaticUpgrader from '../../../src/roles/static-upgrader'
import { swarmStrategy } from '../../../src/spawn/strategy/rcl-2'
import { SpawnManager } from '../../../src/managers/spawn-manager'

/* eslint-disable @typescript-eslint/no-explicit-any */

describe('a base with a container for its controller', () => {
    let spawned: string[]
    let extraNeeded: SinonStub
    let restricted: SinonStub
    /** Without a tower the base always has work for a worker */
    let towers: object[]
    let sites: object[]

    const add = (name: string, memory: object, parts = 8) => {
        Game.creeps[name] = {
            name,
            room: { name: 'W1N1' },
            memory: { home: 'W1N1', tasks: [], ...memory },
            ticksToLive: 1400,
            body: new Array(parts).fill({ type: WORK }),
        } as any
    }

    const spawnNext = (stored?: number) => {
        spawned = []
        TimeCache.clearAll()
        const room = {
            name: 'W1N1',
            energyAvailable: 800,
            energyCapacityAvailable: 800,
            controller: { level: stored === undefined ? 3 : 4 },
            storage: stored && { store: { getUsedCapacity: () => stored } },
            memory: {},
            find: (type: number, opts?: { filter?: { structureType?: string } }) =>
                type === FIND_MY_CONSTRUCTION_SITES
                    ? sites
                    : opts?.filter?.structureType === STRUCTURE_TOWER
                    ? towers
                    : [],
        }
        swarmStrategy({ room } as unknown as SpawnManager)
        return spawned
    }

    beforeEach(() => {
        towers = []
        sites = []
        ;(global as any).Game = {
            time: 100000,
            creeps: {},
            rooms: {},
            cpu: { getUsed: () => 0 },
        }
        ;(global as any).Memory = { rooms: { W1N1: {} }, creeps: {}, miningEnabled: false }
        add('h1', { role: 'energy-hauler' })
        add('h2', { role: 'energy-hauler' })
        add('r', { role: 'rebalancer' })
        add('m', { role: 'mason' })
        add('w1', { role: 'logistics', preference: 'worker' })
        add('u1', { role: 'static-upgrader' })
        add('c1', { role: 'controller-hauler' })

        stub(constructionFeatures, 'getStationaryPoints').returns({ sources: {} } as any)
        stub(controllerContainer, 'getControllerContainer').returns({ id: 'container' } as any)
        stub(controllerContainer, 'hasEnergyForController').returns(true)
        stub(controllerContainer, 'canFeedController').returns(true)
        stub(virtualStorage, 'getStorageStructures').returns([{ id: 'storage' }] as any)
        stub(SourcesManager.prototype, 'hasAllContainerHarvesters').returns(true)
        stub(SourcesManager.prototype, 'hasEnoughHarvesters').returns(true)
        stub(RoomQuery.prototype, 'allRoadsBuilt').returns(true)
        stub(RoomManager.prototype, 'canClaimRoom').returns(false)
        stub(RoomManager.prototype, 'getScoutRoomTasks').returns([])
        stub(strategyUtils, 'shouldOperateAtLimitedCapacity').returns(false)
        restricted = stub(strategyUtils, 'isEnergyRestricted').returns(false)
        stub(strategyUtils, 'isLatentWorkerDue').returns(true)
        stub(roleStaticUpgrader, 'canCreate').returns(true)
        extraNeeded = stub(roleStaticUpgrader, 'isExtraNeeded').returns(true)
        const record = (name: string) => () => {
            spawned.push(name)
            return OK
        }
        stub(roleStaticUpgrader, 'create').callsFake(record('static-upgrader') as any)
        stub(roleControllerHauler, 'create').callsFake(record('controller-hauler') as any)
        stub(RoleLogistics, 'shouldCreateCreep').returns(true)
        stub(RoleLogistics, 'createCreep').callsFake(record('worker') as any)
    })

    afterEach(() => restore())

    it('spawns a 2nd static upgrader rather than latent workers, but not when short of energy', () => {
        expect(spawnNext()).to.deep.equal(['static-upgrader'])
        restricted.returns(true)
        expect(spawnNext()).to.deep.equal([])
    })

    it('puts it before the looters and the mines once the storage holds its target', () => {
        stub(roleLooter, 'isNeeded').returns(true)
        stub(roleLooter, 'create').callsFake((() => spawned.push('looter')) as any)
        expect(spawnNext(29999)).to.deep.equal(['looter'])
        expect(spawnNext(30000)).to.deep.equal(['static-upgrader'])
        extraNeeded.returns(false)
        expect(spawnNext(30000)).to.deep.equal(['looter'])
    })

    it('then spawns a 2nd hauler to feed it', () => {
        add('u2', { role: 'static-upgrader' })
        expect(spawnNext()).to.deep.equal(['controller-hauler'])
        add('c2', { role: 'controller-hauler' })
        extraNeeded.returns(false)
        expect(spawnNext()).to.deep.equal(['worker'])
    })

    it('spawns extra workers only while there is something to build', () => {
        extraNeeded.returns(false)
        towers = [{ structureType: STRUCTURE_TOWER }]
        expect(spawnNext()).to.deep.equal([])
        // However much is stored
        expect(spawnNext(900000)).to.deep.equal([])
        // The mason builds the ramparts
        sites = [{ structureType: STRUCTURE_RAMPART }]
        expect(spawnNext()).to.deep.equal([])
        sites.push({ structureType: STRUCTURE_LAB })
        expect(spawnNext()).to.deep.equal(['worker'])
    })

    it('keeps no more than 2 workers', () => {
        extraNeeded.returns(false)
        expect(spawnNext()).to.deep.equal(['worker'])
        add('w2', { role: 'logistics', preference: 'worker' })
        expect(spawnNext()).to.deep.equal([])
    })
})
