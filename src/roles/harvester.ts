/* eslint-disable import/no-named-as-default-member */

import { SpawnManager } from 'managers/spawn-manager'
import * as Logger from 'utils/logger'

import BuildManager from 'managers/build-manager'
import { MinePathEntry, getMinePaths } from 'construction-features'
import PickupRunner, { addPickupTask } from 'tasks/pickup'
import { ResourceCreep, ResourceCreepMemory } from 'tasks/types'
import WithdrawRunner, { addWithdrawTask } from 'tasks/withdraw'
import { byPartCount, fromBodyPlan, planCost } from 'utils/parts'
import { hasNoEnergy, isFullOfEnergy } from 'utils/energy-harvesting'
import { FlatRoomPosition } from 'types'
import { ROAD_STUCK_THRESHOLD } from '../constants'
import { getContainerAt } from 'utils/room-position'
import { isPickupTask } from 'tasks/pickup/utils'
import { isWithdrawTask } from 'tasks/withdraw/utils'
import { getSourcePathKey } from 'utils/mine-travel'
import { isHeldUp } from 'utils/deadlock'
import { moveAlongFixedPath, moveToRoom } from 'utils/travel'
import { moveToStationaryPoint } from 'utils/creep'
import { parkOffRoad } from 'utils/parking'
import { profile } from 'utils/profiling'
import { spawnCreep } from 'utils/spawn'

/** Maximum WORK parts for harvest tick calculation */
const MAX_WORK_PARTS = 5

const ROLE = 'harvester'

/** Replacements are sent this long before a harvester dies, to cover spawning and travel */
const REPLACEMENT_TICKS = 150

/**
 * How close to its spot a replacement waits. All tiles next to the spot can be roads, for the
 * haulers that come to its container, so it may stay one further away.
 */
const WAITING_RANGE = 2

/** How close to its spot it leaves the mine's road, to go around haulers at the container */
const SEARCH_RANGE = 2

/** Body plans for harvesters, sorted from largest to smallest */
const BODY_PLANS = [
    { [MOVE]: 11, [WORK]: 11, [CARRY]: 1 },
    { [MOVE]: 10, [WORK]: 10, [CARRY]: 1 },
    { [MOVE]: 9, [WORK]: 9, [CARRY]: 1 },
    { [MOVE]: 8, [WORK]: 8, [CARRY]: 1 },
    { [MOVE]: 7, [WORK]: 7, [CARRY]: 1 },
    { [MOVE]: 6, [WORK]: 6, [CARRY]: 1 },
    { [MOVE]: 6, [WORK]: 6 },
    { [MOVE]: 5, [WORK]: 5 },
    { [MOVE]: 4, [WORK]: 4 },
    { [MOVE]: 3, [WORK]: 3 },
    { [MOVE]: 2, [WORK]: 2 },
    { [MOVE]: 1, [WORK]: 1 },
]

/**
 * Body plans for a mine's harvesters: from 3 WORK up they all have a CARRY part, to repair the
 * container they stand on. It decays five times faster than one in a base, which also has others
 * to repair it.
 */
const MINE_BODY_PLANS = BODY_PLANS.map((plan) => (plan[WORK] >= 3 ? { ...plan, [CARRY]: 1 } : plan))

/** Harvester creep with typed memory */
export interface Harvester extends ResourceCreep {
    memory: HarvesterMemory
}

/** Memory structure for harvester creeps */
interface HarvesterMemory extends ResourceCreepMemory {
    role: 'harvester'
    pos: FlatRoomPosition
    source: Id<Source>
}

/** Whether the harvester does not need a replacement yet. A spawning one has no ticksToLive. */
export function isLasting(harvester: Creep): boolean {
    const { ticksToLive = Infinity } = harvester
    return ticksToLive > REPLACEMENT_TICKS && ticksToLive > getReplacementTicks(harvester)
}

