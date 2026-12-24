import { SpawnManager } from 'managers/spawn-manager'
import { ResourceCreep, ResourceCreepMemory } from 'tasks/types'
import { createTravelTask, run as travelTaskRunner } from 'tasks/travel'
import { profile, wrap } from 'utils/profiling'
import { LogisticsCreep } from './logistics-constants'
import { isTravelTask } from 'tasks/travel/utils'
import { createCreepName } from 'utils/creep-name'

const ROLE = 'scout'

export interface Scout extends ResourceCreep {
    memory: ScoutMemory
}

interface ScoutMemory extends ResourceCreepMemory {
    role: 'scout'
    home: string
}

export function isScout(creep: Creep): creep is Scout {
    return (creep as LogisticsCreep).memory.role === ROLE
}

export class ScoutCreep {
    readonly creep: Scout

    constructor(creep: Scout) {
        this.creep = creep
    }

    get memory(): ScoutMemory {
        return this.creep.memory
    }

    @profile
    // eslint-disable-next-line @typescript-eslint/no-empty-function
    run(): void {
        if (this.creep.spawning) {
            return
        }
        this.creep.notifyWhenAttacked(false)
        if (this.creep.memory.tasks.length === 0) {
            return
        }
        if (isTravelTask(this.creep.memory.tasks[0])) {
            travelTaskRunner(this.creep.memory.tasks[0], this.creep)
        }
    }
}

const roleScout = {
    run: wrap((creep: Scout) => {
        const scout = new ScoutCreep(creep)
        scout.run()
    }, 'roleScout:run'),

    create(
        spawnManager: SpawnManager,
        destination: string,
        permanent = false,
        opts: SpawnOptions = {},
        waypoints?: string[],
    ): number {
        const name = createCreepName(ROLE)
        const tasks = [
            ...(waypoints ?? []).map((room) => createTravelTask(name, room, false, true)),
            createTravelTask(name, destination, permanent),
        ]
        return spawnManager.spawnCreep([MOVE], name, {
            memory: {
                role: ROLE,
                home: spawnManager.room.name,
                tasks,
                idleTimestamp: null,
            } as ScoutMemory,
            ...opts,
        })
    },
}

export default roleScout
