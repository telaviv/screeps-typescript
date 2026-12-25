import { getStationaryPointsBase } from 'construction-features'
import { getUpgraderSpots } from 'utils/upgrader-spots'
import { MoveTarget } from 'screeps-cartographer'
import { getStorageStructures } from 'utils/virtual-storage'
import { moveWithinRoom } from 'utils/travel'

declare global {
    interface CreepMemory {
        /** Set when the creep stands on a construction site that others want to build */
        _makeWay?: boolean
    }
}

/** How far an idle creep looks for a tile to park on */
export const PARKING_RANGE = 5

function isOnRoad(pos: RoomPosition): boolean {
    return pos
        .lookFor(LOOK_STRUCTURES)
        .some((structure) => structure.structureType === STRUCTURE_ROAD)
}

/** Whether a tile is next to the storage, or a container standing in for it, which others need */
function isBesideStorage(pos: RoomPosition): boolean {
    return getStorageStructures(pos.roomName).some((storage) => storage.pos.inRangeTo(pos, 1))
}

/**
 * The closest tile a creep can park on, a swamp only if there is nothing else: no wall, no road, no
 * structure but a rampart, no construction site, no creep, not next to the storage, and not a point
 * where a creep stands to work, like a harvest point.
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

    for (const { pos } of getStorageStructures(roomName)) {
        for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
                blocked.add(`${pos.x + dx},${pos.y + dy}`)
            }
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
 * Takes a creep that works in range of its target off the road and away from the storage, if there
 * is a free tile right next to it that is in range too. Called each tick it works, which moving does
 * not interrupt.
 */
export function stepAside(creep: Creep, target: MoveTarget): void {
    if (isOnRoad(creep.pos) || isBesideStorage(creep.pos)) {
        stepToParkingSpot(creep, target)
    }
}

/** Moves a creep to a free tile right next to it. Returns false if there is none */
function stepToParkingSpot(creep: Creep, near?: MoveTarget): boolean {
    const spot = findParkingSpot(creep, 1, near)
    if (!spot) {
        return false
    }
    creep.move(creep.pos.getDirectionTo(spot))
    return true
}

/**
 * Asks our creep on a construction site to leave: nothing that creeps can't walk on can be built
 * while one stands there. It may be waiting for the builders to move, so they can't wait for it.
 */
export function clearSite(site: ConstructionSite): void {
    for (const creep of site.pos.lookFor(LOOK_CREEPS)) {
        if (creep.my) {
            // eslint-disable-next-line no-underscore-dangle
            creep.memory._makeWay = true
        }
    }
}

/** Takes a creep off a construction site if a builder asked for it. Returns true if it moves */
export function makeWay(creep: Creep): boolean {
    // eslint-disable-next-line no-underscore-dangle
    if (!creep.memory._makeWay) {
        return false
    }
    // eslint-disable-next-line no-underscore-dangle
    delete creep.memory._makeWay
    return creep.pos.lookFor(LOOK_CONSTRUCTION_SITES).length > 0 && stepToParkingSpot(creep)
}
