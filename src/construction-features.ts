import isEqual from 'lodash/isEqual'
import semverGte from 'semver/functions/gte'

import * as Logger from 'utils/logger'
import { FlatRoomPosition, Position } from 'types'
import { Mine } from 'managers/mine-manager'
import { BUNKER_PLACEMENT_VERSION } from 'stamps/placement'
import { isUnbuildableNextToExit } from 'stamps/exits'

/** Minimum version of construction features v3 considered valid */
export const MIN_CONSTRUCTION_FEATURES_V3_VERSION = '1.0.24'
/** Current version of construction features v3 data structure */
export const CONSTRUCTION_FEATURES_V3_VERSION = '1.0.30'

/** Current version of construction features data structure */
export const CONSTRUCTION_FEATURES_VERSION = '1.0.2'
/** Current version of stationary points data structure */
export const STATIONARY_POINTS_VERSION = '1.2.1'
/** Current version of links data structure */
export const LINKS_VERSION = '1.0.0'

/** Tracks structures that need to be moved from one position to another */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions
export type ConstructionMovement = Record<
    BuildableStructureConstant,
    { moveTo: Position[]; moveFrom: Position[] }
>

/** Information about mining rooms controlled by a base room */
export interface MinerInformation {
    [roomName: string]: {
        exitPosition: FlatRoomPosition
    }
}

/** Information about the base room that controls a mine */
export interface MineeInformation {
    miner: string
    entrancePosition: FlatRoomPosition
}

/** Type of room for construction planning purposes */
export type BaseRoomType = 'base' | 'mine' | 'none'
/** Union type for all construction features v3 variants */
export type ConstructionFeaturesV3 =
    | ConstructionFeaturesV3Base
    | ConstructionFeaturesV3Mine
    | ConstructionFeaturesV3None
/** Construction features for a base (home) room with full bunker layout */
export interface ConstructionFeaturesV3Base {
    version: string
    type: 'base'
    features: ConstructionFeatures
    points: StationaryPointsBase
    links: Links
    miner: MinerInformation
    movement?: ConstructionMovement | null
    /**
     * BUNKER_PLACEMENT_VERSION the bunker was placed with. A room not yet ours is planned again
     * when the rules change; an owned room's bunker stays where it is.
     */
    placement?: number
}

/**
 * A single step in a pre-calculated hauler path.
 * Extends the Screeps PathStep format with roomName for multi-room paths.
 */
export interface MinePathEntry {
    roomName: string
    x: number
    y: number
    dx: number
    dy: number
    direction: DirectionConstant
}

/** Construction features for a remote mining room */
export interface ConstructionFeaturesV3Mine {
    version: string
    type: 'mine'
    features?: ConstructionFeatures
    points?: StationaryPointsMine
    minee?: MineeInformation
    movement?: ConstructionMovement | null
    /**
     * Pre-calculated paths for remote hauler navigation.
     * Keys:
     *   `storage:source-<room>-<sourceId>` — base storageLink → mine source container
     *   `source-<room>-<id1>:source-<room>-<id2>` — container A → container B (ids sorted)
     * Values: MinePathEntry[] with pre-computed dx/dy/direction for direct use with moveByPath.
     *
     * Memory optimization note: the two `storage:source-<room>-<id>` paths share an identical
     * base-room prefix (storageLink → mine entrance). If memory becomes a concern they could be
     * collapsed into a single `storage:mine-<room>` path plus the existing source-to-source path.
     */
    minePaths?: Record<string, MinePathEntry[]>
    /**
     * Set when the room was planned as a mine because the bunker did not fit: the
     * BUNKER_PLACEMENT_VERSION it was tried with. The room is tried again under newer rules.
     */
    placement?: number
}

/** Construction features for rooms not used (e.g., highways, SK rooms) */
export interface ConstructionFeaturesV3None {
    version: string
    type: 'none'
}

/** Tracks differences between planned and built structures */
export type diffFeatures = {
    [K in BuildableStructureConstant]?: {
        clear: { pos: Position; structure: BuildableStructureConstant }[]
        vestigial: { pos: Position }[]
    }
}

/** Map of structure types to their planned positions */
export type ConstructionFeatures = {
    [K in BuildableStructureConstant]?: Position[]
}

/** Union type for stationary point configurations */
export type StationaryPoints = StationaryPointsBase | StationaryPointsMine

/**
 * Type guard to check if stationary points are for a base room.
 * @param x - Stationary points to check
 */
export function isStationaryBase(x: StationaryPoints): x is StationaryPointsBase {
    return x.type === 'base'
}

/** Stationary positions for a base room (harvesters, link hauler, etc.) */
export interface StationaryPointsBase {
    type: 'base'
    version: string
    sources: { [id: string]: Position }
    mineral: Position
    controllerLink: Position
    storageLink: Position
}

