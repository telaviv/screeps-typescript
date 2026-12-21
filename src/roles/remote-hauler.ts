import * as Logger from 'utils/logger'
import * as Logistics from './logistics'
import { ResourceCreep, ResourceCreepMemory } from 'tasks/types'
import { fromBodyPlan } from 'utils/parts'
import {
    MinePathEntry,
    getConstructionFeatures,
    getMinePaths,
    getStationaryPointsMine,
} from 'construction-features'
import { getVirtualStorage } from '../utils/virtual-storage'
import { hasNoEnergy } from 'utils/energy-harvesting'
import { hasNoSpawns, getSpawns } from 'utils/room'
import {
    LogisticsCreep,
    LogisticsMemory,
    PREFERENCE_WORKER,
    TASK_COLLECTING,
    TASK_HAULING,
} from './logistics-constants'
import {
    isMinePair,
    moveToRoom,
    moveToRoomForMineTravel,
    moveTowardMinePath,
    moveWithinRoom,
} from 'utils/travel'
import {
    followMinePath,
    getSourcePathKey,
    DEFAULT_HAULER_ROUND_TRIP_TIME,
    haulerRoundTripTicks,
    getSourceToSourceKey,
    isSourceToSourceReversed,
    reverseMinePath,
} from 'utils/mine-travel'
import { getRenewInformation } from 'utils/creep'
import { profile, wrap } from 'utils/profiling'
import sortBy from 'lodash/sortBy'
import { GIVE_UP_STUCK_TICKS, avoidTarget, isAvoided } from 'utils/deadlock'

declare global {
    interface Memory {
        remoteHaulerDebugEnabled?: boolean
    }
}

const ROLE = 'remote-hauler'

export interface RemoteHauler extends ResourceCreep {
    memory: RemoteHaulerMemory | LogisticsMemory
    storageTransfered: boolean
}

export interface RemoteHaulerMemory extends ResourceCreepMemory {
    role: 'remote-hauler'
    home: string
    remote: string
    target: Id<Source> | null
    pickupTracker: Record<Id<Source>, boolean>
    autoRenew: boolean
    creationCapacity: number
    /** Where the hauler stood last tick on its way to its target, to tell when it is stuck */
    stuckPos?: string
    /** Ticks in a row the hauler has stood at stuckPos on its way to its target */
    stuckTicks?: number
}

function isRemoteHaulerMemory(
    memory: ResourceCreepMemory | LogisticsMemory,
): memory is RemoteHaulerMemory {
    return memory.role === 'remote-hauler'
}

export function isRebalancer(creep: Creep): creep is RemoteHauler {
    return (creep as LogisticsCreep).memory.role === ROLE
}

export class RemoteHaulerCreep {
    readonly creep: RemoteHauler

    constructor(creep: RemoteHauler) {
        this.creep = creep
    }

    get memory(): RemoteHaulerMemory {
        return this.creep.memory as RemoteHaulerMemory
    }

    get autoRenew(): boolean {
        return this.memory.autoRenew ?? false
    }

    get target(): Id<Source> | null {
        return this.memory.target
    }

    get currentRoom(): Room {
        return this.creep.room
    }

    get remoteRoom(): Room {
        return Game.rooms[this.memory.remote]
    }

    get targetPos(): RoomPosition | null {
        if (!this.target) {
            Logger.error('remote-hauler:targetPos:no-target', this.creep.name)
            return null
        }
        return this.getPositionFromSourceId(this.target)
    }

    canAutoRenew(): boolean {
        const { cost, ticks } = getRenewInformation(this.creep)
        const spawns = getSpawns(this.creep.room)
        return (
            spawns.length > 0 &&
            spawns[0].spawning === null &&
            this.creep.room.energyAvailable >= cost &&
            CREEP_LIFE_TIME - (this.creep.ticksToLive ?? 0) > ticks
        )
    }

