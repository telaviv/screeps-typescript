import * as PickupTask from 'tasks/pickup'
import * as WithdrawTask from 'tasks/withdraw'
import { ResourceCreep } from 'tasks/types'
import { WithdrawObject } from 'tasks/withdraw/object'
import { isAtLinkedSource } from 'managers/link-manager'
import { isNextToStorage } from 'utils/storage-drop'
import { getVirtualControllerLink, isStorageStructure } from 'utils/virtual-storage'

/** Least energy worth the extra tick */
const MIN_TOP_UP = 50

/** Whether a tombstone, ruin or container has enough unclaimed energy to be worth a tick */
function hasEnergyToSpare(target: Tombstone | Ruin | StructureContainer): boolean {
    return WithdrawObject.get(target.id).resourcesAvailable(RESOURCE_ENERGY) >= MIN_TOP_UP
}

/**
 * Before delivering, takes energy within 1 tile while there is room for at least 50 more: one more
 * tick and no more walking. Takes piles, tombstones and ruins, and with `containers` also
 * containers, only energy no one else has claimed. Never energy left by the storage, nor from the
 * storage, the container standing in for it, the controller's container, or the container at a
 * source with a link. Returns true if a task was added.
 */
export function topUpNearby(
    creep: ResourceCreep & { memory: { home: string } },
    opts: { containers: boolean },
): boolean {
    if (creep.store.getFreeCapacity() < MIN_TOP_UP) {
        return false
    }
    const home = creep.memory.home
    const piles = creep.pos.findInRange(FIND_DROPPED_RESOURCES, 1, {
        filter: (resource) =>
            resource.resourceType === RESOURCE_ENERGY && !isNextToStorage(resource, home),
    })
    for (const pile of piles) {
        if (PickupTask.addPickupTask(creep, pile)) {
            return true
        }
    }
    const remains: (Tombstone | Ruin)[] = [
        ...creep.pos.findInRange(FIND_TOMBSTONES, 1),
        ...creep.pos.findInRange(FIND_RUINS, 1),
    ]
    for (const target of remains) {
        if (hasEnergyToSpare(target) && WithdrawTask.addWithdrawTask(creep, target)) {
            return true
        }
    }
    if (!opts.containers) {
        return false
    }
    const controllerLink = getVirtualControllerLink(home)
    const containers = creep.pos.findInRange<StructureContainer>(FIND_STRUCTURES, 1, {
        filter: (structure) =>
            structure.structureType === STRUCTURE_CONTAINER &&
            structure.id !== controllerLink?.id &&
            !isStorageStructure(structure) &&
            !isAtLinkedSource(structure, home),
    })
    for (const container of containers) {
        if (hasEnergyToSpare(container) && WithdrawTask.addWithdrawTask(creep, container)) {
            return true
        }
    }
    return false
}