/** Ticks to spawn a replacement and have it walk to its spot. In far mines that takes longest */
function getReplacementTicks({ body = [], memory }: Creep): number {
    const { source, pos } = memory as HarvesterMemory
    const path = pos && getMinePaths(pos.roomName)?.[getSourcePathKey(pos.roomName, source)]
    return body.length * CREEP_SPAWN_TIME + (path?.length ?? 0)
}

/**
 * Type guard to check if a creep is a harvester.
 * @param creep - The creep to check
 */
export function isHarvester(creep: Creep): creep is Harvester {
    return creep.memory.role === ROLE
}

/**
 * Manages stationary harvester behavior.
 * Harvesters sit on designated positions, harvest sources, and transfer to links.
 */
export class HarvesterCreep {
    readonly creep: Harvester

    constructor(creep: Harvester) {
        this.creep = creep
    }

    /** Gets the container at the harvest position, if any */
    get container(): StructureContainer | null {
        return getContainerAt(this.harvestPos)
    }

    /**
     * Main harvester behavior loop.
     * Moves to position, harvests, repairs container, and transfers to link.
     */
    @profile
    public run(): void {
        if (this.creep.spawning) {
            return
        }
        if (this.creep.memory.tasks.length > 1) {
            Logger.error('harvester:run:tasks:too-many', this.creep.name, this.creep.memory.tasks)
            this.creep.memory.tasks = []
        }

        if (!this.isAtHarvestPos()) {
            if (this.isWaitingForSpot()) {
                parkOffRoad(this.creep, { pos: this.harvestPos, range: WAITING_RANGE })
            } else {
                this.moveToHarvestPos()
            }
            return
        }

        if (this.canRepairContainer()) {
            this.repairContainer()
        }

        // A missing container is left to builders: a creep cannot harvest and build in the same tick
        if (this.isHarvestTick()) {
            this.harvestSource()
        }

        if (this.canTransferEnergy()) {
            this.transferEnergyToLink()
            return
        }
        if (this.creep.getActiveBodyparts(CARRY) === 0 || this.isFullOfEnergy()) {
            return
        }
        this.collectNonSourceEnergy()
        if (this.creep.memory.tasks && this.creep.memory.tasks.length > 0) {
            const task = this.creep.memory.tasks[0]
            if (isPickupTask(task)) {
                PickupRunner.run(task, this.creep)
            } else if (isWithdrawTask(task)) {
                WithdrawRunner.run(task, this.creep)
            }
        }
    }

    /** Gets the designated harvest position as a RoomPosition */
    get harvestPos(): RoomPosition {
        return new RoomPosition(
            this.creep.memory.pos.x,
            this.creep.memory.pos.y,
            this.creep.memory.pos.roomName,
        )
    }

    get room(): Room {
        return this.creep.room
    }

    get source(): Source {
        return Game.getObjectById(this.creep.memory.source) as Source
    }

    /** Determines if this tick should harvest based on work parts and source energy */
    private isHarvestTick(): boolean {
        const workParts = this.creep.getActiveBodyparts(WORK)
        const harvestPower = workParts * HARVEST_POWER
        const tickMod = Math.max(Math.floor(workParts / MAX_WORK_PARTS), 1)
        if (
            Math.floor((this.source.ticksToRegeneration - tickMod) / tickMod) * harvestPower <
            this.source.energy
        ) {
            return true
        }
        return Game.time % tickMod === 0
    }

    /** Checks if the creep is at its designated harvest position */
    private isAtHarvestPos(): boolean {
        return (
            this.creep.pos.x === this.harvestPos.x &&
            this.creep.pos.y === this.harvestPos.y &&
            this.creep.pos.roomName === this.harvestPos.roomName
        )
    }

    /** Whether it is close to its spot while the harvester it replaces still stands there */
    private isWaitingForSpot(): boolean {
        return (
            this.creep.pos.inRangeTo(this.harvestPos, WAITING_RANGE) &&
            this.harvestPos
                .lookFor(LOOK_CREEPS)
                .some((creep) => creep.my && creep.memory.role === ROLE)
        )
    }

