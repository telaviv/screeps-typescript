import * as TimeCache from 'utils/time-cache'

/** Whether any of the creep's parts are boosted. */
export function isBoosted(creep: Creep): boolean {
    return creep.body.some((part) => !!part.boost)
}

/**
 * Whether one of the room's static upgraders is boosted. A boost lasts only as long as the creep,
 * so nothing may hold that upgrader back: it does not slow down when the storage is low, the storage
 * keeps feeding it, and no other creep takes its share of an RCL 8 controller.
 */
export function hasBoostedUpgrader(room: Room): boolean {
    return getRoomsWithBoostedUpgrader().has(room.name)
}

/** Names of the rooms that have a boosted static upgrader */
function getRoomsWithBoostedUpgrader(): Set<string> {
    return TimeCache.get('boosted-upgrader:rooms', () => {
        const boosted = Object.values(Game.creeps).filter(
            (creep) => creep.memory.role === 'static-upgrader' && isBoosted(creep),
        )
        return new Set(boosted.map((creep) => creep.memory.home ?? creep.room.name))
    })
}
