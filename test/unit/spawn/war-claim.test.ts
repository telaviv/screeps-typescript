import { expect } from 'chai'
import { SinonStub, restore, stub } from 'sinon'
import * as roomPosition from '../../../src/utils/room-position'
import * as logisticsCreeps from '../../../src/utils/creep'
import SourcesManager from '../../../src/managers/sources-manager'
import WarDepartment from '../../../src/war-department'
import { clearAll } from '../../../src/utils/time-cache'
import { createImportantWarCreeps } from '../../../src/spawn/strategy/create-war-creeps'

const BASE = 'W57S37'
const TARGET = 'W58S33'

describe('claiming a room', () => {
    let base: any
    let target: any
    let creeps: Record<string, unknown>
    let structures: unknown[]
    let hostiles: unknown[]
    let spawnCreep: SinonStub

    const addCreep = (role: string, roomName: string) => {
        const name = `${role}:${Object.keys(creeps).length}`
        creeps[name] = { name, room: base, memory: { role, home: BASE, tasks: [], roomName } }
    }

    const addCore = (level: number) => {
        structures = [{ structureType: STRUCTURE_INVADER_CORE, hits: 100000, level }]
        target.controller.reservation = { username: 'Invader', ticksToEnd: 4998 }
    }

    const spawned = (): { role: string; roomName: string } | undefined => {
        clearAll()
        createImportantWarCreeps(
            { id: 'spawn', room: base, spawnCreep } as any,
            new WarDepartment(base),
        )
        return spawnCreep.called ? spawnCreep.firstCall.args[2].memory : undefined
    }

    beforeEach(() => {
        creeps = {}
        structures = []
        hostiles = []
        base = {
            name: BASE,
            memory: { war: { status: 'claim', target: TARGET } },
            controller: { my: true, level: 6 },
            energyAvailable: 2300,
            energyCapacityAvailable: 2300,
            find: () => [],
        }
        target = {
            name: TARGET,
            memory: {},
            controller: { pos: { x: 18, y: 33 } },
            find: (type: number) => {
                if (type === FIND_STRUCTURES) return structures
                return type === FIND_HOSTILE_CREEPS ? hostiles : []
            },
        }
        ;(global as any).Game = {
            time: 1,
            cpu: { limit: 100, getUsed: () => 0 },
            creeps,
            rooms: { [BASE]: base, [TARGET]: target },
        }
        ;(global as any).Memory = {
            rooms: { [BASE]: base.memory, [TARGET]: target.memory },
            creeps: {},
        }
        spawnCreep = stub().returns(OK)
        stub(roomPosition, 'getNonObstacleNeighbors').returns([1] as any)
        stub(logisticsCreeps, 'getLogisticsCreeps').returns([])
        stub(SourcesManager, 'create').returns({} as any)
    })

    afterEach(() => restore())

    it('attacks an undefended invader core that holds the room', () => {
        addCore(0)
        expect(spawned()).to.include({ role: 'attack', roomName: TARGET })
    })

    it('does not count attackers that are guarding mines', () => {
        addCore(0)
        addCreep('attack', 'W57S36')
        addCreep('attack', 'W56S37')
        expect(spawned()).to.include({ role: 'attack', roomName: TARGET })
    })

    it('sends no more than two attackers and no claimers while the core stands', () => {
        addCore(0)
        addCreep('attack', TARGET)
        addCreep('attack', TARGET)
        expect(spawned()).to.equal(undefined)
    })

    it('leaves a defended stronghold alone', () => {
        addCore(3)
        expect(spawned()).to.equal(undefined)
    })

    it('sends a claimer once the core is gone, even while mines have claimers', () => {
        target.controller.reservation = { username: 'Invader', ticksToEnd: 4000 }
        addCreep('claimer', 'W57S36')
        base.energyAvailable = 800
        expect(spawned()).to.include({ role: 'claimer', roomName: TARGET })
        // Full size for the room, not just what 800 energy could pay for
        const body = spawnCreep.firstCall.args[0] as BodyPartConstant[]
        expect(body.filter((part) => part === CLAIM)).to.have.length(3)
    })

    it('does not send a second claimer when only one tile is free', () => {
        target.controller.reservation = { username: 'Invader', ticksToEnd: 4000 }
        addCreep('claimer', TARGET)
        expect(spawned()).to.equal(undefined)
    })
})
