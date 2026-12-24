import { expect } from 'chai'
import { SinonStub, stub } from 'sinon'

import * as MineManager from '../../../src/managers/mine-manager'
import Empire, { MINE_CHECK_INTERVAL } from '../../../src/empire'

const base = (name: string, level: number) =>
    ({ name, controller: { my: true, level }, memory: {} } as unknown as Room)

describe('mining from RCL 3', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const g = global as any

    beforeEach(() => {
        g.Game = {
            time: 1,
            cpu: { getUsed: () => 0 },
            rooms: { W1N1: base('W1N1', 2), W3N1: base('W3N1', 3) },
            map: { describeExits: () => ({ 3: 'W1N1', 7: 'W3N1' }) },
        }
        g.Memory = { rooms: { W1N1: {}, W3N1: {} } }
    })

    it('counts only bases at RCL 3 or higher', () => {
        expect(MineManager.isMiningBase(base('W1N1', 2))).to.equal(false)
        expect(MineManager.isMiningBase(base('W1N1', 3))).to.equal(true)
        expect(MineManager.findMiningBases().map((room) => room.name)).to.deep.equal(['W3N1'])
    })

    describe('reassigning mines', () => {
        let assign: SinonStub
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const update = () => (new Empire() as any).updateMiningBases()

        beforeEach(() => {
            assign = stub(MineManager, 'assignMines')
        })

        afterEach(() => assign.restore())

        it('reassigns mines when a base reaches RCL 3', () => {
            update()
            expect(assign.callCount).to.equal(1)
            g.Game.rooms.W1N1 = base('W1N1', 3)
            update()
            expect(assign.callCount).to.equal(2)
            expect(g.Memory.miningBases).to.equal('W1N1,W3N1')
        })

        it('leaves mines alone while the bases stay the same', () => {
            update()
            update()
            expect(assign.callCount).to.equal(1)
        })
    })

    it('looks for another mine to open every so often', () => {
        const open = stub(MineManager, 'openMines')
        g.Memory.miningEnabled = true
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const look = (time: number) => ((g.Game.time = time), (new Empire() as any).openMines())
        look(MINE_CHECK_INTERVAL + 1)
        expect(open.callCount).to.equal(0)
        look(MINE_CHECK_INTERVAL * 2)
        expect(open.callCount).to.equal(1)
        g.Memory.miningEnabled = false
        look(MINE_CHECK_INTERVAL * 3)
        expect(open.callCount).to.equal(1)
        open.restore()
    })
})
