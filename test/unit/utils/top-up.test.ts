import { expect } from 'chai'
import { SinonStub, restore, stub } from 'sinon'

import * as LinkManagerModule from '../../../src/managers/link-manager'
import * as PickupTask from '../../../src/tasks/pickup'
import * as WithdrawTask from '../../../src/tasks/withdraw'
import * as VirtualStorage from '../../../src/utils/virtual-storage'
import { WithdrawObject } from '../../../src/tasks/withdraw/object'
import { topUpNearby } from '../../../src/utils/top-up'

describe('topUpNearby', () => {
    let withdraw: SinonStub
    let linkedSource: SinonStub
    let available: Record<string, number>
    const container = { id: 'container1', structureType: STRUCTURE_CONTAINER }

    const makeCreep = (free: number, nearby: Record<number, unknown[]>) => ({
        name: 'hauler',
        memory: { home: 'W1N1', tasks: [] },
        store: { getFreeCapacity: () => free },
        pos: {
            findInRange: (type: number, range: number, opts?: { filter: (o: any) => boolean }) => {
                const found = nearby[type] ?? []
                return opts ? found.filter(opts.filter) : found
            },
        },
    })

    beforeEach(() => {
        available = { tombstone1: 0, tombstone2: 118, container1: 400 }
        withdraw = stub(WithdrawTask, 'addWithdrawTask').returns({ type: 'withdraw' } as any)
        linkedSource = stub(LinkManagerModule, 'isAtLinkedSource').returns(false)
        stub(PickupTask, 'addPickupTask').returns(false as any)
        stub(VirtualStorage, 'getVirtualControllerLink').returns(null)
        stub(VirtualStorage, 'isStorageStructure').returns(false)
        stub(WithdrawObject, 'get').callsFake(
            (id: string) => ({ resourcesAvailable: () => available[id] } as any),
        )
    })

    afterEach(() => restore())

    it('takes the 2nd tombstone on the tile after emptying the 1st', () => {
        const creep = makeCreep(500, {
            [FIND_TOMBSTONES]: [{ id: 'tombstone1' }, { id: 'tombstone2' }],
        })
        expect(topUpNearby(creep as any, { containers: false })).to.equal(true)
        expect(withdraw.calledOnce).to.equal(true)
        expect(withdraw.firstCall.args[1].id).to.equal('tombstone2')
    })

    it('leaves a ruin with less than 50 energy no one has claimed', () => {
        available = { ruin1: 49 }
        const creep = makeCreep(500, { [FIND_RUINS]: [{ id: 'ruin1' }] })
        expect(topUpNearby(creep as any, { containers: false })).to.equal(false)
        expect(withdraw.called).to.equal(false)
    })

    it('takes from containers only when asked to', () => {
        const creep = makeCreep(500, { [FIND_STRUCTURES]: [container] })
        expect(topUpNearby(creep as any, { containers: false })).to.equal(false)
        expect(topUpNearby(creep as any, { containers: true })).to.equal(true)
        expect(withdraw.firstCall.args[1]).to.equal(container)
    })

    it('leaves the container at a source with a link to its harvester', () => {
        linkedSource.returns(true)
        const creep = makeCreep(500, { [FIND_STRUCTURES]: [container] })
        expect(topUpNearby(creep as any, { containers: true })).to.equal(false)
    })
})
