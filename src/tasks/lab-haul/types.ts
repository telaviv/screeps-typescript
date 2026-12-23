import { LabJob } from 'managers/lab-manager'
import { Task } from '../types'

/** A whole trip for the labs: takes a resource from one structure, and brings it to another */
export interface LabHaulTask extends Task<'lab-haul'>, LabJob {
    type: 'lab-haul'
    creep: string
    /** Whether the creep has what it came for, and is on its way to deliver it */
    loaded?: boolean
}