    /** Whether the hauler's mine is still one of its base's mines; if not, it is not renewed */
    isStillMine(): boolean {
        return (Memory.rooms[this.memory.home]?.mines ?? []).some(
            (mine) => mine.name === this.memory.remote,
        )
    }

    autoRenewCreep(spawn: StructureSpawn): void {
        spawn.renewCreep(this.creep)
        this.creep.say('🚚⏳')
    }

    tryAutoRenew(): void {
        const spawns = getSpawns(this.creep.room)
        if (spawns.length === 0) {
            this.creep.suicide()
            return
        }
        const closestSpawn = sortBy(spawns, (spawn) => spawn.pos.getRangeTo(this.creep))[0]
        if (!this.creep.pos.isNearTo(closestSpawn)) {
            moveWithinRoom(this.creep, { pos: closestSpawn.pos, range: 1 }, { reusePath: 20 })
        } else if (this.canAutoRenew()) {
            this.autoRenewCreep(closestSpawn)
        } else if (this.isSpawnBusyPastDeath(closestSpawn)) {
            // Renewing has to wait for the spawn; recycling doesn't, and frees the tile
            Logger.info('remote-hauler:renew:spawn-busy:recycle', this.creep.name)
            closestSpawn.recycleCreep(this.creep)
        }
    }

    /** Ticks a whole trip takes: to the farthest of the hauler's sources and back */
    tripTicks(): number {
        const sources = Object.keys(this.memory.pickupTracker) as Id<Source>[]
        if (sources.length === 0) {
            return DEFAULT_HAULER_ROUND_TRIP_TIME
        }
        return Math.max(...sources.map((id) => haulerRoundTripTicks(this.memory.remote, id)))
    }

    /** Normal at the end of every hauler's life: too few ticks for another trip */
    private recycle(): void {
        const spawns = getSpawns(this.creep.room)
        if (spawns.length === 0) {
            this.creep.suicide()
            return
        }
        const closestSpawn = sortBy(spawns, (spawn) => spawn.pos.getRangeTo(this.creep))[0]
        if (this.creep.pos.isNearTo(closestSpawn)) {
            closestSpawn.recycleCreep(this.creep)
        } else {
            moveWithinRoom(this.creep, { pos: closestSpawn.pos, range: 1 }, { reusePath: 20 })
        }
    }

    /** Whether the spawn is still spawning when this creep dies, so it can't renew it in time */
    private isSpawnBusyPastDeath(spawn: StructureSpawn): boolean {
        return (
            spawn.spawning !== null && spawn.spawning.remainingTime >= (this.creep.ticksToLive ?? 0)
        )
    }

    @profile
    run(): void {
        if (this.creep.spawning) {
            return
        }

        // If memory has already been transformed, don't run remote hauler logic
        if (!isRemoteHaulerMemory(this.creep.memory)) {
            return
        }

        // If remote room is now owned, transform to logistics creep
        if (this.shouldTransform()) {
            this.transform()
            return
        }

        // If stationary points are missing for the remote room, mark and bail
        const points = getStationaryPointsMine(this.memory.remote)
        if (!points) {
            console.log(
                'remote-hauler:run:no-stationary-points (would suicide)',
                this.creep.name,
                this.creep.pos,
                this.memory.remote,
            )
            this.creep.say('no-pts')
            return
        }

        const freeCapacity = this.creep.store.getFreeCapacity()
        const isHome = this.creep.room.name === this.memory.home
        const isRemote = this.creep.room.name === this.memory.remote
        const target = this.memory.target

        if (Memory.remoteHaulerDebugEnabled) {
            console.log(
                'remote-hauler:debug',
                this.creep.name,
                this.creep.pos,
                `isHome=${isHome}`,
                `isRemote=${isRemote}`,
                `freeCapacity=${freeCapacity}`,
                `target=${target}`,
                `allPickupsFree=${this.allPickupsFree()}`,
                `allPickupsComplete=${this.allPickupsComplete()}`,
            )
        }

        if (isHome && this.allPickupsFree()) {
            // A trip it can't finish would end with the hauler dying in the mine
            if (this.creep.ticksToLive && this.creep.ticksToLive < this.tripTicks()) {
                if (this.autoRenew && this.isStillMine()) {
                    this.tryAutoRenew()
                } else {
                    this.recycle()
                }
                return
            }
            this.goToRemote()
            return
        } else if (isHome && (this.allPickupsComplete() || freeCapacity === 0)) {
            this.dropOff()
        } else if (isRemote && (this.allPickupsComplete() || freeCapacity === 0)) {
            this.goToHome()
        } else if (isHome && target) {
            // Creep drifted back to home with partial pickups and a remote target — head back.
            this.goToRemote()
        } else if (!target) {
            this.getTarget()
        } else if (this.canPickup()) {
            this.pickup()
        } else if (!this.giveUpIfStuck()) {
            this.moveToTarget()
        }

        this.repairRoadUnderfoot()
    }

