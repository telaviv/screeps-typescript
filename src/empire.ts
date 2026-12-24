import * as Logger from 'utils/logger'
import { ENEMY_DISTANCE_BUFFER, MAX_CLAIM_DISTANCE, MAX_SAVIOR_DISTANCE } from './constants'
import { RoomDistanceInfo, World, findEnemyBaseDistance, isNearEnemyBase } from 'utils/world'
import { RoomManager, RoomTask } from 'managers/room-manager'
import WarDepartment, { SpawnWarMemory, WarMemory, WarStatus } from 'war-department'
import { findClaimCapableRooms, findMyRooms, findSpawnRooms, hasNoSpawns } from 'utils/room'
import { HostileRecorder } from 'hostiles'
import { ScoutManager } from 'managers/scout-manager'
import { assignMines, canMine, findMiningBases, openMines } from 'managers/mine-manager'

declare global {
    interface Memory {
        /** Bases that ran remote mines when mines were last assigned, sorted and joined by commas */
        miningBases?: string
    }
}
import {
    ClaimPair,
    canBeClaimCandidate,
    claimCosts,
    claimScore,
    compareClaimPairs,
    countMineSources,
    mineralBonus,
} from 'claim'
import { describeClaimTarget, getClaimTarget, getClaimTargetProblem } from 'claim-target'
import { averageOverDays } from 'managers/market-prices'
import { getConstructionFeaturesV3 } from 'construction-features'
import { isClaimBlacklisted } from 'claim-blacklist'
import { profile } from 'utils/profiling'
import { GROWN_BASE_CPU, getClaimBudget } from 'expansion-budget'

/**
 * Type guard to check if war memory indicates spawn phase.
 * @param mem - The war memory to check
 * @returns True if the war status is SPAWN
 */
const isSpawnWarMemory = (mem: WarMemory): mem is SpawnWarMemory => mem.status === WarStatus.SPAWN

declare global {
    interface Memory {
        autoclaim: boolean
    }
    namespace NodeJS {
        interface Global {
            findClaimCandidates: () => void
            checkControllerBlocked: (roomName: string) => void
            nextScoutRoom: () => void
            enableAutoClaim: () => void
            disableAutoClaim: () => void
            expansionStatus: () => void
        }
    }
}

if (Memory.autoclaim === undefined) Memory.autoclaim = false

/** Ticks between looks for another mine to open */
export const MINE_CHECK_INTERVAL = 500

/** Days of market history a candidate's mineral is priced over: all there are */
const MINERAL_PRICE_DAYS = 14

/**
 * Console command to find and display the best room claim candidate.
 * Searches for claimable rooms and outputs the best match with distance info.
 */
function findClaimCandidates(): void {
    const empire = new Empire()
    const candidates = empire.findClaimCandidates()
    console.log(`Found ${candidates.length} candidates: ${candidates.join(', ')}`)
    const pairs = empire.rankClaimPairs(candidates)
    if (pairs.length === 0) {
        console.log('no match')
        return
    }
    const show = (d: number | null) => (d === null ? `>${MAX_CLAIM_DISTANCE}` : String(d))
    const round = (n: number) => String(Math.round(n * 10) / 10)
    console.log(
        'Ranked by score: mine sources and the mineral less the costs of reach, spacing, enemies and danger',
    )
    for (const p of pairs) {
        const cost = claimCosts(p)
        console.log(
            `${p.candidate} score ${round(p.score)} = mines ${p.mineSources}` +
                ` + mineral ${round(mineralBonus(p))} (${
                    Memory.rooms[p.candidate]?.scout?.mineralType ?? 'unknown'
                })` +
                ` - reach ${round(cost.reach)} (${p.distance} from ${p.claimer})` +
                ` - spacing ${round(cost.spacing)} (own ${show(p.ownDistance)})` +
                ` - enemy ${round(cost.enemy)} (enemy ${show(p.enemyDistance)})` +
                ` - danger ${round(cost.danger)}`,
        )
    }
}

/**
 * Console command: whether another base can be claimed, the CPU budget, and the candidates.
 */
