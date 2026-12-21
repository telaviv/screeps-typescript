import sortBy from 'lodash/sortBy'
import sum from 'lodash/sum'

import * as Logger from 'utils/logger'
import {
    ConstructionMovement,
    getConstructionFeatures,
    getConstructionFeaturesV3,
    getConstructionFeaturesV3Type,
    getMinePaths,
    getStationaryPointsMine,
} from 'construction-features'
import { HostileRecorder, dangerOfCreeps } from 'hostiles'
import roleAttacker, { hasHealingAttacker } from 'roles/attacker'
import { calculateBuildingDiff, setConstructionFeaturesV3 } from '../surveyor'
import { ClaimerMemory } from 'roles/claim'
import { HealerMemory } from 'roles/healer'
import { LogisticsCreep, PREFERENCE_WORKER, TASK_REPAIRING } from 'roles/logistics-constants'
import { RemoteHaulerMemory } from 'roles/remote-hauler'
import { getAllHarvesters, getCreeps, getLogisticsCreeps } from 'utils/creep'
import { getNonObstacleNeighbors } from 'utils/room-position'
import { findMyRooms, getHostileCreeps, getInjuredCreeps, getMyConstructionSites } from 'utils/room'
import { World } from 'utils/world'

/** Minimum reservation ticks before spawning more reservers */
const MIN_RESERVATION_TICKS = 3500
/** Below this the reservation is renewed before anything else, so that it does not run out */
const URGENT_RESERVATION_TICKS = 300
/** Replacements for harvesters are sent this long before they die, to cover spawning and travel */
const HARVESTER_REPLACEMENT_TICKS = 150
const MAX_BUILD_PARTS = 15
/** Construction progress left per WORK part that should be building */
const PROGRESS_PER_BUILD_PART = 1000
const MAX_BUILDER_COUNT = 4
/** Round trip for a hauler while the mine paths are not calculated yet */
const DEFAULT_HAULER_ROUND_TRIP_TIME = 100
/** Ticks a hauler loses on each round trip picking up, dropping off and waiting in traffic */
const HAULER_STOP_TICKS = 10
/** Extra CARRY capacity to cover delays on the road */
const HAULER_CAPACITY_BUFFER = 1.2
/** Smallest hauler worth spawning, in CARRY capacity: a smaller one costs more CPU than it hauls */
export const MIN_HAULER_CAPACITY = 10 * CARRY_CAPACITY

/** Remote mining room configuration stored in memory */
export interface Mine {
    name: string
    lastHaulerCreated?: number
    haulerCapacity?: number
    haulerCount?: number
    updatedAt?: number
}

declare global {
    interface Memory {
        miningEnabled: boolean
    }

    interface RoomMemory {
        mines?: Mine[]
    }

    namespace NodeJS {
        interface Global {
            mines: {
                assign: () => void
                assignOnly: () => void
                clear: () => void
                enable: () => void
                disable: () => void
                status: () => void
                next: () => void
                canMine: (roomName: string) => boolean
            }
        }
    }
}

/**
 * Checks if a room can be mined.
 * @param roomName - The room to check
 * @param claimCandidates - Optional list of claim candidate rooms (to avoid mining them)
 * @returns True if the room can be used as a mine
 */
export function canMine(roomName: string, claimCandidates?: string[]): boolean {
    // Use type-only check (ignores version) so rooms with stale features can still be assigned.
    // Once assigned, the base room's surveyor will recalculate and write fresh features.
    const featureType = getConstructionFeaturesV3Type(roomName)

    // Must have construction features calculated as 'mine' or 'base' type
    if (!featureType || (featureType !== 'mine' && featureType !== 'base')) {
        return false
    }

    const memory = Memory.rooms[roomName]
    if (!memory) {
        return false
    }

    const scout = memory.scout
    if (!scout) {
        return false
    }

    // Room must be unowned and not currently being mined by enemies
    if (scout.controllerOwner || scout.enemyThatsMining) {
        return false
    }

    // For 'base' type rooms, only allow mining if:
    // 1. We're at GCL cap (can't claim more rooms), OR
    // 2. Room is not a valid claim candidate
    if (featureType === 'base') {
        const myRoomsCount = findMyRooms().length

        // At GCL cap - can't claim anyway, so mining is fine
        if (myRoomsCount >= Game.gcl.level) {
            return true
        }

        // If claim candidates list provided, check if this room is in it
        // If it's a claim candidate, don't mine it (save it for claiming)
        if (claimCandidates && claimCandidates.includes(roomName)) {
            return false
        }
    }

    return true
}

