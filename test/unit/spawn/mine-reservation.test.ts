import { expect } from 'chai'
import { SinonStub, restore, stub } from 'sinon'
import {
    PREFERENCE_WORKER,
    TASK_REPAIRING,
    TASK_UPGRADING,
} from '../../../src/roles/logistics-constants'
import * as constructionFeatures from '../../../src/construction-features'
import * as roomPosition from '../../../src/utils/room-position'
import * as strategyUtils from '../../../src/spawn/strategy/utils'
import * as warCreeps from '../../../src/spawn/strategy/create-war-creeps'
import * as mineralManager from '../../../src/managers/mineral-manager'
import * as roomUtils from '../../../src/utils/room'
import * as virtualStorage from '../../../src/utils/virtual-storage'
import BuildManager from '../../../src/managers/build-manager'
import DefenseDepartment from '../../../src/defense-department'
import MineralManager from '../../../src/managers/mineral-manager'
import { MineManager } from '../../../src/managers/mine-manager'
import { RoomManager } from '../../../src/managers/room-manager'
import RoomQuery from '../../../src/spawn/room-query'
import SourcesManager from '../../../src/managers/sources-manager'
import WarDepartment, { WarStatus } from '../../../src/war-department'
import { clearAll } from '../../../src/utils/time-cache'
import roleStaticLinkHauler from '../../../src/roles/static-link-hauler'
import roleStaticUpgrader from '../../../src/roles/static-upgrader'
import runStrategy from '../../../src/spawn/strategy/rcl-2'
import { SpawnManager } from '../../../src/managers/spawn-manager'

const BASE = 'W57S37'
const MINE = 'W57S36'
const ME = 'me'

class FakeRoomPosition {
    constructor(public x: number, public y: number, public roomName: string) {}
}

/** Goes on between tests, because some caches only check the time */
let lastTime = 1000