function expansionStatus(): void {
    const budget = getClaimBudget()
    const bases = Object.entries(budget.baseCpu)
        .map(([name, cpu]) => `${name} ${cpu.toFixed(1)}`)
        .join(', ')
    const projected = budget.projectedCpu.toFixed(1)
    const average = budget.averageCpu.toFixed(1)
    const mines = budget.mineCpu.toFixed(1)
    console.log(
        [
            `GCL ${Game.gcl.level}, owned rooms ${findMyRooms().length}, autoclaim ${
                Memory.autoclaim
            }`,
            `Claim allowed: ${budget.allowed} (${budget.reason})`,
            `Average CPU ${average} over ${budget.ticks} ticks, ` +
                `budget ${budget.budget.toFixed(0)} of limit ${Game.cpu.limit}`,
            `Bases, CPU without mines: ${bases}. Mines: ${mines}`,
            `Projected CPU without mines ${projected} = average ${average} - ${mines} for mines` +
                ` + ${budget.growthCpu.toFixed(1)} ` +
                `for bases to grow to ${GROWN_BASE_CPU} + ${GROWN_BASE_CPU} for the new base`,
            `Claims in progress: ${budget.claimsInProgress.join(', ') || 'none'}`,
            describeClaimTarget(),
        ].join('\n'),
    )
    findClaimCandidates()
    const later = new Empire().findCandidatesComingIntoReach()
    console.log(
        'Coming into reach when young bases reach 650 energy capacity: ' +
            (later.map((r) => `${r.candidate} (${r.distance} from ${r.base})`).join(', ') ||
                'none'),
    )
}

/**
 * Console command to check if a room's controller is blocked and show why.
 * Useful for debugging claim candidate filtering.
 */
function checkControllerBlocked(roomName: string): void {
    const room = Game.rooms[roomName]
    if (!room) {
        console.log(`No vision for ${roomName}`)
        return
    }
    if (!room.controller) {
        console.log(`${roomName} has no controller`)
        return
    }

    const scoutMemory = Memory.rooms[roomName]?.scout
    console.log(`=== Controller Accessibility for ${roomName} ===`)
    console.log(`Scout memory exists: ${!!scoutMemory}`)
    console.log(`Scout says blocked: ${scoutMemory?.controllerBlocked ?? 'unknown'}`)
    console.log(`Controller at: (${room.controller.pos.x}, ${room.controller.pos.y})`)

    // Force re-scan with current code
    ScoutManager.create().run()

    const updatedMemory = Memory.rooms[roomName]?.scout
    console.log(`After rescan - blocked: ${updatedMemory?.controllerBlocked ?? 'unknown'}`)
}

/**
 * Console command to display the next room to scout.
 */
function nextScoutRoom(): void {
    const scout = ScoutManager.create().findNextRoomToScout()
    if (scout) {
        console.log(`scout: ${scout}`)
    } else {
        console.log('no scout')
    }
}

/**
 * Console command to enable automatic room claiming.
 */
function enableAutoClaim(): void {
    Memory.autoclaim = true
}

/**
 * Console command to disable automatic room claiming.
 */
function disableAutoClaim(): void {
    Memory.autoclaim = false
}

global.findClaimCandidates = findClaimCandidates
global.expansionStatus = expansionStatus
global.checkControllerBlocked = checkControllerBlocked
global.nextScoutRoom = nextScoutRoom
global.enableAutoClaim = enableAutoClaim
global.disableAutoClaim = disableAutoClaim

/**
 * Finds the best nearby owned room that can assist with operations.
 * Prioritizes by distance, then by controller progress.
 * @param roomName - The target room to find assistance for
 * @param distance - Maximum search distance
 * @param opts - Optional filter function for candidate rooms
 * @returns The best candidate room or null if none found
 */
function getBestNearbyRoom(
    roomName: string,
    distance: number,
    opts?: { filter: (info: RoomDistanceInfo) => boolean },
): Room | null {
    const world = new World()
    const closestRooms = world.getClosestRooms([roomName], distance)
    if (closestRooms.length === 0) return null
    let candidates = closestRooms.filter(
        ({ roomName: rn }) =>
            Game.rooms[rn]?.controller?.my &&
            !hasNoSpawns(Game.rooms[rn]) &&
            new WarDepartment(Game.rooms[rn]).status === WarStatus.NONE,
    )
    if (opts?.filter) {
        candidates = candidates.filter(opts.filter)
    }
    if (candidates.length === 0) return null
    candidates.sort(({ roomName: ar, distance: ad }, { roomName: br, distance: bd }) => {
        const roomA = Game.rooms[ar]
        const roomB = Game.rooms[br]
        if (ad !== bd) return ad - bd
        return (
            (roomB.controller?.progressTotal ?? Infinity) -
            (roomA.controller?.progressTotal ?? Infinity)
        )
    })
    return Game.rooms[candidates[0].roomName]
}

/**
 * Manages empire-wide operations across all owned rooms.
 * Handles auto-claiming, savior assignments, and war coordination.
 */
export default class Empire {
    /** All rooms owned by the player */
    private rooms: Room[]

    constructor() {
        this.rooms = findMyRooms()
    }

    /**
     * Reassigns mines when the bases that can run them change, as when a base reaches
     * MIN_MINING_LEVEL and can take on the mines next to it.
     */
    private updateMiningBases(): void {
        const bases = findMiningBases()
            .map((room) => room.name)
            .sort()
            .join(',')
        if (Memory.miningBases === bases) {
            return
        }
        Logger.warning('empire:mining-bases:changed', Memory.miningBases, bases)
        Memory.miningBases = bases
        assignMines()
    }

