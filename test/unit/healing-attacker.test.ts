import { expect } from 'chai'

import DefenseDepartment from '../../src/defense-department'
import { MineManager } from '../../src/managers/mine-manager'
import { hasHealingAttacker } from '../../src/roles/attacker'
import * as TimeCache from '../../src/utils/time-cache'

describe('healers when an attacker can heal', () => {
    const injured = { name: 'hurt', my: true, hits: 50, hitsMax: 100 }
    const room = {
        name: 'W1N1',
        controller: { my: true },
        find: (type: FindConstant) => (type === FIND_MY_CREEPS ? [injured] : []),
    } as unknown as Room

    const attacker = (name: string, roomName: string, heals: number) => ({
        name,
        room: { name: 'W2N2' },
        memory: { role: 'attack', home: 'W2N2', roomName },
        getActiveBodyparts: (type: BodyPartConstant) => (type === HEAL ? heals : 0),
    })

    const setCreeps = (creeps: Record<string, unknown>) => {
        ;(global as any).Game = {
            time: 1,
            creeps,
            rooms: { W1N1: room },
            cpu: { getUsed: () => 0 },
        }
        ;(global as any).Memory = { rooms: { W1N1: {} } }
        TimeCache.clearAll()
    }

    it('finds an attacker with a working HEAL part sent to the room', () => {
        setCreeps({ a: attacker('a', 'W1N1', 1) })
        expect(hasHealingAttacker('W1N1')).to.equal(true)
        expect(hasHealingAttacker('W3N3')).to.equal(false)
    })

    it('does not count an attacker without a working HEAL part', () => {
        setCreeps({ a: attacker('a', 'W1N1', 0) })
        expect(hasHealingAttacker('W1N1')).to.equal(false)
    })

    it('spawns no base healer while a healing attacker is sent to the room', () => {
        setCreeps({ a: attacker('a', 'W1N1', 1) })
        expect(new DefenseDepartment(room).needsHealer()).to.equal(false)
        setCreeps({})
        expect(new DefenseDepartment(room).needsHealer()).to.equal(true)
    })

    it('spawns no mine healer while a healing attacker is sent to the mine', () => {
        const base = { name: 'W2N2' } as Room
        setCreeps({ a: attacker('a', 'W1N1', 1) })
        expect(new MineManager('W1N1', base).needsHealer()).to.equal(false)
        setCreeps({})
        expect(new MineManager('W1N1', base).needsHealer()).to.equal(true)
    })
})
