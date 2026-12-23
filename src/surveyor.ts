import each from 'lodash/each'
import partition from 'lodash/partition'
import semverGte from 'semver/functions/gte'

import * as Logger from 'utils/logger'
import * as Profiling from 'utils/profiling'
import {
    CONSTRUCTION_FEATURES_V3_VERSION,
    CONSTRUCTION_FEATURES_VERSION,
    STATIONARY_POINTS_VERSION,
    ConstructionFeatures,
    ConstructionFeaturesV3,
    ConstructionMovement,
    Links,
    MinePathEntry,
    StationaryPointsBase,
    getCalculatedLinks,
    getConstructionFeatures,
    getConstructionFeaturesV3,
    getStationaryPoints,
    isStationaryBase,
    constructionFeaturesV3NeedsUpdate,
    MinerInformation,
} from 'construction-features'
import { deltaToDirection } from 'utils/mine-travel'
import BuildManager from 'managers/build-manager'
import { buildRoadGraph, findRoadsBetween, isRoadGraphCurrent } from 'utils/road-graph'
import {
    findSpawnlessRooms,
    findSpawnRooms,
    getBuildableStructures,
    getConstructionSites,
    getObstacleKeys,
    getRoomType,
    RoomType,
} from 'utils/room'
import { FlatRoomPosition, isObstacle, Position } from 'types'
import BUNKER from 'stamps/bunker'
import { Mine } from 'managers/mine-manager'
import { SubscriptionEvent } from 'pub-sub/constants'
import { destroyMovementStructures } from 'construction-movement'
import { isBeingLooted } from 'loot'
import { isControllerLinkNext } from 'managers/link-manager'
import { publish } from 'pub-sub/pub-sub'

import { PREFERENCE_WORKER } from 'roles/logistics-constants'
import { getLogisticsCreeps } from 'utils/creep'

// New stamp-based system imports
import {
    BUNKER_PLACEMENT_VERSION,
    isUnbuildableNextToExit,
    placeBunker,
    BunkerPlacementResult,
} from 'stamps/placement'
import { calculateStationaryPoints, StationaryPointsResult } from 'stamps/stationary-points'
import { calculateLinks as calculateLinksNew, LinksResult } from 'stamps/links'
import { calculateRamparts } from 'stamps/ramparts'
import { calculateBunkerRoads } from 'stamps/roads'
import { calculateMineRoads } from 'stamps/mine-roads'
import { calculateMineInternal } from 'stamps/mine-internal'

/** Minimum CPU bucket required before running survey calculations */
const MIN_SURVEY_CPU = 1500

declare global {
    interface RoomMemory {
        /**
         * @deprecated
         */
        calculateConstructionFeaturesV3?: void
        constructionFeaturesV3?: ConstructionFeaturesV3
        /**
         * @deprecated All code now uses the new stamp-based bunker system
         */
        useNewBunkerSystem?: boolean
    }

    namespace NodeJS {
        interface Global {
            setConstructionFeaturesV3(roomName: string): void
            clearConstructionFeatures(roomName: string): void
            clearAllConstructionFeatures(): void
            rebuildRoadGraph(roomName: string): void
            gcRoadGraphs(): void
        }
    }
}

global.setConstructionFeaturesV3 = setConstructionFeaturesV3
global.clearConstructionFeatures = clearConstructionFeatures
global.clearAllConstructionFeatures = clearAllConstructionFeatures
global.rebuildRoadGraph = rebuildRoadGraph
global.gcRoadGraphs = gcRoadGraphs

/**
 * Checks if all construction features have been calculated for a room.
 * @param room - The room to check
 * @returns True if features, links, and stationary points are all set
 */
export const isSurveyComplete = Profiling.wrap((room: Room): boolean => {
    return Boolean(
        getConstructionFeatures(room) && getCalculatedLinks(room) && getStationaryPoints(room),
    )
}, 'isSurveyComplete')

/**
 * Clears cached construction features for a room.
 * @param roomName - Name of the room
 */
function clearConstructionFeatures(roomName: string) {
    Memory.rooms[roomName].constructionFeaturesV3 = undefined
    publishConstructionFeatureChange(roomName)
}

/**
 * Publishes an event when construction features change for a room.
 * @param roomName - Name of the room
 */
function publishConstructionFeatureChange(roomName: string) {
    publish(SubscriptionEvent.CONSTRUCTION_FEATURES_UPDATES, roomName)
}

/** Clears construction features for all visible rooms. */
function clearAllConstructionFeatures() {
    each(Game.rooms, (room: Room) => {
        clearConstructionFeatures(room.name)
    })
}