    /** Opens, swaps and closes mines, to make the best use of CPU and spawn time */
    private openMines(): void {
        if (Memory.miningEnabled && Game.time % MINE_CHECK_INTERVAL === 0) {
            openMines()
        }
    }

    /**
     * Executes per-tick empire management.
     * Manages savior assignments, auto-claiming, and war department updates.
     */
    @profile
    public run(): void {
        this.clearSaviors()
        this.findSaviors()
        this.updateMiningBases()
        this.openMines()

        if (Memory.autoclaim) {
            this.autoClaim()
        }

        // Track war statuses before update to detect claim completion
        const previousWarStatuses = new Map<string, WarStatus>()
        for (const room of this.rooms) {
            const warDepartment = new WarDepartment(room)
            previousWarStatuses.set(room.name, warDepartment.status)
        }

        // Update war departments
        for (const room of this.rooms) {
            const warDepartment = new WarDepartment(room)
            warDepartment.update()
        }

        // Check if any room transitioned from CLAIM or ATTACK to SPAWN (we took the room)
        for (const room of this.rooms) {
            const previousStatus = previousWarStatuses.get(room.name)
            const warDepartment = new WarDepartment(room)
            const currentStatus = warDepartment.status

            const tookRoom =
                previousStatus === WarStatus.CLAIM || previousStatus === WarStatus.ATTACK
            if (tookRoom && currentStatus === WarStatus.SPAWN) {
                Logger.warning(
                    'empire:run: Room claimed successfully, auto-assigning mines',
                    warDepartment.target,
                )
                assignMines()
                break // Only need to assign once
            }
        }
    }

    /**
     * Automatically claims new rooms when GCL allows and the CPU budget has room for another
     * base (see getClaimBudget). Claims the room chosen from the console, if any (see
     * claim-target), else the best room scouted so far, without waiting for scouting to finish:
     * scout data expires, so scouting is never done for good.
     */
    @profile
    autoClaim(): void {
        if (Game.gcl.level <= findMyRooms().length) return
        const budget = getClaimBudget()
        if (!budget.allowed) {
            Logger.info('empire:autoclaim:over-budget', budget.reason)
            return
        }
        const target = getClaimTarget()
        const problem = target ? getClaimTargetProblem(target) : null
        if (problem) {
            Logger.info('empire:autoclaim:target-waits', target, problem)
            return
        }
        const candidates = target ? [target] : this.findClaimCandidates()
        if (candidates.length === 0) return

        const tasks = RoomManager.getAllClaimTasks()

        const match = this.findBestClaimPair(candidates)
        if (!match) {
            Logger.error(`empire:autoclaim: no claimer found for ${JSON.stringify(candidates)}`)
            return
        }
        const { candidate, claimer: claimerName } = match

        const claimer = Game.rooms[claimerName]
        if (!claimer) {
            Logger.warning(`empire:autoclaim: no vision for ${claimerName}`)
            return
        }
        if (tasks.some((task) => task.data.name === candidate)) return
        for (const r of this.rooms) {
            if (r.memory.war?.target === candidate) return
        }
        if ((claimer.memory.war?.status ?? WarStatus.NONE) !== WarStatus.NONE) return

        Logger.warning(`empire:autoclaim:addClaimRoomTask ${claimerName} for ${candidate}`)
        new RoomManager(claimer).addClaimRoomTask(candidate)
    }

    /**
     * Gets the list of rooms currently being claimed.
     * @returns Array of room names that are active claim targets
     */
    getRoomsBeingClaimed(): string[] {
        return this.rooms
            .map((room) => room.memory.war?.target)
            .filter((roomName) => roomName !== undefined)
    }

    /**
     * Finds rooms that are valid candidates for claiming.
     * Filters by distance, construction features, and enemy proximity.
     * @param bases - Rooms to measure reach from: by default those that can launch a claim
     * @returns Array of room names sorted by distance
     */
    @profile
    findClaimCandidates(bases = findClaimCapableRooms().map((room) => room.name)): string[] {
        const world = new World()
        const closestRooms = world.getClosestRooms(bases, MAX_CLAIM_DISTANCE)
        if (closestRooms.length === 0) return []
        const candidates = closestRooms.filter(({ roomName }) => {
            if (!Memory.rooms[roomName] || isClaimBlacklisted(roomName)) return false
            if (Game.rooms[roomName]?.controller?.my) return false
            const constructionFeaturesV3 = getConstructionFeaturesV3(roomName)
            if (!constructionFeaturesV3 || constructionFeaturesV3.type !== 'base') return false
            const { features } = constructionFeaturesV3
            if (!features || !canBeClaimCandidate(Memory.rooms[roomName])) return false
            return !isNearEnemyBase(roomName, ENEMY_DISTANCE_BUFFER)
        })
        candidates.sort(({ distance: a }, { distance: b }) => a - b)
        return candidates.map(({ roomName }) => roomName)
    }

