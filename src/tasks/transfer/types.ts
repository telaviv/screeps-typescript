import { Task } from '../types'

export interface TransferTask extends Task<'transfer'> {
    type: 'transfer'
    /** The creep bringing the energy */
    creep: string
    structureId: Id<AnyStoreStructure>
    amount: number
    resourceType: ResourceConstant
}
