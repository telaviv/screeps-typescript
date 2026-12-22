import { Game } from '../mock'
global.Game = Game as any

import { expect } from 'chai'
import { restore, stub, SinonStub } from 'sinon'

// Loaded first: it declares the RoomMemory.scout type that the modules below rely on
import '../../../src/managers/scout-manager'
import * as constructionFeatures from '../../../src/construction-features'
import * as virtualStorage from '../../../src/utils/virtual-storage'
import { RemoteHaulerCreep } from '../../../src/roles/remote-hauler'

describe('remote hauler that is full after one source', () => {
    let goToHome: SinonStub
    let getTarget: SinonStub

    beforeEach(() => {
        stub(constructionFeatures, 'getStationaryPointsMine').returns({ sources: {} } as any)
        goToHome = stub(RemoteHaulerCreep.prototype, 'goToHome')
        getTarget = stub(RemoteHaulerCreep.prototype, 'getTarget')
    })

    afterEach(() => restore())

    const makeHauler = () =>
        ({
            name: 'hauler',
            spawning: false,
            free: 0,
            pos: { lookFor: () => [] },
            room: { name: 'W2N1' },
            store: {
                getFreeCapacity() {
                    return creep.free
                },
            },
            getActiveBodyparts: () => 0,
            memory: {
                role: 'remote-hauler',
                home: 'W1N1',
                remote: 'W2N1',
                target: null,
                pickupTracker: { near: true, far: false },
            },
        } as any)
    let creep: any

    it('keeps going home after repairing a road took some of its energy', () => {
        creep = makeHauler()
        new RemoteHaulerCreep(creep).run()
        creep.free = 1
        new RemoteHaulerCreep(creep).run()
        expect(goToHome.callCount).to.equal(2)
        expect(getTarget.called).to.equal(false)
    })

    it('goes on to the next source while it was never full', () => {
        creep = makeHauler()
        creep.free = 200
        new RemoteHaulerCreep(creep).run()
        expect(goToHome.called).to.equal(false)
        expect(getTarget.calledOnce).to.equal(true)
    })

    it('starts over once it has dropped off its load', () => {
        creep = makeHauler()
        creep.room.name = 'W1N1'
        creep.memory.isLoaded = true
        creep.pos.isNearTo = () => true
        creep.store.getUsedCapacity = () => 0
        stub(virtualStorage, 'getVirtualStorage').returns(null)
        stub(constructionFeatures, 'getConstructionFeatures').returns({
            storage: [{ x: 1, y: 1 }],
        } as any)
        new RemoteHaulerCreep(creep).dropOff()
        expect(creep.memory.isLoaded).to.equal(undefined)
        expect(creep.memory.pickupTracker).to.deep.equal({ near: false, far: false })
    })
})
