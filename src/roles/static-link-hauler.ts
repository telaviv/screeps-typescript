import { SpawnManager, getSpawnManager } from 'managers/spawn-manager'
import * as Logger from 'utils/logger'
import {
    getCalculatedLinks,
    getStationaryPoints,
    getStationaryPointsBase,
    isStationaryBase,
} from 'construction-features'
import { getRenewInformation, moveToStationaryPoint } from 'utils/creep'
import LinkManager from 'managers/link-manager'
import { Position } from 'types'
import autoIncrement from 'utils/autoincrement'
import { fromBodyPlanSafe } from 'utils/parts'
import { hasNoEnergy } from 'utils/energy-harvesting'
import { wrap } from 'utils/profiling'

const ROLE = 'static-link-hauler'

export interface StaticLinkHauler extends Creep {
    memory: StaticLinkHaulerMemory
}

interface StaticLinkHaulerMemory extends CreepMemory {
    role: 'static-link-hauler'
    pos: Position
    sourceId: Id<StructureLink>
    sinkId: Id<StructureStorage>
    lastWithdraw?: {
        time: number
        amount: number
        terminalDeposit?: { time: number; amount: number }
    }
}

export class StaticLinkHaulerCreep {
    readonly creep: StaticLinkHauler

    constructor(creep: StaticLinkHauler) {
        this.creep = creep
    }

    get pos(): RoomPosition {
        // god help us if the creep is in the wrong room
        return new RoomPosition(
            this.creep.memory.pos.x,
            this.creep.memory.pos.y,
            this.creep.room.name,
        )
    }

    get energy(): number {
        return this.creep.store.getUsedCapacity(RESOURCE_ENERGY)
    }

    run(): void {
        if (this.creep.spawning) {
            return
        }
        if (!this.isAtPosition()) {
            this.moveToPosition()
            return
        }

        // The spawn does the renewing, so the hauler still moves energy on the same tick
        if (this.needsRenewal()) {
            this.autoRenew()
        }
        if (this.findCarriedMineral()) {
            return this.transferMineral()
        }
        const isFeeding = LinkManager.createFromRoom(this.creep.room)?.isFeedingController ?? false
        if (hasNoEnergy(this.creep)) {
            return isFeeding ? this.takeEnergyFromStorage() : this.getEnergy()
        }
        return isFeeding ? this.fillLink() : this.transferEnergy()
    }

    /** Takes energy from the storage to send to the controller link */
    takeEnergyFromStorage(): void {
        const storage = Game.getObjectById<StructureStorage>(this.creep.memory.sinkId)
        if (!storage) {
            return
        }
        const err = this.creep.withdraw(storage, RESOURCE_ENERGY)
        if (err !== OK) {
            Logger.warning('static-link-hauler:take-energy:failed', this.creep.name, err)
        }
    }

    /** Puts the energy carried in the storage link, or back in the storage if the link is full */
    fillLink(): void {
        const link = Game.getObjectById<StructureLink>(this.creep.memory.sourceId)
        if (!link || link.store.getFreeCapacity(RESOURCE_ENERGY) === 0) {
            return this.transferEnergy()
        }
        const err = this.creep.transfer(link, RESOURCE_ENERGY)
        if (err !== OK) {
            Logger.warning('static-link-hauler:fill-link:failed', this.creep.name, err)
        }
    }

    /** A resource other than energy the hauler carries, if any */
    findCarriedMineral(): ResourceConstant | undefined {
        return (Object.keys(this.creep.store) as ResourceConstant[]).find(
            (resource) => resource !== RESOURCE_ENERGY && this.creep.store[resource] > 0,
        )
    }

    /**
     * The terminal, if the hauler can reach it from its spot and it has room: minerals are
     * sold from there.
     */
    findTerminal(): StructureTerminal | null {
        const terminal = this.creep.room.terminal
        if (!terminal || !this.creep.pos.isNearTo(terminal)) {
            return null
        }
        return terminal.store.getFreeCapacity() > 0 ? terminal : null
    }

    /**
     * With the link empty, takes a mineral from the storage, as much as the hauler and the
     * terminal have room for, to put in the terminal.
     */
    takeMineralFromStorage(): void {
        const storage = this.creep.room.storage
        const terminal = this.findTerminal()
        if (!storage || !terminal) {
            return
        }
        const mineral = (Object.keys(storage.store) as ResourceConstant[]).find(
            (resource) => resource !== RESOURCE_ENERGY && storage.store[resource] > 0,
        )
        if (!mineral) {
            return
        }
        const amount = Math.min(
            storage.store[mineral],
            this.creep.store.getFreeCapacity(),
            terminal.store.getFreeCapacity(),
        )
        const err = this.creep.withdraw(storage, mineral, amount)
        if (err !== OK) {
            Logger.warning('static-link-hauler:take-mineral:failed', this.creep.name, mineral, err)
        }
    }

    /** Puts the mineral carried in the terminal, or back in the storage if it has no room */
    transferMineral(): void {
        const mineral = this.findCarriedMineral()
        const sink = this.findTerminal() ?? this.creep.room.storage
        if (!mineral || !sink) {
            return
        }
        const err = this.creep.transfer(sink, mineral)
        if (err !== OK) {
            Logger.warning(
                'static-link-hauler:transfer-mineral:failed',
                this.creep.name,
                mineral,
                err,
            )
        }
    }