/**
 * Calculates and stores construction features v3 for a room.
 * @param roomName - Name of the room to calculate features for
 */
export function setConstructionFeaturesV3(roomName: string): void {
    // we need to have already scouted the room so that we don't waste time
    // on rooms with no controller or 1 source etc ....
    const roomMemory = Memory.rooms[roomName]
    Logger.warning('setConstructionFeaturesV3:setting', roomName)
    const featuresV3 = calculateConstructionFeaturesV3(roomName)
    roomMemory.constructionFeaturesV3 = featuresV3
    // Features just changed — any existing graph is stale. updateRoadGraphs() will
    // rebuild it once all roads are confirmed built.
    delete roomMemory.roadGraph
    publishConstructionFeatureChange(roomName)
}

/**
 * Rebuilds the road graph for a room from its current construction features.
 * Use from the Screeps console to force a rebuild without recalculating all features.
 */
function rebuildRoadGraph(roomName: string): void {
    const memory = Memory.rooms[roomName]
    if (!memory?.constructionFeaturesV3) {
        Logger.warning('rebuildRoadGraph: no constructionFeaturesV3 for room', roomName)
        return
    }
    const featuresV3 = memory.constructionFeaturesV3
    if (featuresV3.type !== 'base' && featuresV3.type !== 'mine') {
        Logger.warning('rebuildRoadGraph: room has no features to build from', roomName)
        return
    }
    const features = featuresV3.features
    if (!features) {
        Logger.warning('rebuildRoadGraph: no features for room', roomName)
        return
    }
    memory.roadGraph = buildRoadGraph(features, getRoadGraphObstacleKeys(roomName))
    Logger.warning(
        'rebuildRoadGraph: built graph with',
        Object.keys(memory.roadGraph.nodes).length,
        'nodes for',
        roomName,
    )
}

/**
 * Checks if room construction features match the current version.
 * @param room - The room to check
 */
export function isConstructionFeaturesUpToDate(room: Room): boolean {
    return Boolean(
        room.memory.constructionFeaturesV3 &&
            room.memory.constructionFeaturesV3.version === CONSTRUCTION_FEATURES_VERSION,
    )
}

/**
 * Calculates complete construction features for a room using new stamp-based system.
 * @param roomName - Name of the room
 * @returns Construction features v3 data structure
 */
