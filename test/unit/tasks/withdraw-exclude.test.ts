import { expect } from 'chai'
import { restore, stub } from 'sinon'

import { WithdrawObject } from '../../../src/tasks/withdraw/object'
import { makeRequest } from '../../../src/tasks/withdraw'
import { clearAll } from '../../../src/utils/time-cache'

describe('withdraw requests leaving targets out', () => {
    const target = (id: string, available: number) => ({
        withdrawable: {
            id,
            pos: { x: 10, y: 10, roomName: 'W1N1' },
            store: { getUsedCapacity: () => available },
        },
        resourcesAvailable: () => available,
        makeRequest: (creep: any) => ({ type: 'withdraw', withdrawId: id, creep: creep.name }),
    })
    const full = target('full', 1000)
    const small = target('small', 200)

    beforeEach(() => {
        ;(global as any).Game = {
            time: 1,
            cpu: { getUsed: () => 0 },
            rooms: { W1N1: { name: 'W1N1' } },
            getObjectById: (id: string) => ({ id }),
        }
        clearAll()
        stub(WithdrawObject, 'getTargetsInRoom').returns([full, small] as any)
        stub(WithdrawObject, 'get').callsFake((id: any) => (id === 'full' ? full : small) as any)
    })

    afterEach(() => restore())

    it('still finds the other targets when the one that could fill it is left out', () => {
        const creep: any = {
            name: 'hauler',
            room: { name: 'W1N1' },
            memory: { home: 'W1N1', tasks: [] },
            store: { getFreeCapacity: () => 500 },
        }
        const found = makeRequest(creep, {
            sortBy: 'amount',
            exclude: (t) => t.id === 'full',
        })
        expect(found).to.equal(true)
        expect(creep.memory.tasks[0].withdrawId).to.equal('small')
    })
})

describe('withdraw requests with energy that decays', () => {
    // As in the game, where the properties are on the class and not on the object itself
    class Remains {
        constructor(public id: string, private energy: number) {}
        pos = { x: 40, y: 10, roomName: 'W1N1' }
        get store() {
            return { getUsedCapacity: () => this.energy }
        }
    }
    class GameTombstone extends Remains {
        get deathTime() {
            return 1
        }
    }
    class GameRuin extends Remains {
        get destroyTime() {
            return 1
        }
    }

    /** What a hauler for 1600 goes for, with a full storage and this in the room */
    const choose = (remains: any): string => {
        const storage = {
            id: 'storage',
            pos: remains.pos,
            store: { getUsedCapacity: () => 170000 },
        }
        const objects: Record<string, any> = { storage, remains }
        ;(global as any).Game = {
            time: 1,
            cpu: { getUsed: () => 0 },
            rooms: { W1N1: { name: 'W1N1' } },
            getObjectById: (id: string) => objects[id],
            creeps: {},
        }
        clearAll()
        const targets = Object.values(objects).map((object) => new WithdrawObject(object, []))
        stub(WithdrawObject, 'getTargetsInRoom').returns(targets)
        stub(WithdrawObject, 'get').callsFake(
            (id: any) => targets.find((t) => t.withdrawable.id === id) as any,
        )
        const creep: any = {
            name: 'hauler',
            room: { name: 'W1N1' },
            memory: { home: 'W1N1', tasks: [] },
            store: { getFreeCapacity: () => 1600 },
        }
        makeRequest(creep, { sortBy: 'amount' })
        return creep.memory.tasks[0].withdrawId
    }

    afterEach(() => restore())

    it('go to a tombstone or a ruin before the storage', () => {
        expect(choose(new GameTombstone('remains', 560))).to.equal('remains')
        restore()
        expect(choose(new GameRuin('remains', 560))).to.equal('remains')
    })

    it('leave less than 50 to decay', () => {
        expect(choose(new GameTombstone('remains', 49))).to.equal('storage')
    })
})