    private shouldTransform(): boolean {
        const remoteRoom = Game.rooms[this.memory.remote]
        return remoteRoom && !hasNoSpawns(remoteRoom) && remoteRoom.controller?.my === true
    }

    private transform(): void {
        const hasWorkParts = this.creep.getActiveBodyparts(WORK) > 0
        const currentTask = hasNoEnergy(this.creep) ? TASK_COLLECTING : TASK_HAULING
        const preference = hasWorkParts ? PREFERENCE_WORKER : TASK_HAULING
        Logger.info(
            'remote-hauler:transform',
            this.creep.name,
            this.memory.remote,
            hasWorkParts ? 'worker' : 'hauler',
        )

        const memory: LogisticsMemory = {
            role: Logistics.ROLE,
            home: this.memory.remote,
            preference,
            currentTask,
            currentTarget: undefined,
            idleTimestamp: null,
            tasks: [],
        }
        this.creep.memory = memory
    }

    allPickupsFree(): boolean {
        return Object.values(this.memory.pickupTracker).every((picked) => !picked)
    }

    allPickupsComplete(): boolean {
        return Object.values(this.memory.pickupTracker).every((picked) => picked)
    }

    canPickup(): boolean {
        if (!this.target) {
            return false
        }
        const picked = this.memory.pickupTracker[this.target]
        if (picked) {
            return false
        }
        const pos = this.targetPos
        if (!pos) {
            Logger.error('remote-hauler:canPickup:no-target-pos', this.target)
            return false
        }
        return this.creep.pos.isNearTo(pos)
    }

    /**
     * Gives up on the target after GIVE_UP_STUCK_TICKS without moving towards it, as when another
     * creep stands in the only way to it, and goes for another source instead. Haulers keep their
     * own count: following a mine path does not update the one other creeps use.
     * Returns true if the hauler gave up.
     */
    giveUpIfStuck(): boolean {
        const pos = `${this.creep.pos.x},${this.creep.pos.y},${this.creep.pos.roomName}`
        if (this.memory.stuckPos !== pos) {
            this.memory.stuckPos = pos
            this.memory.stuckTicks = 0
            return false
        }
        this.memory.stuckTicks = (this.memory.stuckTicks ?? 0) + 1
        if (this.memory.stuckTicks < GIVE_UP_STUCK_TICKS || !this.target) {
            return false
        }
        Logger.warning('remote-hauler:stuck:give-up', this.creep.name, this.target)
        avoidTarget(this.creep, this.target)
        this.memory.stuckTicks = 0
        this.memory.target = null
        this.getTarget()
        return true
    }

