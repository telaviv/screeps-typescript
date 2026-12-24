import { expect } from 'chai'
import { restore, spy, stub } from 'sinon'

import * as constructionFeatures from '../../../src/construction-features'
import { MatrixCacheManager } from '../../../src/matrix-cache'
import { stepOffRoad } from '../../../src/utils/parking'
import {
    moveToParkingSpot,
    moveTowardMinePathAvoidingStuck,
    moveWithinRoom,
} from '../../../src/utils/travel'

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * The way to the controller link in W57S37, moved by the real pathing library: the only tiles
 * between the two sides are the roads 5,6 and 6,5, diagonal to each other, between a link and the
 * harvester. Columns and rows are the tile coordinates.
 */
const MAP = [
    '############',
    '############',
    '############',
    '########r.##', // S, the site, is at 9,3
    '#######r..##',
    '#####Lr.####',
    '####.rH#####',
    '####r.######',
    '###r..######',
    '##r...######',
    '#r....######',
    '############',
]
const SITE = { x: 9, y: 3 }
const ROOM = 'W1N1'
const GLOBALS = [
    'Game',
    'Memory',
    'RoomPosition',
    'PathFinder',
    'StructureRoad',
    'StructureRampart',
] as const

const at = (x: number, y: number) => MAP[y]?.[x] ?? '#'
const isWall = (x: number, y: number) => at(x, y) === '#'

class Matrix {
    constructor(private costs = new Uint8Array(2500)) {}
    get(x: number, y: number) {
        return this.costs[x * 50 + y]
    }
    set(x: number, y: number, cost: number) {
        this.costs[x * 50 + y] = cost
    }
    clone() {
        return new Matrix(this.costs.slice())
    }
}

