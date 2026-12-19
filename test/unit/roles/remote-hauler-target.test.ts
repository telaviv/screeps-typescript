import { Game } from '../mock'
global.Game = Game as any

import { expect } from 'chai'
import { SinonStub, stub } from 'sinon'

// Loaded first: it declares the RoomMemory.scout type that the modules below rely on
import '../../../src/managers/scout-manager'
import { RemoteHaulerCreep } from '../../../src/roles/remote-hauler'

describe('RemoteHaulerCreep.getTarget', () => {
    let stubs: SinonStub[]
    let energy: Record<string, number>
    let savedCreeps: unknown

    const hauler = (name: string, target: string | null = null, free = 300) =>
        ({
            name,
            pos: { x: 10, y: 10, roomName: 'W2N1' },
            store: { getFreeCapacity: () => free },
            memory: {
                role: 'remote-hauler',
                home: 'W1N1',
                remote: 'W2N1',
                target,
                pickupTracker: { big: false, small: false },
            },
        } as any)

    const pick = (creep: any) => {
        new RemoteHaulerCreep(creep).getTarget()
        return creep.memory.target
    }

    beforeEach(() => {
        savedCreeps = (global as any).Game.creeps
        energy = { big: 1400, small: 1100 }
        stubs = [
            stub(RemoteHaulerCreep.prototype, 'getEnergyAtSource').callsFake(
                (id: string) => energy[id],
            ),
            stub(RemoteHaulerCreep.prototype, 'moveToTarget'),
        ]
    })

    afterEach(() => {
        stubs.forEach((s) => s.restore())
        ;(global as any).Game.creeps = savedCreeps
    })

    it('goes for the biggest pile when no one else is going', () => {
        ;(global as any).Game.creeps = {}
        expect(pick(hauler('a'))).to.equal('big')
    })

    it('goes for another source once others will take most of the biggest pile', () => {
        const going = [hauler('b', 'big'), hauler('c', 'big')]
        ;(global as any).Game.creeps = { b: going[0], c: going[1] }
        expect(pick(hauler('a'))).to.equal('small')
    })

    it("ignores another mine's haulers", () => {
        const other = hauler('b', 'big')
        other.memory.remote = 'W3N1'
        ;(global as any).Game.creeps = { b: other, c: { ...other, name: 'c' } }
        expect(pick(hauler('a'))).to.equal('big')
    })

    describe('when stuck on the way', () => {
        const stuckFor = (creep: any, ticks: number) => {
            const remoteHauler = new RemoteHaulerCreep(creep)
            let gaveUp = false
            for (let tick = 0; tick <= ticks; tick++) {
                gaveUp = remoteHauler.giveUpIfStuck()
            }
            return gaveUp
        }

        beforeEach(() => {
            ;(global as any).Game.creeps = {}
            ;(global as any).Game.time = 1000
        })

        it('keeps going for its source while it can still move', () => {
            const creep = hauler('a', 'big')
            expect(stuckFor(creep, 49)).to.equal(false)
            expect(creep.memory.target).to.equal('big')
        })

        it('goes for another source after 50 ticks without moving', () => {
            const creep = hauler('a', 'big')
            expect(stuckFor(creep, 50)).to.equal(true)
            expect(creep.memory.target).to.equal('small')
        })

        it('counts again from zero once it moves', () => {
            const creep = hauler('a', 'big')
            stuckFor(creep, 40)
            creep.pos = { x: 11, y: 10, roomName: 'W2N1' }
            expect(stuckFor(creep, 40)).to.equal(false)
            expect(creep.memory.target).to.equal('big')
        })

        it('goes back to the same source when there is no other', () => {
            const creep = hauler('a', 'big')
            creep.memory.pickupTracker = { big: false, small: true }
            stuckFor(creep, 50)
            expect(creep.memory.target).to.equal('big')
        })
    })
})