    getTarget(): void {
        const unpicked = Object.entries(this.memory.pickupTracker).filter(([, picked]) => !picked)
        // A source the hauler gave up on is only gone back to when there is no other
        const others = unpicked.filter(([id]) => !isAvoided(this.creep, id))
        const targets = others.length > 0 ? others : unpicked
        if (targets.length === 0) {
            this.memory.target = null
            return
        }

        // Energy other haulers are already on their way for is not counted, so the haulers of a
        // mine spread over its sources instead of all going for the biggest pile
        const unclaimedEnergy = (id: Id<Source>) =>
            this.getEnergyAtSource(id) - this.getClaimedEnergy(id)
        targets.sort(
            ([id1], [id2]) =>
                unclaimedEnergy(id2 as Id<Source>) - unclaimedEnergy(id1 as Id<Source>),
        )
        this.memory.target = targets[0][0] as Id<Source>
        this.moveToTarget()
    }

    /** Energy the mine's other haulers heading for this source will take */
    getClaimedEnergy(id: Id<Source>): number {
        return Object.values(Game.creeps)
            .filter(
                (creep) =>
                    creep !== this.creep &&
                    creep.memory.role === this.memory.role &&
                    (creep.memory as RemoteHaulerMemory).remote === this.memory.remote &&
                    (creep.memory as RemoteHaulerMemory).target === id,
            )
            .reduce((total, creep) => total + creep.store.getFreeCapacity(RESOURCE_ENERGY), 0)
    }

    getEnergyAtSource(id: Id<Source>): number {
        if (!this.remoteRoom) {
            Logger.error(
                'remote-hauler:getEnergyAtSource:no-vision-to-remote',
                this.creep.name,
                this.memory.remote,
            )
            return 0
        }
        const container = this.getContainerTarget(id)
        const droppedEnergy = this.getPickupTarget(id)?.amount ?? 0
        return (container?.store.getUsedCapacity(RESOURCE_ENERGY) ?? 0) + droppedEnergy
    }

    getPositionFromSourceId(id: Id<Source>): RoomPosition | null {
        const points = getStationaryPointsMine(this.memory.remote)
        if (!points) {
            Logger.error(
                'remote-hauler:getPositionFromSourceId:no-stationary-points',
                this.creep.name,
                this.memory.remote,
            )
            return null
        }
        const pos = points.sources[id]
        if (!pos) {
            Logger.error(
                'remote-hauler:getPositionFromSourceId:no-id-in-sources',
                this.creep.name,
                this.memory.remote,
                points.sources,
            )
            return null
        }
        return new RoomPosition(pos.x, pos.y, this.memory.remote)
    }

    pickup(): void {
        if (!this.target) {
            Logger.error('no target found', this.creep.name)
            return
        }

        const pickupTarget = this.getPickupTarget(this.target)
        const containerTarget = this.getContainerTarget(this.target)
        if (pickupTarget) {
            this.creep.pickup(pickupTarget)
        }
        if (containerTarget) {
            this.creep.withdraw(containerTarget, RESOURCE_ENERGY)
        }
        this.memory.pickupTracker[this.target] = true
        this.memory.target = null
    }

    dropOff(): void {
        let transferAmount = 0
        const virtualStorage = getVirtualStorage(this.memory.home)
        if (virtualStorage) {
            transferAmount = Math.min(
                this.creep.store.getUsedCapacity(RESOURCE_ENERGY),
                virtualStorage.store.getFreeCapacity(RESOURCE_ENERGY),
            )
        }
        const features = getConstructionFeatures(this.creep.room)
        if (!features) {
            Logger.error('remote-hauler:dropoff:no-features found in room', this.creep.room.name)
            return
        }
        const featureStorage = features[STRUCTURE_STORAGE]
        if (!featureStorage || featureStorage.length === 0) {
            Logger.error('remote-hauler:dropoff:no-storage found in room', this.creep.room.name)
            return
        }
        const storagePos = featureStorage[0]
        if (!this.creep.pos.isNearTo(storagePos.x, storagePos.y)) {
            moveWithinRoom(this.creep, {
                pos: new RoomPosition(storagePos.x, storagePos.y, this.creep.room.name),
                range: 1,
            })
            return
        }
        const dropAmount = this.creep.store.getUsedCapacity(RESOURCE_ENERGY) - transferAmount
        if (transferAmount > 0 && virtualStorage) {
            this.creep.transfer(virtualStorage, RESOURCE_ENERGY, transferAmount)
        }
        if (dropAmount > 0) {
            this.creep.drop(RESOURCE_ENERGY, dropAmount)
        }
        for (const key in this.memory.pickupTracker) {
            this.memory.pickupTracker[key as Id<Source>] = false
        }
    }

