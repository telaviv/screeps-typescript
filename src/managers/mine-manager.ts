import { SpawnManager, getSpawnManager } from 'managers/spawn-manager'
import sortBy from 'lodash/sortBy'
import sum from 'lodash/sum'

import * as Logger from 'utils/logger'
import {
    ConstructionMovement,
    getConstructionFeatures,
    getConstructionFeaturesV3,
    getConstructionFeaturesV3Type,
    getStationaryPointsMine,
} from 'construction-features'
import { HostileRecorder, dangerOfCreeps } from 'hostiles'
import { MIN_MINE_SCORE, estimateMine, findMineDistances, getMineScore } from 'mine-value'
import BuildManager from 'managers/build-manager'
import EnergySinkManager from 'managers/energy-sink-manager'
import roleAttacker, { hasHealingAttacker } from 'roles/attacker'
import { calculateBuildingDiff, setConstructionFeaturesV3 } from '../surveyor'
import { ClaimerMemory } from 'roles/claim'
import { HealerMemory } from 'roles/healer'
import { LogisticsCreep, PREFERENCE_WORKER, TASK_REPAIRING } from 'roles/logistics-constants'
import { RemoteHaulerMemory } from 'roles/remote-hauler'
import { isLasting } from 'roles/harvester'
import { DEFAULT_HAULER_ROUND_TRIP_TIME, haulerRoundTripTicks } from 'utils/mine-travel'
import { estimateHaulerLoad, getHaulerLoad } from 'energy-hauler-control'
import { getAllHarvesters, getCreeps, getLogisticsCreeps } from 'utils/creep'
import { getNonObstacleNeighbors } from 'utils/room-position'
import {
    findMyRooms,
    getConstructionSites,
    getEnergyCapacityForRCL,
    getHostileCreeps,
    getInjuredCreeps,
} from 'utils/room'
import { World } from 'utils/world'

/** Minimum reservation ticks before spawning more reservers */
const MIN_RESERVATION_TICKS = 3500
/** Below this the reservation is renewed before anything else, so that it does not run out */
const URGENT_RESERVATION_TICKS = 300
const MAX_BUILD_PARTS = 15
/** Construction progress left per WORK part that should be building */
const PROGRESS_PER_BUILD_PART = 1000
const MAX_BUILDER_COUNT = 4
/** Extra CARRY capacity to cover delays on the road */
const HAULER_CAPACITY_BUFFER = 1.2
/** Smallest hauler worth spawning, in CARRY capacity: a smaller one costs more CPU than it hauls */
export const MIN_HAULER_CAPACITY = 10 * CARRY_CAPACITY