    isAtPosition(): boolean {
        return this.creep.pos.isEqualTo(this.pos)
    }

    moveToPosition(): void {
        const err = moveToStationaryPoint(this.pos, this.creep)
        if (err !== OK && err !== ERR_TIRED) {
            Logger.error(
                'static-link-hauler:moveToHarvestPos:failure',
                this.creep.name,
                this.creep.pos,
                this.pos,
                err,
            )
        }
    }

    getEnergy(): void {
        const source = Game.getObjectById<StructureLink>(this.creep.memory.sourceId)
        if (!source) {
            Logger.warning(
                'static-link-hauler:get-energy:link-not-found',
                this.creep.name,
                this.creep.memory.sourceId,
            )
            this.creep.suicide()
            return
        }
        const amountAvailable = Math.min(
            source.store.getUsedCapacity(RESOURCE_ENERGY),
            this.creep.store.getFreeCapacity(RESOURCE_ENERGY),
        )
        if (amountAvailable === 0) {
            return this.takeMineralFromStorage()
        }
        const err = this.creep.withdraw(source, RESOURCE_ENERGY, amountAvailable)
        if (err !== OK) {
            Logger.warning('static-link-hauler:get-energy:failed', this.creep.name, err)
        } else {
            this.creep.memory.lastWithdraw = { time: Game.time, amount: amountAvailable }
        }
    }

    transferEnergy(): void {
        const sink = Game.getObjectById<StructureStorage>(this.creep.memory.sinkId)
        if (!sink) {
            Logger.warning(
                'static-link-hauler:transfer-energy:sink-not-found',
                this.creep.name,
                this.creep.memory.sinkId,
            )
            return
        }
        const err = this.creep.transfer(sink, RESOURCE_ENERGY)
        if (err !== OK) {
            Logger.warning('static-link-hauler:transfer-energy:failed', this.creep.name, err)
        }
    }

    /**
     * Whether to renew the hauler: it is full size, has lived long enough for a renew to add its
     * full ticks, and the room has the energy. Renewing takes the room's energy, not the hauler's,
     * so it does not wait for the hauler to carry any.
     */
    needsRenewal(): boolean {
        const { cost, ticks } = getRenewInformation(this.creep)
        return (
            this.creep.body.length === 10 &&
            CREEP_LIFE_TIME - (this.creep.ticksToLive ?? 0) > ticks &&
            this.creep.room.energyAvailable >= cost
        )
    }

    /** Has a spawn next to the hauler renew it. While those are busy it waits */
    autoRenew(): void {
        const err = getSpawnManager(this.creep.room).renewCreep(this.creep)
        if (err !== OK && err !== ERR_NOT_IN_RANGE) {
            Logger.info('static-link-hauler:auto-renew', this.creep.name, err)
        }
    }
}

const roleStaticLinkHauler = {
    run: wrap((creep: StaticLinkHauler) => {
        const runner = new StaticLinkHaulerCreep(creep)
        runner.run()
    }, 'runStaticLinkHauler'),

    canCreate(spawnManager: SpawnManager, capacity: number): boolean {
        const parts = calculateParts(capacity)
        const memory = this.getMemory(spawnManager.room)
        const pos = this.getPosition(spawnManager.room)
        return parts !== null && memory !== null && pos !== null
    },

    create(spawnManager: SpawnManager, roomName: string, capacity: number): number {
        const parts = calculateParts(capacity)
        const memory = this.getMemory(spawnManager.room)
        const pos = this.getPosition(spawnManager.room)
        if (parts === null || parts.length === 0 || memory === null || pos === null) {
            Logger.error(
                'static-link-hauler:create:failed',
                spawnManager.room.name,
                parts,
                capacity,
                pos,
            )
            throw new Error(`failed to create static-link-hauler room ${roomName}`)
        }
        const err = spawnManager.spawnCreep(parts, `${ROLE}:${roomName}:${autoIncrement()}`, {
            memory,
        })
        return err
    },

    getMemory(room: Room): StaticLinkHaulerMemory | null {
        const points = getStationaryPoints(room)
        const links = getCalculatedLinks(room)
        if (!points || !links) {
            return null
        }
        const storage = room.storage
        const link = room
            .lookForAt(LOOK_STRUCTURES, links.storage.x, links.storage.y)
            .filter((structure) => structure.structureType === STRUCTURE_LINK)[0] as
            | StructureLink
            | undefined
        if (!storage || !link) {
            return null
        }
        if (!isStationaryBase(points)) {
            throw new Error('static-link-hauler:getMemory:invalid-points ' + room.name)
        }
        const pos = points.storageLink
        return {
            role: ROLE,
            home: room.name,
            pos,
            sourceId: link.id,
            sinkId: storage.id,
            tasks: [],
        }
    },

    getPosition(room: Room): Position | null {
        const points = getStationaryPointsBase(room)
        if (points === null) {
            return null
        }
        return points.storageLink
    },
}

export function calculateParts(capacity: number): BodyPartConstant[] | null {
    return fromBodyPlanSafe(capacity, [CARRY], { fixed: [MOVE], maxCopies: 9 })
}

export default roleStaticLinkHauler