function calculateConstructionFeaturesV3New(roomName: string): ConstructionFeaturesV3 {
    if (getRoomType(roomName) !== RoomType.ROOM) {
        return { version: CONSTRUCTION_FEATURES_V3_VERSION, type: 'none' }
    }

    // Get scout data
    const roomMemory = Memory.rooms[roomName]
    const scout = roomMemory.scout
    if (
        !scout ||
        !scout.sourcePositions ||
        !scout.controllerPosition ||
        !scout.mineralPosition ||
        Object.keys(scout.sourcePositions).length !== 2
    ) {
        Logger.warning(
            'calculateConstructionFeaturesV3New:no-scout-data',
            roomName,
            'Needs scouting with 2 sources',
        )
        // Marked as tried, so that a room with incomplete scout data is not planned every tick
        return {
            version: CONSTRUCTION_FEATURES_V3_VERSION,
            type: 'mine',
            placement: BUNKER_PLACEMENT_VERSION,
        }
    }

    const sourcePositions = scout.sourcePositions
    const controllerPosition = scout.controllerPosition
    const mineralPosition = scout.mineralPosition

    // Convert source positions to array format
    const sourcesArray = Object.entries(sourcePositions).map(([id, pos]) => ({
        id,
        x: pos.x,
        y: pos.y,
    }))

    // Get terrain
    const terrain = new Room.Terrain(roomName)

    // Place bunker. An owned room keeps its bunker where it was planned, so that replanning it
    // never moves what is already built.
    const previous = roomMemory.constructionFeaturesV3
    const owned = Game.rooms[roomName]?.controller?.my || scout.controllerOwner === global.USERNAME
    const placementResult: BunkerPlacementResult = placeBunker({
        terrain,
        roomName,
        sources: sourcesArray,
        controller: controllerPosition,
        mineral: mineralPosition,
        stamp: BUNKER,
        keepStorageLink:
            owned && previous?.type === 'base' ? previous.points?.storageLink : undefined,
    })

    if (!placementResult.success) {
        Logger.warning('calculateConstructionFeaturesV3New:placement-failed', roomName)
        return {
            version: CONSTRUCTION_FEATURES_V3_VERSION,
            type: 'mine',
            placement: BUNKER_PLACEMENT_VERSION,
        }
    }

    // Calculate stationary points
    const stationaryPoints: StationaryPointsResult = calculateStationaryPoints(
        terrain,
        placementResult.buildings,
        sourcesArray,
        controllerPosition,
        mineralPosition,
    )

    // Calculate links
    const linksResult: LinksResult = calculateLinksNew(
        terrain,
        placementResult.buildings,
        stationaryPoints,
        sourcesArray,
        controllerPosition,
    )

    // Calculate ramparts
    const rampartPositions = calculateRamparts(
        terrain,
        placementResult.buildings,
        stationaryPoints,
        linksResult.controller,
        sourcesArray.map((s) => ({ x: s.x, y: s.y })),
        controllerPosition,
        mineralPosition,
    )

    // Get static roads from bunker stamp
    const stampRoads = placementResult.buildings.get('road') || []

    // Calculate additional roads from bunker to external features (controller, sources, mineral)
    // Uses storage link stationary point as the start position (where the hauler stands)
    const additionalRoads = calculateBunkerRoads(
        terrain,
        placementResult.buildings,
        stationaryPoints.storageLink,
        sourcesArray.map((s) => ({ x: s.x, y: s.y })),
        linksResult.controller,
        stationaryPoints.mineral,
        // The mineral's road ends on its stationary point, so that one is not in the way
        [...Object.values(stationaryPoints.sources), linksResult.upgrader],
    )

    // Combine stamp roads with additional calculated roads
    const bunkerRoads = stampRoads.concat(additionalRoads)

    // Update buildings map with all roads (for mine road pathfinding)
    placementResult.buildings.set('road', bunkerRoads)

    // Calculate mine roads (from base to remote mines)
    const mines: Mine[] = roomMemory.mines ?? []

    // Use storage link stationary point - it's always accessible and walkable
    const startPos = stationaryPoints.storageLink

    // Creeps stand on these for good, so mine roads must go around them. The storage link is
    // left out: every mine road starts there.
    const baseStationaryPoints: Position[] = [
        ...Object.values(stationaryPoints.sources),
        stationaryPoints.mineral,
        linksResult.upgrader,
    ]
    const mineRoadResults = calculateMineRoads(
        roomName,
        startPos,
        mines,
        placementResult.buildings,
        baseStationaryPoints,
    )

    // Combine all roads
    const mineRoadsInBase: Position[] = []
    for (const result of mineRoadResults) {
        mineRoadsInBase.push(...result.minerRoads)
    }
    const allRoads = bunkerRoads.concat(mineRoadsInBase)

    // Build features map
    const features: ConstructionFeatures = {
        [STRUCTURE_EXTENSION]: placementResult.buildings.get('extension') || [],
        [STRUCTURE_TOWER]: placementResult.buildings.get('tower') || [],
        [STRUCTURE_STORAGE]: placementResult.buildings.get('storage') || [],
        [STRUCTURE_TERMINAL]: placementResult.buildings.get('terminal') || [],
        [STRUCTURE_NUKER]: placementResult.buildings.get('nuker') || [],
        [STRUCTURE_LAB]: placementResult.buildings.get('lab') || [],
        [STRUCTURE_OBSERVER]: placementResult.buildings.get('observer') || [],
        [STRUCTURE_FACTORY]: placementResult.buildings.get('factory') || [],
        [STRUCTURE_LINK]: placementResult.buildings.get('link') || [],
        [STRUCTURE_CONTAINER]: sourcesArray
            .map((s) => stationaryPoints.sources[s.id])
            .concat([stationaryPoints.mineral]),
        [STRUCTURE_SPAWN]: placementResult.buildings.get('spawn') || [],
        [STRUCTURE_EXTRACTOR]: [mineralPosition],
        [STRUCTURE_RAMPART]: rampartPositions,
        [STRUCTURE_ROAD]: allRoads,
    }
    // The game refuses most structures next to an exit. A bunker kept where it was planned
    // before this rule may have some there; they are left out.
    for (const [structureType, positions] of Object.entries(features)) {
        features[structureType as keyof ConstructionFeatures] = positions?.filter(
            (pos) => !isUnbuildableNextToExit(terrain, pos, structureType),
        )
    }

    // Build stationary points in expected format
    const stationaryPointsBase: StationaryPointsBase = {
        type: 'base',
        version: STATIONARY_POINTS_VERSION,
        sources: stationaryPoints.sources,
        mineral: stationaryPoints.mineral,
        controllerLink: linksResult.upgrader,
        storageLink: stationaryPoints.storageLink,
    }

    // Build links in expected format
    const links: Links = {
        version: linksResult.version,
        controller: linksResult.controller,
        storage: linksResult.storage,
        sourceContainers: linksResult.sourceContainers.map((sc) => ({
            source: sc.source as Id<Source>,
            container: sc.container,
            link: sc.link,
        })),
    }

    // Build miner information from mine road results
    const miner: MinerInformation = {}
    for (const result of mineRoadResults) {
        miner[result.name] = { exitPosition: result.exitPosition }

        setMineConstructionFeaturesV3(
            result.name,
            roomName,
            result.entrancePosition,
            result.sourcePaths,
            result.sourceToSourcePath,
        )
    }

    return {
        version: CONSTRUCTION_FEATURES_V3_VERSION,
        type: 'base',
        features,
        points: stationaryPointsBase,
        links,
        miner,
        movement: null,
        placement: BUNKER_PLACEMENT_VERSION,
    }
}