/** Remote mining room configuration stored in memory */
export interface Mine {
    name: string
    /** The base's mine that the road to this one goes through, if it is two rooms away */
    via?: string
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
    if (scout.controllerOwner || scout.enemyThatsMining || Game.rooms[roomName]?.controller?.my) {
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

/**
 * A base opens a mine only if its spawns, and its energy haulers, would then be busy less than this
 * share of the time. Claimers take little spawn time but a lot of energy, so either can run out first.
 */
export const MAX_MINING_LOAD = 0.85
/** A mine is judged by the creeps a base makes at this level, if it is not that far yet */
const MIN_SCORED_LEVEL = 4

/** Whether an owned room is high enough to run remote mines */
export function isMiningBase(room: Room): boolean {
    return room.controller?.my === true && room.controller.level >= MIN_MINING_LEVEL
}

/** Owned rooms that run remote mines */
export function findMiningBases(): Room[] {
    return findMyRooms().filter(isMiningBase)
}

/** Takes away mines that cannot be mined any more, and opens new ones: see MineDecider */
export function assignMines(claimCandidates?: string[]): void {
    new MineDecider(findMiningBases(), claimCandidates).assignMines()
}

/** Has the bases that have the spawn time for it open another mine: see MineDecider */
export function openMines(): void {
    new MineDecider(findMiningBases()).openMines()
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
     * hold half the energy. Without sight of the mine nothing is known about its reservation.
     */
    needsReserverUrgently(): boolean {
        return (
            this.hasVision() &&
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
            const hasHarvester = getAllHarvesters().some((harvester) => {
                const { pos, source } = harvester.memory
                return (
                    source === id &&
                    pos.roomName === this.roomName &&
                    pos.x === x &&
                    pos.y === y &&
                    isLasting(harvester)
                )
            })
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
    createDefender(spawnManager: SpawnManager, capacity: number): number {
        if (this.hasOnlyInvaderCore()) {
            return roleAttacker.createCoreBuster(spawnManager, this.roomName, capacity)
        }
        const missing = this.defenderAttackPartsNeeded() - this.defenderAttackParts()
        return roleAttacker.create(spawnManager, this.roomName, capacity, Math.max(1, missing))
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
        return EnergySinkManager.canRepairNonWalls(this.room, 0.5)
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
            getConstructionSites(this.room).map((site) => site.progressTotal - site.progress),
        )
        const partsNeeded = Math.min(
            Math.ceil(progressLeft / PROGRESS_PER_BUILD_PART),
            MAX_BUILD_PARTS,
        )
        const parts = sum(builders.map((creep) => creep.getActiveBodyparts(WORK)))
        return Math.max(partsNeeded - parts, 0)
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
        return haulerRoundTripTicks(this.roomName, sourceId)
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

    /** Haulers that will still be working by the time a replacement could arrive */
    private lastingHaulers(): Creep[] {
        const roundTrips = this.room
            ? this.room.find(FIND_SOURCES).map((source) => this.haulerRoundTripTicks(source.id))
            : []
        const roundTrip =
            roundTrips.length > 0 ? Math.max(...roundTrips) : DEFAULT_HAULER_ROUND_TRIP_TIME
        const travelTicks = roundTrip / 2
        return this.getHaulers().filter((hauler) => {
            if (hauler.ticksToLive === undefined) {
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

    /**
     * CARRY capacity for a new hauler: an equal share of what the mine needs, among the fewest
     * haulers that can bring that. Each one costs CPU whatever its size. Sized to the shortfall
     * instead, a mine that once had two small haulers would replace each by a small one for ever.
     * @param most - CARRY capacity of the biggest hauler the base can make
     */
    getHaulerSize(most: number): number {
        const required = this.requiredHaulerCapacity()
        const count = Math.ceil(required / Math.max(most, 1))
        return Math.max(Math.ceil(required / Math.max(count, 1)), MIN_HAULER_CAPACITY)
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

/** A mine a base could open, and what it should be worth */
interface MineOption {
    base: Room
    name: string
    via?: string
    score: number
    /** What it adds to the base's load */
    load: BaseLoad
}

/** The share of their time that a base's spawns and energy haulers are busy */
interface BaseLoad {
    spawns: number
    haulers: number
}

function addLoads(a: BaseLoad, b: BaseLoad): BaseLoad {
    return { spawns: a.spawns + b.spawns, haulers: a.haulers + b.haulers }
}

/**
 * Decides which base runs each mine. A base keeps the mines it has. It opens a new one only if that
 * should bring enough energy for its CPU, and its spawns and energy haulers have the time. A mine is
 * next to its base, or next to a mine of its base, whose road it then shares.
 */
export class MineDecider {
    private readonly bases: Room[]
    private readonly claimCandidates?: string[]
    private readonly world = new World()

    constructor(bases: Room[], claimCandidates?: string[]) {
        this.bases = bases
        this.claimCandidates = claimCandidates
    }

    /** Takes away the mines that cannot be mined from their base any more, then opens new ones */
    assignMines(): void {
        const bases = new Set(this.bases.map(({ name }) => name))
        for (const [name, memory] of Object.entries(Memory.rooms)) {
            const mines = memory.mines ?? []
            const near = mines.filter((mine) => !mine.via && this.isMineable(mine.name))
            const far = mines.filter(
                ({ name: mine, via }) =>
                    near.some((other) => other.name === via) &&
                    this.isMineable(mine) &&
                    !this.hasBaseNextDoor(mine),
            )
            if (bases.has(name) && near.length > 0) {
                memory.mines = mines.filter((mine) => near.includes(mine) || far.includes(mine))
            } else {
                delete memory.mines
            }
        }
        this.openMines()
    }

    /**
     * Opens the mines worth it, the best first. A base without mines opens all it has the time for.
     * After that it opens one at a time, once the roads in its other mines are finished: by then it
     * shows how busy those keep its spawns and energy haulers.
     */
    openMines(): void {
        const loads = new Map<string, BaseLoad>()
        for (const base of this.bases) {
            const load = this.getLoad(base)
            if (load && this.hasFinishedMines(base)) {
                loads.set(base.name, load)
            }
        }
        const ready = this.bases.filter(({ name }) => loads.has(name))
        const hadMines = new Set(
            ready.filter(({ memory }) => memory.mines?.length).map(({ name }) => name),
        )
        const options = sortBy(
            ready.flatMap((base) => this.findOptions(base)),
            ({ score }) => -score,
        )
        for (const { base, name, via, score, load: added } of options) {
            const current = loads.get(base.name)
            if (!current || this.isMined(name)) {
                continue
            }
            const load = addLoads(current, added)
            if (Math.max(load.spawns, load.haulers) > MAX_MINING_LOAD) {
                continue
            }
            Logger.warning(
                'mine-decider:open',
                ...[base.name, name, via, score.toFixed(1)],
                ...[load.spawns.toFixed(2), load.haulers.toFixed(2)],
            )
            const mines = [...(base.memory.mines ?? []), via ? { name, via } : { name }]
            base.memory.mines = sortBy(mines, (mine) => -getSourceCount(mine.name))
            if (hadMines.has(base.name)) {
                loads.delete(base.name)
            } else {
                loads.set(base.name, load)
            }
        }
    }

    /** How busy a base is, or undefined if it has mines and that was not measured yet */
    private getLoad(base: Room): BaseLoad | undefined {
        const haulers = getHaulerLoad(base) ?? (base.memory.mines?.length ? undefined : 0)
        return haulers === undefined
            ? undefined
            : { spawns: getSpawnManager(base).getLoad(), haulers }
    }

    /** The rooms a base could mine that nobody mines yet and that would be worth it */
    private findOptions(base: Room): MineOption[] {
        const options: MineOption[] = this.findNeighbors(base.name).flatMap((name) =>
            this.makeOption(base, name),
        )
        for (const { name: via, via: isFar } of base.memory.mines ?? []) {
            if (isFar) {
                continue
            }
            for (const name of this.findNeighbors(via)) {
                if (!this.hasBaseNextDoor(name)) {
                    options.push(...this.makeOption(base, name, via))
                }
            }
        }
        return options
    }

    private makeOption(base: Room, name: string, via?: string): MineOption[] {
        if (this.isMined(name) || !this.isMineable(name)) {
            return []
        }
        const distances = findMineDistances(base.name, name, via)
        if (!distances) {
            return []
        }
        // A mine takes a while to pay off, and by then the base has grown
        const level = Math.max(base.controller?.level ?? 0, MIN_SCORED_LEVEL)
        const estimate = estimateMine(distances, getEnergyCapacityForRCL(level))
        const score = getMineScore(estimate)
        const load = {
            spawns: estimate.spawnShare / getSpawnManager(base).count(),
            haulers: estimateHaulerLoad(base, estimate.creepCost),
        }
        return score >= MIN_MINE_SCORE ? [{ base, name, via, score, load }] : []
    }

    private findNeighbors(roomName: string): string[] {
        return this.world.getClosestRooms([roomName], 1).map((info) => info.roomName)
    }

    /** Whether a room is next to a base, which is then the only one to mine it */
    private hasBaseNextDoor(roomName: string): boolean {
        const neighbors = this.findNeighbors(roomName)
        return this.bases.some(({ name }) => neighbors.includes(name))
    }

    private hasFinishedMines(base: Room): boolean {
        return (base.memory.mines ?? []).every(({ name }) => {
            const room = Game.rooms[name]
            return room && BuildManager.allRoadsBuilt(room)
        })
    }

    private isMineable(roomName: string): boolean {
        return canMine(roomName, this.claimCandidates)
    }

    private isMined(roomName: string): boolean {
        return this.bases.some(({ memory }) => memory.mines?.some(({ name }) => name === roomName))
    }
}

function getSourceCount(roomName: string): number {
    return Memory.rooms[roomName]?.scout?.sourceCount ?? 0
}

function haulerCapacity(hauler: Creep): number {
    return hauler.getActiveBodyparts(CARRY) * CARRY_CAPACITY
}
