import { expect } from 'chai'
import { SinonStub, restore, stub } from 'sinon'
import { PREFERENCE_WORKER, TASK_UPGRADING } from '../../../src/roles/logistics-constants'
import * as constructionFeatures from '../../../src/construction-features'
import * as roomPosition from '../../../src/utils/room-position'
import * as strategyUtils from '../../../src/spawn/strategy/utils'
import * as warCreeps from '../../../src/spawn/strategy/create-war-creeps'
import * as virtualStorage from '../../../src/utils/virtual-storage'
import DefenseDepartment from '../../../src/defense-department'
import { MineManager } from '../../../src/managers/mine-manager'
import { RoomManager } from '../../../src/managers/room-manager'
import RoomQuery from '../../../src/spawn/room-query'
import SourcesManager from '../../../src/managers/sources-manager'
import WarDepartment, { WarStatus } from '../../../src/war-department'
import { clearAll } from '../../../src/utils/time-cache'
import roleStaticLinkHauler from '../../../src/roles/static-link-hauler'
import roleStaticUpgrader from '../../../src/roles/static-upgrader'
import runStrategy from '../../../src/spawn/strategy/rcl-2'

const BASE = 'W57S37'
const MINE = 'W57S36'
const ME = 'me'

class FakeRoomPosition {
    constructor(public x: number, public y: number, public roomName: string) {}
}

describe('mines reserved by someone else', () => {
    let base: any
    let mine: any
    let creeps: Record<string, unknown>
    let structures: unknown[]
    let spawnCreep: SinonStub
    let spawn: StructureSpawn
    let mineHasHarvesters: boolean
    let originalUsername: string
    let warStatus: WarStatus
    let originalRoomPosition: unknown

    const addCreep = (role: string, memory = {}, claimParts = 0) => {
        const name = `${role}:${Object.keys(creeps).length}`
        creeps[name] = {
            name,
            room: base,
            memory: { role, home: BASE, tasks: [], ...memory },
            getActiveBodyparts: (part: string) => (part === CLAIM ? claimParts : 0),
        }
    }

    const reserve = (username: string, ticksToEnd: number) => {
        mine.controller.reservation = { username, ticksToEnd }
    }

    const manager = () => new MineManager(MINE, base)

    /** Runs the strategy over the ticks in which it is throttled and returns the spawned role */
    const firstSpawned = (): string | undefined => {
        for (let time = 1; time <= 4 && !spawnCreep.called; time++) {
            Game.time = time
            clearAll()
            runStrategy(spawn)
        }
        return spawnCreep.called ? spawnCreep.firstCall.args[2].memory.role : undefined
    }

    beforeEach(() => {
        creeps = {}
        structures = []
        mineHasHarvesters = false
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
            find: () => [],
        }
        mine = {
            name: MINE,
            memory: {},
            controller: { pos: { x: 10, y: 10 } },
            find: (type: number, opts?: any) => {
                if (type === FIND_SOURCES) {
                    return [{ id: 'source', room: mine, pos: { x: 30, y: 14, roomName: MINE } }]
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
        clearAll()

        spawnCreep = stub().returns(OK)
        spawn = { id: 'spawn', name: 'Spawn1', room: base, spawning: null, spawnCreep } as any

        stub(constructionFeatures, 'getStationaryPoints').returns({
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
        stub(SourcesManager.prototype, 'hasAllContainerHarvesters').callsFake(function (this: any) {
            return this.room.name === BASE || mineHasHarvesters
        })
        stub(SourcesManager.prototype, 'hasEnoughHarvesters').returns(true)
        stub(SourcesManager.prototype, 'createHarvester').callsFake((s: any) =>
            s.spawnCreep([], 'harvester', { memory: { role: 'harvester' } }),
        )
        warStatus = WarStatus.NONE
        stub(WarDepartment.prototype, 'status').get(() => warStatus)
        stub(roleStaticLinkHauler, 'canCreate').returns(false)
        stub(roleStaticUpgrader, 'canCreate').returns(false)

        addCreep('harvester')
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
        addCreep('claimer', { roomName: MINE }, 3)
        expect(manager().needsAttention()).to.equal(false)
        expect(firstSpawned()).to.not.be.oneOf(['harvester', 'remote-hauler', 'claimer'])
    })

    it('sends harvesters again once the reservation is ours', () => {
        reserve(ME, 3909)
        expect(firstSpawned()).to.equal('harvester')
    })

    it('still sends a builder first to a room that nobody has reserved', () => {
        expect(firstSpawned()).to.equal('logistics')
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

    it('only counts our own reservation ticks', () => {
        reserve('Invader', 3909)
        expect(manager().controllerReserved()).to.equal(false)
        expect(manager().controllerReservationTicksLeft()).to.equal(0)
        reserve(ME, 3909)
        expect(manager().controllerReserved()).to.equal(true)
        expect(manager().controllerReservationTicksLeft()).to.equal(3909)
    })
})
