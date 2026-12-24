import { SpawnManager } from 'managers/spawn-manager'
import * as Logger from 'utils/logger'
import { createCreepName } from 'utils/creep-name'
import includes from 'lodash/includes'

export function spawnCreep(
    spawnManager: SpawnManager,
    body: BodyPartConstant[],
    name: string,
    room: string,
    opts?: SpawnOptions,
): ScreepsReturnCode {
    const uniqueName = createCreepName(name, room)
    const err = spawnManager.spawnCreep(body, uniqueName, opts)
    if (!includes([OK, ERR_BUSY, ERR_NOT_ENOUGH_ENERGY], err)) {
        Logger.warning('spawnCreep:failed', err, JSON.stringify(body), uniqueName)
    }
    return err
}