/**
 * Calculates complete construction features for a room including bunker layout and roads.
 * Uses the new stamp-based bunker system.
 *
 * @param roomName - Name of the room
 * @returns Construction features v3 data structure
 */
function calculateConstructionFeaturesV3(roomName: string): ConstructionFeaturesV3 {
    return calculateConstructionFeaturesV3New(roomName)
}

/**
 * Converts a FlatRoomPosition[] to MinePathEntry[] with pre-computed dx/dy/direction.
 *
 * PathFinder sometimes omits the border tile when a cross-room step starts from a
 * non-border position (e.g. a diagonal approach to the room exit). We insert the
 * missing border tile so that followMinePath always has an exact position match for
 * every step the creep physically occupies.
 */
function pathToMinePathEntries(path: FlatRoomPosition[]): MinePathEntry[] {
    // Expand path to insert any missing room-border tiles before cross-room jumps.
    const expanded: FlatRoomPosition[] = []
    for (let i = 0; i < path.length; i++) {
        const pos = path[i]
        const next = path[i + 1]
        expanded.push(pos)

        if (next && pos.roomName !== next.roomName) {
            const atBorder = pos.x === 0 || pos.x === 49 || pos.y === 0 || pos.y === 49
            if (!atBorder) {
                // The path skips the border tile (diagonal cross-room step).
                // Derive the base-side exit tile from the mine entrance's parallel coordinate:
                // Screeps teleports preserve the coord parallel to the crossing axis, so the
                // mine entrance position is authoritative for the non-border axis.
                //   N/S crossing (next.y === 0 or 49): x is preserved → use next.x
                //   E/W crossing (next.x === 0 or 49): y is preserved → use next.y
                let bx: number
                let by: number
                if (next.y === 49) {
                    bx = next.x
                    by = 0 // mine south-border(y=49) ↔ base north-border(y=0)
                } else if (next.y === 0) {
                    bx = next.x
                    by = 49 // mine north-border(y=0) ↔ base south-border(y=49)
                } else if (next.x === 0) {
                    bx = 49 // mine west-border(x=0) ↔ base east-border(x=49)
                    by = next.y
                } else {
                    bx = 0 // mine east-border(x=49) ↔ base west-border(x=0)
                    by = next.y
                }
                expanded.push({ roomName: pos.roomName, x: bx, y: by })
            }
        }
    }

    return expanded.map((pos, i) => {
        const next = expanded[i + 1]
        if (!next) {
            return { roomName: pos.roomName, x: pos.x, y: pos.y, dx: 0, dy: 0, direction: TOP }
        }
        let dx: number
        let dy: number
        if (pos.roomName === next.roomName) {
            dx = next.x - pos.x
            dy = next.y - pos.y
        } else {
            // Cross-room: pos is now guaranteed to be at the border tile.
            dx = pos.x === 49 ? 1 : pos.x === 0 ? -1 : 0
            dy = pos.y === 49 ? 1 : pos.y === 0 ? -1 : 0
        }
        return {
            roomName: pos.roomName,
            x: pos.x,
            y: pos.y,
            dx,
            dy,
            direction: deltaToDirection(dx, dy),
        }
    })
}

/**
 * Calculates and stores construction features for a remote mining room.
 * Uses the new stamp-based system for mine calculations and stores pre-calculated
 * hauler paths in minePaths.
 * @param mineName - Name of the mining room
 * @param miner - Name of the home room that will mine this
 * @param entrancePosition - Position where the road enters the mining room
 * @param sourcePaths - Pre-calculated multi-room paths from base storageLink to each source
 * @param sourceToSourcePath - Pre-calculated path between the two source containers (or null)
 */
