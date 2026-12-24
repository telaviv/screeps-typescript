import { expect } from 'chai'
import { restore, spy, stub } from 'sinon'

import * as roomUtils from '../../../src/utils/room'
import * as virtualStorage from '../../../src/utils/virtual-storage'
import { clearAll } from '../../../src/utils/time-cache'
import { makeRequest } from '../../../src/tasks/transfer'

describe('taking over a delivery', () => {
    const room: any = { name: 'W1N1', energyAvailable: 500, energyCapacityAvailable: 800 }
    const at = (x: number, y: number) => ({
        x,
        y,
        roomName: 'W1N1',
        findClosestByRange: (structures: unknown[]) => structures[0],
        getRangeTo(target: any) {
            const pos = target.pos ?? target
            return Math.max(Math.abs(pos.x - x), Math.abs(pos.y - y))
        },
    })
    const spawn = { id: 'spawn', room, pos: at(20, 10), store: { getFreeCapacity: () => 300 } }
    const container = {
        id: 'container',
        room,
        pos: at(25, 25),
        store: { getFreeCapacity: () => 1000 },
    }
    const objects: Record<string, unknown> = { spawn, container }

    const creep = (name: string, x: number, tasks: unknown[] = []) => {
        const c: any = {
            name,
            room,
            pos: at(x, 10),
            store: { getUsedCapacity: () => 500 },
            memory: { tasks },
        }
        ;(global as any).Game.creeps[name] = c
        return c
    }
    const claim = (by: string, structureId: string, amount: number) => ({
        id: `claim-${by}`,
        type: 'transfer',
        creep: by,
        structureId,
        amount,
        resourceType: RESOURCE_ENERGY,
        timestamp: 1,
        complete: false,
    })

    beforeEach(() => {
        ;(global as any).Game = {
            time: 1,
            cpu: { getUsed: () => 0 },
            creeps: {},
            getObjectById: (id: string) => objects[id] ?? null,
        }
        clearAll()
        stub(roomUtils, 'getTowers').returns([])
        stub(roomUtils, 'getExtensions').returns([])
        stub(roomUtils, 'getSpawns').returns([spawn] as any)
        stub(virtualStorage, 'getStorageStructures').returns([container] as any)
    })

    afterEach(() => restore())

    it('takes the spawn from a creep farther away', () => {
        const far = creep('far', 45, [claim('far', 'spawn', 300)])
        const near = creep('near', 22)
        expect(makeRequest(near)).to.equal(spawn)
        expect(near.memory.tasks[0].structureId).to.equal('spawn')
        expect(near.memory.tasks[0].amount).to.equal(300)
        expect(far.memory.tasks).to.deep.equal([])
    })

    it('leaves the spawn to a creep closer to it', () => {
        const close = creep('close', 21, [claim('close', 'spawn', 300)])
        const other = creep('other', 30)
        expect(makeRequest(other)).to.equal(null)
        expect(close.memory.tasks).to.have.length(1)
    })

    it('never takes a delivery to the storage', () => {
        const far = creep('far', 45, [claim('far', 'container', 500)])
        creep('near', 22, [])
        // The spawn is full: only the storage delivery is left
        spawn.store.getFreeCapacity = () => 0
        expect(makeRequest(Game.creeps.near as any)).to.equal(null)
        expect(far.memory.tasks).to.have.length(1)
        spawn.store.getFreeCapacity = () => 300
    })

    it('does not search while nobody is delivering', () => {
        spawn.store.getFreeCapacity = () => 0
        const idle = creep('idle', 22)
        const range = spy(idle.pos, 'getRangeTo')
        expect(makeRequest(idle)).to.equal(null)
        expect(range.called).to.equal(false)
        spawn.store.getFreeCapacity = () => 300
    })

    it('counts claims made earlier in the tick, and starts over from the tasks each tick', () => {
        const first = creep('first', 21)
        const second = creep('second', 22)
        first.store.getUsedCapacity = () => 200
        second.store.getUsedCapacity = () => 200
        const third = creep('third', 23)
        makeRequest(first)
        makeRequest(second)
        // The spawn takes 300: 200 from the first, the last 100 from the second
        expect(first.memory.tasks[0].amount).to.equal(200)
        expect(second.memory.tasks[0].amount).to.equal(100)
        expect(makeRequest(third)).to.equal(null)

        // Tasks that went away are forgotten on the next tick, whatever was counted before
        first.memory.tasks = []
        second.memory.tasks = []
        Game.time += 1
        expect(makeRequest(third)).to.equal(spawn)
        expect(third.memory.tasks[0].amount).to.equal(300)
    })
})