/**
 * Lowest controller level at which a base runs remote mines. From here it can reserve them,
 * which doubles what they produce. Before it, a mine costs the base more than it brings.
 */
export const MIN_MINING_LEVEL = 3

/** Whether an owned room is high enough to run remote mines */
export function isMiningBase(room: Room): boolean {
    return room.controller?.my === true && room.controller.level >= MIN_MINING_LEVEL
}

/** Owned rooms that run remote mines */
export function findMiningBases(): Room[] {
    return findMyRooms().filter(isMiningBase)
}

/** Recalculates and assigns remote mines to their nearest base that can run them */
export function assignMines(claimCandidates?: string[]): void {
    clearMines()
    const mineDecider = new MineDecider(findMiningBases(), claimCandidates)
    mineDecider.assignMines()
}

/**
 * Recalculates and assigns remote mines, then calculates building diffs for visible mines.
 * This ensures that misplaced structures are detected immediately after mine assignment.
 */
export function assignMinesAndCalculateMovement(claimCandidates?: string[]): void {
    assignMines(claimCandidates)

    // Force recalculation of construction features for all owned rooms
    // This is needed because assignMines() changes room.memory.mines
    for (const room of findMyRooms()) {
        const mines = room.memory.mines
        if (!mines || mines.length === 0) {
            continue
        }

        // Force recalculation of base room features (which will also recalculate mine features)
        Logger.info('assignMinesAndCalculateMovement:recalculating', room.name)

        setConstructionFeaturesV3(room.name)
        // Now calculate movement diffs for visible mine rooms
        for (const mine of mines) {
            const mineRoom = Game.rooms[mine.name]
            if (!mineRoom) {
                continue // No vision
            }

            const constructionFeatures = getConstructionFeaturesV3(mineRoom)
            if (!constructionFeatures || constructionFeatures.type === 'none') {
                continue
            }

            // After recalculation, movement will be null
            // Calculate the diff immediately if we have vision
            if (constructionFeatures.movement === null) {
                const features = getConstructionFeatures(mineRoom)
                if (features) {
                    const diff: ConstructionMovement = calculateBuildingDiff(
                        mineRoom,
                        features,
                        constructionFeatures.movement ?? undefined,
                    )
                    const movementKeys = Object.keys(diff)

                    // Only set movement if there are actual differences
                    if (movementKeys.length > 0) {
                        constructionFeatures.movement = diff
                        Logger.info(
                            'assignMinesAndCalculateMovement:calculated-diff',
                            mineRoom.name,
                            `Found ${
                                movementKeys.length
                            } structure types with diffs: ${movementKeys.join(', ')}`,
                        )

                        // Log details of each structure type
                        for (const structureType of movementKeys) {
                            const arrays = diff[structureType as BuildableStructureConstant]
                            if (arrays) {
                                Logger.info(
                                    'assignMinesAndCalculateMovement:diff-details',
                                    mineRoom.name,
                                    structureType,
                                    `moveTo: ${arrays.moveTo.length}, moveFrom: ${arrays.moveFrom.length}`,
                                )
                            }
                        }
                    } else {
                        // No differences - set to undefined (nothing to do)
                        constructionFeatures.movement = undefined
                        Logger.info(
                            'assignMinesAndCalculateMovement:no-diffs',
                            mineRoom.name,
                            'No structure differences found - room layout matches features',
                        )
                    }
                } else {
                    Logger.warning(
                        'assignMinesAndCalculateMovement:no-features',
                        mineRoom.name,
                        'Could not get construction features',
                    )
                }
            } else {
                Logger.warning(
                    'assignMinesAndCalculateMovement:movement-not-null',
                    mineRoom.name,
                    `Movement is ${
                        constructionFeatures.movement === undefined ? 'undefined' : 'set'
                    }`,
                )
            }
        }
    }
}

function clearMines() {
    for (const mem of Object.values(Memory.rooms)) {
        delete mem.mines
    }
}

function enableMining() {
    Memory.miningEnabled = true
}

function disableMining() {
    Memory.miningEnabled = false
}

