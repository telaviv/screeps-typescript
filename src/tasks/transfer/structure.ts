import * as TimeCache from 'utils/time-cache'
import { mprofile, profile } from 'utils/profiling'
import { ResourceCreep } from 'tasks/types'
import { TransferTask } from 'tasks/transfer/types'
import autoIncrement from 'utils/autoincrement'
import { currentEnergyHeld } from 'utils/creep'
import { getAllTasks } from 'tasks/utils'
import { isTransferTask } from 'tasks/transfer/utils'

const CACHE_KEY = 'transfer-structure:remainingCapacity'
const ALL_STRUCTURES_CACHE_KEY = 'transfer-structure:all-structures'

type Transferable = AnyStoreStructure

export class TransferStructure {
    public readonly structure: AnyStoreStructure
    public readonly tasks: TransferTask[]

    public constructor(structure: AnyStoreStructure, tasks: TransferTask[]) {
        this.structure = structure
        this.tasks = tasks
    }

    /** Uses the claims already grouped this tick: going through every creep's tasks is slow */
    public static get(id: Id<AnyStoreStructure>): TransferStructure {
        const claimed = TransferStructure.getAllStructures()[id]
        if (claimed) {
            return claimed
        }
        const structure = Game.getObjectById<AnyStoreStructure>(id)
        if (structure === null) {
            throw new Error(`structure id ${id} doesn't exist`)
        }
        return new TransferStructure(structure, [])
    }

    @mprofile('TransferStructure:getAllStructures')
    public static getAllStructures(): Partial<Record<Id<Transferable>, TransferStructure>> {
        return TimeCache.get(ALL_STRUCTURES_CACHE_KEY, () => {
            // Group tasks by structure ID first to avoid O(n²) complexity
            const tasksByStructure = new Map<Id<AnyStoreStructure>, TransferTask[]>()

            for (const task of getAllTasks()) {
                if (isTransferTask(task)) {
                    const existing = tasksByStructure.get(task.structureId)
                    if (existing) {
                        existing.push(task)
                    } else {
                        tasksByStructure.set(task.structureId, [task])
                    }
                }
            }

            // Now create TransferStructure instances with pre-grouped tasks
            const transferStructures: Record<string, TransferStructure> = {}
            for (const [structureId, tasks] of tasksByStructure.entries()) {
                const structure = Game.getObjectById<AnyStoreStructure>(structureId)
                if (structure !== null) {
                    transferStructures[structureId] = new TransferStructure(structure, tasks)
                }
            }

            return transferStructures
        })
    }

    /** Forgets this tick's claims on a structure, after a claim was taken from a creep */
    public static forgetClaims(id: Id<AnyStoreStructure>): void {
        TimeCache.clearRecord(`${CACHE_KEY}:${id}`)
        TimeCache.clearRecord(ALL_STRUCTURES_CACHE_KEY)
    }

    @profile
    public remainingCapacity(resource: ResourceConstant = RESOURCE_ENERGY): number {
        return TimeCache.get(`${CACHE_KEY}:${this.structure.id}`, () => {
            if (this.structure.store === null) {
                return 0
            }
            const capacity = this.structure.store.getFreeCapacity(resource) || 0
            return capacity - this.sumOfTransfers(resource)
        })
    }

    public makeRequest(
        creep: ResourceCreep,
        resource: ResourceConstant = RESOURCE_ENERGY,
    ): TransferTask {
        const creepEnergyAvailable = currentEnergyHeld(creep)
        if (creepEnergyAvailable <= 0) {
            throw new Error(`creep ${creep.name} was trying to make request`)
        }
        const structureCapacity = this.remainingCapacity(resource)
        const amountToTransfer = Math.min(creepEnergyAvailable, structureCapacity)
        const task = {
            type: 'transfer' as const,
            id: autoIncrement().toString(),
            creep: creep.name,
            structureId: this.structure.id,
            amount: amountToTransfer,
            timestamp: Game.time,
            resourceType: resource,
            complete: false,
        }
        this.tasks.push(task)
        TimeCache.clearRecord(`${CACHE_KEY}:${this.structure.id}`)
        // Adds this claim to the tick's list, as going through every creep's tasks again is slow.
        // The list starts over from the creeps' tasks each tick, and when a claim is taken away.
        TransferStructure.getAllStructures()[this.structure.id] = this
        return task
    }

    @profile
    private sumOfTransfers(resource: ResourceConstant): number {
        return this.tasks
            .filter((task) => task.resourceType === resource)
            .reduce((acc, val) => acc + val.amount, 0)
    }
}
