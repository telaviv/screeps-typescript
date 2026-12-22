import { expect } from 'chai'
import { EVICTION_TIME, MatrixCacheManager, SOFT_BLOCK_COST } from '../../src/matrix-cache'

class FakeCostMatrix {
    private bits = new Uint8Array(2500)

    static deserialize(data: number[]): FakeCostMatrix {
        const matrix = new FakeCostMatrix()
        matrix.bits = Uint8Array.from(data)
        return matrix
    }

    get(x: number, y: number): number {
        return this.bits[x * 50 + y]
    }

    set(x: number, y: number, value: number): void {
        this.bits[x * 50 + y] = value
    }

    clone(): FakeCostMatrix {
        return FakeCostMatrix.deserialize(this.serialize())
    }

    serialize(): number[] {
        return Array.from(this.bits)
    }
}

const ROOM = 'W1N1'

describe('matrix cache in the heap', () => {
    let terrainReads: number
    let creeps: { pos: { x: number; y: number }; my?: boolean }[]

    beforeEach(() => {
        terrainReads = 0
        creeps = []
        ;(global as any).Game = {
            time: 1000,
            cpu: { getUsed: () => 0 },
            rooms: {
                [ROOM]: {
                    name: ROOM,
                    controller: { my: true },
                    find: (type: number) => (type === FIND_CREEPS ? creeps : []),
                },
            },
        }
        ;(global as any).Memory = { rooms: { [ROOM]: {} } }
        ;(global as any).PathFinder = { CostMatrix: FakeCostMatrix }
        Object.assign(Room, {
            Terrain: class {
                get() {
                    terrainReads += 1
                    return 0
                }
            },
        })
        MatrixCacheManager.clearCaches(true)
    })

    const nextTick = () => {
        MatrixCacheManager.clearCaches()
        Game.time += 1
    }

    it('keeps matrices out of Memory', () => {
        MatrixCacheManager.getTravelMatrix(ROOM)
        expect(Memory.rooms[ROOM].matrixCache).to.equal(undefined)
        expect(MatrixCacheManager.heapKeys()).to.include(`${ROOM}: default-terrain`)
    })

    it('builds terrain once and reuses it on later ticks', () => {
        MatrixCacheManager.getTravelMatrix(ROOM)
        const reads = terrainReads
        nextTick()
        MatrixCacheManager.getTravelMatrix(ROOM)
        expect(terrainReads).to.equal(reads)
    })

    it('rebuilds matrices with creeps every tick', () => {
        creeps = [{ pos: { x: 5, y: 5 } }]
        expect(MatrixCacheManager.getTravelMatrix(ROOM).get(5, 5)).to.equal(255)
        nextTick()
        creeps = []
        expect(MatrixCacheManager.getTravelMatrix(ROOM).get(5, 5)).to.equal(2)
        expect(MatrixCacheManager.heapKeys()).to.include(`${ROOM}: default-terrain:no-obstacles`)
        nextTick()
        expect(MatrixCacheManager.heapKeys()).to.not.include(
            `${ROOM}: default-terrain:no-obstacles`,
        )
    })

    it('makes our own creeps a last resort, and other creeps walls', () => {
        creeps = [{ pos: { x: 5, y: 5 }, my: true }, { pos: { x: 6, y: 5 } }]
        const matrix = MatrixCacheManager.getTravelMatrix(ROOM)
        expect([matrix.get(5, 5), matrix.get(6, 5)]).to.deep.equal([SOFT_BLOCK_COST, 255])
    })

    it('does not let a caller change the cached matrix', () => {
        const manager = new MatrixCacheManager(ROOM)
        manager.getCostMatrix(['default-terrain']).set(1, 1, 99)
        nextTick()
        expect(manager.getCostMatrix(['default-terrain']).get(1, 1)).to.equal(2)
    })

    it('evicts matrices unused for the eviction time', () => {
        const manager = new MatrixCacheManager(ROOM)
        manager.getCostMatrix(['default-terrain'])
        manager.getCostMatrix(['road-preferred-terrain'])
        for (let i = 0; i <= EVICTION_TIME + 100; i++) {
            if (i % 50 === 0) {
                manager.getCostMatrix(['default-terrain'])
            }
            nextTick()
        }
        const keys = MatrixCacheManager.heapKeys()
        expect(keys).to.include(`${ROOM}: default-terrain`)
        expect(keys).to.not.include(`${ROOM}: road-preferred-terrain`)
    })

    it('keeps base defense bounds in Memory', () => {
        ;(Memory.rooms[ROOM] as any).matrixCache = {
            'base-defense-bounds': {
                matrix: JSON.stringify(new FakeCostMatrix().serialize()),
                time: 1,
            },
        }
        nextTick()
        expect(MatrixCacheManager.getBaseDefenseBounds(ROOM)).to.not.equal(null)
        MatrixCacheManager.clearBaseDefenseBounds(ROOM)
        expect(MatrixCacheManager.getBaseDefenseBounds(ROOM)).to.equal(null)
    })
})