    /**
     * Claim candidates that are in reach only of our young bases, those that cannot launch a
     * claim yet, with the nearest young base: they become candidates as that base grows.
     */
    findCandidatesComingIntoReach(): { candidate: string; base: string; distance: number }[] {
        const claimers = new Set(findClaimCapableRooms().map((room) => room.name))
        const ownRooms = this.rooms.map((room) => room.name)
        const youngBases = ownRooms.filter((name) => !claimers.has(name))
        if (youngBases.length === 0) return []
        const inReach = new Set(this.findClaimCandidates())
        const world = new World()
        const later: { candidate: string; base: string; distance: number }[] = []
        for (const candidate of this.findClaimCandidates(ownRooms)) {
            if (inReach.has(candidate)) continue
            const nearest = world.getClosestRoom(candidate, youngBases, MAX_CLAIM_DISTANCE)
            if (!nearest) continue
            later.push({ candidate, base: nearest.roomName, distance: nearest.distance })
        }
        return later
    }

    /**
     * Finds the best pairing of a claim candidate with a claimer room (see rankClaimPairs).
     * @param candidates - Array of potential rooms to claim
     * @returns The best candidate-claimer pair or null if none found
     */
    findBestClaimPair(candidates: string[]): ClaimPair | null {
        return this.rankClaimPairs(candidates)[0] ?? null
    }

    /**
     * Pairs each claim candidate with its nearest claimer room and ranks the pairs with
     * compareClaimPairs.
     * @param candidates - Array of potential rooms to claim
     */
    rankClaimPairs(candidates: string[]): ClaimPair[] {
        const world = new World()
        const claimers = findSpawnRooms()
            .filter((room) => room.energyCapacityAvailable >= 650)
            .map((room) => room.name)
        const myRooms = findMyRooms().map((room) => room.name)
        const pairs: ClaimPair[] = []
        for (const candidate of candidates) {
            const ri = world.getClosestRoom(candidate, claimers, MAX_CLAIM_DISTANCE)
            if (!ri) continue
            const ownDistance =
                world.getClosestRoom(candidate, myRooms, MAX_CLAIM_DISTANCE)?.distance ?? null
            const mineral = Memory.rooms[candidate]?.scout?.mineralType
            const figures = {
                distance: ri.distance,
                danger: HostileRecorder.getDangerLevel(candidate),
                ownDistance,
                enemyDistance: findEnemyBaseDistance(candidate, MAX_CLAIM_DISTANCE),
                mineSources: countMineSources(candidate, (room) => canMine(room, candidates)),
                mineralPrice: mineral ? averageOverDays(mineral, MINERAL_PRICE_DAYS) : null,
            }
            pairs.push({
                candidate,
                claimer: ri.roomName,
                ...figures,
                score: claimScore(figures),
            })
        }
        pairs.sort((a, b) =>
            compareClaimPairs(a, b, (name) => Game.rooms[name].energyCapacityAvailable),
        )
        return pairs
    }

    /**
     * Assigns savior rooms to owned rooms that have lost their spawns.
     * Finds nearby rooms to send assistance for reconstruction.
     */
    private findSaviors(): void {
        for (const room of this.rooms) {
            const spawns = room.find(FIND_MY_SPAWNS)
            if (spawns.length > 0) {
                continue
            }
            if (Object.values(Memory.rooms).some((r) => r.war?.target === room.name)) {
                continue
            }
            const savior = getBestNearbyRoom(room.name, MAX_SAVIOR_DISTANCE)
            if (!savior) {
                Logger.info(`empire:find-saviors:not-found: no savior found for ${room.name}`)
                continue
            }
            const warDepartment = new WarDepartment(savior)
            warDepartment.saveRoom(room.name)
        }
    }

    /**
     * Cancels savior operations for rooms that are no longer owned or have hostiles.
     */
    private clearSaviors(): void {
        for (const room of this.rooms) {
            const warDepartment = new WarDepartment(room)
            if (
                warDepartment.status === WarStatus.SPAWN &&
                isSpawnWarMemory(room.memory.war) &&
                room.memory.war.type === 'savior' &&
                ((warDepartment.targetRoom?.controller &&
                    !warDepartment.targetRoom?.controller.my) ||
                    warDepartment.hasHostiles())
            ) {
                warDepartment.cancelWar()
            }
        }
    }

    /**
     * Collects all room tasks from the empire.
     * @returns Array of all tasks across all owned rooms
     */
    public getRoomTasks(): RoomTask[] {
        const tasks: RoomTask[] = []
        for (const room of this.rooms) {
            if (room.memory.tasks) {
                tasks.push(...room.memory.tasks)
            }
        }
        return tasks
    }
}
