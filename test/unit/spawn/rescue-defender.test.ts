import { expect } from 'chai'
import { SinonStub, restore, stub } from 'sinon'

import * as constructionFeatures from '../../../src/construction-features'
import DefenseDepartment from '../../../src/defense-department'
import RoleLogistics from '../../../src/roles/logistics'
import SourcesManager from '../../../src/managers/sources-manager'
import { createRescueCreeps } from '../../../src/spawn/strategy/rcl-2'
import * as TimeCache from '../../../src/utils/time-cache'
import { SpawnManager } from '../../../src/managers/spawn-manager'

describe('createRescueCreeps() under attack', () => {
    let createDefender: SinonStub
    let createWorker: SinonStub

    const rescue = (energyAvailable: number) => {
        const room = { name: 'W1N1', energyAvailable, memory: {}, find: () => [] }
        createRescueCreeps({ room } as unknown as SpawnManager)
    }

    beforeEach(() => {
        ;(global as any).Game = { time: 1, creeps: {}, cpu: { getUsed: () => 0 } }
        ;(global as any).Memory = { rooms: {} }
        TimeCache.clearAll()
        stub(constructionFeatures, 'getStationaryPoints').returns({
            sources: { a: { x: 1, y: 1 } },
        } as any)
        stub(DefenseDepartment.prototype, 'needsDefenders').returns(true)
        createDefender = stub(DefenseDepartment.prototype, 'createDefender').returns(OK)
        createWorker = stub(RoleLogistics, 'createCreep').returns(OK)
    })

    afterEach(() => restore())

    it('waits, spawning nothing, until it can afford the smallest attacker', () => {
        rescue(129)
        expect(createDefender.called).to.equal(false)
        expect(createWorker.called).to.equal(false)
    })

    it('spawns a defender with the energy it has once it can afford one', () => {
        rescue(130)
        expect(createDefender.calledOnce).to.equal(true)
        expect(createDefender.firstCall.args[1]).to.equal(130)
    })
})

describe('createRescueCreeps() once it has workers', () => {
    let createHarvester: SinonStub
    let hasAllContainerHarvesters: SinonStub

    beforeEach(() => {
        const worker = (name: string) => ({
            name,
            room: { name: 'W1N1' },
            memory: { role: 'logistics', home: 'W1N1', tasks: [] },
            getActiveBodyparts: () => 1,
        })
        ;(global as any).Game = {
            time: 1,
            creeps: { a: worker('a'), b: worker('b'), c: worker('c') },
            cpu: { getUsed: () => 0 },
        }
        ;(global as any).Memory = { rooms: {} }
        TimeCache.clearAll()
        stub(constructionFeatures, 'getStationaryPoints').returns({
            sources: { a: { x: 1, y: 1 } },
        } as any)
        stub(DefenseDepartment.prototype, 'needsDefenders').returns(false)
        stub(RoleLogistics, 'createCreep').returns(OK)
        createHarvester = stub(SourcesManager.prototype, 'createHarvester').returns(OK)
        hasAllContainerHarvesters = stub(SourcesManager.prototype, 'hasAllContainerHarvesters')
    })

    afterEach(() => restore())

    const rescue = () => {
        const room = { name: 'W1N1', energyAvailable: 300, memory: {}, find: () => [] }
        createRescueCreeps({ room } as unknown as SpawnManager)
    }

    it('spawns no harvester while every source has one, wherever its home is', () => {
        hasAllContainerHarvesters.returns(true)
        rescue()
        expect(createHarvester.called).to.equal(false)
    })

    it('spawns a harvester for a source without one', () => {
        hasAllContainerHarvesters.returns(false)
        rescue()
        expect(createHarvester.calledOnce).to.equal(true)
    })
})
