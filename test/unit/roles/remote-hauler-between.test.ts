import { expect } from 'chai'
import { SinonStub, restore, stub } from 'sinon'

// Loaded first: it declares the RoomMemory.scout type that the modules below rely on
import '../../../src/managers/scout-manager'
import * as constructionFeatures from '../../../src/construction-features'
import { RemoteHaulerCreep } from '../../../src/roles/remote-hauler'

describe('a remote hauler in the mine in between', () => {
    let goToHome: SinonStub
    let goToRemote: SinonStub
    let getTarget: SinonStub

    const run = (room: string, memory: Record<string, unknown>, free = 100) => {
        const creep: any = {
            name: 'a',
            room: { name: room },
            pos: { x: 10, y: 10, roomName: room },
            store: { getFreeCapacity: () => free, getUsedCapacity: () => 100 - free },
            getActiveBodyparts: () => 0,
            memory: {
                role: 'remote-hauler',
                home: 'W1N1',
                remote: 'W3N1',
                target: null,
                pickupTracker: { a: false, b: false },
                ...memory,
            },
        }
        new RemoteHaulerCreep(creep).run()
    }

    beforeEach(() => {
        ;(global as any).Game = { time: 1, cpu: { getUsed: () => 0 }, rooms: {}, creeps: {} }
        ;(global as any).Memory = { rooms: {}, creeps: {} }
        stub(constructionFeatures, 'getStationaryPointsMine').returns({} as any)
        goToHome = stub(RemoteHaulerCreep.prototype, 'goToHome')
        goToRemote = stub(RemoteHaulerCreep.prototype, 'goToRemote')
        getTarget = stub(RemoteHaulerCreep.prototype, 'getTarget')
    })

    afterEach(() => restore())

    it('goes on home with its load', () => {
        run('W2N1', {}, 0)
        run('W2N1', { isLoaded: true }, 50)
        run('W2N1', { pickupTracker: { a: true, b: true } })
        expect(goToHome.callCount).to.equal(3)
        expect(goToRemote.called || getTarget.called).to.equal(false)
    })

    it('goes on to the mine without one, whatever it was heading for', () => {
        run('W2N1', {})
        run('W2N1', { target: 'a' })
        run('W2N1', { pickupTracker: { a: true, b: false } }, 50)
        expect(goToRemote.callCount).to.equal(3)
        expect(goToHome.called || getTarget.called).to.equal(false)
    })

    it('picks a source only in the mine itself', () => {
        run('W3N1', {})
        expect(getTarget.calledOnce).to.equal(true)
    })
})