function showMiningStatus() {
    console.log('=== Mining Status ===')
    console.log(`Mining enabled: ${Memory.miningEnabled}`)
    console.log('')

    for (const room of findMyRooms()) {
        const mines = room.memory.mines
        if (!mines || mines.length === 0) {
            console.log(`${room.name}: No mines assigned`)
            continue
        }

        console.log(`${room.name}: ${mines.length} mine(s)`)
        for (const mine of mines) {
            const mm = new MineManager(mine.name, room)
            const needsAttention = mm.needsAttention()
            console.log(`  - ${mine.name}: ${needsAttention ? '⚠️ NEEDS ATTENTION' : '✅ OK'}`)

            if (mm.hasVision()) {
                console.log(
                    `    Vision: ✅, Sources: ${mm.sourceCount()}, Reserved: ${mm.controllerReserved()}`,
                )
                if (mm.controllerReserved()) {
                    console.log(`    Reservation: ${mm.controllerReservationTicksLeft()} ticks`)
                }
                console.log(
                    `    Harvesters: ${mm.hasEnoughHarvesters() ? '✅' : '❌'}, Haulers: ${
                        mm.hasEnoughHaulers() ? '✅' : '❌'
                    }`,
                )
            } else {
                console.log(`    Vision: ❌ (needs scout)`)
            }
        }
        console.log('')
    }
}

function showNextMine() {
    if (!Memory.miningEnabled) {
        console.log('Mining is disabled. Run global.mines.enable() first.')
        return
    }

    for (const room of findMyRooms()) {
        const mines = room.memory.mines
        if (!mines || mines.length === 0) {
            continue
        }

        for (const mine of mines) {
            const mm = new MineManager(mine.name, room)
            if (mm.needsAttention()) {
                console.log(`Next mine: ${mine.name} (owned by ${room.name})`)
                console.log(
                    `Needs: ${!mm.hasVision() ? 'Vision ' : ''}${
                        !mm.hasEnoughReservers() ? 'Reservers ' : ''
                    }${!mm.hasEnoughHarvesters() ? 'Harvesters ' : ''}${
                        !mm.hasEnoughHaulers() ? 'Haulers ' : ''
                    }${mm.needsProtection() ? 'Defenders ' : ''}`,
                )
                return
            }
        }
    }

    console.log('No mines need attention currently')
}

global.mines = {
    assign: assignMinesAndCalculateMovement,
    assignOnly: assignMines,
    clear: clearMines,
    enable: enableMining,
    disable: disableMining,
    status: showMiningStatus,
    next: showNextMine,
    canMine,
}

/** ATTACK parts a mine's defenders bring for each fighting part of its hostiles */
export const DEFENDER_FORCE_MULTIPLIER = 2
/** Fewest ATTACK parts sent to a mine with hostiles */
export const MIN_DEFENDER_ATTACK_PARTS = 2

/**
 * Manages a remote mining room.
 * Tracks harvester, hauler, and reserver needs for the mine.
 */
export class MineManager {
    private roomName: string
    /** The owned room responsible for this mine */
    private minee: Room

    get room(): Room {
        return Game.rooms[this.roomName]
    }

    get name(): string {
        return this.roomName
    }

    get controller(): StructureController | undefined {
        return this.room?.controller
    }

    constructor(roomName: string, minee: Room) {
        this.roomName = roomName
        this.minee = minee
    }

    /**
     * Checks if the owning room can effectively reserve this mine.
     * Requires enough energy capacity and accessible controller positions.
     */
    hasCapacityToReserve(): boolean {
        if (!this.room) {
            Logger.error('mine-manager:hasCapacityToReserve:no-room', this.roomName)
            return false
        }

        const unitCost = BODYPART_COST[CLAIM] + BODYPART_COST[MOVE]
        const mostClaims = Math.floor(this.minee.energyCapacityAvailable / unitCost)
        if (mostClaims === 0) {
            Logger.info(
                'mine-manager:hasCapacityToReserve:no-claims',
                this.minee.name,
                this.minee.energyCapacityAvailable,
                unitCost,
            )
            return false
        }
        Logger.info('mine-manager:hasCapacityToReserve', this.roomName, mostClaims)
        return true
    }

    hasVision(): boolean {
        return !!this.room
    }

    /** Checks if we hold the reservation. Someone else's reservation does not count. */
    controllerReserved(): boolean {
        return this.room.controller?.reservation?.username === global.USERNAME
    }

