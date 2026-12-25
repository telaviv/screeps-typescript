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
import {
    MIN_MINE_SCORE,
    MineEstimate,
    estimateMine,
    findMineDistances,
    findMineRoute,
    getMineDistances,
    getMineScore,
    getNetAfterSetup,
} from 'mine-value'
import { MIN_CPU_TICKS, getCpuUse } from 'cpu-budget'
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
import { calculateBodyCost, getAllHarvesters, getCreeps, getLogisticsCreeps } from 'utils/creep'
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
/**
 * Mines are opened only while this much CPU of the budget stays free, and closed only once the
 * average is over it, so that a mine just closed is not opened again. It is what two mines use.
 */
export const SPARE_MINE_CPU = 3
/** A mine is judged by the creeps a base makes at this level, if it is not that far yet */
const MIN_SCORED_LEVEL = 4
/** A room to claim is judged by the mines it could run at this level */
const CLAIM_SCORED_LEVEL = 7
/** Share of its time one spawn takes to make the creeps of a base itself, without mines */
const BASE_SPAWN_SHARE = 0.35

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

/** Opens, swaps and closes mines, to make the best use of CPU and spawn time: see MineDecider */
export function openMines(): void {
    new MineDecider(findMiningBases()).openMines()
}

/** Energy a tick our mines would bring more if we claimed a room: see MineDecider */
export function estimateClaimGain(roomName: string): ClaimGain {
    return new MineDecider(findMyRooms()).estimateClaimGain(roomName)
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

    /**
     * How many more WORK parts should be building, based on how much is left to build. That counts all
     * of the road still missing, as its construction sites are placed one at a time.
     */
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
        const siteWork = sum(
            getConstructionSites(this.room).map((site) => site.progressTotal - site.progress),
        )
        const roadWork = BuildManager.allRoadsBuilt(this.room)
            ? 0
            : BuildManager.get(this.room)?.getMissingRoadWork() ?? 0
        const partsNeeded = Math.min(
            Math.ceil((siteWork + roadWork) / PROGRESS_PER_BUILD_PART),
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

/** A mine a base has or could open, and what it should be worth */
interface ValuedMine {
    base: Room
    name: string
    via?: string
    /** Energy a tick it should bring, less what is still to be built for it */
    net: number
    /** The same for each CPU it takes */
    score: number
    /** CPU to count for it: for an open mine what it uses, if that is more than it should */
    cpu: number
    /** What it adds to the base's load */
    load: BaseLoad
}

/** What claiming a room would add to our mines */
export interface ClaimGain {
    /** Energy a tick the new base's mines bring, less what the room brings as a mine of ours now */
    net: number
    /** The mines the new base would run that we do not have yet, the best first */
    mines: string[]
}

/** The share of their time that a base's spawns and energy haulers are busy */
interface BaseLoad {
    spawns: number
    haulers: number
}

function addLoads(a: BaseLoad, b: BaseLoad): BaseLoad {
    return { spawns: a.spawns + b.spawns, haulers: a.haulers + b.haulers }
}

/** A base's load without some of its mines. Those of other bases make no difference to it */
function loadWithout(load: BaseLoad, base: Room, mines: ValuedMine[]): BaseLoad {
    const own = mines.filter((mine) => mine.base === base)
    return {
        spawns: load.spawns - sum(own.map((mine) => mine.load.spawns)),
        haulers: load.haulers - sum(own.map((mine) => mine.load.haulers)),
    }
}

/**
 * What upgraders beyond the first take, and the haulers that feed them. A mine goes before those:
 * they can still come once it is open, but it would never open if they kept the base busy.
 */
function getExtraUpgradingLoad(base: Room): BaseLoad {
    const extra = ['static-upgrader', 'controller-hauler'].flatMap((role) =>
        getCreeps(role, base).slice(1),
    )
    const bodies = extra.map(({ body }) => body.map(({ type }) => type))
    const spawnTicks = sum(bodies.map((parts) => parts.length)) * CREEP_SPAWN_TIME
    return {
        spawns: spawnTicks / CREEP_LIFE_TIME / getSpawnManager(base).count(),
        haulers: estimateHaulerLoad(base, sum(bodies.map(calculateBodyCost)) / CREEP_LIFE_TIME),
    }
}

function isOverloaded({ spawns, haulers }: BaseLoad): boolean {
    return Math.max(spawns, haulers) > MAX_MINING_LOAD
}

/**
 * Decides which base runs each mine. A mine is next to its base, or next to a mine of its base,
 * whose road it then shares. One is opened if it should bring enough energy for its CPU, the
 * empire has that CPU, and the base's spawns and energy haulers have the time. If one of those is
 * short, it takes the place of the worst mines, as long as it brings more energy than they do, for
 * all of them and for each CPU. When the CPU goes over the budget, the worst mine of all is closed.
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
     * shows how busy those keep its spawns and energy haulers. Mines are swapped, or closed for
     * their CPU, one at a time too: it takes a while to show what that does.
     */
    openMines(): void {
        const cpu = getCpuUse()
        const hasCpuHistory = cpu.ticks >= MIN_CPU_TICKS
        const open = this.bases.flatMap((base) => this.findOpenMines(base, cpu.mines))
        if (hasCpuHistory && cpu.lasting > cpu.budget) {
            const worst = this.findWorst(open)
            if (worst) {
                this.close(worst, `CPU ${cpu.lasting.toFixed(1)}`)
            }
            return
        }
        // Mines that are still being set up will use more
        const growth = sum(open.map((mine) => mine.cpu - (cpu.mines[mine.name] ?? 0)))
        let freeCpu = hasCpuHistory
            ? cpu.budget - SPARE_MINE_CPU - cpu.lasting - growth
            : Number.POSITIVE_INFINITY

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
        let hasSwapped = false
        for (const option of options) {
            const { base, name, via, score } = option
            const current = loads.get(base.name)
            if (!current || this.isMined(name)) {
                continue
            }
            const replaced = this.findReplaced(option, current, freeCpu, open)
            if (!replaced || (replaced.length > 0 && hasSwapped)) {
                continue
            }
            for (const mine of replaced) {
                this.close(mine, `for ${name}`)
                hasSwapped = true
                freeCpu += mine.cpu
                loads.delete(mine.base.name)
            }
            const load = loadWithout(addLoads(current, option.load), base, replaced)
            Logger.warning(
                'mine-decider:open',
                ...[base.name, name, via, score.toFixed(1)],
                ...[load.spawns.toFixed(2), load.haulers.toFixed(2)],
            )
            const mines = [...(base.memory.mines ?? []), via ? { name, via } : { name }]
            base.memory.mines = sortBy(mines, (mine) => -getSourceCount(mine.name))
            freeCpu -= option.cpu
            if (hadMines.has(base.name)) {
                loads.delete(base.name)
            } else {
                loads.set(base.name, load)
            }
        }
    }

    /**
     * What claiming a room would add to our mines, once it is at CLAIM_SCORED_LEVEL. It takes the
     * mines worth it, the best first, next to it or two rooms away, until its spawns have no time
     * for more. Those we mine already add nothing. Rooms that could be claimed too count as mines,
     * since we claim one at a time.
     */
    estimateClaimGain(roomName: string): ClaimGain {
        const capacity = getEnergyCapacityForRCL(CLAIM_SCORED_LEVEL)
        const canOpen = (name: string) => name !== roomName && canMine(name) && !this.isMined(name)
        const nextDoor = this.findNeighbors(roomName)
        const near = nextDoor.filter(canOpen)
        // The rooms two away, each with the mines its road could go through
        const far = new Map<string, string[]>()
        for (const via of near) {
            for (const name of this.findNeighbors(via)) {
                if (!nextDoor.includes(name) && canOpen(name) && !this.hasBaseNextDoor(name)) {
                    far.set(name, [...(far.get(name) ?? []), via])
                }
            }
        }
        const options = [...near.map((name) => ({ name, via: [] as string[] }))]
        far.forEach((via, name) => options.push({ name, via }))
        const mines = options.flatMap(({ name, via }) => {
            const distances = findMineDistances(roomName, name, via)
            const estimate = distances && estimateMine(distances, capacity)
            return estimate && getMineScore(estimate) >= MIN_MINE_SCORE ? [{ name, estimate }] : []
        })

        const spawns = CONTROLLER_STRUCTURES[STRUCTURE_SPAWN][CLAIM_SCORED_LEVEL]
        let load = BASE_SPAWN_SHARE / spawns
        const opened = sortBy(mines, ({ estimate }) => -getMineScore(estimate)).filter(
            ({ estimate }) => {
                const added = estimate.spawnShare / spawns
                if (load + added > MAX_MINING_LOAD) {
                    return false
                }
                load += added
                return true
            },
        )
        const lost = this.isMined(roomName) ? getMineDistances(roomName) : []
        return {
            net:
                sum(opened.map(({ estimate }) => estimate.net)) -
                (lost.length > 0 ? estimateMine(lost, capacity).net : 0),
            mines: opened.map(({ name }) => name),
        }
    }

    /**
     * The mines that a new one would take the place of, the worst ones: none if there is room for it
     * as it is. Null if it would not bring more energy than those, or less for each CPU than one.
     */
    private findReplaced(
        option: ValuedMine,
        current: BaseLoad,
        freeCpu: number,
        open: ValuedMine[],
    ): ValuedMine[] | null {
        const replaced: ValuedMine[] = []
        const added = addLoads(current, option.load)
        let load = added
        let cpu = freeCpu - option.cpu
        while (isOverloaded(load) || cpu < 0) {
            const others = open.filter(
                ({ base, name }) =>
                    name !== option.via && (!isOverloaded(load) || base === option.base),
            )
            const worst = this.findWorst(others, replaced)
            if (!worst || worst.score >= option.score) {
                return null
            }
            replaced.push(worst)
            if (sum(replaced.map(({ net }) => net)) >= option.net) {
                return null
            }
            cpu += worst.cpu
            load = loadWithout(added, option.base, replaced)
        }
        return replaced
    }

    /**
     * The open mine that brings the least energy for its CPU, of those that no road to another mine
     * goes through
     * @param closed - Mines to leave out, as if they were closed already
     */
    private findWorst(mines: ValuedMine[], closed: ValuedMine[] = []): ValuedMine | undefined {
        const isOpen = (name: string) =>
            this.isMined(name) && !closed.some((mine) => mine.name === name)
        const candidates = mines.filter(
            ({ base, name }) =>
                isOpen(name) &&
                !base.memory.mines?.some((mine) => mine.via === name && isOpen(mine.name)),
        )
        return sortBy(candidates, ({ score }) => score)[0]
    }

    /** Its creeps go on working there until they die, but are not replaced */
    private close({ base, name, score }: ValuedMine, reason: string): void {
        Logger.warning('mine-decider:close', base.name, name, score.toFixed(1), reason)
        const mines = (base.memory.mines ?? []).filter((mine) => mine.name !== name)
        if (mines.length > 0) {
            base.memory.mines = mines
        } else {
            delete base.memory.mines
        }
    }

    /** The mines a base has, but for those whose roads are not planned yet */
    private findOpenMines(base: Room, cpuUse: Record<string, number>): ValuedMine[] {
        return (base.memory.mines ?? []).flatMap(({ name, via }) => {
            const distances = getMineDistances(name)
            if (distances.length === 0) {
                return []
            }
            const mine = this.value(base, name, via, this.estimate(base, distances))
            return [{ ...mine, cpu: Math.max(mine.cpu, cpuUse[name] ?? 0) }]
        })
    }

    /**
     * How busy a base is without its extra upgraders, or undefined if it has mines and that was not
     * measured yet
     */
    private getLoad(base: Room): BaseLoad | undefined {
        const haulers = getHaulerLoad(base) ?? (base.memory.mines?.length ? undefined : 0)
        if (haulers === undefined) {
            return undefined
        }
        const extra = getExtraUpgradingLoad(base)
        return {
            spawns: getSpawnManager(base).getLoad() - extra.spawns,
            haulers: haulers - extra.haulers,
        }
    }

    /** The rooms a base could mine that nobody mines yet and that would be worth it */
    private findOptions(base: Room): ValuedMine[] {
        const options: ValuedMine[] = this.findNeighbors(base.name).flatMap((name) =>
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

    private makeOption(base: Room, name: string, via?: string): ValuedMine[] {
        if (this.isMined(name) || !this.isMineable(name)) {
            return []
        }
        const route = findMineRoute(base.name, name, via)
        if (!route) {
            return []
        }
        const estimate = this.estimate(base, route.distances)
        // What is built for it is paid once, so that only counts to choose between mines
        return getMineScore(estimate) >= MIN_MINE_SCORE
            ? [this.value(base, name, via, estimate, route.setupCost)]
            : []
    }

    /** What a mine should bring a base. That takes a while to pay off: by then the base has grown */
    private estimate(base: Room, distances: number[]): MineEstimate {
        const level = Math.max(base.controller?.level ?? 0, MIN_SCORED_LEVEL)
        return estimateMine(distances, getEnergyCapacityForRCL(level))
    }

    private value(
        base: Room,
        name: string,
        via: string | undefined,
        estimate: MineEstimate,
        setupCost = 0,
    ): ValuedMine {
        return {
            base,
            name,
            via,
            net: getNetAfterSetup(estimate, setupCost),
            score: getMineScore(estimate, setupCost),
            cpu: estimate.cpu,
            load: {
                spawns: estimate.spawnShare / getSpawnManager(base).count(),
                haulers: estimateHaulerLoad(base, estimate.creepCost),
            },
        }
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
