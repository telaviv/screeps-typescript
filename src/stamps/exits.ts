/**
 * Where the game allows structures near a room's exits. Kept free of imports, because both
 * room planning and construction use it.
 */

/** Position in a room */
interface Coord {
    x: number
    y: number
}

/** The only structures the game allows on a tile next to an exit */
const ALLOWED_NEXT_TO_EXIT = new Set<string>(['road', 'container'])

/**
 * Whether the game refuses a structure at a position: on the room's edge, or next to an exit
 * tile (an edge tile that is not a wall) unless it is a road or a container.
 */
export function isUnbuildableNextToExit(
    terrain: Pick<RoomTerrain, 'get'>,
    { x, y }: Coord,
    structureType: string,
): boolean {
    if (x <= 0 || x >= 49 || y <= 0 || y >= 49) {
        return true
    }
    if (ALLOWED_NEXT_TO_EXIT.has(structureType) || (x > 1 && x < 48 && y > 1 && y < 48)) {
        return false
    }
    for (let ex = x - 1; ex <= x + 1; ex++) {
        for (let ey = y - 1; ey <= y + 1; ey++) {
            const onEdge = ex === 0 || ex === 49 || ey === 0 || ey === 49
            if (onEdge && terrain.get(ex, ey) !== TERRAIN_MASK_WALL) {
                return true
            }
        }
    }
    return false
}
