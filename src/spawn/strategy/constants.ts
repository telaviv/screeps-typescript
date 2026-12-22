export const MIN_USEFUL_LINK_ENERGY = BODYPART_COST[CARRY] * 9 + BODYPART_COST[MOVE]
/** Max energy to spend on a harvester when operating at limited capacity (6M 6W 1C) */
export const MAX_LIMITED_HARVESTER_CAPACITY =
    BODYPART_COST[MOVE] * 6 + BODYPART_COST[WORK] * 6 + BODYPART_COST[CARRY]
/** Energy to spend on a mine's harvester. Pays for 6 WORK parts, or 7 with roads: enough to empty a reserved source. */
export const MINE_HARVESTER_CAPACITY = MAX_LIMITED_HARVESTER_CAPACITY
export const MAX_USEFUL_ENERGY =
    BODYPART_COST[CARRY] * 12 + BODYPART_COST[WORK] * 12 + BODYPART_COST[MOVE] * 24
export const LATENT_WORKER_INTERVAL_MULTIPLIER = 200
export const SPAWN_CHECK_MOD = 4
export const UPGRADERS_COUNT = 1
export const BUILDERS_COUNT = 1
/** Workers a base with static upgraders at a container keeps: they build and repair */
export const MAX_WORKERS_WITH_CONTAINER = 2
export const MASON_COUNT = 1
/** Smallest builder worth sending to a mine, in WORK parts */
export const MIN_MINE_BUILDER_PARTS = 4
/** Cost of each WORK part in a logistics creep, including the CARRY and MOVE parts it comes with */
export const LOGISTICS_UNIT_COST =
    BODYPART_COST[WORK] + BODYPART_COST[CARRY] + BODYPART_COST[MOVE] * 2
export const RESCUE_WORKER_COUNT = 3
export const ATTACKERS_COUNT = 2
