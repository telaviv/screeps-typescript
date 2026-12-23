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
import { fromBodyPlan } from 'utils/parts'
import { hasNoEnergy } from 'utils/energy-harvesting'
import { moveOffExitTile } from 'utils/creep'
import { moveAlongFixedPath, moveWithinRoom } from 'utils/travel'

const ROLE = 'controller-hauler'

/** Ticks of a round trip for each tile between storage and container: both ways, plus detours */
const TRIP_TICKS_PER_TILE = 3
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

/** Ticks a hauler takes from the storage to the controller's container and back */
function tripTicks(storage: FeedingStorage, container: StructureContainer): number {
    return storage.pos.getRangeTo(container) * TRIP_TICKS_PER_TILE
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
        if ((this.creep.ticksToLive ?? Infinity) < tripTicks(storage, container)) {
            this.creep.suicide()
            return
        }
        if (!canFeedController(home)) {
            parkOffRoad(this.creep)
            return
        }
        if (this.creep.withdraw(storage, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
            this.moveNextTo(storage, [...this.getPath()].reverse())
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
            this.moveNextTo(container, this.getPath())
        }
    }

    /** The roads from the storage to the container, or none while not all roads are built */
    private getPath(): Position[] {
        return Memory.rooms[this.creep.memory.home]?.roadGraph?.controllerPath ?? []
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
    const parts = Math.ceil((energyPerTick * tripTicks(storage, container)) / CARRY_CAPACITY)
    return Math.min(Math.max(parts, 1), MAX_CARRY)
}

const roleControllerHauler = {
    run: wrap((creep: ControllerHauler) => {
        new ControllerHaulerCreep(creep).run()
    }, 'roleControllerHauler:run'),

    /** Creates a hauler. Once the room's roads are built it needs one MOVE for every two CARRY. */
    create(spawn: StructureSpawn, capacity: number, roadsBuilt: boolean): number {
        const { room } = spawn
        const container = getControllerContainer(room)
        const storage = getFeedingStorage(room)
        if (!storage || !container) {
            return ERR_INVALID_TARGET
        }
        const carryParts = countCarryParts(room, storage, container)
        const body = roadsBuilt
            ? fromBodyPlan(capacity, [CARRY, CARRY, MOVE], { maxCopies: Math.ceil(carryParts / 2) })
            : fromBodyPlan(capacity, [CARRY, MOVE], { maxCopies: carryParts })
        return spawn.spawnCreep(body, `${ROLE}:${room.name}:${Game.time}`, {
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