/** Stationary positions for a mining room (harvesters only) */
export interface StationaryPointsMine {
    type: 'mine'
    version: string
    /** Stationary point per source: the tile the miner permanently occupies (adjacent to source) */
    sources: { [id: string]: Position }
    /** Pickup point per source: the tile the hauler stands on to withdraw from the container */
    pickup?: { [id: string]: Position }
}

/** Configuration for link positions and energy transfer routes */
export interface Links {
    version: string
    controller: Position
    storage: Position
    sourceContainers: {
        source: Id<Source>
        container: Position
        link: Position
    }[]
}

declare global {
    interface RoomMemory {
        constructionFeaturesV3?: ConstructionFeaturesV3
    }
}

/**
 * Gets construction features v3 for a room.
 * @param room - The room or room name to get features for
 */
export function getConstructionFeaturesV3(room: Room | string): ConstructionFeaturesV3 | null {
    const memory = typeof room === 'string' ? Memory.rooms[room] : room.memory
    return getConstructionFeaturesV3FromMemory(memory)
}

/**
 * Whether a structure is on its room's teardown list (a moveFrom position for its type). It is
 * about to be destroyed or dismantled, so it is not worth repairing.
 * @param structure - The structure to check
 */
export function isMarkedForTeardown(structure: Structure): boolean {
    const featuresV3 = getConstructionFeaturesV3(structure.room)
    if (!featuresV3 || featuresV3.type === 'none' || !featuresV3.movement) {
        return false
    }
    const moveFrom =
        featuresV3.movement[structure.structureType as BuildableStructureConstant]?.moveFrom ?? []
    return moveFrom.some(({ x, y }) => x === structure.pos.x && y === structure.pos.y)
}

/** Whether a structure is a road in a mine that is not on any route: it is left to decay */
export function isUnplannedMineRoad(structure: Structure): boolean {
    if (structure.structureType !== STRUCTURE_ROAD) {
        return false
    }
    const featuresV3 = getConstructionFeaturesV3(structure.room)
    if (featuresV3?.type !== 'mine' || !featuresV3.features) {
        return false
    }
    const { x, y } = structure.pos
    return !featuresV3.features[STRUCTURE_ROAD]?.some((pos) => pos.x === x && pos.y === y)
}

/**
 * Gets construction features v3 for a room, ignoring version requirements.
 * Useful for checking the room type (mine/base/none) even when features are stale/outdated.
 * Do NOT use this to read path data or positions — those may be from an old schema.
 * @param room - The room or room name to get features for
 */
export function getConstructionFeaturesV3Type(
    room: Room | string,
): ConstructionFeaturesV3['type'] | null {
    const memory = typeof room === 'string' ? Memory.rooms[room] : room.memory
    const features = getConstructionFeaturesV3FromMemory(memory, '0.0.0')
    return features?.type ?? null
}

/**
 * Gets construction features v3 only if the room is a base type.
 * @param room - The room to get features for
 */
export function getConstructionFeaturesV3Base(room: Room): ConstructionFeaturesV3Base | null {
    const featuresV3 = getConstructionFeaturesV3(room)
    if (featuresV3 && featuresV3.type === 'base') {
        return featuresV3
    }
    return null
}

/**
 * Gets the structure position map from construction features.
 * @param room - The room or room name to get features for
 */
export function getConstructionFeatures(room: Room | string): ConstructionFeatures | null {
    const memory = typeof room === 'string' ? Memory.rooms[room] : room.memory
    const constructionFeaturesV3 = getConstructionFeaturesV3FromMemory(memory)
    if (constructionFeaturesV3 && constructionFeaturesV3.type !== 'none') {
        return constructionFeaturesV3.features ?? null
    }
    return null
}

/**
 * Gets construction features from room memory if version is sufficient.
 * @param roomMemory - The room's memory
 * @param minVersion - Minimum acceptable version
 */
function getConstructionFeaturesV3FromMemory(
    roomMemory: RoomMemory | undefined,
    minVersion = MIN_CONSTRUCTION_FEATURES_V3_VERSION,
): ConstructionFeaturesV3 | null {
    if (!roomMemory) {
        return null
    }
    const version = roomMemory.constructionFeaturesV3?.version ?? '0.0.0'
    if (semverGte(version, minVersion)) {
        return roomMemory.constructionFeaturesV3 ?? null
    }
    return null
}

/**
 * Gets stationary points from room memory.
 * @param roomMemory - The room's memory
 */
function getStationaryPointsFromMemory(
    roomMemory: RoomMemory | undefined,
): StationaryPoints | null {
    // Use '0.0.0' so stationary points (source/container positions) remain readable
    // from any cached version while newer path data is being regenerated in the background.
    const constructionFeaturesV3 = getConstructionFeaturesV3FromMemory(roomMemory, '0.0.0')
    if (constructionFeaturesV3 && constructionFeaturesV3.type !== 'none') {
        return constructionFeaturesV3.points ?? null
    }
    return null
}