describe('creeps for mines', () => {
    let base: any
    let mine: any
    let creeps: Record<string, unknown>
    let structures: unknown[]
    let sites: unknown[]
    let hostiles: unknown[]
    let spawnCreep: SinonStub
    let spawn: StructureSpawn
    let originalUsername: string
    let warStatus: WarStatus
    let originalRoomPosition: unknown

    const addCreep = (role: string, memory = {}, parts: Record<string, number> = {}) => {
        const name = `${role}:${Object.keys(creeps).length}`
        creeps[name] = {
            name,
            room: base,
            memory: { role, home: BASE, tasks: [], ...memory },
            body: Object.entries(parts).flatMap(([type, count]) => Array(count).fill({ type })),
            getActiveBodyparts: (part: string) => parts[part] ?? 0,
        }
    }

    const reserve = (username: string, ticksToEnd: number) => {
        mine.controller.reservation = { username, ticksToEnd }
    }

    const site = (structureType: string, progressLeft: number) => ({
        structureType,
        pos: { x: 30, y: 14, roomName: MINE },
        progress: 100,
        progressTotal: 100 + progressLeft,
    })

    const manager = () => new MineManager(MINE, base)

    const addHarvester = (parts = {}, ticksToLive = 1500, roomName = MINE) => {
        addCreep('harvester', { pos: { x: 30, y: 14, roomName }, source: 'source' }, parts)
        ;(Object.values(creeps).pop() as any).ticksToLive = ticksToLive
        nextTick()
    }

    /** The list of harvesters is kept for a tick */
    const nextTick = () => {
        Game.time = ++lastTime
        clearAll()
    }

    /** Runs the strategy over the ticks in which it is throttled and returns the spawned role */
    const firstSpawned = (): string | undefined => {
        for (let i = 0; i < 4 && !spawnCreep.called; i++) {
            nextTick()
            runStrategy(new SpawnManager(base as any))
        }
        return spawnCreep.called ? spawnCreep.firstCall.args[2].memory.role : undefined
    }

    beforeEach(() => {
        creeps = {}
        structures = []
        sites = []
        hostiles = []
        originalUsername = global.USERNAME
        global.USERNAME = ME
        originalRoomPosition = (global as any).RoomPosition
        ;(global as any).RoomPosition = FakeRoomPosition
        base = {
            name: BASE,
            memory: { mines: [{ name: MINE }] },
            controller: { my: true, level: 6 },
            energyAvailable: 2300,
            energyCapacityAvailable: 2300,
            find: (_type: number, opts?: any) =>
                opts?.filter?.structureType === STRUCTURE_SPAWN ? [spawn] : [],
        }
        mine = {
            name: MINE,
            memory: {},
            controller: { pos: { x: 10, y: 10 } },
            find: (type: number, opts?: any) => {
                if (type === FIND_SOURCES) {
                    return [{ id: 'source', room: mine, pos: { x: 30, y: 14, roomName: MINE } }]
                }
                if (type === FIND_MY_CONSTRUCTION_SITES) {
                    return sites
                }
                if (type === FIND_HOSTILE_CREEPS) {
                    return hostiles
                }
                if (type !== FIND_STRUCTURES) {
                    return []
                }
                const wanted = opts?.filter?.structureType
                return structures.filter((s: any) => !wanted || s.structureType === wanted)
            },
        }
        ;(global as any).Game = {
            time: 1,
            cpu: { limit: 100, getUsed: () => 0 },
            creeps,
            rooms: { [BASE]: base, [MINE]: mine },
        }
        ;(global as any).Memory = { rooms: {}, creeps: {}, miningEnabled: true }
        nextTick()

        spawnCreep = stub().returns(OK)
        spawn = { id: 'spawn', name: 'Spawn1', room: base, spawning: null, spawnCreep } as any

        stub(constructionFeatures, 'getStationaryPoints').returns({
            sources: { source: { x: 30, y: 14 } },
        } as any)
        stub(constructionFeatures, 'getStationaryPointsMine').returns({
            sources: { source: { x: 30, y: 14 } },
        } as any)
        stub(constructionFeatures, 'getConstructionFeaturesV3').returns(null as any)
        stub(roomPosition, 'getNonObstacleNeighbors').returns([1, 2, 3] as any)
        stub(strategyUtils, 'isEnergyRestricted').returns(false)
        stub(strategyUtils, 'shouldOperateAtLimitedCapacity').returns(false)
        stub(virtualStorage, 'getVirtualStorage').returns(null)
        stub(DefenseDepartment.prototype, 'needsDefenders').returns(false)
        stub(DefenseDepartment.prototype, 'needsHealer').returns(false)
        stub(DefenseDepartment.prototype, 'hasOverwhelmingHealing').returns(false)
        stub(RoomManager.prototype, 'getScoutRoomTasks').returns([])
        stub(RoomManager.prototype, 'canClaimRoom').returns(false)
        stub(RoomQuery.prototype, 'linkCount').returns(3)
        stub(RoomQuery.prototype, 'allRoadsBuilt').returns(true)
        stub(RoomQuery.prototype, 'getDroppedResourceCount').returns(0)
        stub(SourcesManager.prototype, 'hasAllContainerHarvesters').returns(true)
        stub(SourcesManager.prototype, 'hasEnoughHarvesters').returns(true)
        warStatus = WarStatus.NONE
        stub(WarDepartment.prototype, 'status').get(() => warStatus)
        stub(roleStaticLinkHauler, 'canCreate').returns(false)
        stub(roleStaticUpgrader, 'canCreate').returns(false)

        addCreep('harvester', { pos: { x: 5, y: 5, roomName: BASE }, source: 'base' })
        addCreep('energy-hauler')
        addCreep('energy-hauler')
        addCreep('mason')
        addCreep('logistics', { preference: PREFERENCE_WORKER })
        addCreep('logistics', { preference: TASK_UPGRADING })
    })

    afterEach(() => {
        restore()
        global.USERNAME = originalUsername
        ;(global as any).RoomPosition = originalRoomPosition
    })

    it('sends a claimer first when an invader holds a long reservation', () => {
        reserve('Invader', 3909)
        expect(firstSpawned()).to.equal('claimer')
        expect(spawnCreep.firstCall.args[2].memory.roomName).to.equal(MINE)
    })

    it('does not send harvesters or haulers while the claimer is working', () => {
        reserve('Invader', 3909)
        addCreep('claimer', { roomName: MINE }, { [CLAIM]: 3 })
        expect(manager().needsAttention()).to.equal(false)
        expect(firstSpawned()).to.not.be.oneOf(['harvester', 'remote-hauler', 'claimer'])
    })

    describe('replacing the static upgrader at limited capacity', () => {
        const upgraderCapacity = (stored: number) => {
            base.storage = { store: { getUsedCapacity: () => stored } }
            base.energyAvailable = 1800
            ;(strategyUtils.shouldOperateAtLimitedCapacity as SinonStub).returns(true)
            ;(roleStaticUpgrader.canCreate as SinonStub).returns(true)
            stub(roleStaticUpgrader, 'isNeeded').returns(true)
            const create = stub(roleStaticUpgrader, 'create').returns(ERR_NOT_ENOUGH_ENERGY)
            // Nothing else may take the energy it waits for
            expect(firstSpawned()).to.equal(undefined)
            return create.firstCall.args[2]
        }

        it('waits for a full-size one above the storage target', () => {
            expect(upgraderCapacity(150000)).to.equal(2300)
        })

        it('takes the energy there is below it', () => {
            expect(upgraderCapacity(149999)).to.equal(1800)
        })
    })

    describe('with a mineral to harvest', () => {
        let createMineralHarvester: SinonStub

        beforeEach(() => {
            stub(roomUtils, 'getMineral').returns({ id: 'mineral' } as any)
            stub(MineralManager, 'createFromMineral').returns({
                shouldBuildMineralHarvester: () => true,
            } as any)
            createMineralHarvester = stub(mineralManager, 'createMineralHarvester').returns(OK)
            stub(roleStaticUpgrader, 'isNeeded').returns(false)
            // The mine needs a harvester too
            reserve(ME, 3909)
        })

        const store = (energy: number) => {
            base.storage = { store: { getUsedCapacity: () => energy } }
        }

        it('goes for the mineral before the mines above the storage target', () => {
            store(150000)
            expect(firstSpawned()).to.equal(undefined)
            expect(createMineralHarvester.called).to.equal(true)
        })

        it('goes for the mines first below it', () => {
            store(149999)
            expect(firstSpawned()).to.equal('harvester')
            expect(createMineralHarvester.called).to.equal(false)
        })
    })

    it('sends harvesters again once the reservation is ours', () => {
        reserve(ME, 3909)
        expect(firstSpawned()).to.equal('harvester')
    })

    it('reserves a room that nobody has reserved before building anything', () => {
        sites = [site(STRUCTURE_CONTAINER, 800)]
        expect(firstSpawned()).to.equal('claimer')
        expect(spawnCreep.firstCall.args[2].memory.reserve).to.equal(true)
    })

    it('renews a reservation that is about to run out first', () => {
        reserve(ME, 250)
        expect(firstSpawned()).to.equal('claimer')
    })

    it('replaces the harvester first while the reservation still lasts a while', () => {
        reserve(ME, 900)
        expect(firstSpawned()).to.equal('harvester')
    })

    it('does not build more harvester than the source needs', () => {
        reserve(ME, 900)
        firstSpawned()
        const body: string[] = spawnCreep.firstCall.args[0]
        expect(body.filter((part) => part === WORK)).to.have.length(7)
        expect(body.filter((part) => part === CARRY)).to.have.length(1)
    })

    it('waits for enough energy instead of building a tiny harvester', () => {
        reserve(ME, 900)
        base.energyAvailable = 500
        firstSpawned()
        expect(spawnCreep.firstCall.args[0].filter((p: string) => p === WORK)).to.have.length(7)
    })

    it('replaces a harvester shortly before it dies', () => {
        reserve(ME, 4000)
        addHarvester({}, 151)
        expect(manager().hasEnoughHarvesters()).to.equal(true)
        addHarvester({}, 1, 'W1N1')
        ;(Object.values(creeps) as any[]).forEach((creep) => (creep.ticksToLive = 150))
        nextTick()
        expect(manager().hasEnoughHarvesters()).to.equal(false)
        expect(firstSpawned()).to.equal('harvester')
    })

    describe('when the mine is not visible', () => {
        beforeEach(() => {
            delete Game.rooms[MINE]
        })

        it('sends a harvester if there is none', () => {
            expect(firstSpawned()).to.equal('harvester')
            const { pos, source } = spawnCreep.firstCall.args[2].memory
            expect(pos).to.deep.equal({ x: 30, y: 14, roomName: MINE })
            expect(source).to.equal('source')
        })

        it('sends only a scout if there is one', () => {
            addHarvester()
            expect(firstSpawned()).to.equal('scout')
        })
    })

    it('serves a mine without a harvester before one that needs haulers', () => {
        const empty = 'W56S37'
        base.memory.mines.push({ name: empty })
        addHarvester()
        reserve(ME, 4000)
        // Not visible, like a mine whose last creep has died
        expect(firstSpawned()).to.equal('harvester')
        expect(spawnCreep.firstCall.args[2].memory.pos.roomName).to.equal(empty)
    })

    it('does not wait for the reserver to arrive', () => {
        addCreep('claimer', { roomName: MINE }, { [CLAIM]: 3 })
        expect(firstSpawned()).to.equal('harvester')
    })

    describe('with a harvester', () => {
        const builder = () => spawnCreep.firstCall.args[2].memory

        beforeEach(() => {
            addHarvester({ [WORK]: 5 })
            reserve(ME, 4000)
        })

        it('needs no builders when there is nothing to build', () => {
            mine.controller.reservation = undefined
            expect(manager().hasEnoughConstructionParts()).to.equal(true)
        })

        it('sends one small builder for a container that is nearly done', () => {
            sites = [site(STRUCTURE_CONTAINER, 800)]
            expect(firstSpawned()).to.equal('logistics')
            const body: string[] = spawnCreep.firstCall.args[0]
            expect(body.filter((part) => part === WORK)).to.have.length(4)
            expect(builder().home).to.equal(MINE)
            addCreep('logistics', builder(), { [WORK]: 4 })
            // The builder is among the creeps from the tick after it was spawned
            nextTick()
            expect(manager().hasEnoughConstructionParts()).to.equal(true)
        })

        it('keeps the builder alive while the source is dry', () => {
            sites = [site(STRUCTURE_CONTAINER, 800)]
            firstSpawned()
            expect(builder().noSuicide).to.equal(true)
        })

        it('sends a builder for a container whose harvester can carry energy too', () => {
            sites = [site(STRUCTURE_CONTAINER, 3500)]
            addHarvester({ [WORK]: 6, [CARRY]: 1 })
            expect(manager().getMissingBuildParts()).to.equal(4)
        })

        it('asks for a bigger crew when there is a lot to build', () => {
            sites = Array(50).fill(site(STRUCTURE_ROAD, 300))
            expect(manager().getMissingBuildParts()).to.equal(15)
        })

        it('counts the whole road that is missing, not just the tile being built', () => {
            sites = [site(STRUCTURE_ROAD, 300)]
            stub(BuildManager, 'allRoadsBuilt').returns(false)
            const roadWork = stub().returns(11700)
            stub(BuildManager, 'get').returns({ getMissingRoadWork: roadWork } as any)
            expect(manager().getMissingBuildParts()).to.equal(12)
            // Several builders share it
            addCreep('logistics', { preference: PREFERENCE_WORKER, home: MINE }, { [WORK]: 9 })
            nextTick()
            expect(manager().getMissingBuildParts()).to.equal(3)
            // And no more come as the road gets done
            roadWork.returns(8700)
            expect(manager().getMissingBuildParts()).to.equal(0)
        })

        it('sends haulers while only the container is missing', () => {
            sites = [site(STRUCTURE_CONTAINER, 800)]
            addCreep('logistics', { preference: PREFERENCE_WORKER, home: MINE }, { [WORK]: 4 })
            expect(firstSpawned()).to.equal('remote-hauler')
        })

        it('sends haulers built for unbuilt roads while roads are missing', () => {
            sites = [site(STRUCTURE_ROAD, 300)]
            ;(RoomQuery.prototype.allRoadsBuilt as SinonStub).callsFake(function (this: any) {
                return this.room.name !== MINE
            })
            addCreep('logistics', { preference: PREFERENCE_WORKER, home: MINE }, { [WORK]: 4 })
            expect(manager().hasEnoughHaulers()).to.equal(false)
            expect(firstSpawned()).to.equal('remote-hauler')
            const body: string[] = spawnCreep.firstCall.args[0]
            expect(body).to.not.include(WORK)
            expect(body.filter((part) => part === MOVE).length).to.equal(
                body.filter((part) => part === CARRY).length,
            )
        })

        it('sends only one repairer at a time', () => {
            reserve(ME, 3000)
            structures = [{ structureType: STRUCTURE_ROAD, hits: 1, hitsMax: 5 }]
            addCreep('remote-hauler', { remote: MINE }, { [CARRY]: 30 })
            expect(firstSpawned()).to.equal('logistics')
            expect(builder().preference).to.equal(TASK_REPAIRING)
            const body: BodyPartConstant[] = spawnCreep.firstCall.args[0]
            expect(body.filter((part) => part === WORK).length).to.equal(3)
            addCreep('logistics', builder(), { [WORK]: 9 })
            spawnCreep.resetHistory()
            expect(firstSpawned()).to.equal('claimer')
        })
    })

    it('moves on to the next mine while the first one can only wait', () => {
        const next = { ...mine, name: 'W56S37', controller: { ...mine.controller } }
        base.memory.mines.push({ name: next.name })
        Game.rooms[next.name] = next
        reserve('Invader', 3909)
        addCreep('claimer', { roomName: MINE }, { [CLAIM]: 3 })
        // Not its usual state, but enough to show that the first mine needs something
        stub(MineManager.prototype, 'needsAttention').returns(true)
        expect(firstSpawned()).to.equal('claimer')
        expect(spawnCreep.firstCall.args[2].memory.roomName).to.equal(next.name)
    })

    it('sends harvesters that can repair their container, however small', () => {
        reserve(ME, 3000)
        creeps = {}
        addCreep('harvester', { pos: { x: 5, y: 5, roomName: BASE }, source: 'base' })
        base.energyCapacityAvailable = 550
        expect(firstSpawned()).to.equal('harvester')
        expect(spawnCreep.firstCall.args[0]).to.include(CARRY)
    })

    it('waits for the invader core to be destroyed before sending a claimer', () => {
        reserve('Invader', 4998)
        structures = [{ structureType: STRUCTURE_INVADER_CORE, hits: 1, hitsMax: 1 }]
        expect(manager().needsReservationCleared()).to.equal(false)
        expect(firstSpawned()).to.equal('attack')
    })

    describe('while a war creep is wanted', () => {
        beforeEach(() => {
            reserve('Invader', 3909)
            warStatus = WarStatus.CLAIM
            stub(warCreeps, 'createImportantWarCreeps').returns(ERR_NOT_ENOUGH_ENERGY)
        })

        it('saves energy for it instead of building a mine claimer', () => {
            base.energyAvailable = 1760
            expect(firstSpawned()).to.equal(undefined)
        })

        it('does not wait for a creep that costs more than the room can hold', () => {
            expect(firstSpawned()).to.equal('claimer')
        })
    })

    describe('defending the mine', () => {
        const invader = { owner: { username: 'Invader' }, body: [{ type: ATTACK }] }

        beforeEach(() => {
            reserve(ME, 3909)
        })

        it('sends an attacker while a hostile is in the mine', () => {
            hostiles = [invader]
            expect(firstSpawned()).to.equal('attack')
        })

        const attackParts = () =>
            (spawnCreep.firstCall.args[0] as string[]).filter((part) => part === ATTACK).length

        it('counts attackers that are still on their way', () => {
            hostiles = [invader]
            addCreep('attack', { roomName: MINE }, { [ATTACK]: 1 })
            addCreep('attack', { roomName: MINE }, { [ATTACK]: 1 })
            expect(manager().getDefenders()).to.have.length(2)
            expect(firstSpawned()).to.equal('harvester')
        })

        it('sends 2 ATTACK parts for each fighting part of the hostiles', () => {
            hostiles = [
                { ...invader, body: [{ type: ATTACK }, { type: RANGED_ATTACK }, { type: HEAL }] },
            ]
            expect(firstSpawned()).to.equal('attack')
            expect(attackParts()).to.equal(6)
        })

        it('sends at least 2 ATTACK parts, for hostiles that do not fight', () => {
            hostiles = [{ ...invader, body: [{ type: CLAIM }] }]
            expect(firstSpawned()).to.equal('attack')
            expect(attackParts()).to.equal(2)
        })

        it('sends only the ATTACK parts that the attackers on their way fall short of', () => {
            hostiles = [{ ...invader, body: [{ type: ATTACK }, { type: ATTACK }] }]
            addCreep('attack', { roomName: MINE }, { [ATTACK]: 3 })
            expect(firstSpawned()).to.equal('attack')
            expect(attackParts()).to.equal(1)
        })

        it('goes back to work as soon as the hostiles are gone, whatever was recorded', () => {
            ;(Memory.rooms as any)[MINE] = {
                hostiles: { 1000: { time: Game.time, parts: [[ATTACK, RANGED_ATTACK]] } },
            }
            expect(manager().needsProtection()).to.equal(false)
            expect(firstSpawned()).to.equal('harvester')
        })
    })

    it('only counts our own reservation ticks', () => {
        reserve('Invader', 3909)
        expect(manager().controllerReserved()).to.equal(false)
        expect(manager().controllerReservationTicksLeft()).to.equal(0)
        reserve(ME, 3909)
        expect(manager().controllerReserved()).to.equal(true)
        expect(manager().controllerReservationTicksLeft()).to.equal(3909)
    })

    describe('haulers', () => {
        const PATH_KEY = `storage:source-${MINE}-source`
        const hauler = (carry: number, memory = {}) => {
            addCreep('remote-hauler', { remote: MINE, ...memory }, { [CARRY]: carry })
            return Object.values(creeps).pop() as any
        }
        const spawnedCarry = () =>
            spawnCreep.firstCall.args[0].filter((part: string) => part === CARRY).length

        beforeEach(() => {
            addHarvester({ [WORK]: 5 })
            reserve(ME, 4000)
            // 29 steps from the storage to the source: a round trip of 68 ticks
            stub(constructionFeatures, 'getMinePaths').returns({ [PATH_KEY]: Array(29) } as any)
        })

        it('works out the capacity needed from the path to the source', () => {
            // 10 energy a tick for 68 ticks, plus a fifth
            expect(manager().requiredHaulerCapacity()).to.equal(816)
        })

        it('assumes a round trip of 100 ticks before the paths are calculated', () => {
            ;(constructionFeatures.getMinePaths as SinonStub).returns(null)
            expect(manager().requiredHaulerCapacity()).to.equal(1200)
        })

        it('replaces a small hauler by one that can do the work alone', () => {
            hauler(11)
            expect(manager().getHaulerShortfall()).to.equal(266)
            expect(firstSpawned()).to.equal('remote-hauler')
            expect(spawnedCarry()).to.equal(17)
        })

        it('shares the work equally among as few haulers as can do it', () => {
            // 816 is needed
            expect(manager().getHaulerSize(1000)).to.equal(816)
            expect(manager().getHaulerSize(800)).to.equal(500)
            ;(constructionFeatures.getMinePaths as SinonStub).returns({ [PATH_KEY]: Array(95) })
            // 2,400 is needed
            expect(manager().getHaulerSize(1550)).to.equal(1200)
            expect(manager().getHaulerSize(1150)).to.equal(800)
        })

        it('waits for the energy for the hauler instead of building a smaller one', () => {
            base.energyAvailable = 1000
            firstSpawned()
            expect(spawnedCarry()).to.equal(17)
        })

        it('does not create haulers that renew themselves', () => {
            firstSpawned()
            expect(spawnCreep.firstCall.args[2].memory).to.not.have.property('autoRenew')
        })

        it('replaces a hauler that dies before a new one could arrive', () => {
            const old = hauler(20)
            old.body = Array(30)
            old.ticksToLive = 500
            expect(manager().hasEnoughHaulers()).to.equal(true)
            old.ticksToLive = 100
            expect(manager().getHaulerShortfall()).to.equal(816)
        })

        it('replaces a hauler made to renew itself before this change, like any other', () => {
            const old = hauler(20, { autoRenew: true })
            old.body = Array(30)
            old.ticksToLive = 100
            expect(manager().getHaulerShortfall()).to.equal(816)
        })

        /** Adds a mine that has its haulers and wants only a reserver, while MINE has none */
        const addMineWithHaulers = (next: string, ticksToEnd: number) => {
            const reservation = { username: ME, ticksToEnd }
            Game.rooms[next] = {
                ...mine,
                name: next,
                controller: { ...mine.controller, reservation },
            }
            base.memory.mines.unshift({ name: next })
            stub(MineManager.prototype, 'hasEnoughHarvesters').returns(true)
            stub(MineManager.prototype, 'getHaulerShortfall').callsFake(function (
                this: MineManager,
            ) {
                return this.name === MINE ? 816 : 0
            })
        }

        it('serves the mine shortest of haulers first', () => {
            addMineWithHaulers('W56S37', 3000)
            expect(new MineManager('W56S37', base).haulerShortfallRatio()).to.equal(0)
            expect(firstSpawned()).to.equal('remote-hauler')
            expect(spawnCreep.firstCall.args[2].memory.remote).to.equal(MINE)
        })

        it('renews a reservation that is about to run out before that', () => {
            addMineWithHaulers('W56S37', 250)
            expect(firstSpawned()).to.equal('claimer')
            expect(spawnCreep.firstCall.args[2].memory.roomName).to.equal('W56S37')
        })

        it('does not count a mine out of sight as one of those', () => {
            delete Game.rooms[MINE]
            expect(manager().needsReserverUrgently()).to.equal(false)
        })
    })
})