    /** Moves the creep to its designated harvest position */
    private moveToHarvestPos(): void {
        const mineRoom = this.harvestPos.roomName
        let err
        const road = this.getMineRoad()
        if (this.creep.room.name !== mineRoom) {
            err = moveToRoom(this.creep, mineRoom)
        } else if (
            road.length === 0 ||
            this.creep.pos.inRangeTo(this.harvestPos, SEARCH_RANGE) ||
            isHeldUp(this.creep, ROAD_STUCK_THRESHOLD)
        ) {
            err = moveToStationaryPoint(this.harvestPos, this.creep)
        } else {
            err = moveAlongFixedPath(this.creep, road, { pos: this.harvestPos, range: 0 })
        }
        if (err !== OK && err !== ERR_TIRED) {
            Logger.error(
                'harvester:moveToHarvestPos:failure',
                this.creep.name,
                this.harvestPos,
                err,
            )
        }
    }

    /**
     * The mine's road to the source, once it is built. A path that is searched for goes around the
     * creeps on that road, and the harvester would still walk around them after they moved on.
     */
    private getMineRoad(): MinePathEntry[] {
        const { roomName } = this.harvestPos
        const path = getMinePaths(roomName)?.[getSourcePathKey(roomName, this.creep.memory.source)]
        if (!path || !Game.rooms[roomName] || !BuildManager.allRoadsBuilt(Game.rooms[roomName])) {
            return []
        }
        return path.filter((step) => step.roomName === roomName)
    }

    /** Harvests energy from the assigned source */
    private harvestSource(): void {
        if (this.creep.getActiveBodyparts(WORK) === 0) {
            Logger.info('harvester:harvest:no-work', this.creep.name)
            return
        }
        const err = this.creep.harvest(this.source)
        if (err === ERR_NOT_IN_RANGE) {
            this.moveToHarvestPos()
        } else if (err === ERR_NOT_OWNER) {
            // Someone else reserves the room, such as an invader core: the mine sends attackers
            Logger.info('harvester:harvest:reserved-by-other', this.creep.name)
        } else if (err !== OK && err !== ERR_NOT_ENOUGH_RESOURCES) {
            Logger.warning('harvester:harvest:failure', this.creep.name, "couldn't harvest", err)
        }
    }

    /** Checks if the harvester can transfer energy to a nearby link */
    @profile
    private canTransferEnergy(): boolean {
        if (
            this.creep.memory.tasks.length > 0 ||
            this.creep.getActiveBodyparts(CARRY) === 0 ||
            !this.isFullOfEnergy()
        ) {
            return false
        }

        const link = this.getLink()
        if (link === null) {
            return false
        }
        return link.store.getFreeCapacity(RESOURCE_ENERGY) > 0
    }

    /** Transfers carried energy to the adjacent link */
    @profile
    private transferEnergyToLink(): void {
        const link = this.getLink()
        if (link === null) {
            Logger.error('harvester:transfer:link:not-found', this.creep.name)
            return
        }
        const err = this.creep.transfer(link, RESOURCE_ENERGY)
        if (err !== OK) {
            Logger.error(
                'harvester:transfer:failure',
                this.creep.name,
                "couldn't transfer energy",
                err,
            )
        }
    }

    /** Checks if the container needs repair and creep can repair it */
    @profile
    private canRepairContainer(): boolean {
        if (this.creep.getActiveBodyparts(CARRY) === 0 || !this.hasEnergy()) {
            return false
        }
        const container = this.container
        if (!container) {
            return false
        }
        return (
            (container.hitsMax - container.hits) / (100 * this.creep.getActiveBodyparts(WORK)) >= 1
        )
    }

