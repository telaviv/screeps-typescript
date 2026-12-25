import { expect } from 'chai'
import { readFileSync, readdirSync, statSync } from 'fs'
import { join } from 'path'
import { restore, spy, stub } from 'sinon'

import * as constructionFeatures from '../../src/construction-features'
import * as roomUtils from '../../src/utils/room'
import * as TimeCache from '../../src/utils/time-cache'
import BuildManager from '../../src/managers/build-manager'
import roleAttacker from '../../src/roles/attacker'
import roleClaimer from '../../src/roles/claim'
import {
    OLD_STORAGE_FLOOR,
    STORAGE_TARGET_MULTIPLIER,
    isAboveStorageTarget,
    storageFloor,
} from '../../src/storage-pacing'
import { MIN_OLD_STOCK, getOldStorage, isStockToKeep } from '../../src/old-storage'
import { calculateBuildingDiff } from '../../src/surveyor'
import { destroyMovementStructures } from '../../src/construction-movement'
import { getStoragePosition } from '../../src/utils/storage-drop'
import { getStorageStructures } from '../../src/utils/virtual-storage'

/* eslint-disable @typescript-eslint/no-explicit-any */

/** W57S43 as another player left it: their storage stands where our plan has an extension */
describe('a room with a storage another player left', () => {
    const ROOM = 'W57S43'
    const PLAN = {
        storage: [{ x: 29, y: 12 }],
        extension: [
            { x: 31, y: 14 },
            { x: 30, y: 14 },
            { x: 20, y: 20 },
        ],
        link: [{ x: 29, y: 11 }],
    }
    const g = global as any
    const savedPosition = g.RoomPosition
    let stored: number
    let room: any
    let structures: any[]
    let storage: any

    const pos = (x: number, y: number) => ({
        x,
        y,
        roomName: ROOM,
        inRangeTo: (toX: number, toY: number, range: number) =>
            Math.max(Math.abs(toX - x), Math.abs(toY - y)) <= range,
        isEqualTo: () => false,
        getRangeTo: () => 5,
    })
    const theirs = (structureType: string, x: number, y: number, extra: object = {}) => ({
        id: `${structureType}${x}`,
        structureType,
        my: false,
        owner: { username: 'dhdj' },
        hits: 1000,
        pos: pos(x, y),
        room,
        destroy: stub().returns(OK),
        ...extra,
    })
    const destroyed = () => structures.filter((s) => s.destroy.called).map((s) => s.id)

    beforeEach(() => {
        stored = 993360
        g.RoomPosition = class {
            constructor(public x: number, public y: number, public roomName: string) {}
            lookFor() {
                return []
            }
        }
        room = {
            name: ROOM,
            controller: { my: true, level: 1, owner: { username: 'me' }, pos: pos(40, 14) },
            memory: {},
            getTerrain: () => ({ get: () => 0 }),
            find: (type: number, opts?: any) => {
                const all = [FIND_STRUCTURES, FIND_HOSTILE_STRUCTURES].includes(type as any)
                return all && !opts?.filter?.structureType ? structures : []
            },
            lookForAt: (_: string, x: number, y: number) =>
                structures.filter((s) => s.pos.x === x && s.pos.y === y),
        }
        storage = theirs(STRUCTURE_STORAGE, 31, 14, {
            store: { getUsedCapacity: () => stored, getFreeCapacity: () => 1e6 - stored },
        })
        room.storage = storage
        structures = [
            theirs(STRUCTURE_SPAWN, 31, 12),
            theirs(STRUCTURE_TOWER, 30, 13),
            storage,
            theirs(STRUCTURE_TERMINAL, 32, 15),
        ]
        g.Game = { time: 1, cpu: { getUsed: () => 0 }, creeps: {}, rooms: { [ROOM]: room } }
        g.Memory = { rooms: { [ROOM]: room.memory }, creeps: {} }
        g.USERNAME = 'me'
        TimeCache.clearAll()
        stub(constructionFeatures, 'getConstructionFeatures').returns(PLAN as any)
    })

    afterEach(() => {
        restore()
        g.RoomPosition = savedPosition
    })

    describe('is kept', () => {
        it('in a room of ours, and in the free room to claim next', () => {
            expect(isStockToKeep(storage)).to.equal(true)
            room.controller = { my: false }
            expect(isStockToKeep(storage)).to.equal(false)
            g.Memory.claimTarget = ROOM
            expect(isStockToKeep(storage)).to.equal(true)
        })

        it('not while someone owns the room, nor once it is used up', () => {
            g.Memory.claimTarget = ROOM
            room.controller = { my: false, owner: { username: 'dhdj' } }
            expect(isStockToKeep(storage)).to.equal(false)
            room.controller = { my: true }
            stored = MIN_OLD_STOCK - 1
            expect(isStockToKeep(storage)).to.equal(false)
        })

        it('unlike our own storage, which moves as before', () => {
            storage.my = true
            expect(isStockToKeep(storage)).to.equal(false)
            expect(getOldStorage(room)).to.equal(null)
        })

        it('by the claimer, which destroys the rest', () => {
            stub(roomUtils, 'clearConstructionSites')
            const suicide = spy()
            const claimer = {
                name: 'c',
                room,
                memory: { role: 'claimer', roomName: ROOM },
                suicide,
            }
            roleClaimer.run(claimer as any)
            expect(destroyed()).to.deep.equal(['spawn31', 'tower30', 'terminal32'])
            expect(suicide.calledOnce).to.equal(true)
        })

        it('by the claimer only with something in it', () => {
            stub(roomUtils, 'clearConstructionSites')
            stored = 100
            const claimer = { name: 'c', room, memory: { roomName: ROOM }, suicide: spy() }
            roleClaimer.run(claimer as any)
            expect(destroyed()).to.include('storage31')
        })

        it('by the plan, though an extension is planned where it stands', () => {
            stub(roomUtils, 'getBuildableStructures').callsFake(() => structures)
            const isListed = () => {
                const diff = calculateBuildingDiff(room, PLAN as any)
                return JSON.stringify(diff).includes('{"x":31,"y":14}')
            }
            expect(isListed()).to.equal(false)
            room.controller = { my: false }
            g.Memory.claimTarget = ROOM
            expect(isListed()).to.equal(false)
            delete g.Memory.claimTarget
            expect(isListed()).to.equal(true)
        })

        it('even when an older list of what to tear down still names it', () => {
            const at = [{ x: 31, y: 14 }]
            const movement = {
                extension: { moveTo: [...at, { x: 31, y: 12 }], moveFrom: [] },
                storage: { moveTo: [], moveFrom: [...at] },
            }
            stub(constructionFeatures, 'getConstructionFeaturesV3').returns({
                type: 'base',
                movement,
            } as any)
            destroyMovementStructures(room)
            expect(destroyed()).to.deep.equal(['spawn31'])
        })

        it('by attackers, which destroy it anywhere else', () => {
            structures = [storage]
            const attack = stub(roleAttacker, 'attack')
            stub(roleAttacker, 'cleanup')
            stub(roomUtils, 'findMyRooms').returns([])
            const attacker = {
                name: 'a',
                room,
                pos: pos(25, 25),
                memory: { role: 'attack', roomName: ROOM, home: 'W57S41' },
                notifyWhenAttacked: spy(),
                heal: spy(),
                getActiveBodyparts: () => 0,
            } as any
            room.controller = { my: false }
            g.Memory.claimTarget = ROOM
            roleAttacker.run(attacker)
            expect(attack.called).to.equal(false)
            delete g.Memory.claimTarget
            roleAttacker.run(attacker)
            expect(attack.lastCall.args[1]).to.equal(storage)
        })
    })

    describe('is used by the new base', () => {
        it('as its storage, where it stands', () => {
            expect(getStorageStructures(ROOM)).to.deep.equal([storage])
            expect(getStoragePosition(ROOM)).to.equal(storage.pos)
        })

        it('until little enough is left that it is torn down', () => {
            expect(isAboveStorageTarget(room)).to.equal(true)
            expect(storageFloor(room)).to.equal(OLD_STORAGE_FLOOR)
            expect(OLD_STORAGE_FLOOR * STORAGE_TARGET_MULTIPLIER).to.be.lessThan(MIN_OLD_STOCK)
        })

        it('while nothing goes up that needs our own storage, or stands in the way to it', () => {
            room.controller.level = 5
            const manager = new BuildManager(room, { type: 'base', features: PLAN } as any) as any
            const checks = () => [
                manager.canBuildStorage(),
                manager.canBuildLinks(),
                manager.isBuildable({ x: 31, y: 14 }, STRUCTURE_EXTENSION),
                manager.isBuildable({ x: 30, y: 14 }, STRUCTURE_EXTENSION),
            ]
            expect(checks()).to.deep.equal([false, false, false, false])
            expect(manager.isBuildable({ x: 20, y: 20 }, STRUCTURE_EXTENSION)).to.equal(true)
            expect(manager.isBuildable({ x: 31, y: 15 }, STRUCTURE_ROAD)).to.equal(true)
            room.controller.level = 3
            expect(manager.canBuildVirtualStorageContainer()).to.equal(false)

            room.controller.level = 5
            delete room.storage
            structures = []
            expect(checks()).to.deep.equal([true, true, true, true])
        })

        it('and torn down for our own once it is used up', () => {
            const manager = new BuildManager(room, { type: 'base', features: PLAN } as any) as any
            manager.removeUsedUpStorage()
            expect(destroyed()).to.deep.equal([])
            stored = MIN_OLD_STOCK - 1
            manager.removeUsedUpStorage()
            expect(destroyed()).to.deep.equal(['storage31'])
        })
    })

    it('is safe from new code too: whoever destroys buildings has to be known here', () => {
        const count = (dir: string): Record<string, number> =>
            readdirSync(dir).reduce((found, name) => {
                const path = join(dir, name)
                if (statSync(path).isDirectory()) {
                    return { ...found, ...count(path) }
                }
                const calls = readFileSync(path, 'utf8').match(/\.(destroy|dismantle)\(/g) ?? []
                return calls.length > 0 ? { ...found, [name]: calls.length } : found
            }, {} as Record<string, number>)
        // Before changing a number: can the new call hit a storage for which isStockToKeep is true?
        expect(count(join(__dirname, '../../src'))).to.deep.equal({
            // wipeRoom, for a base we give up, and two that ask isStockToKeep
            'construction-movement.ts': 3,
            // Containers and links, and an old storage that is used up
            'build-manager.ts': 5,
            'claim.ts': 1,
            // From the list of calculateBuildingDiff. One of the 2 calls its own dismantle()
            'logistics.ts': 2,
            'remote-worker.ts': 1,
            // Spawns only
            'wrecker.ts': 1,
        })
    })
})