function setMineConstructionFeaturesV3(
    mineName: string,
    miner: string,
    entrancePosition: Position,
    sourcePaths: Record<string, FlatRoomPosition[]>,
    sourceToSourcePath: FlatRoomPosition[] | null,
): void {
    const flatPos = { x: entrancePosition.x, y: entrancePosition.y, roomName: mineName }

    const ret = calculateMineInternal(mineName, flatPos, sourcePaths)

    if (!ret) {
        Logger.error('setMineConstructionFeaturesV3:failed', mineName)
        return
    }

    const { features, stationary, pickup } = ret

    if (sourceToSourcePath && sourceToSourcePath.length > 1) {
        const existingRoadKeys = new Set(
            (features[STRUCTURE_ROAD] ?? []).map((p: Position) => `${p.x},${p.y}`),
        )
        for (const pos of sourceToSourcePath.slice(1, -1)) {
            const key = `${pos.x},${pos.y}`
            if (!existingRoadKeys.has(key)) {
                existingRoadKeys.add(key)
                features[STRUCTURE_ROAD] = [
                    ...(features[STRUCTURE_ROAD] ?? []),
                    { x: pos.x, y: pos.y },
                ]
            }
        }
    }

    // Assemble minePaths lookup table
    const minePaths: Record<string, MinePathEntry[]> = {}

    for (const [sourceId, path] of Object.entries(sourcePaths)) {
        // Exclude the last position (the container tile itself); the hauler stops adjacent to it
        minePaths[`storage:source-${mineName}-${sourceId}`] = pathToMinePathEntries(
            path.slice(0, -1),
        )
    }

    if (sourceToSourcePath && sourceToSourcePath.length > 0) {
        const sortedIds = Object.keys(sourcePaths).sort()
        if (sortedIds.length === 2) {
            const key = `source-${mineName}-${sortedIds[0]}:source-${mineName}-${sortedIds[1]}`
            minePaths[key] = pathToMinePathEntries(sourceToSourcePath)
        }
    }

    const constructionFeaturesV3: ConstructionFeaturesV3 = {
        version: CONSTRUCTION_FEATURES_V3_VERSION,
        type: 'mine',
        features,
        points: { version: STATIONARY_POINTS_VERSION, type: 'mine', sources: stationary, pickup },
        minee: {
            miner,
            entrancePosition: flatPos,
        },
        movement: null,
        minePaths,
    }
    Memory.rooms[mineName].constructionFeaturesV3 = constructionFeaturesV3
    // Features just changed — any existing graph is stale. updateRoadGraphs() will
    // rebuild it once all roads are confirmed built.
    delete Memory.rooms[mineName].roadGraph
    publishConstructionFeatureChange(mineName)
}

/** Whether any structure is planned on a tile */
function isPlannedAt(features: ConstructionFeatures, pos: Position): boolean {
    return Object.values(features).some((positions) =>
        positions?.some(({ x, y }) => x === pos.x && y === pos.y),
    )
}

/**
 * Calculates differences between built structures and planned features.
 * Used to identify structures that need to be moved or removed.
 * @param room - The room to analyze
 * @param features - The planned construction features
 * @param existingMovement - Optional existing movement to check against (to avoid duplicate warnings)
 * @returns Movement instructions for misplaced structures
 */
