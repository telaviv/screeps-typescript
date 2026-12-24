import { expect } from 'chai'
import { restore, SinonStub, stub } from 'sinon'

import * as ExpansionBudget from '../../src/expansion-budget'
import { CONSTRUCTION_FEATURES_V3_VERSION } from '../../src/construction-features'
import { describeClaimTarget } from '../../src/claim-target'
import Empire from '../../src/empire'
import { RoomManager } from '../../src/managers/room-manager'

describe('choosing the next room to claim', () => {
    const TARGET = 'W2N1'
    let base: any
    let addClaim: SinonStub
    let findCandidates: SinonStub
    let isAllowed: boolean

    beforeEach(() => {
        isAllowed = true
        base = { name: 'W1N1', memory: { mines: [] }, controller: { my: true }, find: () => [{}] }
        ;(global as any).USERNAME = 'me'
        ;(global as any).Game = {
            time: 1000,
            gcl: { level: 2 },
            rooms: { W1N1: base },
            cpu: { getUsed: () => 0 },
        }
        ;(global as any).Memory = {
            rooms: {
                W1N1: base.memory,
                [TARGET]: {
                    scout: { sourceCount: 2 },
                    constructionFeaturesV3: {
                        type: 'base',
                        version: CONSTRUCTION_FEATURES_V3_VERSION,
                    },
                },
            },
        }
        stub(ExpansionBudget, 'getClaimBudget').callsFake(() => ({ allowed: isAllowed } as any))
        stub(RoomManager, 'getAllClaimTasks').returns([])
        addClaim = stub(RoomManager.prototype, 'addClaimRoomTask')
        findCandidates = stub(Empire.prototype, 'findClaimCandidates').returns(['W5N5'])
        stub(Empire.prototype, 'rankClaimPairs').callsFake((candidates) =>
            candidates.map((candidate) => ({ candidate, claimer: 'W1N1' } as any)),
        )
    })

    afterEach(() => restore())

    const claimed = () => {
        new Empire().autoClaim()
        return addClaim.args.map(([room]) => room as string)
    }

    it('claims the best candidate when none is chosen', () => {
        expect(claimed()).to.deep.equal(['W5N5'])
    })

    it('claims the chosen room, though it is no candidate', () => {
        global.claimTarget.set(TARGET)
        expect(claimed()).to.deep.equal([TARGET])
        expect(findCandidates.called).to.equal(false)
    })

    it('still waits for the GCL and the CPU budget', () => {
        global.claimTarget.set(TARGET)
        isAllowed = false
        expect(claimed()).to.deep.equal([])
        isAllowed = true
        ;(Game.gcl as any).level = 1
        expect(claimed()).to.deep.equal([])
    })

    it('claims nothing else while the chosen room is taken', () => {
        global.claimTarget.set(TARGET)
        Memory.rooms[TARGET].scout!.controllerOwner = 'someone'
        expect(claimed()).to.deep.equal([])
        expect(describeClaimTarget()).to.contain('someone owned it')
    })

    it('waits until the chosen room is looted, as the claimer destroys what is left', () => {
        global.claimTarget.set(TARGET)
        base.memory.loot = { target: TARGET, what: 'energy', haulers: 4 }
        expect(claimed()).to.deep.equal([])
        delete base.memory.loot
        expect(claimed()).to.deep.equal([TARGET])
    })

    it('claims nothing where the base does not fit', () => {
        global.claimTarget.set(TARGET)
        ;(Memory.rooms[TARGET].constructionFeaturesV3 as any).type = 'mine'
        expect(claimed()).to.deep.equal([])
    })

    it('chooses by score again once the room is ours, or the choice is cleared', () => {
        global.claimTarget.set(TARGET)
        Game.rooms[TARGET] = { name: TARGET, controller: { my: true }, memory: {} } as any
        ;(Game.gcl as any).level = 3
        expect(claimed()).to.deep.equal(['W5N5'])
        expect(Memory.claimTarget).to.equal(undefined)

        delete Game.rooms[TARGET]
        global.claimTarget.set(TARGET)
        global.claimTarget.clear()
        expect(claimed()).to.deep.equal(['W5N5', 'W5N5'])
    })
})
