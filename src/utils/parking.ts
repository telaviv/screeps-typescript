import { getStationaryPointsBase } from 'construction-features'
import { getUpgraderSpots } from 'utils/upgrader-spots'
import { moveWithinRoom } from 'utils/travel'

/** How far an idle creep looks for a tile to park on */
export const PARKING_RANGE = 5

function isOnRoad(pos: RoomPosition): boolean {
    return pos
        .lookFor(LOOK_STRUCTURES)
        .some((structure) => structure.structureType === STRUCTURE_ROAD)
}

/**
 * The closest tile within PARKING_RANGE that an idle creep can park on: no wall, no road, no
 * structure but a rampart, no construction site, no creep, and not a point where a creep stands
 * to work, like a harvest point.
 */
export function findParkingSpot(creep: Creep): RoomPosition | null {
    const { x, y, roomName } = creep.pos
    const top = Math.max(1, y - PARKING_RANGE)
    const left = Math.max(1, x - PARKING_RANGE)
    const bottom = Math.min(48, y + PARKING_RANGE)
    const right = Math.min(48, x + PARKING_RANGE)

    const blocked = new Set<string>()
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
            const range = Math.max(Math.abs(tx - x), Math.abs(ty - y))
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
 */
export function parkOffRoad(creep: Creep): boolean {
    if (!isOnRoad(creep.pos)) {
        return true
    }
    const spot = findParkingSpot(creep)
    if (!spot) {
        return false
    }
    moveWithinRoom(creep, { pos: spot, range: 0 })
    return true
}
