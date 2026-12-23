/* eslint @typescript-eslint/no-explicit-any: ["off"] */

import includes from 'lodash/includes'

import { isMarkedForTeardown, isUnplannedMineRoad } from 'construction-features'
import { getTowers } from 'utils/room'
import { mprofile } from 'utils/profiling'

/** Minimum health ratio threshold for repairs (66%) */
const MIN_REPAIR_THRESHOLD = 0.66

/**
 * Manages energy sinks for repair operations.
 * Finds and prioritizes structures that need repair.
 */
export default class EnergySinkManager {
    /**
     * Checks if any non-wall structures need repair.
     * @param room - The room to check
     * @param threshold - Health ratio below which a structure needs repair (default 0.66)
     */
    @mprofile('EnergySinkManager:canRepairNonWalls')
    static canRepairNonWalls(room: Room, threshold = MIN_REPAIR_THRESHOLD): boolean {
        const targets = room.find(FIND_STRUCTURES, {
            filter: createRepairableFilter(room, threshold),
        })
        return targets.length > 0
    }

    /**
     * Finds the closest structure needing repair.
     * @param creep - The creep to find repair target for
     * @param repairThreshold - Health ratio threshold (default 0.66)
     * @returns Closest repairable structure or null
     */
    @mprofile('EnergySinkManager:findRepairTarget')
    static findRepairTarget(
        creep: Creep,
        repairThreshold = MIN_REPAIR_THRESHOLD,
    ): Structure | null {
        const targets = creep.room.find(FIND_STRUCTURES, {
            filter: createRepairableFilter(creep.room, repairThreshold),
        })
        if (targets.length === 0) {
            return null
        }
        return creep.pos.findClosestByRange(targets)
    }
}

/**
 * Creates a filter function for repairable non-wall structures. Roads are left to the towers of a
 * room that has any: looked up once here, as doing it for each road took 3.7 CPU a tick.
 * @param room - The room the structures are in
 * @param minThreshold - Minimum health ratio to trigger repair
 */
const createRepairableFilter = (
    room: Room,
    minThreshold: number,
): ((structure: Structure) => boolean) => {
    const hasTowers = getTowers(room).length > 0
    return (structure: Structure) =>
        !(hasTowers && structure.structureType === STRUCTURE_ROAD) &&
        isRepairableNonWall(structure, minThreshold)
}

/**
 * Checks if a structure is repairable, not a wall/rampart, and neither about to be torn down nor
 * a road in a mine that no route uses.
 * @param structure - The structure to check
 * @param minThreshold - Minimum health ratio threshold
 */
function isRepairableNonWall(structure: Structure, minThreshold: number): boolean {
    if (includes([STRUCTURE_RAMPART, STRUCTURE_WALL], structure.structureType)) {
        return false
    }
    if (isMarkedForTeardown(structure) || isUnplannedMineRoad(structure)) {
        return false
    }
    if (structure.structureType === STRUCTURE_TOWER) {
        // [FIX] - dedupe this
        const hitsDifference = structure.hitsMax - structure.hits
        return hitsDifference >= CARRY_CAPACITY
    }
    return structure.hits / structure.hitsMax < minThreshold
}
