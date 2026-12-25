/**
 * The storage another player left in a room we claim. The game lets it stand and lets our creeps
 * use it, so the new base lives off what is in it. A room holds only one storage, whoever built it:
 * ours is built once the old one is used up and torn down.
 */

/** With less than this in it, an old storage is not worth keeping: it only stands in ours' way */
export const MIN_OLD_STOCK = 5000

/** The storage another player left in a room that is ours now, or null */
export function getOldStorage(room: Room | undefined): StructureStorage | null {
    const storage = room?.controller?.my ? room.storage : undefined
    return storage?.my === false ? storage : null
}

/**
 * Whether nothing of ours may destroy a structure: another player's storage with something in it, in
 * a room that is ours, or in the unowned room chosen to be claimed next (see claimTarget). Anywhere
 * else it is a target like any other, as its owner could come back for it.
 */
export function isStockToKeep(structure: Structure): boolean {
    if (structure.structureType !== STRUCTURE_STORAGE) {
        return false
    }
    const { room, my, store } = structure as StructureStorage
    const controller = room?.controller
    const isOurs = !!controller?.my
    const isNextClaim = !!controller && !controller.owner && Memory.claimTarget === room.name
    return my === false && (isOurs || isNextClaim) && store.getUsedCapacity() >= MIN_OLD_STOCK
}
