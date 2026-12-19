import { expect } from 'chai'
import * as sinon from 'sinon'
import roleHarvester from '../../../src/roles/harvester'
import { createHarvestersForMines } from '../../../src/spawn/strategy/rcl-2'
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