    getPickupTarget(id: Id<Source>): Resource<RESOURCE_ENERGY> | null {
        const pos = this.getPositionFromSourceId(id)
        if (!pos) {
            Logger.warning('remote-hauler:getPickupTarget:no-pos', this.creep.name, id)
            return null
        }
        const droppedEnergy = this.remoteRoom
            .lookForAt(LOOK_RESOURCES, pos)
            .filter((r) => r.resourceType === RESOURCE_ENERGY)
        if (droppedEnergy.length === 0) {
            return null
        }
        return droppedEnergy[0] as Resource<RESOURCE_ENERGY>
    }

    getContainerTarget(id: Id<Source>): StructureContainer | null {
        const pos = this.getPositionFromSourceId(id)
        if (!pos) {
            Logger.warning('remote-hauler:getContainerTarget:no-pos', this.creep.name, id)
            return null
        }
        return this.remoteRoom
            .lookForAt(LOOK_STRUCTURES, pos)
            .find((s) => s.structureType === STRUCTURE_CONTAINER) as StructureContainer | null
    }

    getLastPickedSourceId(): Id<Source> | null {
        const picked = Object.entries(this.memory.pickupTracker).filter(([, done]) => done)
        if (picked.length === 0) return null
        return picked[picked.length - 1][0] as Id<Source>
    }

    private repairRoadUnderfoot(): void {
        if (this.creep.getActiveBodyparts(WORK) === 0) return
        if (this.creep.store.getUsedCapacity(RESOURCE_ENERGY) === 0) return
        const road = this.creep.pos
            .lookFor(LOOK_STRUCTURES)
            .find((s) => s.structureType === STRUCTURE_ROAD)
        if (road && road.hits < road.hitsMax) {
            this.creep.repair(road)
        }
    }

    @profile
    moveToTarget(): void {
        if (!this.targetPos) {
            Logger.error(
                'remote-hauler:moveToTarget',
                'no target position found',
                this.creep.name,
                this.target,
            )
            return
        }

        const target = this.target
        if (isMinePair(this.memory.home, this.memory.remote) && target) {
            const minePaths = getMinePaths(this.memory.remote)

            // Try source-to-source path if we already picked up from another source
            const lastPicked = this.getLastPickedSourceId()
            if (lastPicked && lastPicked !== target) {
                const key = getSourceToSourceKey(this.memory.remote, lastPicked, target)
                const s2sPath = minePaths?.[key]
                if (s2sPath && s2sPath.length > 0) {
                    const ordered = isSourceToSourceReversed(lastPicked, target)
                        ? reverseMinePath(s2sPath)
                        : s2sPath
                    const result = followMinePath(this.creep, ordered, 's2s')
                    if (result === OK || result === ERR_TIRED) return
                }
            }

            // Use the pre-calculated storage→source path (mine room segment)
            const fullPath = minePaths?.[getSourcePathKey(this.memory.remote, target)]
            if (fullPath && fullPath.length > 0) {
                const result = followMinePath(this.creep, fullPath, 'moveToTarget')
                if (result === OK || result === ERR_TIRED) return
            }
        }

        if (Memory.remoteHaulerDebugEnabled) {
            console.log(
                'remote-hauler:moveToTarget:fallback',
                this.creep.name,
                this.creep.pos,
                this.targetPos,
            )
        }
        moveWithinRoom(this.creep, { pos: this.targetPos, range: 1 })
    }