export function calculateBuildingDiff(
    room: Room,
    features: ConstructionFeatures,
    existingMovement?: ConstructionMovement,
): ConstructionMovement {
    const diff = {} as ConstructionMovement
    const builtStructures = getBuildableStructures(room)
    for (const builtStructure of builtStructures) {
        // Skip structures on map edges - they cannot be destroyed
        if (
            builtStructure.pos.x === 0 ||
            builtStructure.pos.x === 49 ||
            builtStructure.pos.y === 0 ||
            builtStructure.pos.y === 49
        ) {
            continue
        }

        const match = features[builtStructure.structureType]?.find(
            ({ x, y }) => x === builtStructure.pos.x && y === builtStructure.pos.y,
        )
        if (match) {
            continue
        }
        // A room we do not own can only dismantle, which is slow: tear down only what stands
        // where something is planned. The rest is in no one's way, and unrepaired roads decay.
        // Mine roads go around big walls.
        if (!room.controller?.my && !isPlannedAt(features, builtStructure.pos)) {
            continue
        }
        // What our haulers are emptying stays until they are done with the room
        if (!room.controller?.my && 'store' in builtStructure && isBeingLooted(room.name)) {
            continue
        }
        // if there's a container temporarily replacing a storage, don't worry about it
        if (builtStructure.structureType === STRUCTURE_CONTAINER) {
            const storage = features[STRUCTURE_STORAGE]?.find(
                ({ x, y }) => x === builtStructure.pos.x && y === builtStructure.pos.y,
            )
            if (storage && (room.controller?.level ?? 0) < 4) {
                continue
            }
            // if there's a container temporarily replacing a link, don't worry about it
            const links = getCalculatedLinks(room)
            if (links && !isControllerLinkNext(room)) {
                const controllerLink = links.controller
                if (
                    controllerLink.x === builtStructure.pos.x &&
                    controllerLink.y === builtStructure.pos.y
                ) {
                    continue
                }
            }
        }

        // Only warn if this is a NEW addition (not already in existing movement)
        const isNewAddition =
            !existingMovement ||
            !existingMovement[builtStructure.structureType]?.moveFrom.some(
                (pos) => pos.x === builtStructure.pos.x && pos.y === builtStructure.pos.y,
            )

        if (isNewAddition) {
            Logger.warning(
                'calculateBuildingDiff:moveFrom',
                `📍 ${builtStructure.structureType} at (${builtStructure.pos.x},${builtStructure.pos.y}) in ${room.name} NOT in features at that position`,
                `Will be added to moveFrom list (marked for destruction)`,
            )
        }

        if (!diff[builtStructure.structureType]) {
            diff[builtStructure.structureType] = {
                moveTo: [],
                moveFrom: [{ x: builtStructure.pos.x, y: builtStructure.pos.y }],
            }
        } else {
            diff[builtStructure.structureType].moveFrom.push({
                x: builtStructure.pos.x,
                y: builtStructure.pos.y,
            })
        }
    }
    for (const structureType of Object.keys(features)) {
        if (!isObstacle(structureType)) {
            continue
        }
        const positions = features[structureType as BuildableStructureConstant]
        if (positions === undefined) {
            continue
        }
        for (const pos of positions) {
            const match = builtStructures.find(
                (structure) =>
                    structure.pos.x === pos.x &&
                    structure.pos.y === pos.y &&
                    structure.structureType !== structureType &&
                    isObstacle(structure.structureType),
            )
            if (!match) {
                continue
            }

            // Only warn if this is a NEW addition (not already in existing movement)
            const isNewAddition =
                !existingMovement ||
                !existingMovement[structureType as BuildableStructureConstant]?.moveTo.some(
                    (p) => p.x === pos.x && p.y === pos.y,
                )

            if (isNewAddition) {
                Logger.warning(
                    'calculateBuildingDiff:moveTo',
                    `📍 Features want ${structureType} at (${pos.x},${pos.y}) in ${room.name}`,
                    `But found ${match.structureType} there instead`,
                    `Position added to ${structureType}'s moveTo list (will clear ${match.structureType})`,
                )
            }

            if (!diff[structureType as BuildableStructureConstant]) {
                diff[structureType as BuildableStructureConstant] = {
                    moveTo: [{ x: match.pos.x, y: match.pos.y }],
                    moveFrom: [],
                }
            } else {
                diff[structureType as BuildableStructureConstant].moveTo.push({
                    x: match.pos.x,
                    y: match.pos.y,
                })
            }
        }
    }
    return diff
}

/**
 * Assigns construction features to a room that needs an update. Our own rooms go first: with new
 * rules every scouted room needs one, and only one room is planned each time.
 * Only runs when CPU bucket is sufficient.
 */
export const assignRoomFeatures = Profiling.wrap(() => {
    if (Game.cpu.bucket <= MIN_SURVEY_CPU) {
        return
    }
    const [owned, others] = partition(
        Object.entries(Memory.rooms),
        ([name]) => Game.rooms[name]?.controller?.my,
    )
    for (const [name, memory] of [...owned, ...others]) {
        if (
            memory.scout &&
            semverGte(memory.scout.version, '1.1.0') &&
            constructionFeaturesV3NeedsUpdate(name)
        ) {
            setConstructionFeaturesV3(name)
            return
        }
    }
}, 'assignRoomFeatures')

/** Ticks a builder loses to each trip for more energy */
const REFILL_TICKS = 20
/** Do not count the last part of a builder's life, or time it spends finishing other work */
const BUILDER_RESERVE_TICKS = 200
/** Builders must be able to finish the new spawn this many times over */
const SPAWN_RELOCATION_MARGIN = 2

/** Estimates how much construction progress a creep can add in the rest of its life */
function getRemainingBuildProgress(creep: Creep): number {
    const buildPerTick = creep.getActiveBodyparts(WORK) * BUILD_POWER
    const load = creep.store.getCapacity()
    if (!buildPerTick || !load) {
        return 0
    }
    const ticks = Math.max((creep.ticksToLive ?? 0) - BUILDER_RESERVE_TICKS, 0)
    return (ticks * load) / (load / buildPerTick + REFILL_TICKS)
}

/**
 * Checks if a room can replace its only spawn. Until the new one is finished no creeps can be
 * spawned, so the builders that are alive now have to do all of it with energy that is already
 * stored. A room that cannot have a storage yet would wait until it can, with its creeps walking
 * out to the old spawn the whole time: it moves right away, and other rooms send builders.
 * @param room - The room to check
 */
