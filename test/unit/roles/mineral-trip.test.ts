import { expect } from 'chai'
import { restore, stub, SinonStub } from 'sinon'

import { EnergyHaulerCreep } from '../../../src/roles/energy-hauler'
import * as mineralWithdraw from '../../../src/tasks/mineral-withdraw'

describe('energy hauler mineral trips', () => {
    let minerals: SinonStub

    beforeEach(() => {
        minerals = stub(mineralWithdraw, 'hasMineralsToCollect')
    })

    afterEach(() => restore())

    const hasMineralsForTrip = (capacity: number, available: number): boolean => {
        minerals.callsFake((_: Room, minimum: number) => available >= minimum)
        const creep = { room: {}, store: { getCapacity: () => capacity } }
        return (new EnergyHaulerCreep(creep as any) as any).hasMineralsForTrip()
    }

    it('waits until the container can fill a small hauler', () => {
        expect(hasMineralsForTrip(800, 799)).to.equal(false)
        expect(hasMineralsForTrip(800, 800)).to.equal(true)
    })

    it('goes for 1500 with a hauler that carries more', () => {
        expect(hasMineralsForTrip(2000, 1499)).to.equal(false)
        expect(hasMineralsForTrip(2000, 1500)).to.equal(true)
    })

    it('does not go when there is nothing to collect', () => {
        expect(hasMineralsForTrip(0, 0)).to.equal(false)
    })
})
