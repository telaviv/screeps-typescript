import { Position } from '../types'

const ROOM_SIZE = 50

export function toKey({ x, y }: Position): string {
    return `${x},${y}`
}

/** The up to 8 tiles of the room next to a tile */
export function getNeighbors({ x, y }: Position): Position[] {
    const neighbors: Position[] = []
    for (let nx = Math.max(0, x - 1); nx <= Math.min(ROOM_SIZE - 1, x + 1); nx++) {
        for (let ny = Math.max(0, y - 1); ny <= Math.min(ROOM_SIZE - 1, y + 1); ny++) {
            if (nx !== x || ny !== y) {
                neighbors.push({ x: nx, y: ny })
            }
        }
    }
    return neighbors
}

/** The distance between two tiles, as the game counts it for ranges and links */
export function getRange(a: Position, b: Position): number {
    return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y))
}

/** The tiles that can be reached from the starts, those included, the closest first */
export function findReachable(starts: Position[], isOpen: (pos: Position) => boolean): Position[] {
    const seen = new Set(starts.map(toKey))
    const reached = [...starts]
    for (const from of reached) {
        for (const pos of getNeighbors(from)) {
            if (!seen.has(toKey(pos)) && isOpen(pos)) {
                seen.add(toKey(pos))
                reached.push(pos)
            }
        }
    }
    return reached
}

/** Whether a tile is on the edge of the room, where nothing can be built or stay */
export function isAtEdge({ x, y }: Position): boolean {
    return x === 0 || y === 0 || x === ROOM_SIZE - 1 || y === ROOM_SIZE - 1
}