    /** Moves toward the nearest step of `path` that lies in the creep's current room. */
    moveTowardPath(path: MinePathEntry[]): void {
        moveTowardMinePath(this.creep, path)
    }

    @profile
    goToRemote(): void {
        moveToRoom(this.creep, this.memory.remote)
    }

    @profile
    goToHome(): void {
        if (isMinePair(this.memory.home, this.memory.remote)) {
            const sourceId =
                this.getLastPickedSourceId() ??
                (Object.keys(this.memory.pickupTracker)[0] as Id<Source> | undefined)
            if (sourceId) {
                const fullPath = getMinePaths(this.memory.remote)?.[
                    getSourcePathKey(this.memory.remote, sourceId)
                ]
                if (fullPath && fullPath.length > 0) {
                    const reversed = reverseMinePath(fullPath)
                    const result = followMinePath(this.creep, reversed, 'goToHome')
                    if (result === OK || result === ERR_TIRED) return
                    // Not on path — walk to the nearest road tile in this room
                    if (Memory.remoteHaulerDebugEnabled) {
                        console.log(
                            'remote-hauler:goToHome:fallback',
                            this.creep.name,
                            this.creep.pos,
                        )
                    }
                    this.moveTowardPath(reversed)
                    return
                }
            }
            moveToRoomForMineTravel(this.creep, this.memory.home)
        } else {
            moveToRoom(this.creep, this.memory.home)
        }
    }
}

interface CreateOpts {
    remote: string
    /** Most energy to spend on the body */
    capacity: number
    roadsBuilt: boolean
    /** CARRY capacity wanted. The body is no bigger than needed for it. */
    carryCapacity?: number
}
const roleRemoteHauler = {
    run: wrap((creep: RemoteHauler) => {
        const remoteHauler = new RemoteHaulerCreep(creep)
        remoteHauler.run()
    }, 'roleHauler:run'),

    create(spawn: StructureSpawn, opts: CreateOpts): number {
        const name = `${ROLE}:${spawn.room.name}:${Game.time}`
        const points = getStationaryPointsMine(opts.remote)
        if (!points) {
            Logger.error('no stationary points found in room', spawn.room.name)
            return ERR_NOT_FOUND
        }
        const sourceIds = Object.keys(points.sources)
        const pickupTracker = {} as Record<Id<Source>, boolean>
        for (const id of sourceIds) {
            pickupTracker[id as Id<Source>] = false
        }
        const carryParts =
            opts.carryCapacity !== undefined
                ? Math.max(1, Math.ceil(opts.carryCapacity / CARRY_CAPACITY))
                : MAX_CREEP_SIZE
        const body = opts.roadsBuilt
            ? fromBodyPlan(opts.capacity, [CARRY, CARRY, MOVE], {
                  fixed: [WORK, MOVE],
                  maxCopies: Math.ceil(carryParts / 2),
              })
            : fromBodyPlan(opts.capacity, [CARRY, MOVE], { maxCopies: carryParts })
        const err = spawn.spawnCreep(body, name, {
            memory: {
                role: ROLE,
                home: spawn.room.name,
                tasks: [],
                idleTimestamp: null,
                remote: opts.remote,
                target: null,
                pickupTracker,
                autoRenew: true,
                creationCapacity: opts.capacity,
            } as RemoteHaulerMemory,
        })
        return err
    },

    shouldCancelAutoRenew(creep: RemoteHauler, capacity: number): boolean {
        const mem = creep.memory as RemoteHaulerMemory
        return mem.autoRenew && mem.creationCapacity < capacity
    },

    cancelAutoRenew(creep: RemoteHauler): void {
        ;(creep.memory as RemoteHaulerMemory).autoRenew = false
    },
}

export default roleRemoteHauler
