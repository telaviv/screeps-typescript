import { expect } from 'chai'
import * as sinon from 'sinon'
import roleAttacker from '../../../src/roles/attacker'
import roleHarvester from '../../../src/roles/harvester'
import {
    createDefendersForMines,
    createHarvestersForMines,
} from '../../../src/spawn/strategy/rcl-2'
import * as roomWindow from '../../../src/room-window'
import RoomQuery from '../../../src/spawn/room-query'
import { shouldOperateAtLimitedCapacity } from '../../../src/spawn/strategy/utils'
import { SpawnManager } from '../../../src/managers/spawn-manager'

describe('createHarvestersForMines()', () => {
    let create: sinon.SinonStub
    const spawn = {
        room: { energyCapacityAvailable: 2300, memory: {} },
    } as unknown as SpawnManager

    /** A mine that needs a harvester at `source`, or none if `source` is null */
    const mine = (
        source: string | null,
        opts: { reservedByOther?: boolean; hostiles?: boolean } = {},
    ) => ({
        name: `mine-${String(source)}`,
        isReservedByOther: () => opts.reservedByOther ?? false,
        needsProtection: () => opts.hostiles ?? false,
        hasVision: () => false,
        getNextHarvesterTarget: () => (source ? { source, pos: { x: 1, y: 1 } } : null),
    })

    const roomQuery = (mines: unknown[]) =>
        ({
            getMineManagers: () => mines,
            allMineRoadsBuilt: () => false,
        } as unknown as RoomQuery)

    beforeEach(() => {
        ;(global as any).Game = { time: 1, cpu: { getUsed: () => 0 } }
        create = sinon.stub(roleHarvester, 'create').returns(OK)
    })

    afterEach(() => {
        sinon.restore()
    })

    it('replaces a missing harvester in a mine', () => {
        expect(createHarvestersForMines(spawn, roomQuery([mine(null), mine('src')]))).to.equal(true)
        expect(create.calledOnce).to.equal(true)
        expect(create.firstCall.args[1]).to.equal('src')
    })

    it('leaves a room the base loots until it is empty', () => {
        const looting = {
            room: { ...spawn.room, memory: { loot: { target: 'mine-a' } } },
        } as unknown as SpawnManager
        const mines = roomQuery([mine('a'), mine('b')])
        expect(createHarvestersForMines(looting, mines)).to.equal(true)
        expect(create.lastCall.args[1]).to.equal('b')
        expect(createHarvestersForMines(looting, roomQuery([mine('a')]))).to.equal(false)
        expect(createHarvestersForMines(spawn, roomQuery([mine('a')]))).to.equal(true)
    })

    it('does nothing when every mine has its harvesters', () => {
        expect(createHarvestersForMines(spawn, roomQuery([mine(null)]))).to.equal(false)
        expect(create.called).to.equal(false)
    })

    it('leaves mines with hostiles or someone else reserving them', () => {
        const mines = [mine('a', { hostiles: true }), mine('b', { reservedByOther: true })]
        expect(createHarvestersForMines(spawn, roomQuery(mines))).to.equal(false)
        expect(create.called).to.equal(false)
    })
})

describe('shouldOperateAtLimitedCapacity()', () => {
    afterEach(() => sinon.restore())

    it('does not hold the base back for a mine it loots, which has no reservation', () => {
        ;(global as any).Memory = { rooms: {}, miningEnabled: true }
        sinon.stub(roomWindow, 'getSlidingEnergy').returns(1)
        const mine = {
            name: 'W2N1',
            room: {},
            needsAttention: () => true,
            getHaulers: () => [],
            sourceCount: () => 2,
            hasClaimSpotAvailable: () => true,
            controllerReservationTicksLeft: () => 0,
        }
        const query = {
            getMineManagers: () => [mine],
            allRoadsBuilt: () => true,
            allMineRoadsBuilt: () => true,
        } as unknown as RoomQuery
        const room: any = { controller: { level: 4 }, energyCapacityAvailable: 1300, memory: {} }
        expect(shouldOperateAtLimitedCapacity(room, query)).to.equal(true)
        room.memory.loot = { target: 'W2N1' }
        expect(shouldOperateAtLimitedCapacity(room, query)).to.equal(false)
    })
})

describe('createDefendersForMines()', () => {
    let create: sinon.SinonStub
    const spawn = { room: { energyCapacityAvailable: 2300 } } as unknown as SpawnManager

    const mine = (
        hostiles: boolean,
        defenders: number,
        opts: { core?: boolean; creeps?: number } = {},
    ) => ({
        name: 'W1N1',
        room: { find: () => Array(opts.creeps ?? (hostiles ? 1 : 0)).fill({}) },
        needsProtection: () => hostiles,
        hasInvaderCore: () => opts.core ?? false,
        hasOnlyInvaderCore: () => (opts.core ?? false) && (opts.creeps ?? (hostiles ? 1 : 0)) === 0,
        hasEnoughDefenders: () => defenders >= 2,
        createDefender: (s: SpawnManager, capacity: number) =>
            roleAttacker.create(s, 'W1N1', capacity, 2),
    })

    const roomQuery = (mines: unknown[]) =>
        ({ getMineManagers: () => mines } as unknown as RoomQuery)

    beforeEach(() => {
        ;(global as any).Game = { time: 1, cpu: { getUsed: () => 0 } }
        create = sinon.stub(roleAttacker, 'create').returns(OK)
    })

    afterEach(() => {
        sinon.restore()
    })

    it('sends an attacker to a mine with hostile creeps', () => {
        expect(createDefendersForMines(spawn, roomQuery([mine(true, 0)]), 1300)).to.equal(true)
        expect(create.firstCall.args.slice(1)).to.deep.equal(['W1N1', 1300, 2])
    })

    it('stops at enough attackers', () => {
        expect(createDefendersForMines(spawn, roomQuery([mine(true, 2)]), 1300)).to.equal(false)
        expect(create.called).to.equal(false)
    })

    it('leaves a mine with only an invader core for later', () => {
        const mines = [mine(true, 0, { core: true, creeps: 0 })]
        expect(createDefendersForMines(spawn, roomQuery(mines), 1300)).to.equal(false)
        expect(create.called).to.equal(false)
    })

    it('still defends a mine with a core and hostile creeps', () => {
        const mines = [mine(true, 0, { core: true, creeps: 1 })]
        expect(createDefendersForMines(spawn, roomQuery(mines), 1300)).to.equal(true)
    })

    it('leaves peaceful mines alone', () => {
        expect(createDefendersForMines(spawn, roomQuery([mine(false, 0)]), 1300)).to.equal(false)
        expect(create.called).to.equal(false)
    })
})
