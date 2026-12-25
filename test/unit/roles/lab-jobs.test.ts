import { expect } from 'chai'
import { SinonStub, restore, stub } from 'sinon'

import LabHaulRunner from '../../../src/tasks/lab-haul'
import * as CreepUtils from '../../../src/utils/creep'
import * as UpgraderSpots from '../../../src/utils/upgrader-spots'
import * as TransferTask from '../../../src/tasks/transfer'
import * as labManager from '../../../src/managers/lab-manager'
import * as travel from '../../../src/utils/travel'
import { AVOID_TICKS, GIVE_UP_STUCK_TICKS } from '../../../src/utils/deadlock'
import { EnergyHaulerCreep } from '../../../src/roles/energy-hauler'
import { StaticUpgraderCreep } from '../../../src/roles/static-upgrader'

/* eslint-disable @typescript-eslint/no-explicit-any */

describe('energy hauler carrying for the labs', () => {
    let creep: any
    let held: Record<string, number>
    let haulers: any[]
    let demand: SinonStub
    let boostJob: SinonStub
    let makesCompounds: SinonStub
    let move: SinonStub

    const haul = () => (new EnergyHaulerCreep(creep) as any).haulForLabs()

    beforeEach(() => {
        held = {}
        const store = Object.defineProperties(held, {
            getUsedCapacity: { value: (r: string) => held[r] ?? 0 },
            getCapacity: { value: () => 1500 },
        })
        creep = {
            name: 'hauler',
            ticksToLive: 1000,
            memory: { role: 'energy-hauler', home: 'W1N1', tasks: [] },
            room: { name: 'W1N1', storage: { id: 'storage', pos: {} } },
            store,
            say: () => OK,
            withdraw: stub().callsFake((_, resource: string, amount: number) => {
                held[resource] = (held[resource] ?? 0) + amount
                return OK
            }),
            transfer: stub().callsFake((_, resource: string) => {
                delete held[resource]
                return OK
            }),
        }
        haulers = [creep]
        ;(global as any).Game = {
            ...(global as any).Game,
            time: 5000,
            getObjectById: (id: string) => ({ id }),
        }
        stub(CreepUtils, 'getCreeps').callsFake(() => haulers)
        demand = stub(TransferTask, 'hasUnclaimedDemand').returns(false)
        move = stub(travel, 'moveWithinRoom').returns(OK)
        boostJob = stub(labManager, 'findBoostJob').returns(null)
        makesCompounds = stub(labManager, 'isMakingCompounds').returns(true)
        stub(labManager, 'findLabJob').callsFake(
            () => ({ resource: 'ZK', amount: 500, from: 'terminal', to: 'lab' } as any),
        )
    })

    afterEach(() => restore())

    it('puts its energy away, then takes and delivers what the lab needs', () => {
        held.energy = 700
        expect(haul()).to.equal(true)
        expect(creep.transfer.lastCall.args.slice(1)).to.deep.equal(['energy'])
        haul()
        expect(creep.withdraw.lastCall.args).to.deep.equal([{ id: 'terminal' }, 'ZK', 500])
        haul()
        expect(creep.transfer.lastCall.args).to.deep.equal([{ id: 'lab' }, 'ZK', 500])
        expect(creep.memory.tasks[0].complete).to.equal(true)
    })

    it('walks to what it cannot reach yet and keeps the job', () => {
        creep.withdraw = stub().returns(ERR_NOT_IN_RANGE)
        haul()
        expect(move.called).to.equal(true)
        expect(creep.memory.tasks[0]).to.include({ type: 'lab-haul', complete: false })
        expect(creep.memory.tasks[0].loaded).to.equal(undefined)
    })

    it('gives the job up when someone else took what it came for', () => {
        creep.withdraw = stub().returns(ERR_NOT_ENOUGH_RESOURCES)
        haul()
        expect(creep.memory.tasks[0].complete).to.equal(true)
    })

    it('prepares a boost even while energy is wanted', () => {
        demand.returns(true)
        boostJob.returns({ resource: 'GH', amount: 600, from: 'terminal', to: 'lab' })
        expect(haul()).to.equal(true)
        expect(creep.memory.tasks[0].resource).to.equal('GH')
    })

    it('leaves it while energy is wanted or another hauler does it', () => {
        demand.returns(true)
        expect(haul()).to.equal(false)
        demand.returns(false)
        haulers.push({ memory: { tasks: [{ type: 'lab-haul' }] } })
        expect(haul()).to.equal(false)
    })

    it('does not look for lab work in a room without working labs', () => {
        makesCompounds.returns(false)
        expect(haul()).to.equal(false)
        expect(demand.called).to.equal(false)
        expect(boostJob.called).to.equal(false)
    })

    it('leaves energy tasks alone', () => {
        creep.memory.tasks = [{ type: 'transfer' }]
        expect(haul()).to.equal(false)
        expect(creep.memory.tasks).to.deep.equal([{ type: 'transfer' }])
    })

    it('gives up when stuck, so that another hauler can do it', () => {
        creep.withdraw = stub().returns(ERR_NOT_IN_RANGE)
        haul()
        creep.memory._dlWait = GIVE_UP_STUCK_TICKS
        haul()
        expect(creep.memory.tasks).to.deep.equal([])
        // It stays away from the terminal for a while
        expect(haul()).to.equal(false)
        Game.time += AVOID_TICKS
        expect(haul()).to.equal(true)
    })

    it('gives up on what it cannot reach to deliver, not on where it came from', () => {
        haul()
        creep.transfer = stub().returns(ERR_NOT_IN_RANGE)
        haul()
        creep.memory._dlWait = GIVE_UP_STUCK_TICKS
        haul()
        expect(creep.memory._avoid.id).to.equal('lab')
    })

    it('is dropped when what the hauler goes to is gone', () => {
        creep.withdraw = stub().returns(ERR_NOT_IN_RANGE)
        haul()
        expect(LabHaulRunner.cleanup(creep.memory.tasks[0])).to.equal(false)
        ;(global as any).Game.getObjectById = () => null
        expect(LabHaulRunner.cleanup(creep.memory.tasks[0])).to.equal(true)
    })
})

describe('static upgrader on its way past the labs', () => {
    afterEach(() => restore())

    const passLab = (boost: number, lab = true) => {
        const boostCreep = stub().returns(boost)
        stub(labManager, 'findBoostLab').returns(lab ? ({ pos: {}, boostCreep } as any) : null)
        const toLab = stub(travel, 'moveWithinRoom').returns(OK)
        const toSpot = stub(CreepUtils, 'moveToStationaryPoint').returns(OK)
        stub(UpgraderSpots, 'getUpgraderSpots').returns([{ x: 1, y: 1 }])
        ;(global as any).RoomPosition = class {}
        new StaticUpgraderCreep({
            name: 'upgrader',
            ticksToLive: 1490,
            room: { name: 'W1N1', lookForAt: () => [] },
            pos: { isEqualTo: () => false, inRangeTo: () => false },
            memory: { role: 'static-upgrader', pos: { x: 1, y: 1 } },
        } as any).run()
        return { toLab: toLab.called, toSpot: toSpot.called }
    }

    it('goes to the lab first', () => {
        expect(passLab(ERR_NOT_IN_RANGE)).to.deep.equal({ toLab: true, toSpot: false })
    })

    it('goes on to its spot when there is no boost, or it fails', () => {
        expect(passLab(OK, false)).to.deep.equal({ toLab: false, toSpot: true })
        restore()
        expect(passLab(ERR_NOT_FOUND)).to.deep.equal({ toLab: false, toSpot: true })
    })
})
