import { expect } from 'chai'
import * as sinon from 'sinon'

import { MineManager } from '../../src/managers/mine-manager'
import roleAttacker, { calculateCoreBusterParts } from '../../src/roles/attacker'
import * as TimeCache from '../../src/utils/time-cache'
import { SpawnManager } from '../../src/managers/spawn-manager'

describe('attackers for an invader core', () => {
    afterEach(() => sinon.restore())

    it('are all ATTACK and MOVE, as many as the energy allows', () => {
        const parts = calculateCoreBusterParts(2300)
        const count = (type: BodyPartConstant) => parts.filter((p) => p === type).length
        expect(count(ATTACK)).to.equal(17)
        expect(count(MOVE)).to.equal(17)
        expect(parts.length).to.equal(34)
    })

    describe('a mine with a core', () => {
        let hostileCreeps: unknown[]
        let creeps: Record<string, unknown>
        const base = { name: 'W2N2' } as Room

        beforeEach(() => {
            hostileCreeps = []
            creeps = {}
            const mine = {
                name: 'W1N1',
                find: (type: number, opts?: { filter: { structureType: string } }) => {
                    if (type === FIND_HOSTILE_CREEPS) return hostileCreeps
                    if (
                        type === FIND_STRUCTURES &&
                        opts?.filter.structureType === STRUCTURE_INVADER_CORE
                    )
                        return [{ structureType: STRUCTURE_INVADER_CORE }]
                    return []
                },
            }
            ;(global as any).Game = {
                time: 1,
                creeps,
                rooms: { W1N1: mine },
                cpu: { getUsed: () => 0 },
            }
            ;(global as any).Memory = { rooms: { W1N1: {} } }
            TimeCache.clearAll()
        })

        it('gets one attacker with all the ATTACK the energy allows', () => {
            const buster = sinon.stub(roleAttacker, 'createCoreBuster').returns(OK)
            const create = sinon.stub(roleAttacker, 'create').returns(OK)
            new MineManager('W1N1', base).createDefender({} as SpawnManager, 2300)
            expect(buster.calledOnce).to.equal(true)
            expect(buster.firstCall.args.slice(1)).to.deep.equal(['W1N1', 2300])
            expect(create.called).to.equal(false)
        })

        it('needs no second attacker once one is sent', () => {
            const mm = new MineManager('W1N1', base)
            expect(mm.hasEnoughDefenders()).to.equal(false)
            creeps.a = {
                name: 'a',
                room: { name: 'W1N1' },
                memory: { role: 'attack', home: 'W2N2', roomName: 'W1N1' },
                body: [{ type: ATTACK }, { type: MOVE }],
            }
            TimeCache.clearAll()
            expect(mm.hasEnoughDefenders()).to.equal(true)
        })

        it('gets an attacker sized to the guards when creeps guard it', () => {
            hostileCreeps = [{ body: [{ type: ATTACK }] }]
            const buster = sinon.stub(roleAttacker, 'createCoreBuster').returns(OK)
            const create = sinon.stub(roleAttacker, 'create').returns(OK)
            new MineManager('W1N1', base).createDefender({} as SpawnManager, 2300)
            expect(create.calledOnce).to.equal(true)
            expect(buster.called).to.equal(false)
        })
    })
})