export function canRelocateSpawn(room: Room): boolean {
    const level = room.controller?.level ?? 0
    if (room.controller?.my && CONTROLLER_STRUCTURES[STRUCTURE_STORAGE][level] === 0) {
        return true
    }
    const needed = CONSTRUCTION_COST[STRUCTURE_SPAWN] * SPAWN_RELOCATION_MARGIN
    const stored = room.storage?.store.getUsedCapacity(RESOURCE_ENERGY) ?? 0
    const builders = getLogisticsCreeps({ room, preference: PREFERENCE_WORKER })
    const progress = builders.reduce((acc, creep) => acc + getRemainingBuildProgress(creep), 0)
    return stored >= needed && progress >= needed
}

/**
 * Clears invalid structures and construction sites from rooms.
 * Handles structure movement when features don't match built structures.
 * Only processes rooms that have pending movement to minimize CPU usage.
 */
const clearRooms = Profiling.wrap(() => {
    // Filter rooms to only those with pending movement (owned or reserved with movement defined)
    const roomsWithMovement = Object.values(Game.rooms).filter((room) => {
        if (!room.controller) {
            return false
        }
        // Check if room is owned or reserved by us
        const isOwnedOrReserved =
            room.controller.my || room.controller.reservation?.username === global.USERNAME

        if (!isOwnedOrReserved) {
            return false
        }

        // Only include rooms that have pending movement
        const constructionFeatures = getConstructionFeaturesV3(room)
        // Type narrowing: only base and mine types have movement property
        if (!constructionFeatures || constructionFeatures.type === 'none') {
            return false
        }
        return constructionFeatures.movement !== undefined
    })

    // Early exit if no rooms need processing
    if (roomsWithMovement.length === 0) {
        return
    }

    // Process rooms with pending movement
    for (const room of roomsWithMovement) {
        const constructionFeatures = getConstructionFeaturesV3(room)
        const features = getConstructionFeatures(room)

        if (!constructionFeatures || !features || constructionFeatures.type === 'none') {
            continue
        }

        if (!constructionFeatures.movement) {
            continue // Should not happen due to filter above, but be safe
        }

        // Check if the new spawn can be finished before destroying this one
        const movement = calculateBuildingDiff(room, features, constructionFeatures.movement)
        const movementHasSpawn = movement.spawn !== undefined
        // Only apply spawn safety checks if this room's movement involves spawn
        if (movementHasSpawn) {
            if (findSpawnlessRooms().length > 0 || findSpawnRooms().length === 1) {
                continue
            }
            if (!canRelocateSpawn(room)) {
                // Waiting is normal: a moved base saves up energy before it tears down its spawn
                Logger.info(
                    'clearRooms:cannot-relocate-spawn',
                    room.name,
                    'Waiting for more builders or stored energy before relocating spawn',
                )
                continue
            }
        }

        constructionFeatures.movement = movement
        clearInvalidConstructionSites(room, features)
        destroyMovementStructures(room)
        // Note: movement will be cleared by handleMovementEventLog when all structures are destroyed
    }
}, 'clearRooms')

/**
 * Removes construction sites that don't match planned features.
 * @param room - The room to clear sites in
 * @param features - The planned construction features
 */
function clearInvalidConstructionSites(room: Room, features: ConstructionFeatures) {
    const sites = getConstructionSites(room)
    for (const site of sites) {
        const buildings = features[site.structureType]
        if (buildings?.some((pos) => pos.x === site.pos.x && pos.y === site.pos.y)) {
            continue
        }

        // Special case: allow virtual storage containers (before RCL 4)
        if (site.structureType === STRUCTURE_CONTAINER) {
            const storagePos = features[STRUCTURE_STORAGE]?.[0]
            if (
                storagePos &&
                (room.controller?.level ?? 0) < 4 &&
                site.pos.x === storagePos.x &&
                site.pos.y === storagePos.y
            ) {
                continue // This is a valid virtual storage container
            }

            // Special case: allow virtual controller link containers (until the link's turn)
            const links = getCalculatedLinks(room)
            if (links && !isControllerLinkNext(room)) {
                const controllerLink = links.controller
                if (
                    controllerLink &&
                    site.pos.x === controllerLink.x &&
                    site.pos.y === controllerLink.y
                ) {
                    continue // This is a valid virtual controller link container
                }
            }
        }

        Logger.warning('clearInvalidConstructionSites:removed', site.structureType, site.pos)
        site.remove()
    }
}

