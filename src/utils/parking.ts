import { getStationaryPointsBase } from 'construction-features'
import { getUpgraderSpots } from 'utils/upgrader-spots'
import { MoveTarget } from 'screeps-cartographer'
import { moveWithinRoom } from 'utils/travel'

/** How far an idle creep looks for a tile to park on */
export const PARKING_RANGE = 5

function isOnRoad(pos: RoomPosition): boolean {
    return pos
        .lookFor(LOOK_STRUCTURES)
        .some((structure) => structure.structureType === STRUCTURE_ROAD)
}

/**
 * The closest tile a creep can park on, a swamp only if there is nothing else: no wall, no road, no structure but a rampart, no
 * construction site, no creep, and not a point where a creep stands to work, like a harvest point.
 * @param maxRange - How far from the creep to look
 * @param near - What the tile has to be in range of, if anything
 */
export function findParkingSpot(
    creep: Creep,
    maxRange = PARKING_RANGE,
    near?: MoveTarget,
): RoomPosition | null {
    const { x, y, roomName } = creep.pos
    const top = Math.max(1, y - maxRange)
    const left = Math.max(1, x - maxRange)
    const bottom = Math.min(48, y + maxRange)
    const right = Math.min(48, x + maxRange)

    const blocked = new Set<string>()
    const swamps = new Set<string>()
    for (const item of creep.room.lookAtArea(top, left, bottom, right, true)) {
        const taken =
            (item.type === LOOK_TERRAIN && item.terrain === 'wall') ||
            (item.type === LOOK_STRUCTURES &&
                item.structure?.structureType !== STRUCTURE_RAMPART) ||
            item.type === LOOK_CONSTRUCTION_SITES ||
            item.type === LOOK_CREEPS ||
            item.type === LOOK_POWER_CREEPS
        if (taken) {
            blocked.add(`${item.x},${item.y}`)
        } else if (item.type === LOOK_TERRAIN && item.terrain === 'swamp') {
            swamps.add(`${item.x},${item.y}`)
        }
    }
    const points = getStationaryPointsBase(creep.room)
    if (points) {
        for (const point of [
            ...Object.values(points.sources),
            points.mineral,
            points.controllerLink,
            ...getUpgraderSpots(creep.room),
            points.storageLink,
        ]) {
            blocked.add(`${point.x},${point.y}`)
        }
    }

    let best: { x: number; y: number } | null = null
    let bestRange = Infinity
    for (let ty = top; ty <= bottom; ty++) {
        for (let tx = left; tx <= right; tx++) {
            if (blocked.has(`${tx},${ty}`)) continue
            if (near) {
                const { pos, range: nearRange } = near
                if (Math.max(Math.abs(tx - pos.x), Math.abs(ty - pos.y)) > nearRange) continue
            }
            // Any swamp comes after every other tile: a loaded creep can take ten ticks to leave it
            const range =
                Math.max(Math.abs(tx - x), Math.abs(ty - y)) +
                (swamps.has(`${tx},${ty}`) ? maxRange : 0)
            if (range < bestRange) {
                best = { x: tx, y: ty }
                bestRange = range
            }
        }
    }
    return best ? new RoomPosition(best.x, best.y, roomName) : null
}

/**
 * Parks an idle creep off the road, so that it does not block the creeps that use it. A creep
 * already off the road stays put. Returns false if there is nowhere to park nearby.
 * @param near - What the creep has to stay in range of, if anything
 */
export function parkOffRoad(creep: Creep, near?: MoveTarget): boolean {
    if (!isOnRoad(creep.pos)) {
        return true
    }
    const spot = findParkingSpot(creep, PARKING_RANGE, near)
    if (!spot) {
        return false
    }
    moveWithinRoom(creep, { pos: spot, range: 0 })
    return true
}

/**
 * Takes a creep that works in range of its target off the road, if there is a free tile right next
 * to it that is in range too. Called each tick it works, which moving does not interrupt.
 */
export function stepOffRoad(creep: Creep, target: MoveTarget): void {
    if (!isOnRoad(creep.pos)) {
        return
    }
    const spot = findParkingSpot(creep, 1, target)
    if (spot) {
        creep.move(creep.pos.getDirectionTo(spot))
    }
}
