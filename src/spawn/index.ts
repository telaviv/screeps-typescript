import { SpawnManager, getSpawnManager } from 'managers/spawn-manager'
import RCL_2 from './strategy/rcl-2'
import { StrategyPhase } from 'strategy'

type SpawnRunner = (spawnManager: SpawnManager) => void

const SPAWN_STRATEGIES: { [k: string]: SpawnRunner } = {
    [StrategyPhase.RCL_0]: RCL_2,
    [StrategyPhase.RCL_1]: RCL_2,
    [StrategyPhase.RCL_2]: RCL_2,
    [StrategyPhase.RCL_3]: RCL_2,
    [StrategyPhase.RCL_4]: RCL_2,
    [StrategyPhase.RCL_5]: RCL_2,
    [StrategyPhase.RCL_6]: RCL_2,
    [StrategyPhase.RCL_7]: RCL_2,
    [StrategyPhase.RCL_8]: RCL_2,
}

/** Called each tick for each base: has its spawns make the creep it needs most, if any */
function runSpawns(room: Room): void {
    const spawnManager = getSpawnManager(room)
    if (spawnManager.count() === 0) {
        return
    }
    spawnManager.recordUse()
    SPAWN_STRATEGIES[room.memory.strategy](spawnManager)
}

export { runSpawns }
