import { expect } from 'chai'
import { HostileRecorder } from '../../src/hostiles'

describe('HostileRecorder.playerThreat()', () => {
    let hostiles: Partial<Creep>[]

    const creep = (username: string): Partial<Creep> => ({
        owner: { username },
        body: [{ type: ATTACK, hits: 100 }] as BodyPartDefinition[],
    })

    beforeEach(() => {
        hostiles = []
        ;(global as any).Game = {
            time: 1000,
            rooms: { W1N1: { name: 'W1N1', find: () => hostiles } },
        }
        ;(global as any).Memory = { rooms: { W1N1: {} } }
    })

    it('is no threat once an NPC attack is over', () => {
        hostiles = [creep('Invader')]
        new HostileRecorder('W1N1').record()
        hostiles = []
        Game.time += 1
        const recorder = new HostileRecorder('W1N1')
        recorder.record()
        expect(recorder.dangerLevel()).to.equal(1)
        expect(recorder.playerThreat()).to.equal(false)
    })

    it('stays a threat after a player attack, until the window ends', () => {
        hostiles = [creep('Enemy')]
        new HostileRecorder('W1N1').record()
        hostiles = []
        Game.time += 1
        const recorder = new HostileRecorder('W1N1')
        recorder.record()
        expect(recorder.playerThreat()).to.equal(true)
        Game.time += 1000
        expect(recorder.playerThreat()).to.equal(false)
    })

    it('remembers a player seen with a stronger NPC attack', () => {
        hostiles = [creep('Enemy')]
        new HostileRecorder('W1N1').record()
        hostiles = [creep('Invader'), creep('Invader')]
        Game.time += 1
        const recorder = new HostileRecorder('W1N1')
        recorder.record()
        expect(recorder.dangerLevel()).to.equal(2)
        expect(recorder.playerThreat()).to.equal(true)
    })
})