    /**
     * Checks if someone else (e.g. an invader core) holds the reservation. Sources cannot be
     * harvested until it is gone, and it outlives the core that made it.
     */
    isReservedByOther(): boolean {
        return !!this.room?.controller?.reservation && !this.controllerReserved()
    }

    /**
     * Checks if claimers should be sent to attack someone else's reservation. An invader core
     * keeps renewing its reservation, so it has to be destroyed first.
     */
    needsReservationCleared(): boolean {
        return (
            this.isReservedByOther() &&
            !this.hasInvaderCore() &&
            this.hasCapacityToReserve() &&
            !this.hasEnoughReservers() &&
            this.hasClaimSpotAvailable()
        )
    }

    /** Comprehensive check if the mine needs any creep spawning */
    needsAttention(): boolean {
        if (this.isReservedByOther()) {
            return (
                (this.needsProtection() && !this.hasEnoughDefenders()) ||
                this.needsReservationCleared()
            )
        }
        return (
            !this.hasVision() ||
            this.needsReserver() ||
            (this.needsProtection() && !this.hasEnoughDefenders()) ||
            !this.hasEnoughConstructionParts() ||
            !this.hasEnoughHarvesters() ||
            !this.hasEnoughHaulers() ||
            this.hasMovementDiff()
        )
    }

    /** Checks if another creep should be sent to reserve the controller */
    needsReserver(): boolean {
        return (
            this.hasCapacityToReserve() &&
            !this.hasEnoughReservers() &&
            this.hasClaimSpotAvailable()
        )
    }

    /**
     * Checks if reserving cannot wait for other creeps. Without a reservation the sources only
     * hold half the energy.
     */
    needsReserverUrgently(): boolean {
        return (
            this.controllerReservationTicksLeft() <= URGENT_RESERVATION_TICKS &&
            this.needsReserver()
        )
    }

    hasMovementDiff(): boolean {
        if (!this.room) {
            return false
        }

        const features = getConstructionFeaturesV3(this.room)
        if (!features || features.type === 'none' || !features.movement) {
            return false
        }

        // Check if there are any structures to dismantle
        const movement = features.movement
        for (const structureType of Object.keys(movement)) {
            const arrays = movement[structureType as BuildableStructureConstant]
            if (arrays && arrays.moveFrom && arrays.moveFrom.length > 0) {
                return true
            }
        }

        return false
    }

    hasEnoughReservers(): boolean {
        const claimCount = this.getClaimPartCount()
        const claimPartsNeeded = this.getClaimPartsNeeded()
        return claimCount >= claimPartsNeeded
    }

    hasEnoughHarvesters(): boolean {
        return this.getNextHarvesterTarget() === null
    }

    /**
     * Gets a source that needs a new harvester, and the position to harvest it from. Harvesters
     * that are about to die do not count. Works without vision, which is often lost when the last
     * harvester dies.
     */
    getNextHarvesterTarget(): { source: Id<Source>; pos: RoomPosition } | null {
        const sources = getStationaryPointsMine(this.roomName)?.sources ?? {}
        for (const [id, { x, y }] of Object.entries(sources)) {
            const hasHarvester = getAllHarvesters().some(
                ({ memory: { pos, source }, ticksToLive }) =>
                    source === id &&
                    pos.roomName === this.roomName &&
                    pos.x === x &&
                    pos.y === y &&
                    (ticksToLive ?? Infinity) > HARVESTER_REPLACEMENT_TICKS,
            )
            if (!hasHarvester) {
                return { source: id as Id<Source>, pos: new RoomPosition(x, y, this.roomName) }
            }
        }
        return null
    }

    needsHealer(): boolean {
        if (!this.room) {
            return false
        }
        const injured = getInjuredCreeps(this.room)
        const healers = getCreeps('healer').filter(
            (creep: Creep) => (creep.memory as HealerMemory).roomName === this.roomName,
        )
        return healers.length === 0 && injured.length > 0 && !hasHealingAttacker(this.roomName)
    }

    getClaimPartCount(): number {
        const claimers = this.getClaimers()
        return claimers.reduce(
            (acc: number, creep: Creep) => acc + creep.getActiveBodyparts(CLAIM),
            0,
        )
    }

    getClaimPartsNeeded(): number {
        const ticksToEnd = this.controllerReservationTicksLeft()
        if (ticksToEnd < MIN_RESERVATION_TICKS) {
            return 3
        }
        return 0
    }

