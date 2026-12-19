import { expect } from 'chai'
import { SinonStub, restore, stub } from 'sinon'
import * as roomPosition from '../../../src/utils/room-position'
import * as logisticsCreeps from '../../../src/utils/creep'
import SourcesManager from '../../../src/managers/sources-manager'
import WarDepartment from '../../../src/war-department'
import { clearAll } from '../../../src/utils/time-cache'
import {
    createImportantWarCreeps,
    createLatentSpawnWorkers,
} from '../../../src/spawn/strategy/create-war-creeps'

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

    describe('rebuilding a spawn', () => {
        beforeEach(() => {
            base.memory.war.status = 'spawn'
            target.controller.my = true
        })

        it('sends workers that never suicide while idle', () => {
            clearAll()
            createLatentSpawnWorkers(
                { id: 'spawn', room: base, spawnCreep } as any,
                new WarDepartment(base),
            )
            expect(spawnCreep.firstCall.args[2].memory).to.include({
                home: TARGET,
                noSuicide: true,
            })
        })
    })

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

describe('attacking a room', () => {
    let base: any
    let target: any
    let creeps: Record<string, any>
    let structures: unknown[]
    let spawnCreep: SinonStub

    const addCreep = (role: string, roomName: string, memory = {}) => {
        const name = `${role}:${Object.keys(creeps).length}`
        creeps[name] = {
            name,
            room: base,
            memory: { role, home: BASE, tasks: [], roomName, ...memory },
        }
    }

    /** The attackers that are sent before any claimer */
    const addFighters = () => {
        for (let i = 0; i < 2; i++) addCreep('attack', TARGET)
    }

    const spawned = (): { role: string; roomName: string; attack?: boolean } | undefined => {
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
        base = {
            name: BASE,
            memory: { war: { status: 'attack', target: TARGET, ownRoom: true } },
            controller: { my: true, level: 6 },
            energyAvailable: 2300,
            energyCapacityAvailable: 2300,
            find: (type: number) => (type === FIND_MY_CREEPS ? Object.values(creeps) : []),
        }
        target = {
            name: TARGET,
            memory: {},
            controller: { pos: { x: 18, y: 33 } },
            find: (type: number) => (type === FIND_STRUCTURES ? structures : []),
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
        stub(roomPosition, 'getNonObstacleNeighbors').returns([1, 2, 3] as any)
        stub(logisticsCreeps, 'getLogisticsCreeps').returns([])
        stub(SourcesManager, 'create').returns({} as any)
        addFighters()
    })

    afterEach(() => restore())

    const war = () => base.memory.war

    describe('attackers', () => {
        beforeEach(() => {
            for (const name of Object.keys(creeps)) delete creeps[name]
            target.controller.reservation = { username: 'lucasccmoi', ticksToEnd: 573 }
        })

        it('sends two attackers, then the claimer, to a room nobody defends', () => {
            expect(spawned()).to.include({ role: 'attack', roomName: TARGET })
            addCreep('attack', TARGET)
            addCreep('attack', TARGET)
            spawnCreep.resetHistory()
            expect(spawned()).to.include({ role: 'claimer', roomName: TARGET })
        })

        it('counts attackers that have already left for the target', () => {
            addCreep('attack', TARGET)
            addCreep('attack', TARGET)
            for (const creep of Object.values(creeps)) creep.room = target
            expect(spawned()).to.include({ role: 'claimer' })
        })

        it('does not count attackers guarding mines', () => {
            addCreep('attack', 'W58S34')
            addCreep('attack', 'W58S34')
            expect(spawned()).to.include({ role: 'attack', roomName: TARGET })
        })

        it('sends four attackers to a room another player owns', () => {
            delete target.controller.reservation
            target.controller.owner = { username: 'lucasccmoi' }
            target.controller.my = false
            for (let i = 0; i < 3; i++) addCreep('attack', TARGET)
            expect(spawned()).to.include({ role: 'attack' })
            addCreep('attack', TARGET)
            spawnCreep.resetHistory()
            expect(spawned()).to.include({ role: 'claimer' })
        })

        it('sends no healers', () => {
            for (let i = 0; i < 2; i++) addCreep('attack', TARGET, { asPair: true })
            expect(spawned()).to.not.include({ role: 'healer' })
        })
    })
    const update = () => new WarDepartment(base).update()

    describe('to own it', () => {
        it('sends a claimer that claims the room', () => {
            target.controller.reservation = { username: 'lucasccmoi', ticksToEnd: 573 }
            expect(spawned()).to.include({
                role: 'claimer',
                roomName: TARGET,
                attack: true,
                claim: true,
            })
        })

        it('does not count claimers reserving mines', () => {
            target.controller.reservation = { username: 'lucasccmoi', ticksToEnd: 573 }
            addCreep('claimer', 'W58S34', { reserve: true })
            expect(spawned()).to.include({ role: 'claimer', roomName: TARGET })
        })

        it('sends a claimer to a room another player owns', () => {
            target.controller.owner = { username: 'lucasccmoi' }
            target.controller.my = false
            // An owned room gets four attackers first
            addFighters()
            expect(spawned()).to.include({ role: 'claimer', roomName: TARGET })
        })

        it('sends a claimer to a room nobody holds, or that we only reserved', () => {
            expect(spawned()).to.include({ role: 'claimer', claim: true })
            spawnCreep.resetHistory()
            target.controller.reservation = { username: global.USERNAME, ticksToEnd: 573 }
            expect(spawned()).to.include({ role: 'claimer', claim: true })
        })

        it('sends no claimer while a standing invader core keeps the reservation', () => {
            structures = [{ structureType: STRUCTURE_INVADER_CORE, hits: 100000, level: 0 }]
            target.controller.reservation = { username: 'Invader', ticksToEnd: 4998 }
            expect(spawned()).to.equal(undefined)
        })

        it('goes on to build a spawn once the room is ours', () => {
            target.controller.reservation = { username: 'lucasccmoi', ticksToEnd: 573 }
            update()
            expect(war().status).to.equal('attack')
            delete target.controller.reservation
            target.controller.my = true
            update()
            expect(war()).to.include({ status: 'spawn', target: TARGET })
        })
    })

    describe('to clear it for mining', () => {
        beforeEach(() => {
            war().ownRoom = false
        })

        it('sends a claimer that only takes away their reservation', () => {
            target.controller.reservation = { username: 'lucasccmoi', ticksToEnd: 573 }
            const memory = spawned()
            expect(memory).to.include({ role: 'claimer', roomName: TARGET, attack: true })
            expect(memory).to.not.have.property('claim')
        })

        it('sends no claimer to a room nobody holds, or that we reserved', () => {
            expect(spawned()).to.equal(undefined)
            target.controller.reservation = { username: global.USERNAME, ticksToEnd: 573 }
            expect(spawned()).to.equal(undefined)
        })

        it('keeps going while their reservation lasts', () => {
            target.controller.reservation = { username: 'lucasccmoi', ticksToEnd: 573 }
            update()
            expect(war().status).to.equal('attack')
            target.controller.reservation = { username: global.USERNAME, ticksToEnd: 1 }
            update()
            expect(war().status).to.equal('none')
        })

        it('keeps going while they own the room', () => {
            target.controller.owner = { username: 'lucasccmoi' }
            update()
            expect(war().status).to.equal('attack')
        })
    })
})
