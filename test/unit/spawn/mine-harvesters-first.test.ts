import { expect } from 'chai'
import * as sinon from 'sinon'
import roleAttacker from '../../../src/roles/attacker'
import roleHarvester from '../../../src/roles/harvester'
import {
    createDefendersForMines,
    createHarvestersForMines,
} from '../../../src/spawn/strategy/rcl-2'
import RoomQuery from '../../../src/spawn/room-query'

describe('createHarvestersForMines()', () => {
    let create: sinon.SinonStub
    const spawn = { room: { energyCapacityAvailable: 2300 } } as unknown as StructureSpawn

    /** A mine that needs a harvester at `source`, or none if `source` is null */
    const mine = (
        source: string | null,
        opts: { reservedByOther?: boolean; hostiles?: boolean } = {},
    ) => ({
        isReservedByOther: () => opts.reservedByOther ?? false,
        needsProtection: () => opts.hostiles ?? false,
        hasVision: () => false,
        getNextHarvesterTarget: () => (source ? { source, pos: { x: 1, y: 1 } } : null),
    })

    const roomQuery = (mines: unknown[]) =>
        ({ getMineManagers: () => mines, allRoadsBuilt: () => true } as unknown as RoomQuery)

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

describe('createDefendersForMines()', () => {
    let create: sinon.SinonStub
    const spawn = { room: { energyCapacityAvailable: 2300 } } as unknown as StructureSpawn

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
        createDefender: (s: StructureSpawn, capacity: number) =>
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
