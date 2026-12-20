import { expect } from 'chai'
import { stub } from 'sinon'

import Empire from '../../src/empire'

const base = (name: string, energyCapacityAvailable: number) =>
    ({
        name,
        energyCapacityAvailable,
        controller: { my: true },
        memory: {},
        find: () => [{}],
    } as unknown as Room)

/** Rooms in a row: R1N9 - R2N9 - ... - R8N9 */
const describeExits = (roomName: string) => {
    const x = Number(roomName.slice(1, roomName.indexOf('N')))
    const exits: Record<string, string> = {}
    if (x > 1) exits[7] = `R${x - 1}N9`
    if (x < 8) exits[3] = `R${x + 1}N9`
    return exits
}

describe('claim candidates coming into reach', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const g = global as any

    beforeEach(() => {
        g.Game = {
            time: 1,
            cpu: { getUsed: () => 0 },
            rooms: { R1N9: base('R1N9', 650), R6N9: base('R6N9', 300) },
            map: { describeExits, getRoomStatus: () => ({ status: 'normal' }) },
        }
        g.Memory = { rooms: {} }
    })

    const empireWith = (candidates: (bases?: string[]) => string[]) => {
        const empire = new Empire()
        stub(empire, 'findClaimCandidates').callsFake(candidates)
        return empire
    }

    it('lists candidates only a young base reaches, with that base and its distance', () => {
        const empire = empireWith((bases) => (bases ? ['R2N9', 'R8N9'] : ['R2N9']))
        expect(empire.findCandidatesComingIntoReach()).to.deep.equal([
            { candidate: 'R8N9', base: 'R6N9', distance: 2 },
        ])
    })

    it('lists none when every base can already launch a claim', () => {
        g.Game.rooms.R6N9 = base('R6N9', 650)
        const empire = empireWith(() => ['R2N9', 'R8N9'])
        expect(empire.findCandidatesComingIntoReach()).to.deep.equal([])
    })
})