    getClaimers(): Creep[] {
        const mineeClaimers = getCreeps('claimer', this.minee).filter(
            (creep: Creep) => (creep.memory as ClaimerMemory).roomName === this.roomName,
        )
        if (!this.room) {
            return mineeClaimers
        }
        const minerClaimers = getCreeps('claimer', this.room).filter(
            (creep: Creep) => (creep.memory as ClaimerMemory).roomName === this.roomName,
        )
        return [...new Set([...mineeClaimers, ...minerClaimers])]
    }

    hasDefenders(): boolean {
        return this.getDefenders().length > 0
    }

    /**
     * ATTACK parts the mine's defenders need: DEFENDER_FORCE_MULTIPLIER for each fighting part of
     * the hostiles, those in the room now or, without vision, the most recorded, and at least
     * MIN_DEFENDER_ATTACK_PARTS, for hostiles that do not fight back, such as reservers.
     */
    defenderAttackPartsNeeded(): number {
        const danger = this.room
            ? dangerOfCreeps(getHostileCreeps(this.room))
            : HostileRecorder.getDangerLevel(this.roomName)
        return Math.max(MIN_DEFENDER_ATTACK_PARTS, danger * DEFENDER_FORCE_MULTIPLIER)
    }

    /** ATTACK parts of the defenders sent to the mine, the damaged ones whole: they heal */
    defenderAttackParts(): number {
        return sum(
            this.getDefenders().map(
                (creep) => creep.body.filter(({ type }) => type === ATTACK).length,
            ),
        )
    }

    /** One attacker is enough for a core with no guards: it is as big as the spawn can make */
    hasEnoughDefenders(): boolean {
        if (this.hasOnlyInvaderCore()) {
            return this.hasDefenders()
        }
        return this.defenderAttackParts() >= this.defenderAttackPartsNeeded()
    }

    /**
     * Spawns an attacker with the ATTACK parts the defenders are short of. A core with no guards
     * gets one with all the ATTACK the energy allows instead, to destroy it fast.
     */
    createDefender(spawn: StructureSpawn, capacity: number): number {
        if (this.hasOnlyInvaderCore()) {
            return roleAttacker.createCoreBuster(spawn, this.roomName, capacity)
        }
        const missing = this.defenderAttackPartsNeeded() - this.defenderAttackParts()
        return roleAttacker.create(spawn, this.roomName, capacity, Math.max(1, missing))
    }

    /** Whether the mine is in sight, with an invader core in it and no hostile creeps */
    hasOnlyInvaderCore(): boolean {
        return !!this.room && this.hasInvaderCore() && getHostileCreeps(this.room).length === 0
    }

    /** Attackers sent to this mine, both those already there and those still on the way */
    getDefenders(): Creep[] {
        const mineeDefenders = getCreeps('attack', this.minee).filter(
            (creep: Creep) => (creep.memory as ClaimerMemory).roomName === this.roomName,
        )
        if (!this.room) {
            return mineeDefenders
        }
        const minerDefenders = getCreeps('attack', this.room).filter(
            (creep: Creep) => (creep.memory as ClaimerMemory).roomName === this.roomName,
        )
        return [...new Set([...mineeDefenders, ...minerDefenders])]
    }

    /**
     * Whether the mine has hostiles to fight. With vision, only what is in the room now counts:
     * the hostile record keeps the worst danger seen for up to 1000 ticks, long after the
     * hostiles are dead. Without vision, the record is all there is.
     */
    public needsProtection(): boolean {
        if (this.room) {
            return this.hasHostiles()
        }
        if (Memory.rooms[this.roomName]?.hostiles) {
            return new HostileRecorder(this.roomName).dangerLevel() > 0
        }
        return false
    }

    public needsRepairs(): boolean {
        if (!this.room) {
            return false
        }
        const structures = this.room
            .find(FIND_STRUCTURES)
            .find((structure) => structure.hits / structure.hitsMax < 0.5)
        return !!structures
    }

    private hasHostiles(): boolean {
        return this.room && (this.hasInvaderCore() || getHostileCreeps(this.room).length > 0)
    }

    public hasEnoughConstructionParts(): boolean {
        return this.getMissingBuildParts() === 0
    }