/**
 * Whether a plan has buildings the game refuses next to an exit. Only tiles by the room's edge
 * are looked at, so this is cheap.
 */
function hasUnbuildablePlan(roomName: string, features: ConstructionFeatures): boolean {
    let terrain: RoomTerrain | undefined
    for (const [structureType, positions] of Object.entries(features)) {
        for (const pos of positions ?? []) {
            if (pos.x > 1 && pos.x < 48 && pos.y > 1 && pos.y < 48) {
                continue
            }
            terrain = terrain ?? Game.map.getRoomTerrain(roomName)
            if (isUnbuildableNextToExit(terrain, pos, structureType)) {
                return true
            }
        }
    }
    return false
}

/**
 * Checks if construction features need to be recalculated.
 * @param room - The room or room name to check
 */
export function constructionFeaturesV3NeedsUpdate(room: Room | string): boolean {
    const memory = typeof room === 'string' ? Memory.rooms[room] : room.memory
    if (!memory) {
        return false
    }
    const roomName = typeof room === 'string' ? room : room.name

    // Mine rooms are updated through their base room's survey path (setMineConstructionFeaturesV3).
    // Never trigger a direct update for them — doing so calls calculateConstructionFeaturesV3New
    // which tries to place a bunker, fails, and writes { type: 'mine' } without points.
    const isAssignedMine = () =>
        Object.values(Memory.rooms).some((r) => r.mines?.some((m) => m.name === roomName))
    const anyFeaturesV3 = getConstructionFeaturesV3FromMemory(memory, '0.0.0')
    if (anyFeaturesV3 && anyFeaturesV3.type === 'mine') {
        // An unmined room with two sources that the bunker did not fit is tried again, once,
        // when the placement rules change
        return (
            !anyFeaturesV3.features &&
            memory.scout?.sourceCount === 2 &&
            anyFeaturesV3.placement !== BUNKER_PLACEMENT_VERSION &&
            !isAssignedMine()
        )
    }
    // Also protect mine rooms whose features were cleared: if any base room lists this room as an
    // assigned mine, the base room's surveyor will write features — don't let the fallback stub run.
    if (isAssignedMine()) {
        return false
    }

    const featuresV3 = getConstructionFeaturesV3FromMemory(memory, CONSTRUCTION_FEATURES_V3_VERSION)
    if (!featuresV3) {
        Logger.warning('constructionFeaturesV3NeedsUpdate: no featuresV3', roomName)
        return true
    }
    if (featuresV3.type !== 'base') {
        return false
    }
    const owned =
        Game.rooms[roomName]?.controller?.my || memory.scout?.controllerOwner === global.USERNAME
    if (featuresV3.placement !== BUNKER_PLACEMENT_VERSION) {
        // A room not yet ours is planned again under new rules. An owned base keeps its bunker,
        // unless part of it can never be built there: then it is planned somewhere it can be.
        if (!owned || hasUnbuildablePlan(roomName, featuresV3.features)) {
            return true
        }
    }
    const points = getStationaryPointsFromMemory(memory)
    if (!points) {
        Logger.warning('constructionFeaturesV3NeedsUpdate: no stationaryPoints', roomName)
        return true
    }
    const mines: Mine[] | undefined = memory.mines
    const { miner: miningInfo } = featuresV3
    const memoryMines = new Set(mines ? mines.map((m) => m.name) : [])
    const featureMines = new Set(Object.keys(miningInfo ?? {}))
    const ret = !isEqual(memoryMines, featureMines)
    if (ret) {
        Logger.warning(
            'constructionFeaturesV3NeedsUpdate: mines differ',
            roomName,
            mines,
            miningInfo,
        )
        return true
    }
    for (const mine of mines ?? []) {
        if (!Memory.rooms[mine.name]) {
            return false
        }
        const constructionFeatures = getConstructionFeaturesV3(mine.name)
        if (!constructionFeatures) {
            Logger.error('debug:constructionFeaturesV3NeedsUpdate: no mine features', mine.name)
            return true
        }
        if (constructionFeatures.type !== 'mine') {
            Logger.error(
                'debug:constructionFeaturesV3NeedsUpdate: mine features not mine',
                mine.name,
            )
            return true
        }
        if (
            !constructionFeatures.points ||
            !constructionFeatures.minee ||
            !constructionFeatures.features
        ) {
            Logger.error(
                'debug:constructionFeaturesV3NeedsUpdate: mine features missing data',
                mine.name,
                Object.keys(constructionFeatures),
            )
            return true
        }
        if (constructionFeatures.minee.miner !== roomName) {
            Logger.error(
                'debug:constructionFeaturesV3NeedsUpdate: mine miner mismatch',
                mine.name,
                constructionFeatures.minee.miner,
                roomName,
            )
            return true
        }
    }
    return ret
}

