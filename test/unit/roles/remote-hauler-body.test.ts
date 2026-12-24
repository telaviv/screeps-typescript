import { Game } from '../mock'
global.Game = Game as any

import { expect } from 'chai'
import { restore, spy, stub } from 'sinon'

// Loaded first: it declares the RoomMemory.scout type that the modules below rely on
import '../../../src/managers/scout-manager'
import * as constructionFeatures from '../../../src/construction-features'
import roleRemoteHauler from '../../../src/roles/remote-hauler'

describe('body of a remote hauler', () => {
    beforeEach(() => {
        ;(global as any).Game = { ...(global as any).Game, creeps: {} }
        stub(constructionFeatures, 'getStationaryPointsMine').returns({ sources: {} } as any)
    })

    afterEach(() => restore())

    const countParts = (carryCapacity: number, capacity = 2300, roadsBuilt = true) => {
        const spawnCreep = spy()
        roleRemoteHauler.create({ room: { name: 'W1N1' }, spawnCreep } as any, {
            remote: 'W2N1',
            capacity,
            roadsBuilt,
            carryCapacity,
        })
        const body: BodyPartConstant[] = spawnCreep.firstCall.args[0]
        const count = (type: BodyPartConstant) => body.filter((part) => part === type).length
        return { work: count(WORK), carry: count(CARRY), move: count(MOVE) }
    }

    it('has two other parts for each MOVE on roads, the WORK included', () => {
        expect(countParts(1000)).to.deep.equal({ work: 1, carry: 21, move: 11 })
    })

    it('has no more parts than the capacity it is asked for needs', () => {
        expect(countParts(1050)).to.deep.equal({ work: 1, carry: 21, move: 11 })
        expect(countParts(50)).to.deep.equal({ work: 1, carry: 1, move: 1 })
    })

    it('fits the energy there is', () => {
        expect(countParts(5000, 800)).to.deep.equal({ work: 1, carry: 9, move: 5 })
    })

    it('has a MOVE for each CARRY without roads', () => {
        expect(countParts(400, 2300, false)).to.deep.equal({ work: 0, carry: 8, move: 8 })
    })
})
