import { SpawnManager } from 'managers/spawn-manager'
import { ResourceCreep, ResourceCreepMemory } from 'tasks/types'
import {
    canFeedController,
    getControllerContainer,
    getFeedingStorage,
} from 'utils/controller-container'
import { profile, wrap } from 'utils/profiling'
import { PARKING_RANGE, parkOffRoad } from 'utils/parking'
import { Position } from 'types'
import { calculateParts as calculateUpgraderParts } from 'roles/static-upgrader'
import { findStorageOverflow } from 'utils/storage-drop'
import { getOldStorage } from 'old-storage'
import { fromBodyPlan } from 'utils/parts'
import { getRoadGraph } from 'utils/road-graph'
import { hasNoEnergy } from 'utils/energy-harvesting'
import { moveOffExitTile } from 'utils/creep'
import { moveAlongFixedPath, moveWithinRoom } from 'utils/travel'
import { createCreepName } from 'utils/creep-name'

const ROLE = 'controller-hauler'

/** Extra time on a round trip over the stored path, for giving way to other creeps */
const TRIP_MARGIN = 1.1
/** Without a stored path, ticks of a round trip for each tile of range: both ways, plus detours */
const TRIP_TICKS_PER_RANGE = 3
/** Largest hauler, in CARRY parts */
const MAX_CARRY = 24

export interface ControllerHauler extends ResourceCreep {
    memory: ControllerHaulerMemory
}

interface ControllerHaulerMemory extends ResourceCreepMemory {
    role: 'controller-hauler'
    home: string
}

type FeedingStorage = StructureStorage | StructureContainer

/**
 * The roads from a room's storage to the container, or none while not all roads are built. They
 * start at our own storage, so there are none from one another player left.
 */
function getPath(roomName: string): Position[] {
    if (getOldStorage(Game.rooms[roomName])) {
        return []
    }
    return getRoadGraph(roomName)?.controllerPath ?? []
}

/**
 * Ticks a hauler takes from the storage to the controller's container and back. Over the stored
 * path that is a tick for each step, and one each to load and unload.
 */
function tripTicks(
    roomName: string,
    storage: FeedingStorage,
    container: StructureContainer,
): number {
    const path = getPath(roomName)
    return path.length > 0
        ? 2 * path.length * TRIP_MARGIN
        : storage.pos.getRangeTo(container) * TRIP_TICKS_PER_RANGE
}

/**
 * Keeps the container that stands in for the controller link filled from the storage. That is all
 * it does, as the container would be the last thing any other hauler gets to.
 */
export class ControllerHaulerCreep {
    readonly creep: ControllerHauler

    constructor(creep: ControllerHauler) {
        this.creep = creep
    }

    @profile
    run(): void {
        if (this.creep.spawning || moveOffExitTile(this.creep)) {
            return
        }
        const home = Game.rooms[this.creep.memory.home]
        const container = home && getControllerContainer(home)
        if (!home || !container) {
            // The link has taken over
            this.creep.suicide()
            return
        }
        if (hasNoEnergy(this.creep)) {
            this.creep.say('🤖⚡')
            this.takeEnergy(home, container)
        } else {
            this.creep.say('🤖🚚')
            this.fill(container)
        }
    }

    /** Loads up at the storage, or waits while it has no energy to spare */
    private takeEnergy(home: Room, container: StructureContainer): void {
        const storage = getFeedingStorage(home)
        if (!storage) {
            // The storage is being built where its container was
            parkOffRoad(this.creep)
            return
        }
        if ((this.creep.ticksToLive ?? Infinity) < tripTicks(home.name, storage, container)) {
            this.creep.suicide()
            return
        }
        if (!canFeedController(home)) {
            parkOffRoad(this.creep)
            return
        }
        // A pile there is energy the storage had no room for, and it decays
        const load = this.creep.store.getFreeCapacity(RESOURCE_ENERGY)
        const pile = findStorageOverflow(home).find(
            (resource) => resource.amount >= load && this.creep.pos.isNearTo(resource),
        )
        if (pile) {
            this.creep.pickup(pile)
            return
        }
        if (this.creep.withdraw(storage, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
            this.moveNextTo(storage, [...getPath(home.name)].reverse())
        }
    }

    /** Empties its load into the container, waiting off the road near it until all of it fits */
    private fill(container: StructureContainer): void {
        const load = this.creep.store.getUsedCapacity(RESOURCE_ENERGY)
        const fits = container.store.getFreeCapacity(RESOURCE_ENERGY) >= load
        if (!fits && this.creep.pos.inRangeTo(container, PARKING_RANGE)) {
            // Parked any further away, it would set out for the container again
            parkOffRoad(this.creep, { pos: container.pos, range: PARKING_RANGE })
            return
        }
        if (this.creep.transfer(container, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
            this.moveNextTo(container, getPath(this.creep.memory.home))
        }
    }

    private moveNextTo({ pos }: FeedingStorage, path: Position[]): void {
        if (path.length > 0) {
            moveAlongFixedPath(this.creep, path, { pos, range: 1 })
        } else {
            moveWithinRoom(this.creep, { pos, range: 1 })
        }
    }
}

/** CARRY parts to bring as much energy as the room's static upgrader uses */
export function countCarryParts(
    room: Room,
    storage: FeedingStorage,
    container: StructureContainer,
): number {
    const upgrader = calculateUpgraderParts(room.energyCapacityAvailable, room) ?? []
    const energyPerTick = upgrader.filter((part) => part === WORK).length * UPGRADE_CONTROLLER_POWER
    const parts = Math.ceil(
        (energyPerTick * tripTicks(room.name, storage, container)) / CARRY_CAPACITY,
    )
    return Math.min(Math.max(parts, 1), MAX_CARRY)
}

const roleControllerHauler = {
    run: wrap((creep: ControllerHauler) => {
        new ControllerHaulerCreep(creep).run()
    }, 'roleControllerHauler:run'),

    /** Creates a hauler. Once the room's roads are built it needs one MOVE for every two CARRY. */
    create(spawnManager: SpawnManager, capacity: number, roadsBuilt: boolean): number {
        const { room } = spawnManager
        const container = getControllerContainer(room)
        const storage = getFeedingStorage(room)
        if (!storage || !container) {
            return ERR_INVALID_TARGET
        }
        const carryParts = countCarryParts(room, storage, container)
        const body = roadsBuilt
            ? fromBodyPlan(capacity, [CARRY, CARRY, MOVE], { maxCopies: Math.ceil(carryParts / 2) })
            : fromBodyPlan(capacity, [CARRY, MOVE], { maxCopies: carryParts })
        return spawnManager.spawnCreep(body, createCreepName(ROLE, room.name), {
            memory: {
                role: ROLE,
                home: room.name,
                tasks: [],
                idleTimestamp: null,
            } as ControllerHaulerMemory,
        })
    },
}

export default roleControllerHauler
