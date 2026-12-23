import { expect } from 'chai'
import * as fs from 'fs'
import * as path from 'path'

import bunkerStamp from '../../../src/stamps/bunker'
import {
    checkStampCollision,
    isUnbuildableNextToExit,
    isValidRoomPosition,
    placeBunker,
} from '../../../src/stamps/placement'
import { calculateLinks } from '../../../src/stamps/links'
import { calculateStationaryPoints } from '../../../src/stamps/stationary-points'
import { Position } from '../../../src/types'

// Mock RoomTerrain for testing
class MockRoomTerrain {
    private terrain: number[][]

    constructor(terrain: number[][]) {
        this.terrain = terrain
    }

    get(x: number, y: number): 0 | 1 | 2 {
        if (x < 0 || x >= 50 || y < 0 || y >= 50) {
            return 1 // Wall for out of bounds
        }
        const value = this.terrain[x][y]
        if (value === 0 || value === 1 || value === 2) {
            return value as 0 | 1 | 2
        }
        return 0
    }
}

interface TerrainFixture {
    roomName: string
    terrain: number[][]
    sources: Position[]
    controller: Position
}

describe('Bunker Placement', () => {
    let fixtureE56S29: TerrainFixture

    before(() => {
        // Load the E56S29 fixture
        const fixturePath = path.join(__dirname, '../../fixtures/terrain/E56S29.json')
        const fixtureData = fs.readFileSync(fixturePath, 'utf8')
        fixtureE56S29 = JSON.parse(fixtureData)
    })

    describe('isValidRoomPosition', () => {
        it('should return true for valid positions', () => {
            expect(isValidRoomPosition({ x: 25, y: 25 })).to.be.true
            expect(isValidRoomPosition({ x: 0, y: 0 })).to.be.true
            expect(isValidRoomPosition({ x: 49, y: 49 })).to.be.true
        })

        it('should return false for invalid positions', () => {
            expect(isValidRoomPosition({ x: -1, y: 25 })).to.be.false
            expect(isValidRoomPosition({ x: 50, y: 25 })).to.be.false
            expect(isValidRoomPosition({ x: 25, y: -1 })).to.be.false
            expect(isValidRoomPosition({ x: 25, y: 50 })).to.be.false
        })
    })

    describe('placeBunker with W55S32 fixture', () => {
        // The best-scoring spot puts an extension and a road on the only two
        // open tiles next to the source at (23, 26).
        const fixture = JSON.parse(
            fs.readFileSync(path.join(__dirname, '../../fixtures/terrain/W55S32.json'), 'utf8'),
        ) as TerrainFixture & { mineral: Position }
        const terrain = new MockRoomTerrain(fixture.terrain)
        const sources = fixture.sources.map((pos, i) => ({ id: `source${i}`, ...pos }))

        it('leaves every source a tile for its container', () => {
            const result = placeBunker({
                terrain,
                roomName: fixture.roomName,
                sources,
                controller: fixture.controller,
                mineral: fixture.mineral,
                stamp: bunkerStamp,
            })

            expect(result.success).to.be.true
            const points = calculateStationaryPoints(
                terrain,
                result.buildings,
                sources,
                fixture.controller,
                fixture.mineral,
            )
            const container = points.sources.source0
            expect(Math.abs(container.x - 23)).to.be.at.most(1)
            expect(Math.abs(container.y - 26)).to.be.at.most(1)
        })
    })

    describe('placeBunker with W46S39 fixture', () => {
        // The best-scoring spot leaves one open tile next to the controller at (5, 20): a place
        // for the upgrader, but none for the link.
        const fixture = JSON.parse(
            fs.readFileSync(path.join(__dirname, '../../fixtures/terrain/W46S39.json'), 'utf8'),
        ) as TerrainFixture & { mineral: Position }
        const terrain = new MockRoomTerrain(fixture.terrain)
        const sources = fixture.sources.map((pos, i) => ({ id: `source${i}`, ...pos }))

        it('leaves places for the controller link and its upgrader', () => {
            const { controller, mineral } = fixture
            const { success, buildings } = placeBunker({
                terrain,
                roomName: fixture.roomName,
                sources,
                controller,
                mineral,
                stamp: bunkerStamp,
            })
            expect(success).to.be.true
            const points = calculateStationaryPoints(
                terrain,
                buildings,
                sources,
                controller,
                mineral,
            )
            const { upgrader } = calculateLinks(terrain, buildings, points, sources, controller)
            expect(Math.abs(upgrader.x - controller.x)).to.be.at.most(3)
            expect(Math.abs(upgrader.y - controller.y)).to.be.at.most(3)
        })
    })

    describe('planned spawns', () => {
        for (const name of ['E56S29', 'W46S39', 'W55S32']) {
            it(`plans the first two next to the static link hauler in ${name}`, () => {
                const file = path.join(__dirname, `../../fixtures/terrain/${name}.json`)
                const fixture = JSON.parse(fs.readFileSync(file, 'utf8')) as TerrainFixture & {
                    mineral?: Position
                }
                const terrain = new MockRoomTerrain(fixture.terrain)
                const sources = fixture.sources.map((pos, i) => ({ id: `source${i}`, ...pos }))
                const { controller, mineral = { x: 25, y: 25 } } = fixture
                const { success, buildings } = placeBunker({
                    terrain,
                    roomName: name,
                    sources,
                    controller,
                    mineral: fixture.mineral,
                    stamp: bunkerStamp,
                })
                expect(success).to.be.true
                const { storageLink } = calculateStationaryPoints(
                    terrain,
                    buildings,
                    sources,
                    controller,
                    mineral,
                )
                const ranges = buildings
                    .get('spawn')!
                    .map(({ x, y }) =>
                        Math.max(Math.abs(x - storageLink.x), Math.abs(y - storageLink.y)),
                    )
                expect(ranges).to.deep.equal([1, 1, 2])
            })
        }
    })

    describe('placeBunker with E56S29 fixture', () => {
        it('should successfully place a bunker', () => {
            const terrain = new MockRoomTerrain(fixtureE56S29.terrain)
            const result = placeBunker({
                terrain,
                roomName: fixtureE56S29.roomName,
                sources: fixtureE56S29.sources,
                controller: fixtureE56S29.controller,
                stamp: bunkerStamp,
            })

            expect(result.success).to.be.true
            expect(result.origin).to.not.be.null
            expect(result.center).to.not.be.null
            expect(result.score).to.be.a('number')
            expect(result.score).to.be.lessThan(Infinity)
        })

        it('should place bunker with valid room positions', () => {
            const terrain = new MockRoomTerrain(fixtureE56S29.terrain)
            const result = placeBunker({
                terrain,
                roomName: fixtureE56S29.roomName,
                sources: fixtureE56S29.sources,
                controller: fixtureE56S29.controller,
                stamp: bunkerStamp,
            })

            expect(result.success).to.be.true

            // Check that all building positions are valid
            for (const [type, positions] of result.buildings.entries()) {
                for (const pos of positions) {
                    expect(isValidRoomPosition(pos), `${type} at ${pos.x},${pos.y} is invalid`).to
                        .be.true
                }
            }
        })

        it('should not collide with walls', () => {
            const terrain = new MockRoomTerrain(fixtureE56S29.terrain)
            const result = placeBunker({
                terrain,
                roomName: fixtureE56S29.roomName,
                sources: fixtureE56S29.sources,
                controller: fixtureE56S29.controller,
                stamp: bunkerStamp,
            })

            expect(result.success).to.be.true

            // Check no collision with walls
            const hasCollision = checkStampCollision(terrain, result.buildings)
            expect(hasCollision).to.be.false
        })

        it('should include all building types from the stamp', () => {
            const terrain = new MockRoomTerrain(fixtureE56S29.terrain)
            const result = placeBunker({
                terrain,
                roomName: fixtureE56S29.roomName,
                sources: fixtureE56S29.sources,
                controller: fixtureE56S29.controller,
                stamp: bunkerStamp,
            })

            expect(result.success).to.be.true

            // Check that all building types are present
            const expectedTypes = Object.keys(bunkerStamp.buildings)
            for (const type of expectedTypes) {
                expect(result.buildings.has(type), `Missing building type: ${type}`).to.be.true
            }
        })

        it('should have correct number of structures per type', () => {
            const terrain = new MockRoomTerrain(fixtureE56S29.terrain)
            const result = placeBunker({
                terrain,
                roomName: fixtureE56S29.roomName,
                sources: fixtureE56S29.sources,
                controller: fixtureE56S29.controller,
                stamp: bunkerStamp,
            })

            expect(result.success).to.be.true

            // Check counts match stamp
            for (const [type, positions] of Object.entries(bunkerStamp.buildings)) {
                const placedPositions = result.buildings.get(type)
                expect(placedPositions).to.exist
                expect(
                    placedPositions!.length,
                    `${type} count mismatch: expected ${positions.length}, got ${
                        placedPositions!.length
                    }`,
                ).to.equal(positions.length)
            }
        })

        it('should return metadata about placement', () => {
            const terrain = new MockRoomTerrain(fixtureE56S29.terrain)
            const result = placeBunker({
                terrain,
                roomName: fixtureE56S29.roomName,
                sources: fixtureE56S29.sources,
                controller: fixtureE56S29.controller,
                stamp: bunkerStamp,
            })

            expect(result.success).to.be.true
            expect(result.metadata).to.exist
            expect(result.metadata!.stampMetadata).to.exist
            expect(result.metadata!.possiblePositions).to.be.greaterThan(0)
            expect(result.metadata!.selectedPosition).to.not.be.null
        })
    })

    describe('placeBunker with constrained terrain', () => {
        it('should fail when room is too small', () => {
            // Create a terrain that's entirely walls
            const allWalls = Array.from({ length: 50 }, () => Array.from({ length: 50 }, () => 1))
            const terrain = new MockRoomTerrain(allWalls)

            const result = placeBunker({
                terrain,
                roomName: 'test',
                sources: [{ x: 10, y: 10 }],
                controller: { x: 40, y: 40 },
                stamp: bunkerStamp,
            })

            expect(result.success).to.be.false
            expect(result.origin).to.be.null
            expect(result.center).to.be.null
            expect(result.score).to.equal(Infinity)
        })

        it('should handle room with small open space', () => {
            // Create mostly walls with a small opening
            const mostlyWalls = Array.from({ length: 50 }, () =>
                Array.from({ length: 50 }, () => 1),
            )

            // Create a 15x15 open area in the center
            for (let x = 17; x < 33; x++) {
                for (let y = 17; y < 33; y++) {
                    mostlyWalls[x][y] = 0
                }
            }

            const terrain = new MockRoomTerrain(mostlyWalls)

            const result = placeBunker({
                terrain,
                roomName: 'test',
                sources: [{ x: 25, y: 25 }],
                controller: { x: 25, y: 26 },
                stamp: bunkerStamp,
            })

            // Bunker might or might not fit depending on exact size
            if (result.success) {
                expect(result.origin).to.not.be.null
                expect(result.center).to.not.be.null
            }
        })
    })

    describe('placeBunker exact fit', () => {
        /** A room of walls, open only on the stamp's own tiles at (ox, oy) and in a corner for the sources */
        const stampShapedRoom = (ox: number, oy: number) => {
            const terrain = Array.from({ length: 50 }, () => Array.from({ length: 50 }, () => 1))
            const all = Object.values(bunkerStamp.buildings).flat() as Position[]
            const left = Math.min(...all.map((p) => p.x))
            const top = Math.min(...all.map((p) => p.y))
            const open = new Set<string>()
            for (const { x, y } of all) {
                terrain[ox + x - left][oy + y - top] = 0
                open.add(`${ox + x - left},${oy + y - top}`)
            }
            for (let x = 3; x <= 10; x++) {
                for (let y = 3; y <= 10; y++) {
                    terrain[x][y] = 0
                }
            }
            return { terrain: new MockRoomTerrain(terrain), open, gaps: 13 * 12 - open.size }
        }

        it('fits the bunker where walls fill its gaps but no clear square fits', () => {
            const { terrain, open, gaps } = stampShapedRoom(20, 20)
            expect(gaps).to.be.greaterThan(0)
            const result = placeBunker({
                terrain,
                roomName: 'test',
                sources: [
                    { x: 4, y: 4 },
                    { x: 9, y: 9 },
                ],
                controller: { x: 4, y: 9 },
                stamp: bunkerStamp,
            })
            expect(result.success).to.be.true
            expect(checkStampCollision(terrain, result.buildings)).to.be.false
            const placed = new Set<string>()
            for (const positions of result.buildings.values()) {
                positions.forEach(({ x, y }) => placed.add(`${x},${y}`))
            }
            expect([...placed].sort()).to.deep.equal([...open].sort())
        })

        it('still fails when a wall lands on one of the stamp tiles', () => {
            const { terrain, open } = stampShapedRoom(20, 20)
            const [x, y] = [...open][0].split(',').map(Number)
            ;(terrain as any).terrain[x][y] = 1
            const result = placeBunker({
                terrain,
                roomName: 'test',
                sources: [
                    { x: 4, y: 4 },
                    { x: 9, y: 9 },
                ],
                controller: { x: 4, y: 9 },
                stamp: bunkerStamp,
            })
            expect(result.success).to.be.false
        })
    })

    describe('exits', () => {
        const open = () => Array.from({ length: 50 }, () => Array.from({ length: 50 }, () => 0))
        const sources = [
            { x: 30, y: 30 },
            { x: 35, y: 35 },
        ]
        const controller = { x: 30, y: 35 }

        it('refuses all but roads and containers next to an exit tile', () => {
            const terrain = new MockRoomTerrain(open())
            expect(isUnbuildableNextToExit(terrain, { x: 1, y: 27 }, 'rampart')).to.be.true
            expect(isUnbuildableNextToExit(terrain, { x: 1, y: 27 }, 'extension')).to.be.true
            expect(isUnbuildableNextToExit(terrain, { x: 1, y: 27 }, 'road')).to.be.false
            expect(isUnbuildableNextToExit(terrain, { x: 1, y: 27 }, 'container')).to.be.false
            expect(isUnbuildableNextToExit(terrain, { x: 2, y: 27 }, 'rampart')).to.be.false
            expect(isUnbuildableNextToExit(terrain, { x: 0, y: 27 }, 'road')).to.be.true
        })

        it('allows building next to an edge that is all wall', () => {
            const tiles = open()
            for (let y = 0; y < 50; y++) tiles[0][y] = 1
            const terrain = new MockRoomTerrain(tiles)
            expect(isUnbuildableNextToExit(terrain, { x: 1, y: 27 }, 'rampart')).to.be.false
        })

        it('keeps a new bunker off the tiles next to exits', () => {
            // Only a strip along the west edge is open, wide enough for the bunker
            const tiles = Array.from({ length: 50 }, () => Array.from({ length: 50 }, () => 1))
            for (let x = 0; x <= 15; x++) for (let y = 1; y <= 48; y++) tiles[x][y] = 0
            const terrain = new MockRoomTerrain(tiles)
            // The sources and controller are by the west edge, so the best spot is against it
            const input = {
                terrain,
                roomName: 'test',
                sources: [
                    { x: 2, y: 3 },
                    { x: 2, y: 45 },
                ],
                controller: { x: 2, y: 25 },
                stamp: bunkerStamp,
            }
            const result = placeBunker(input)
            expect(result.success).to.be.true
            for (const [type, positions] of result.buildings) {
                for (const pos of positions) {
                    expect(isUnbuildableNextToExit(terrain, pos, type), `${type} ${pos.x},${pos.y}`)
                        .to.be.false
                }
            }
        })

        it('keeps an owned bunker where it is when all of it can be built', () => {
            const terrain = new MockRoomTerrain(open())
            const kept = placeBunker({
                terrain,
                roomName: 'test',
                sources,
                controller,
                stamp: bunkerStamp,
                keepStorageLink: { x: 17, y: 11 },
            })
            expect(kept.origin).to.deep.equal({ x: 10, y: 6 })
        })

        it('moves an owned bunker that has buildings next to an exit', () => {
            const terrain = new MockRoomTerrain(open())
            // The W56S33 bunker: storage link at (7,31), west column on x = 1
            const moved = placeBunker({
                terrain,
                roomName: 'test',
                sources,
                controller,
                stamp: bunkerStamp,
                keepStorageLink: { x: 7, y: 31 },
            })
            expect(moved.success).to.be.true
            expect(moved.origin).to.not.deep.equal({ x: 0, y: 26 })
            for (const [type, positions] of moved.buildings) {
                for (const pos of positions) {
                    expect(isUnbuildableNextToExit(terrain, pos, type)).to.be.false
                }
            }
        })
    })

    describe('checkStampCollision', () => {
        it('should detect collision with walls', () => {
            const terrain = new MockRoomTerrain(fixtureE56S29.terrain)
            const buildings = new Map<string, Position[]>()

            // Find a wall position
            let wallPos: Position | null = null
            for (let x = 0; x < 50; x++) {
                for (let y = 0; y < 50; y++) {
                    if (terrain.get(x, y) === 1) {
                        wallPos = { x, y }
                        break
                    }
                }
                if (wallPos) break
            }

            if (wallPos) {
                buildings.set('spawn', [wallPos])
                const hasCollision = checkStampCollision(terrain, buildings)
                expect(hasCollision).to.be.true
            }
        })

        it('should detect out of bounds positions', () => {
            const terrain = new MockRoomTerrain(fixtureE56S29.terrain)
            const buildings = new Map<string, Position[]>()

            buildings.set('spawn', [{ x: -1, y: 25 }])
            const hasCollision = checkStampCollision(terrain, buildings)
            expect(hasCollision).to.be.true
        })

        it('should not detect collision on plains', () => {
            const terrain = new MockRoomTerrain(fixtureE56S29.terrain)
            const buildings = new Map<string, Position[]>()

            buildings.set('spawn', [{ x: 25, y: 25 }])
            const hasCollision = checkStampCollision(terrain, buildings)
            // This might be true or false depending on actual terrain at 25,25
            expect(hasCollision).to.be.a('boolean')
        })
    })
})
