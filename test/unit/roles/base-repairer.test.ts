import { expect } from 'chai'
import { restore, stub } from 'sinon'
import roleBaseRepairer, { BaseRepairerCreep } from '../../../src/roles/base-repairer'
import DefenseDepartment from '../../../src/defense-department'
import { MatrixCacheManager } from '../../../src/matrix-cache'
import * as virtualStorage from '../../../src/utils/virtual-storage'

const HOME = 'W56S33'

describe('base defense', () => {
    let creeps: Record<string, any>
    let home: any
    let spawns: unknown[]
    let hostiles: unknown[]

    const addRepairer = (roomName: string) => {
        const name = `logistics:worker:${Object.keys(creeps).length}`
        creeps[name] = {
            name,
            spawning: false,
            room: { name: roomName, find: () => [] },
            pos: { getRangeTo: () => 10 },
            store: { getUsedCapacity: () => 0 },
            memory: {
                role: 'base-repairer',
                home: HOME,
                formerPreference: 'worker',
                preference: 'worker',
                tasks: [],
            },
        }
        return creeps[name] as BaseRepairerCreep
    }

    const healer = () => {
        const body = [
            { type: RANGED_ATTACK, hits: 100 },
            ...Array(10).fill({ type: HEAL, hits: 100 }),
        ]
        return {
            body,
            getActiveBodyparts: (type: string) => body.filter((part) => part.type === type).length,
        }
    }

    beforeEach(() => {
        creeps = {}
        spawns = []
        hostiles = []
        home = {
            name: HOME,
            memory: { baseDefense: { state: 'repair' } },
            controller: { my: true },
            // Like a newly claimed room: no extensions, so no attackers to count on
            energyCapacityAvailable: 0,
            find: (type: number) => {
                if (type === FIND_MY_SPAWNS) return spawns
                if (type === FIND_HOSTILE_CREEPS) return hostiles
                return []
            },
        }
        ;(global as any).Game = {
            time: 1,
            cpu: { limit: 100, getUsed: () => 0 },
            creeps,
            rooms: { [HOME]: home },
        }
        ;(global as any).Memory = { rooms: { [HOME]: home.memory }, creeps: {} }
        stub(MatrixCacheManager, 'getBaseDefenseBounds').returns(null)
        stub(MatrixCacheManager, 'clearBaseDefenseBounds')
        stub(virtualStorage, 'getVirtualStorage').returns(null)
    })

    afterEach(() => restore())

    it('keeps repairing while the home room is in base defense', () => {
        const creep = addRepairer('W57S33')
        roleBaseRepairer.run(creep)
        expect(creep.memory.role).to.equal('base-repairer')
    })

    it('goes back to logistics work once base defense is over, wherever it is', () => {
        const creep = addRepairer('W57S33')
        home.memory.baseDefense.state = null
        roleBaseRepairer.run(creep)
        expect(creep.memory.role).to.equal('logistics')
        expect(creep.memory.preference).to.equal('worker')
    })

    it('turns every repairer from the room back when base defense ends', () => {
        spawns = [{}]
        const away = addRepairer('W57S33')
        const inside = addRepairer(HOME)
        new DefenseDepartment(home).updateBaseDefenseState()
        expect([away.memory.role, inside.memory.role]).to.deep.equal(['logistics', 'logistics'])
    })

    it('sees no overwhelming healing in a room without a spawn', () => {
        hostiles = [healer()]
        expect(new DefenseDepartment(home).hasOverwhelmingHealing()).to.equal(false)
        spawns = [{}]
        expect(new DefenseDepartment(home).hasOverwhelmingHealing()).to.equal(true)
    })
})
