import * as Logger from 'utils/logger'
import { ATTACKERS_COUNT } from 'spawn/strategy/constants'
import {
    ConstructionMovement,
    getConstructionFeatures,
    getConstructionFeaturesV3,
    getConstructionFeaturesV3Type,
} from 'construction-features'
import { HostileRecorder } from 'hostiles'
import SourcesManager from './sources-manager'
import { calculateBuildingDiff, setConstructionFeaturesV3 } from '../surveyor'
import { ClaimerMemory } from 'roles/claim'
import { HealerMemory } from 'roles/healer'
import { RemoteHaulerMemory } from 'roles/remote-hauler'
import { getCreeps, getLogisticsCreeps } from 'utils/creep'
import { getNonObstacleNeighbors } from 'utils/room-position'
import { findMyRooms, getHostileCreeps, getInjuredCreeps, getMyConstructionSites } from 'utils/room'
import { World } from 'utils/world'

/** Minimum reservation ticks before spawning more reservers */
const MIN_RESERVATION_TICKS = 3500
const MIN_BUILD_PARTS = 15
const MAX_BUILDER_COUNT = 4
/** Estimated round-trip time for haulers to remote mines */
const HAULER_ROUND_TRIP_TIME = 100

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

/** Recalculates and assigns remote mines to their nearest owned room */
export function assignMines(claimCandidates?: string[]): void {
    clearMines()
    const mineDecider = new MineDecider(findMyRooms(), claimCandidates)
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

/**
 * Manages a remote mining room.
 * Tracks harvester, hauler, and reserver needs for the mine.
 */
export class MineManager {
    private roomName: string
    /** The owned room responsible for this mine */
    private minee: Room
    private sourcesManager: SourcesManager | null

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
        this.sourcesManager = Game.rooms[roomName] ? new SourcesManager(Game.rooms[roomName]) : null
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
            (this.hasCapacityToReserve() &&
                (!this.controllerReserved() ||
                    (this.controllerReservationTicksLeft() < MIN_RESERVATION_TICKS &&
                        !this.hasEnoughReservers()))) ||
            (this.needsProtection() && !this.hasEnoughDefenders()) ||
            !this.hasEnoughConstructionParts() ||
            !this.hasEnoughHarvesters() ||
            !this.hasEnoughHaulers() ||
            this.hasMovementDiff()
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
        if (!this.sourcesManager) {
            return true
        }
        return this.sourcesManager.hasAllContainerHarvesters()
    }

    hasAnyHarvester(): boolean {
        if (!this.sourcesManager) {
            return false
        }
        return this.sourcesManager.hasAHarvester()
    }

    needsHealer(): boolean {
        if (!this.room) {
            return false
        }
        const injured = getInjuredCreeps(this.room)
        const healers = getCreeps('healer').filter(
            (creep: Creep) => (creep.memory as HealerMemory).roomName === this.roomName,
        )
        return healers.length === 0 && injured.length > 0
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

    hasEnoughDefenders(): boolean {
        return this.getDefenders().length >= ATTACKERS_COUNT
    }

    getDefenders(): Creep[] {
        const mineeClaimers = getCreeps('attack', this.minee).filter(
            (creep: Creep) => (creep.memory as ClaimerMemory).roomName === this.roomName,
        )
        if (!this.room) {
            return mineeClaimers
        }
        const minerClaimers = getCreeps('attack', this.room).filter(
            (creep: Creep) => (creep.memory as ClaimerMemory).roomName === this.roomName,
        )
        return minerClaimers
    }

    public needsProtection(): boolean {
        // Check recorded hostile data first — works even without vision
        if (Memory.rooms[this.roomName]?.hostiles) {
            const dangerLevel = new HostileRecorder(this.roomName).dangerLevel()
            if (dangerLevel > 0) {
                return true
            }
        }
        if (!this.room) {
            return false
        }
        return this.hasHostiles()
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
        if (!this.room) {
            return true
        }

        if (this.constructionFinished()) {
            return true
        }
        const builders = this.getWorkers()
        if (builders.length >= MAX_BUILDER_COUNT) {
            return true
        }
        const constructionParts = builders.reduce(
            (acc: number, creep: Creep) => acc + creep.getActiveBodyparts(WORK),
            0,
        )
        return constructionParts >= MIN_BUILD_PARTS
    }

    public getWorkers(): Creep[] {
        return getLogisticsCreeps({ room: this.room })
    }

    public getHaulers(): Creep[] {
        return getCreeps('remote-hauler').filter(
            (creep: Creep) => (creep.memory as RemoteHaulerMemory).remote === this.roomName,
        )
    }

    /**
     * Checks if hauler capacity matches energy production.
     * Reserved rooms produce 10 energy/tick, unreserved produce 5.
     * Uses 1.5x buffer to account for pathing delays, congestion, and spikes.
     */
    public hasEnoughHaulers(): boolean {
        if (!this.constructionFinished()) {
            return true
        }

        const energyProducedPerRoundTrip =
            this.sourceCount() * (this.hasCapacityToReserve() ? 10 : 5) * HAULER_ROUND_TRIP_TIME
        let haulerCapacity = 0
        for (const hauler of this.getHaulers()) {
            haulerCapacity += hauler.getActiveBodyparts(CARRY) * CARRY_CAPACITY
        }

        // Increase the capacity requirement to account for slack/buffer
        return haulerCapacity >= 1.5 * energyProducedPerRoundTrip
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

    constructionFinished(): boolean {
        const room = this.room
        if (!room || (this.hasCapacityToReserve() && !this.controllerReserved())) {
            return false
        }
        const sites = getMyConstructionSites(room)
        return sites.length === 0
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
        return new MineDecider(findMyRooms())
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
            if (!Game.rooms[room] || !Game.rooms[room].controller?.my) {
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
