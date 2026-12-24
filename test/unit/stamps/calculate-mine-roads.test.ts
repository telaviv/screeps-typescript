import { assert } from 'chai'
import { calculateMineRoads } from '../../../src/stamps/mine-roads'

// Mock RoomTerrain for testing
class MockRoomTerrain {
    private terrain: number[][]

    constructor(terrain: number[][]) {
        this.terrain = terrain
    }

    get(x: number, y: number): number {
        if (x < 0 || x >= 50 || y < 0 || y >= 50) {
            return 1 // Wall
        }
        return this.terrain[y][x]
    }
}

describe('calculateMineRoads', () => {
    beforeEach(() => {
        // Mock Game.map.getRoomTerrain
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        ;(global as any).Game = {
            map: {
                getRoomTerrain: (roomName: string) => {
                    // Create simple test terrain - all plains (0)
                    const terrain: number[][] = []
                    for (let y = 0; y < 50; y++) {
                        terrain[y] = []
                        for (let x = 0; x < 50; x++) {
                            terrain[y][x] = 0 // Plain
                        }
                    }
                    return new MockRoomTerrain(terrain)
                },
            },
        }

        // Mock Memory
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        ;(global as any).Memory = {
            rooms: {
                E53S29: {
                    scout: {
                        sourcePositions: {
                            '0': { x: 10, y: 10 },
                        },
                    },
                },
            },
        }
    })

    afterEach(() => {
        // Clean up global mocks
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        delete (global as any).Game
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        delete (global as any).Memory
    })

    it('s2s path endpoints should align with storage path endpoints', () => {
        // Set up a mine with 2 sources using IDs that sort predictably
        // sortedIds[0] = 'aaa' (source1), sortedIds[1] = 'zzz' (source2)
        ;(global as any).Memory = {
            rooms: {
                E53S29: {
                    scout: {
                        sourcePositions: {
                            aaa: { x: 10, y: 10 },
                            zzz: { x: 40, y: 10 },
                        },
                    },
                },
            },
        }

        const results = calculateMineRoads(
            'E52S29',
            { x: 25, y: 25 },
            [{ name: 'E53S29' }],
            new Map(),
        )

        assert.equal(results.length, 1, 'Should calculate roads for the mine')
        const result = results[0]

        assert.isNotNull(result.sourceToSourcePath, 'Should have a source-to-source path')
        const s2sPath = result.sourceToSourcePath!

        const sortedIds = Object.keys(result.sourcePaths).sort()
        assert.equal(sortedIds.length, 2, 'Should have paths for both sources')

        const source1Path = result.sourcePaths[sortedIds[0]]
        const source2Path = result.sourcePaths[sortedIds[1]]

        const s2sFirst = s2sPath[0]
        const s2sLast = s2sPath[s2sPath.length - 1]
        // Pickup point = second-to-last of each source's full path (stationary point excluded)
        const source1Pickup = source1Path[source1Path.length - 2]
        const source2Pickup = source2Path[source2Path.length - 2]

        // Forward: s2s ends at pickup2 so the hauler is correctly placed after source1→source2
        assert.equal(
            s2sLast.x,
            source2Pickup.x,
            `s2sPath last x (${s2sLast.x}) should equal source2 pickup x (${source2Pickup.x})`,
        )
        assert.equal(
            s2sLast.y,
            source2Pickup.y,
            `s2sPath last y (${s2sLast.y}) should equal source2 pickup y (${source2Pickup.y})`,
        )

        // Reverse: s2s starts at pickup1 so the hauler is correctly placed for source2→source1
        assert.equal(
            s2sFirst.x,
            source1Pickup.x,
            `s2sPath first x (${s2sFirst.x}) should equal source1 pickup x (${source1Pickup.x})`,
        )
        assert.equal(
            s2sFirst.y,
            source1Pickup.y,
            `s2sPath first y (${s2sFirst.y}) should equal source1 pickup y (${source1Pickup.y})`,
        )
    })

    it('should not place roads on top of bunker structures like extensions', () => {
        // Create a bunker with roads and extensions at the same positions
        const baseBunkerBuildings = new Map<string, { x: number; y: number }[]>()

        // Add some roads
        baseBunkerBuildings.set('road', [
            { x: 26, y: 25 },
            { x: 27, y: 25 },
            { x: 28, y: 25 },
        ])

        // Add extensions at some of the same positions as roads
        // (simulating bunker design where roads and structures overlap)
        baseBunkerBuildings.set('extension', [
            { x: 27, y: 25 }, // This overlaps with a road!
            { x: 30, y: 20 },
        ])

        // Add tower
        baseBunkerBuildings.set('tower', [{ x: 30, y: 25 }])

        const mines = [{ name: 'E53S29', distance: 1 }]

        const results = calculateMineRoads('E52S29', { x: 25, y: 25 }, mines, baseBunkerBuildings)

        assert.equal(results.length, 1, 'Should calculate roads for one mine')

        const result = results[0]

        // Check that roads don't include the extension position (27, 25)
        const roadsOnExtension = result.minerRoads.filter(
            (r: { x: number; y: number }) => r.x === 27 && r.y === 25,
        )

        assert.equal(
            roadsOnExtension.length,
            0,
            'Should not place mine roads on positions with extensions, even if those positions have bunker roads',
        )

        // Check that roads don't include the tower position (30, 25)
        const roadsOnTower = result.minerRoads.filter(
            (r: { x: number; y: number }) => r.x === 30 && r.y === 25,
        )

        assert.equal(roadsOnTower.length, 0, 'Should not place mine roads on positions with towers')
    })
    it('goes around big walls in the mine', () => {
        // A line of big walls down x = 5 of the mine, with one gap at y = 40
        const bigWalls: number[] = []
        for (let y = 0; y < 50; y++) {
            if (y !== 40) bigWalls.push(y * 50 + 5)
        }
        ;(global as any).Memory = {
            rooms: {
                E53S29: { scout: { sourcePositions: { aaa: { x: 10, y: 10 } }, bigWalls } },
            },
        }

        const [result] = calculateMineRoads(
            'E52S29',
            { x: 25, y: 25 },
            [{ name: 'E53S29' }],
            new Map(),
        )

        const mineTiles = result.sourcePaths.aaa.filter((p) => p.roomName === 'E53S29')
        const onWalls = mineTiles.filter((p) => bigWalls.includes(p.y * 50 + p.x))
        assert.deepEqual(onWalls, [], 'Mine road should not cross a big wall')
        assert.isTrue(
            mineTiles.some((p) => p.x === 5 && p.y === 40),
            'Mine road should go through the gap',
        )
    })

    it('steps on exits only to cross into the mine', () => {
        // Along the mine's west exits, only the first two columns are open
        ;(global as any).Game.map.getRoomTerrain = (roomName: string) => ({
            get: (x: number, y: number) =>
                roomName === 'E53S29' && x >= 2 && x < 45 && y !== 15 && y < 40 ? 1 : 0,
        })
        const sourcePositions = { aaa: { x: 10, y: 14 }, zzz: { x: 4, y: 45 } }
        ;(global as any).Memory.rooms.E53S29.scout.sourcePositions = sourcePositions

        const [result] = calculateMineRoads(
            'E52S29',
            { x: 45, y: 15 },
            [{ name: 'E53S29' }],
            new Map(),
        )

        const exits = (path: { x: number; y: number; roomName: string }[]) =>
            path.filter((p) => p.roomName === 'E53S29' && p.x === 0).length
        assert.equal(exits(result.sourcePaths.aaa), 1)
        assert.equal(exits(result.sourcePaths.zzz), 1)
        assert.equal(exits(result.sourceToSourcePath!), 0)
    })

    it('does not run mine roads through spots where base creeps stand for good', () => {
        // A road straight east from storage, as a road to a source would be, with a harvester's
        // spot on it
        const baseBunkerBuildings = new Map<string, { x: number; y: number }[]>()
        const road = []
        for (let x = 26; x < 49; x++) {
            road.push({ x, y: 25 })
        }
        baseBunkerBuildings.set('road', road)
        const harvesterSpot = { x: 30, y: 25 }
        ;(global as any).Memory.rooms.E53S29.scout.controllerPosition = { x: 20, y: 20 }

        const results = calculateMineRoads(
            'E52S29',
            { x: 25, y: 25 },
            [{ name: 'E53S29' }],
            baseBunkerBuildings,
            [harvesterSpot],
        )

        assert.equal(results.length, 1, 'Should calculate roads for the mine')
        const result = results[0]
        const onSpot = (p: { x: number; y: number; roomName?: string }) =>
            p.x === harvesterSpot.x &&
            p.y === harvesterSpot.y &&
            (p.roomName === undefined || p.roomName === 'E52S29')
        assert.isFalse(result.minerRoads.some(onSpot), 'no mine road on the harvester spot')
        for (const path of Object.values(result.sourcePaths)) {
            assert.isFalse(path.some(onSpot), 'no source path through the harvester spot')
        }
    })

    for (const [label, sources] of [
        ['one source behind the other', { aaa: { x: 45, y: 25 }, zzz: { x: 25, y: 25 } }],
        ['sources side by side', { aaa: { x: 10, y: 10 }, zzz: { x: 40, y: 10 } }],
        ['sources on a diagonal', { aaa: { x: 40, y: 40 }, zzz: { x: 20, y: 15 } }],
    ] as const) {
        it(`keeps the s2s path off both harvester tiles: ${label}`, () => {
            ;(global as any).Memory.rooms.E53S29.scout.sourcePositions = sources

            const [result] = calculateMineRoads(
                'E52S29',
                { x: 25, y: 25 },
                [{ name: 'E53S29' }],
                new Map(),
            )

            const s2sPath = result.sourceToSourcePath!
            for (const path of Object.values(result.sourcePaths)) {
                const stationary = path[path.length - 1]
                assert.isFalse(
                    s2sPath.some((p) => p.x === stationary.x && p.y === stationary.y),
                    `s2s path steps on the harvester tile ${stationary.x},${stationary.y}`,
                )
            }
        })
    }

    it('goes on from the mine in between to one two rooms away', () => {
        const rooms = (global as any).Memory.rooms
        rooms.E53S29.scout.sourcePositions = { near: { x: 25, y: 25 } }
        rooms.E54S29 = {
            scout: { sourcePositions: { a: { x: 10, y: 25 }, b: { x: 30, y: 10 } } },
        }
        // The one two rooms away may be listed first
        const results = calculateMineRoads(
            'E52S29',
            { x: 25, y: 25 },
            [{ name: 'E54S29', via: 'E53S29' }, { name: 'E53S29' }],
            new Map(),
        )
        assert.deepEqual(
            results.map(({ name, via }) => [name, via]),
            [
                ['E53S29', undefined],
                ['E54S29', 'E53S29'],
            ],
        )
        const [near, far] = results
        const nearPath = near.sourcePaths.near
        const entrance = nearPath.findIndex((p) => p.roomName === 'E53S29')
        const harvester = nearPath[nearPath.length - 1]
        const roomX: Record<string, number> = { E52S29: 0, E53S29: 49, E54S29: 98 }
        for (const path of Object.values(far.sourcePaths)) {
            // The same road up to there, then on without a gap, around the harvester
            assert.deepEqual(path.slice(0, entrance + 1), nearPath.slice(0, entrance + 1))
            for (let i = 1; i < path.length; i++) {
                const [from, to] = [path[i - 1], path[i]]
                const dx = roomX[to.roomName] + to.x - roomX[from.roomName] - from.x
                assert.isAtMost(Math.max(Math.abs(dx), Math.abs(to.y - from.y)), 1)
            }
            assert.notDeepInclude(path, harvester)
            assert.equal(path[path.length - 1].roomName, 'E54S29')
        }
        assert.deepEqual(far.minerRoads, [], 'the base has these roads already')
        assert.isAbove(far.viaRoads.length, 20)
        assert.isFalse(far.viaRoads.some(({ x }) => x === 0 || x === 49))
        assert.equal(far.exitPosition.roomName, 'E52S29')
        assert.equal(far.entrancePosition.roomName, 'E54S29')
        assert.isNotNull(far.sourceToSourcePath)
    })
})