    /** Collects dropped energy and withdraws from container at harvest position */
    @profile
    private collectNonSourceEnergy(): void {
        if (this.creep.memory.tasks.length === 1) {
            return
        }
        const droppedEnergy = this.creep.pos
            .lookFor(LOOK_RESOURCES)
            .find((r) => r.resourceType === RESOURCE_ENERGY)
        if (droppedEnergy) {
            const task = addPickupTask(this.creep, droppedEnergy)
            if (task !== null) {
                return
            }
        }
        const container = this.container
        if (!container) {
            return
        }
        addWithdrawTask(this.creep, container)
    }

    /** Repairs the container at the harvest position */
    private repairContainer(): void {
        const container = this.container
        if (!container) {
            Logger.error('harvester:repair:container:not-found', this.creep.name)
            return
        }
        this.creep.repair(container)
    }

    private isFullOfEnergy(): boolean {
        return isFullOfEnergy(this.creep)
    }

    private hasEnergy(): boolean {
        return !hasNoEnergy(this.creep)
    }

    /** Finds the link adjacent to the harvest position */
    @profile
    private getLink(): StructureLink | null {
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion
        const link = this.creep.pos.findClosestByRange(FIND_STRUCTURES, {
            filter: (s) => s.structureType === STRUCTURE_LINK,
        }) as StructureLink | null
        if (link === null) {
            return null
        }
        if (link.pos.inRangeTo(this.harvestPos, 1)) {
            return link
        }
        return null
    }
}
/** Options for creating a harvester creep */
interface CreateOpts {
    rescue?: boolean
    capacity?: number
    roadsBuilt?: boolean
    /** For a mine, not a base. A new base also gets harvesters from other rooms. */
    inMine?: boolean
}

/** Role module for harvester creeps */
const roleHarvester = {
    /**
     * Runs the harvester behavior for a creep.
     * @param creep - The harvester creep to run
     */
    run(creep: Harvester): void {
        const harvester = new HarvesterCreep(creep)
        harvester.run()
    },

    /**
     * Creates a harvester creep for a specific source.
     * @param spawnManager - The spawn to create from
     * @param sourceId - ID of the source to harvest
     * @param pos - Position to harvest from. Its room does not have to be visible.
     * @param opts - Creation options
     */
    create(
        spawnManager: SpawnManager,
        sourceId: Id<Source>,
        pos: RoomPosition,
        opts: CreateOpts = { rescue: false, roadsBuilt: false },
    ): number {
        let capacity = spawnManager.room.energyCapacityAvailable
        if (opts.capacity) {
            capacity = opts.capacity
        } else if (opts.rescue) {
            capacity = Math.max(300, spawnManager.room.energyAvailable)
        }
        const parts = calculateParts(capacity, opts.roadsBuilt ?? false, opts.inMine ?? false)
        const err = spawnCreep(spawnManager, parts, ROLE, spawnManager.room.name, {
            memory: {
                role: ROLE,
                home: spawnManager.room.name,
                waitTime: 0,
                tasks: [],
                pos: { x: pos.x, y: pos.y, roomName: pos.roomName },
                source: sourceId,
                idleTimestamp: 0,
            } as HarvesterMemory,
        })
        return err
    },
}

/**
 * Calculates body parts for a harvester based on energy capacity.
 * @param capacity - Available energy capacity
 * @param roadsBuilt - If true, reduces MOVE parts for road travel
 * @param inMine - Whether it will work in a mine, not in a base
 */
export function calculateParts(
    capacity: number,
    roadsBuilt: boolean,
    inMine: boolean,
): BodyPartConstant[] {
    for (let plan of inMine ? MINE_BODY_PLANS : BODY_PLANS) {
        if (roadsBuilt) {
            plan = { ...plan, [MOVE]: Math.ceil(plan[MOVE] / 2) }
        }
        const parts = byPartCount(plan)
        if (planCost(parts) <= capacity) {
            return parts
        }
    }
    return fromBodyPlan(capacity, [WORK, MOVE])
}

export default roleHarvester