    /** How many more WORK parts should be building, based on how much is left to build */
    public getMissingBuildParts(): number {
        if (!this.room) {
            return 0
        }
        const builders = this.getWorkers().filter(
            (creep) => creep.memory.preference === PREFERENCE_WORKER,
        )
        if (builders.length >= MAX_BUILDER_COUNT) {
            return 0
        }
        const progressLeft = sum(
            getMyConstructionSites(this.room)
                .filter((site) => !this.isBuiltByHarvester(site))
                .map((site) => site.progressTotal - site.progress),
        )
        const partsNeeded = Math.min(
            Math.ceil(progressLeft / PROGRESS_PER_BUILD_PART),
            MAX_BUILD_PARTS,
        )
        const parts = sum(builders.map((creep) => creep.getActiveBodyparts(WORK)))
        return Math.max(partsNeeded - parts, 0)
    }

    /** Harvesters that can carry energy build the container they stand on */
    private isBuiltByHarvester(site: ConstructionSite): boolean {
        return (
            site.structureType === STRUCTURE_CONTAINER &&
            getAllHarvesters().some(
                (creep) =>
                    creep.memory.pos.roomName === this.roomName &&
                    creep.memory.pos.x === site.pos.x &&
                    creep.memory.pos.y === site.pos.y &&
                    creep.getActiveBodyparts(CARRY) > 0,
            )
        )
    }

    public getRepairers(): LogisticsCreep[] {
        return getLogisticsCreeps({ room: this.room, preference: TASK_REPAIRING })
    }

    public getWorkers(): LogisticsCreep[] {
        return getLogisticsCreeps({ room: this.room })
    }

    public getHaulers(): Creep[] {
        return getCreeps('remote-hauler').filter(
            (creep: Creep) => (creep.memory as RemoteHaulerMemory).remote === this.roomName,
        )
    }

    /** Ticks for a hauler to go from the base's storage to the source and back */
    haulerRoundTripTicks(sourceId: Id<Source>): number {
        const path = getMinePaths(this.roomName)?.[`storage:source-${this.roomName}-${sourceId}`]
        if (!path || path.length === 0) {
            return DEFAULT_HAULER_ROUND_TRIP_TIME
        }
        return 2 * path.length + HAULER_STOP_TICKS
    }

    /**
     * CARRY capacity the haulers need to keep up with the sources: the energy each source
     * produces during one round trip from the base, plus a buffer.
     * A reserved source produces 10 energy a tick, an unreserved one 5.
     */
    requiredHaulerCapacity(): number {
        if (!this.room) {
            return 0
        }
        const sourceCapacity = this.hasCapacityToReserve()
            ? SOURCE_ENERGY_CAPACITY
            : SOURCE_ENERGY_NEUTRAL_CAPACITY
        const energyPerTick = sourceCapacity / ENERGY_REGEN_TIME
        const energyPerRoundTrip = sum(
            this.room
                .find(FIND_SOURCES)
                .map((source) => energyPerTick * this.haulerRoundTripTicks(source.id)),
        )
        return Math.ceil(energyPerRoundTrip * HAULER_CAPACITY_BUFFER)
    }

    /**
     * Haulers that will still be working by the time a replacement could arrive.
     * Haulers that renew themselves always count.
     */
    private lastingHaulers(): Creep[] {
        const roundTrips = this.room
            ? this.room.find(FIND_SOURCES).map((source) => this.haulerRoundTripTicks(source.id))
            : []
        const roundTrip =
            roundTrips.length > 0 ? Math.max(...roundTrips) : DEFAULT_HAULER_ROUND_TRIP_TIME
        const travelTicks = roundTrip / 2
        return this.getHaulers().filter((hauler) => {
            if (
                (hauler.memory as RemoteHaulerMemory).autoRenew ||
                hauler.ticksToLive === undefined
            ) {
                return true
            }
            const replacementTicks = hauler.body.length * CREEP_SPAWN_TIME + travelTicks
            return hauler.ticksToLive > replacementTicks
        })
    }

    /**
     * CARRY capacity the mine is short of. Haulers need neither the roads nor the container: until
     * the roads are built they get a MOVE part for each CARRY, and they pick up dropped energy.
     */
    getHaulerShortfall(): number {
        const capacity = sum(this.lastingHaulers().map(haulerCapacity))
        return Math.max(0, this.requiredHaulerCapacity() - capacity)
    }

    /** The share of the required hauler capacity that is missing, from 0 to 1 */
    haulerShortfallRatio(): number {
        if (!this.room) {
            return 0
        }
        const required = this.requiredHaulerCapacity()
        return required > 0 ? this.getHaulerShortfall() / required : 0
    }

