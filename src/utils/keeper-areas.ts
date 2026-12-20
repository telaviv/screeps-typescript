/**
 * The tiles of a source keeper room that creeps keep away from, and the exit sides that cuts off.
 */
import { parseRoomName } from 'libs/pathfinding'
import { RoomType, getRoomType } from './room'

/**
 * Tiles this close to a keeper room's sources and mineral are within a keeper's reach: a keeper
 * stands next to its source, and its ranged attack reaches 3 tiles. Cartographer blocks 5, which
 * closes the way through some keeper rooms, such as W54S36.
 */
export const KEEPER_AVOID_RANGE = 4

/** Where a keeper room's keepers stay: its sources and mineral, as scouting recorded them */
function findKeeperSpots(roomName: string): { x: number; y: number }[] {
    const scout = Memory.rooms[roomName]?.scout
    return [
        ...Object.values(scout?.sourcePositions ?? {}),
        ...(scout?.mineralPosition ? [scout.mineralPosition] : []),
    ]
}

/** Calls visit for every tile within KEEPER_AVOID_RANGE of a keeper spot of the room */
function forEachKeeperTile(roomName: string, visit: (x: number, y: number) => void): void {
    for (const spot of findKeeperSpots(roomName)) {
        for (let x = spot.x - KEEPER_AVOID_RANGE; x <= spot.x + KEEPER_AVOID_RANGE; x++) {
            for (let y = spot.y - KEEPER_AVOID_RANGE; y <= spot.y + KEEPER_AVOID_RANGE; y++) {
                if (x >= 0 && x <= 49 && y >= 0 && y <= 49) {
                    visit(x, y)
                }
            }
        }
    }
}

/**
 * Blocks the tiles around a keeper room's sources and mineral, where its keepers stay, using the
 * positions scouting recorded. A creep can then cross the room without passing a keeper.
 */
export function avoidKeeperAreas(roomName: string, matrix: CostMatrix): CostMatrix {
    forEachKeeperTile(roomName, (x, y) => matrix.set(x, y, 255))
    return matrix
}

/** The exit side each edge tile is on, by FIND_EXIT_* direction */
const SIDES: { side: string; tile: (i: number) => [number, number] }[] = [
    { side: String(FIND_EXIT_TOP), tile: (i) => [i, 0] },
    { side: String(FIND_EXIT_RIGHT), tile: (i) => [49, i] },
    { side: String(FIND_EXIT_BOTTOM), tile: (i) => [i, 49] },
    { side: String(FIND_EXIT_LEFT), tile: (i) => [0, i] },
]

/**
 * Works out a keeper room's exit sides that no way avoiding the keeper areas leads to from
 * another side: its exit tiles are all near a keeper, or only reach each other. A side with no
 * exit tiles is left out. A room split into two parts that each reach two sides is not caught.
 */
export function calculateKeeperCutSides(roomName: string): string[] {
    const terrain = Game.map.getRoomTerrain(roomName)
    const open = new Uint8Array(2500)
    for (let x = 0; x < 50; x++) {
        for (let y = 0; y < 50; y++) {
            open[y * 50 + x] = terrain.get(x, y) === TERRAIN_MASK_WALL ? 0 : 1
        }
    }
    const exitSides = SIDES.filter(({ tile }) =>
        Array.from({ length: 50 }, (_, i) => tile(i)).some(([x, y]) => open[y * 50 + x]),
    )
    forEachKeeperTile(roomName, (x, y) => {
        open[y * 50 + x] = 0
    })

    // Label the parts of the room creeps can walk without passing a keeper
    const part = new Int16Array(2500).fill(-1)
    let parts = 0
    for (let start = 0; start < 2500; start++) {
        if (!open[start] || part[start] !== -1) continue
        const stack = [start]
        part[start] = parts
        while (stack.length > 0) {
            const tile = stack.pop() as number
            const x = tile % 50
            const y = (tile - x) / 50
            for (let dx = -1; dx <= 1; dx++) {
                for (let dy = -1; dy <= 1; dy++) {
                    const nx = x + dx
                    const ny = y + dy
                    if (nx < 0 || nx > 49 || ny < 0 || ny > 49) continue
                    const next = ny * 50 + nx
                    if (open[next] && part[next] === -1) {
                        part[next] = parts
                        stack.push(next)
                    }
                }
            }
        }
        parts++
    }

    const partsBySide = new Map(
        exitSides.map(({ side, tile }) => {
            const reached = new Set<number>()
            for (let i = 0; i < 50; i++) {
                const [x, y] = tile(i)
                if (open[y * 50 + x]) reached.add(part[y * 50 + x])
            }
            return [side, reached]
        }),
    )
    return exitSides
        .map(({ side }) => side)
        .filter((side) => {
            const reached = partsBySide.get(side) as Set<number>
            return ![...partsBySide].some(
                ([other, otherParts]) =>
                    other !== side && [...reached].some((p) => otherParts.has(p)),
            )
        })
}

/** A keeper room's cut-off exit sides, worked out once and kept with its scout data */
export function getKeeperCutSides(roomName: string): string[] {
    const scout = Memory.rooms[roomName]?.scout
    if (!scout || getRoomType(roomName) !== RoomType.SOURCE_KEEPER) {
        return []
    }
    if (scout.keeperCutSides === undefined) {
        scout.keeperCutSides = calculateKeeperCutSides(roomName)
    }
    return scout.keeperCutSides
}

/** The FIND_EXIT_* side of fromRoom that leads into the neighboring toRoom */
function exitSide(fromRoom: string, toRoom: string): string {
    const from = parseRoomName(fromRoom)
    const to = parseRoomName(toRoom)
    if (to.y > from.y) return String(FIND_EXIT_TOP)
    if (to.y < from.y) return String(FIND_EXIT_BOTTOM)
    return String(to.x > from.x ? FIND_EXIT_RIGHT : FIND_EXIT_LEFT)
}

/**
 * Whether moving from a room into a neighboring one leaves or enters a keeper room through a side
 * the keeper areas cut off. No way that keeps away from the keepers crosses there.
 */
export function crossesCutKeeperSide(fromRoom: string, toRoom: string): boolean {
    return (
        getKeeperCutSides(fromRoom).includes(exitSide(fromRoom, toRoom)) ||
        getKeeperCutSides(toRoom).includes(exitSide(toRoom, fromRoom))
    )
}