/**
 * Calculates movement data for all visible rooms that need it. Rooms another player owns are
 * left out: nothing of ours builds or tears down there.
 */
export function calculateRoomMovement(): void {
    for (const room of Object.values(Game.rooms)) {
        if (room.controller?.owner && !room.controller.my) {
            continue
        }
        const constructionFeaturesV3 = getConstructionFeaturesV3(room)
        const features = getConstructionFeatures(room)
        if (
            !constructionFeaturesV3 ||
            constructionFeaturesV3.type === 'none' ||
            constructionFeaturesV3.movement !== null ||
            !features
        ) {
            continue
        }
        constructionFeaturesV3.movement = calculateBuildingDiff(
            room,
            features,
            constructionFeaturesV3.movement ?? undefined,
        )
    }
}

/**
 * Tiles to leave out of a room's road graph: tiles with buildings on them, and the stationary
 * points where harvesters, the mineral harvester and the controller link hauler stand for good.
 * A road can run onto a harvester's tile, and a route through it would wait on the harvester.
 * The storage link is kept, because every mine path starts there.
 */
export function getRoadGraphObstacleKeys(room: Room | string): Set<string> {
    const roomObject = typeof room === 'string' ? Game.rooms[room] : room
    const keys = roomObject ? getObstacleKeys(roomObject) : new Set<string>()
    const points = getStationaryPoints(room)
    if (!points) {
        return keys
    }
    const stationary: Position[] = Object.values(points.sources)
    if (isStationaryBase(points)) {
        stationary.push(points.mineral, points.controllerLink)
    }
    for (const pos of stationary) {
        keys.add(`${pos.x},${pos.y}`)
    }
    return keys
}

/**
 * Lazily builds road graphs for rooms where all roads are now complete, and garbage-collects
 * graphs for rooms where roads are no longer all present (e.g. a road was destroyed).
 * Also rebuilds graphs when a building starts or stops covering a planned road, and adds the path
 * of the controller haulers to the graphs of bases.
 * Runs each survey tick for all currently visible rooms that have construction features.
 */
export const updateRoadGraphs = Profiling.wrap(() => {
    for (const room of Object.values(Game.rooms)) {
        const memory = Memory.rooms[room.name]
        if (!memory) continue

        const features = memory.constructionFeaturesV3
        if (!features || features.type === 'none' || !features.features) continue

        const allBuilt = BuildManager.allRoadsBuilt(room)

        if (memory.roadGraph && !allBuilt) {
            Logger.warning('updateRoadGraphs:gc', room.name, '(road removed)')
            delete memory.roadGraph
        } else if (allBuilt) {
            const obstacleKeys = getRoadGraphObstacleKeys(room)
            if (
                !memory.roadGraph ||
                !isRoadGraphCurrent(memory.roadGraph, features.features, obstacleKeys)
            ) {
                Logger.warning('updateRoadGraphs:build', room.name)
                memory.roadGraph = buildRoadGraph(features.features, obstacleKeys)
            }
            const storage = features.features[STRUCTURE_STORAGE]?.[0]
            if (features.type === 'base' && storage && !memory.roadGraph.controllerPath) {
                memory.roadGraph.controllerPath = findRoadsBetween(
                    memory.roadGraph,
                    storage,
                    features.links.controller,
                )
            }
        }
    }
}, 'updateRoadGraphs')

/**
 * Manual console command to garbage-collect road graphs for rooms where roads are no longer
 * all built. Only operates on currently visible rooms; logs a warning for rooms not visible.
 */
function gcRoadGraphs(): void {
    let deleted = 0

    for (const [roomName, memory] of Object.entries(Memory.rooms)) {
        if (!memory.roadGraph) continue

        const room = Game.rooms[roomName]
        if (!room) {
            delete memory.roadGraph
            deleted++
            Logger.warning('gcRoadGraphs:deleted-not-visible', roomName)
            continue
        }

        const features = memory.constructionFeaturesV3
        if (!features || features.type === 'none' || !features.features) {
            delete memory.roadGraph
            deleted++
            Logger.warning('gcRoadGraphs:deleted-no-features', roomName)
            continue
        }

        if (!BuildManager.allRoadsBuilt(room)) {
            delete memory.roadGraph
            deleted++
            Logger.warning('gcRoadGraphs:deleted', roomName)
        }
    }

    console.log(`gcRoadGraphs: deleted ${deleted} graph(s)`)
}

/**
 * Main survey function that runs all room analysis tasks.
 * Assigns features, calculates movement, and clears invalid structures.
 */
const survey = Profiling.wrap(() => {
    assignRoomFeatures()
    updateRoadGraphs()
    calculateRoomMovement()
    clearRooms()
}, 'survey')

export default survey
