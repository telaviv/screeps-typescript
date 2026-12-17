import { Game } from '../mock'
global.Game = Game as any

import { expect } from 'chai'
import { SinonStub, stub } from 'sinon'

// Loaded first: it declares the RoomMemory.scout type that the modules below rely on
import '../../../src/managers/scout-manager'
import * as TransferTask from '../../../src/tasks/transfer'
import * as VirtualStorage from '../../../src/utils/virtual-storage'
import { EnergyHaulerCreep } from '../../../src/roles/energy-hauler'

describe('EnergyHaulerCreep.deliverEnergy', () => {
    const storage = { id: 'storage1' }
    let makeRequest: SinonStub
    let stubs: SinonStub[]

    const deliver = (lastWithdraw?: { id: string; time: number }) =>
        new EnergyHaulerCreep({
            memory: { home: 'W1N1', tasks: [], lastWithdraw },
        } as any).deliverEnergy()

    const storageRequests = () =>
        makeRequest.getCalls().filter((call) => call.args[1].structure === storage).length

    beforeEach(() => {
        // Nothing else in the room needs energy
        makeRequest = stub(TransferTask, 'makeRequest').returns(null)
        stubs = [
            makeRequest,
            stub(VirtualStorage, 'getVirtualStorage').returns(storage as any),
            stub(VirtualStorage, 'getVirtualControllerLink').returns(null),
        ]
    })

    afterEach(() => stubs.forEach((s) => s.restore()))

    it('never returns energy to the storage it came from, however long ago', () => {
        deliver({ id: storage.id, time: Game.time - 500 })
        expect(storageRequests()).to.equal(0)
    })

    it('stores energy that was collected elsewhere', () => {
        deliver({ id: 'container1', time: Game.time - 1 })
        expect(storageRequests()).to.equal(1)
    })
})