describe('a gap one tile wide', () => {
    let creeps: any[]
    let saved: any[]
    let savedTerrain: unknown

    class Position {
        // As in the game: the pathing library makes positions by setting this alone
        __packedPos: number
        constructor(x: number, y: number, _roomName: string) {
            // eslint-disable-next-line no-underscore-dangle
            this.__packedPos = (x << 8) | y
        }
        get x() {
            // eslint-disable-next-line no-underscore-dangle
            return (this.__packedPos >> 8) & 0xff
        }
        get y() {
            // eslint-disable-next-line no-underscore-dangle
            return this.__packedPos & 0xff
        }
        get roomName() {
            return ROOM
        }
        getRangeTo(target: any) {
            const { x, y } = target.pos ?? target
            return Math.max(Math.abs(this.x - x), Math.abs(this.y - y))
        }
        inRangeTo(target: any, range: number) {
            return this.getRangeTo(target) <= range
        }
        isNearTo(target: any) {
            return this.getRangeTo(target) <= 1
        }
        isEqualTo(target: any) {
            return this.getRangeTo(target) === 0
        }
        getDirectionTo(target: any) {
            const { x, y } = target.pos ?? target
            const step = [Math.sign(x - this.x), Math.sign(y - this.y)]
            return OFFSETS.findIndex((o) => o[0] === step[0] && o[1] === step[1]) + 1
        }
        findInRange(_type: number, range: number, opts: any) {
            return structures()
                .filter((s) => this.inRangeTo(s, range))
                .filter(opts.filter)
        }
        lookFor() {
            return structures().filter((s) => this.isEqualTo(s))
        }
        look() {
            return structures()
                .filter((s) => this.isEqualTo(s))
                .map((structure) => ({ type: 'structure', structure }))
        }
    }

    const OFFSETS = [
        [0, -1],
        [1, -1],
        [1, 0],
        [1, 1],
        [0, 1],
        [-1, 1],
        [-1, 0],
        [-1, -1],
    ]

    /** Between equal paths the game took the one over the harvester's tile, to the right */
    const TIE_ORDER = [OFFSETS[2], ...OFFSETS.filter((_, i) => i !== 2)]

    class Road {
        structureType = STRUCTURE_ROAD
        constructor(public pos: Position) {}
    }

    const structures = (): any[] => {
        const found: any[] = []
        MAP.forEach((row, y) =>
            row.split('').forEach((tile, x) => {
                const pos = new Position(x, y, ROOM)
                if (tile === 'r') found.push(new Road(pos))
                if (tile === 'L') found.push({ structureType: STRUCTURE_LINK, my: true, pos })
            }),
        )
        return found
    }

    const room: any = {
        name: ROOM,
        memory: {},
        controller: { my: true, level: 6 },
        find: (type: number, opts?: any) => {
            let found: any[] = []
            if (type === FIND_STRUCTURES) found = structures()
            if (type === FIND_CREEPS || type === FIND_MY_CREEPS) found = creeps
            if (type === FIND_CONSTRUCTION_SITES || type === FIND_MY_CONSTRUCTION_SITES) {
                found = [
                    {
                        structureType: STRUCTURE_LINK,
                        my: true,
                        pos: new Position(SITE.x, SITE.y, ROOM),
                    },
                ]
            }
            return typeof opts?.filter === 'function' ? found.filter(opts.filter) : found
        },
        lookAtArea: (top: number, left: number, bottom: number, right: number) => {
            const items: any[] = []
            for (let y = top; y <= bottom; y++) {
                for (let x = left; x <= right; x++) {
                    if (isWall(x, y)) items.push({ type: LOOK_TERRAIN, terrain: 'wall', x, y })
                }
            }
            for (const structure of structures()) {
                items.push({ type: LOOK_STRUCTURES, structure, ...xy(structure.pos) })
            }
            for (const creep of creeps) items.push({ type: LOOK_CREEPS, ...xy(creep.pos) })
            return items
        },
    }
    const xy = ({ x, y }: Position) => ({ x, y })

    /** Cheapest path to within range of the closest target */
    const search = (origin: Position, targets: any[], opts: any) => {
        const matrix: Matrix = opts.roomCallback(ROOM)
        const cost = (x: number, y: number) =>
            matrix.get(x, y) || (isWall(x, y) ? 255 : opts.plainCost)
        const best = new Map([[origin.x * 50 + origin.y, { cost: 0, path: [] as Position[] }]])
        const open = [origin]
        while (open.length) {
            const key = (p: Position) => p.x * 50 + p.y
            open.sort((a, b) => best.get(key(a))!.cost - best.get(key(b))!.cost)
            const here = open.shift()!
            const { cost: spent, path } = best.get(key(here))!
            if (targets.some((t) => here.inRangeTo(t.pos, t.range))) {
                return { path, incomplete: false }
            }
            for (const [dx, dy] of TIE_ORDER) {
                const next = new Position(here.x + dx, here.y + dy, ROOM)
                const step = cost(next.x, next.y)
                const known = best.get(key(next))
                if (step >= 255 || (known && known.cost <= spent + step)) continue
                best.set(key(next), { cost: spent + step, path: [...path, next] })
                if (!open.some((p) => p.isEqualTo(next))) open.push(next)
            }
        }
        return { path: [], incomplete: true }
    }

    const addCreep = (name: string, x: number, y: number) => {
        const creep: any = {
            // The pathing library reads ids as hexadecimal, like the game's
            id: `${creeps.length + 1}`.padStart(24, '0'),
            name,
            my: true,
            pos: new Position(x, y, ROOM),
            room,
            memory: { role: name },
            fatigue: 0,
            body: [{ type: MOVE }, { type: CARRY }],
            getActiveBodyparts: () => 1,
            store: { getUsedCapacity: () => 50 },
            move: (direction: number) => {
                creep.direction = direction
                return OK
            },
        }
        creeps.push(creep)
        return creep
    }

    /**
     * Moves the creeps like the game does: onto free tiles and tiles whose creep moves away. When
     * several want a tile, one that swaps places with the creep on it goes first.
     */
    const endTick = () => {
        const wanted = new Map<any, Position>()
        for (const creep of creeps) {
            if (!creep.direction) continue
            const [dx, dy] = OFFSETS[creep.direction - 1]
            const to = new Position(creep.pos.x + dx, creep.pos.y + dy, ROOM)
            if (!isWall(to.x, to.y) && at(to.x, to.y) !== 'L') wanted.set(creep, to)
        }
        const swaps = (creep: any) =>
            [...wanted].some(
                ([other, to]) => to.isEqualTo(creep.pos) && wanted.get(creep)!.isEqualTo(other.pos),
            )
        const goal = new Map<any, Position>()
        const movers = [...wanted.keys()]
        for (const creep of [...movers.filter(swaps), ...movers.filter((c) => !swaps(c))]) {
            const to = wanted.get(creep)!
            if (![...goal.values()].some((p) => p.isEqualTo(to))) goal.set(creep, to)
        }
        for (let changed = true; changed; ) {
            changed = false
            for (const [creep, to] of goal) {
                const blocker = creeps.find((c) => c !== creep && c.pos.isEqualTo(to))
                if (blocker && !goal.has(blocker)) {
                    goal.delete(creep)
                    changed = true
                }
            }
        }
        for (const [creep, to] of goal) creep.pos = to
        for (const creep of creeps) creep.direction = undefined
        MatrixCacheManager.clearCaches()
        Game.time += 1
    }

    const site = () => ({ pos: new RoomPosition(SITE.x, SITE.y, ROOM), range: 3 })
    /** What a worker does each tick: build, or walk to where it can */
    const work = (creep: any) => {
        if (creep.pos.inRangeTo(site().pos, 3)) {
            stepOffRoad(creep, site())
        } else {
            moveToParkingSpot(creep, site())
        }
    }

    beforeEach(() => {
        saved = GLOBALS.map((name) => (global as any)[name])
        savedTerrain = (Room as any).Terrain
        creeps = []
        const terrain = { get: (x: number, y: number) => (isWall(x, y) ? TERRAIN_MASK_WALL : 0) }
        ;(global as any).RoomPosition = Position
        ;(global as any).StructureRoad = Road
        ;(global as any).StructureRampart = class {}
        ;(global as any).PathFinder = { CostMatrix: Matrix, search }
        ;(global as any).Memory = { rooms: { [ROOM]: {} }, creeps: {} }
        ;(global as any).Game = {
            time: 1000,
            cpu: { getUsed: () => 0, limit: 100 },
            rooms: { [ROOM]: room },
            creeps: {},
            map: { getRoomTerrain: () => terrain },
            getObjectById: (id: string) => creeps.find((c) => c.id === id) ?? null,
        }
        Object.assign(Room, {
            Terrain: class {
                get = terrain.get
            },
        })
        const points = {
            type: 'base',
            version: '1',
            sources: { a: { x: 6, y: 6 } },
            mineral: { x: 1, y: 1 },
            controllerLink: { x: 1, y: 1 },
            storageLink: { x: 1, y: 1 },
        } as any
        stub(constructionFeatures, 'getStationaryPoints').returns(points)
        stub(constructionFeatures, 'getStationaryPointsBase').returns(points)
        MatrixCacheManager.clearCaches(true)
        addCreep('harvester', 6, 6)
    })

    afterEach(() => {
        restore()
        GLOBALS.forEach((name, i) => ((global as any)[name] = saved[i]))
        Object.assign(Room, { Terrain: savedTerrain })
        MatrixCacheManager.clearCaches(true)
    })

    it('makes a cost matrix to search for a path, not at each step', () => {
        const matrices = spy(MatrixCacheManager, 'getRoomMatrix')
        const countMatrices = (step: () => void) =>
            [1, 2, 3].map(() => {
                matrices.resetHistory()
                step()
                endTick()
                return matrices.callCount
            })
        const worker = addCreep('worker', 3, 8)
        // The last time is to choose between the tiles to end on
        expect(countMatrices(() => work(worker))).to.deep.equal([1, 0, 1])
        expect(xy(worker.pos)).to.deep.equal({ x: 6, y: 5 })

        const hauler = addCreep('hauler', 2, 9)
        const target = { pos: new RoomPosition(6, 6, ROOM), range: 1 }
        expect(countMatrices(() => moveWithinRoom(hauler, target))).to.deep.equal([1, 0, 1])
        expect(xy(hauler.pos)).to.deep.equal({ x: 5, y: 6 })
    })

    it('lets a worker in over the road, and off it once it can build', () => {
        const worker = addCreep('worker', 3, 8)
        for (let i = 0; i < 10; i++) {
            work(worker)
            endTick()
        }
        expect(xy(worker.pos)).to.deep.equal({ x: 7, y: 5 })
    })

    it('lets creeps that meet in it pass each other', () => {
        // Where they stood in W57S37: two workers going in, the rebalancer coming out
        const workers = [addCreep('worker1', 5, 6), addCreep('worker2', 4, 7)]
        const rebalancer = addCreep('rebalancer', 6, 5)
        for (let i = 0; i < 20; i++) {
            workers.forEach(work)
            moveWithinRoom(rebalancer, { pos: new RoomPosition(1, 10, ROOM), range: 1 })
            endTick()
        }
        expect(rebalancer.pos.isNearTo(new Position(1, 10, ROOM))).to.equal(true)
        workers.forEach((worker) => expect(worker.pos.inRangeTo(site().pos, 3)).to.equal(true))
    })

    it('does not hold up a hauler on an unfinished mine path after each step', () => {
        const path = [1, 2, 3, 4, 5, 6, 7, 8].map((x) => ({ x, y: 11 - x, roomName: ROOM } as any))
        const hauler = addCreep('hauler', 1, 10)
        const visited = []
        for (let i = 0; i < 6; i++) {
            moveTowardMinePathAvoidingStuck(hauler, path)
            endTick()
            visited.push(hauler.pos.x)
        }
        expect(visited).to.deep.equal([2, 3, 4, 5, 6, 7])
    })
})