/**
 * Gets the calculated link positions for a base room.
 * @param room - The room to get links for
 */
export function getCalculatedLinks(room: Room): Links | null {
    const constructionFeaturesV3 = getConstructionFeaturesV3Base(room)
    return constructionFeaturesV3?.links ?? null
}

/**
 * Gets stationary points for a room (harvester positions, etc.).
 * Uses version '0.0.0' for the outer features so stationary point data remains readable
 * while features are being recalculated (e.g. after a version bump). The inner
 * points.version field is the authoritative schema guard for stationary point data.
 * @param room - The room or room name
 */
export function getStationaryPoints(room: Room | string): StationaryPoints | null {
    const memory = typeof room === 'string' ? Memory.rooms[room] : room.memory
    const constructionFeaturesV3 = getConstructionFeaturesV3FromMemory(memory, '0.0.0')
    if (
        constructionFeaturesV3 &&
        constructionFeaturesV3.type !== 'none' &&
        constructionFeaturesV3.points
    ) {
        return constructionFeaturesV3.points
    }
    return null
}

/**
 * Gets stationary points only if the room is a base type.
 * @param room - The room or room name
 */
export function getStationaryPointsBase(room: Room | string): StationaryPointsBase | null {
    const points = getStationaryPoints(room)
    if (!points || isStationaryBase(points)) {
        return points
    }
    return null
}

/**
 * Gets stationary points only if the room is a mine type.
 * @param room - The room or room name
 */
export function getStationaryPointsMine(room: Room | string): StationaryPointsMine | null {
    const points = getStationaryPoints(room)
    if (!points || points.type === 'mine') {
        return points
    }
    return null
}

/**
 * Checks if a construction site at the given position will be destroyed by movement code.
 * This happens when multiple structure types are planned for the same position.
 * @param room - The room to check
 * @param pos - Position to check
 * @param structureType - Type of structure being built
 * @returns Object with conflict info, or null if no conflict
 */
export function willBeDestroyedByMovement(
    room: Room,
    pos: { x: number; y: number },
    structureType: BuildableStructureConstant,
): { conflictingType: BuildableStructureConstant; reason: string } | null {
    const features = getConstructionFeaturesV3(room)
    if (!features || features.type === 'none' || !features.features) {
        return null
    }

    // Check if any OTHER structure type also claims this position
    for (const [otherType, positions] of Object.entries(features.features)) {
        if (otherType === structureType) {
            continue
        }

        const hasConflict = positions?.some((p) => p.x === pos.x && p.y === pos.y)
        if (hasConflict) {
            return {
                conflictingType: otherType as BuildableStructureConstant,
                reason: `Both ${structureType} and ${otherType} are planned for position (${pos.x}, ${pos.y})`,
            }
        }
    }

    return null
}

/**
 * Gets pre-calculated mine paths from a mine room's construction features.
 * @param room - The mine room or room name
 * @returns The minePaths map, or null if unavailable
 */
export function getMinePaths(room: Room | string): Record<string, MinePathEntry[]> | null {
    const features = getConstructionFeaturesV3(room)
    if (!features || features.type !== 'mine') {
        return null
    }
    return features.minePaths ?? null
}

/**
 * Validates construction features for duplicate positions.
 * Only checks for conflicts between OBSTACLE structures, since ramparts/roads can overlap.
 * @param features - Construction fealtures to validate
 * @returns Array of conflicts found (only obstacle structure conflicts)
 */
export function validateConstructionFeatures(
    features: ConstructionFeatures,
): { pos: Position; types: BuildableStructureConstant[] }[] {
    const positionMap = new Map<string, BuildableStructureConstant[]>()

    // Non-obstacle structures that can overlap with others
    const nonObstacles = new Set<string>([STRUCTURE_RAMPART, STRUCTURE_ROAD, STRUCTURE_CONTAINER])

    for (const [structureType, positions] of Object.entries(features)) {
        if (!positions) continue

        // Skip non-obstacle structures in conflict detection
        if (nonObstacles.has(structureType)) continue

        for (const pos of positions) {
            const key = `${pos.x},${pos.y}`
            const existing = positionMap.get(key) || []
            existing.push(structureType as BuildableStructureConstant)
            positionMap.set(key, existing)
        }
    }

    const conflicts: { pos: Position; types: BuildableStructureConstant[] }[] = []
    for (const [key, types] of positionMap.entries()) {
        if (types.length > 1) {
            const [x, y] = key.split(',').map(Number)
            conflicts.push({ pos: { x, y }, types })
        }
    }

    return conflicts
}
