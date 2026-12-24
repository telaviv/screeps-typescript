import { expect } from 'chai'
import { restore, stub } from 'sinon'

import * as constructionFeatures from '../../../src/construction-features'
import SourcesManager from '../../../src/managers/sources-manager'
import { RoomManager } from '../../../src/managers/room-manager'
import roleEnergyHauler from '../../../src/roles/energy-hauler'
import RoleLogistics from '../../../src/roles/logistics'
import roleClaimer from '../../../src/roles/claim'
import roleHarvester from '../../../src/roles/harvester'
import roleStaticLinkHauler from '../../../src/roles/static-link-hauler'
import roleStaticUpgrader from '../../../src/roles/static-upgrader'
import RoomQuery from '../../../src/spawn/room-query'
import { linkStrategy, swarmStrategy } from '../../../src/spawn/strategy/rcl-2'
import * as strategyUtils from '../../../src/spawn/strategy/utils'
import * as TimeCache from '../../../src/utils/time-cache'
import { SpawnManager } from '../../../src/managers/spawn-manager'

/* eslint-disable @typescript-eslint/no-explicit-any */

describe('a mine with hostiles while another mine lacks everything', () => {
    let spawned: string[]

    beforeEach(() => {
        spawned = []
        const creep = (name: string, memory: object) => ({
            name,
            room: { name: 'W1N1' },
            memory: { home: 'W1N1', tasks: [], ...memory },
            ticksToLive: 1400,
            body: new Array(10).fill({ type: CARRY }),
        })
        ;(global as any).Game = {
            time: 1,
            creeps: {
                h1: creep('h1', { role: 'energy-hauler' }),
                h2: creep('h2', { role: 'energy-hauler' }),
                w: creep('w', { role: 'logistics', preference: 'worker' }),
            },
            rooms: {},
            cpu: { getUsed: () => 0 },
        }
        ;(global as any).Memory = { rooms: { W1N1: {} }, miningEnabled: true }
        TimeCache.clearAll()

        // What W57S37 had: W58S37 without vision, harvester or reservation, and an invader in W56S37
        const empty = {
            name: 'W58S37',
            needsProtection: () => false,
            hasEnoughHarvesters: () => false,
            needsReserverUrgently: () => false,
            haulerShortfallRatio: () => 1,
            needsAttention: () => true,
            isReservedByOther: () => false,
            hasVision: () => false,
            getNextHarvesterTarget: () => ({ source: 'src', pos: { x: 1, y: 1 } }),
        }
        const attacked = {
            name: 'W56S37',
            needsProtection: () => true,
            hasOnlyInvaderCore: () => false,
            hasEnoughDefenders: () => false,
            hasEnoughHarvesters: () => true,
            needsReserverUrgently: () => false,
            haulerShortfallRatio: () => 0,
            needsAttention: () => true,
            createDefender: () => spawned.push('attacker'),
        }
        stub(RoomQuery.prototype, 'getMineManagers').returns([empty, attacked] as any)
        stub(RoomQuery.prototype, 'allRoadsBuilt').returns(true)
        stub(constructionFeatures, 'getStationaryPoints').returns({ sources: {} } as any)
        stub(SourcesManager.prototype, 'hasAllContainerHarvesters').returns(true)
        stub(SourcesManager.prototype, 'hasEnoughHarvesters').returns(true)
        stub(RoomManager.prototype, 'canClaimRoom').returns(false)
        stub(RoomManager.prototype, 'getScoutRoomTasks').returns([])
        stub(strategyUtils, 'shouldOperateAtLimitedCapacity').returns(false)
        stub(strategyUtils, 'isEnergyRestricted').returns(false)
        stub(roleStaticLinkHauler, 'canCreate').returns(false)
        stub(roleStaticUpgrader, 'canCreate').returns(false)
        const record = (name: string) => () => {
            spawned.push(name)
            return OK
        }
        stub(RoleLogistics, 'createCreep').callsFake(record('logistics') as any)
        stub(roleEnergyHauler, 'create').callsFake(record('energy-hauler') as any)
        stub(roleClaimer, 'create').callsFake(record('claimer') as any)
        stub(roleHarvester, 'create').callsFake(record('harvester') as any)
    })

    afterEach(() => restore())

    const spawn = () =>
        ({
            room: {
                name: 'W1N1',
                energyAvailable: 2300,
                energyCapacityAvailable: 2300,
                memory: {},
                find: () => [],
            },
        } as unknown as SpawnManager)

    it('gets its attacker first in a base with links', () => {
        linkStrategy(spawn())
        expect(spawned).to.deep.equal(['attacker'])
    })

    it('gets its attacker first in a base without links', () => {
        swarmStrategy(spawn())
        expect(spawned).to.deep.equal(['attacker'])
    })

    for (const [name, strategy] of [
        ['with', linkStrategy],
        ['without', swarmStrategy],
    ] as const) {
        it(`gets it before the 2nd energy hauler, not the 1st, in a base ${name} links`, () => {
            delete Game.creeps.h2
            strategy(spawn())
            delete Game.creeps.h1
            TimeCache.clearAll()
            strategy(spawn())
            expect(spawned).to.deep.equal(['attacker', 'energy-hauler'])
        })
    }
})