    /** Checks if hauler capacity matches energy production */
    public hasEnoughHaulers(): boolean {
        return this.getHaulerShortfall() === 0
    }

    /**
     * Renewing haulers the mine can do without, smallest first. They should be left to die
     * instead of being renewed, so the mine does not keep more haulers than it needs.
     */
    getSurplusHaulers(): Creep[] {
        if (!this.room) {
            return []
        }
        const haulers = this.lastingHaulers()
        let spare = sum(haulers.map(haulerCapacity)) - this.requiredHaulerCapacity()
        const surplus: Creep[] = []
        const renewing = haulers.filter((h) => (h.memory as RemoteHaulerMemory).autoRenew)
        for (const hauler of sortBy(renewing, haulerCapacity)) {
            if (haulerCapacity(hauler) > spare) {
                break
            }
            spare -= haulerCapacity(hauler)
            surplus.push(hauler)
        }
        return surplus
    }

    hasClaimSpotAvailable(): boolean {
        if (!this.room?.controller) {
            return false
        }
        if (!this.hasCapacityToReserve()) {
            return false
        }
        const totalSpots = getNonObstacleNeighbors(this.room?.controller.pos).length
        const claimerCount = this.getClaimers().length
        return totalSpots > claimerCount
    }

    /** Ticks left on our own reservation, or 0 if we do not hold it */
    controllerReservationTicksLeft(): number {
        if (!this.room || !this.controllerReserved()) {
            return 0
        }
        return this.room.controller?.reservation?.ticksToEnd ?? 0
    }

    sourceCount(): number {
        return this.room.find(FIND_SOURCES).length
    }

    public hasInvaderCore(): boolean {
        const invaderCores = this.room?.find(FIND_STRUCTURES, {
            filter: { structureType: STRUCTURE_INVADER_CORE },
        })
        return invaderCores ? invaderCores.length > 0 : false
    }
}

/**
 * Determines which owned room should manage each remote mine.
 * Assigns mines to adjacent owned rooms, preferring higher-level rooms.
 */
export class MineDecider {
    private myRooms: Room[]
    private claimCandidates?: string[]

    constructor(myRooms: Room[], claimCandidates?: string[]) {
        this.myRooms = myRooms
        this.claimCandidates = claimCandidates
    }

    static create(): MineDecider {
        return new MineDecider(findMiningBases())
    }

    /** Assigns each mine to its best adjacent owned room */
    assignMines(): void {
        const mines = this.getMines()
        for (const mine of mines) {
            Logger.info('mine-decider:assignMines', mine)
            this.addMineToMiner(mine)
        }
        for (const room of this.myRooms) {
            if (!room.memory.mines) {
                continue
            }
            room.memory.mines.sort((a, b) => {
                const sourcesA = Memory.rooms[a.name].scout?.sourceCount ?? 0
                const sourcesB = Memory.rooms[b.name].scout?.sourceCount ?? 0
                return sourcesB - sourcesA
            })
        }
    }

    /** Gets all valid mine rooms (adjacent, unowned, not enemy-mined) */
    private getMines(): string[] {
        const world = new World()
        const closest = world
            .getClosestRooms(
                this.myRooms.map((r) => r.name),
                1,
            )
            .map((r) => r.roomName)
        return closest.filter((name) => canMine(name, this.claimCandidates))
    }

    private addMineToMiner(mine: string): void {
        const exits = Game.map.describeExits(mine)
        const miners = []
        for (const room of Object.values(exits ?? {})) {
            if (!Game.rooms[room] || !isMiningBase(Game.rooms[room])) {
                continue
            }
            miners.push(room)
        }
        miners.sort(
            (a, b) =>
                (Game.rooms[b]?.controller?.progressTotal ?? 0) -
                (Game.rooms[a]?.controller?.progressTotal ?? 0),
        )
        const miner = miners[0]
        if (!Memory.rooms[miner].mines) {
            Memory.rooms[miner].mines = []
        }
        Logger.info('mine-decider:addMineToMiner', miner, mine)
        const mines = Memory.rooms[miner].mines
        mines.push({ name: mine })
    }
}

function haulerCapacity(hauler: Creep): number {
    return hauler.getActiveBodyparts(CARRY) * CARRY_CAPACITY
}
