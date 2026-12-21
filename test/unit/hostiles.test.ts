import { expect } from 'chai'
import { HostileRecorder, pruneHostileRecord } from '../../src/hostiles'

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

describe('HostileRecorder memory', () => {
    let hostiles: Partial<Creep>[]

    const creep = (username: string, types: BodyPartConstant[]): Partial<Creep> => ({
        owner: { username },
        body: types.map((type) => ({ type, hits: 100 })) as BodyPartDefinition[],
    })

    beforeEach(() => {
        hostiles = []
        ;(global as any).Game = {
            time: 1000,
            rooms: { W1N1: { name: 'W1N1', find: () => hostiles } },
        }
        ;(global as any).Memory = { rooms: { W1N1: {} } }
    })

    it('records nothing while no hostile is in the room', () => {
        new HostileRecorder('W1N1').record()
        expect(Memory.rooms.W1N1.hostiles).to.equal(undefined)
        expect(new HostileRecorder('W1N1').dangerLevel()).to.equal(0)
    })

    it('keeps only the fighting parts of hostiles', () => {
        hostiles = [
            creep('Invader', [MOVE, ATTACK, TOUGH, HEAL, RANGED_ATTACK]),
            creep('Invader', [MOVE, CARRY]),
        ]
        new HostileRecorder('W1N1').record()
        expect(Memory.rooms.W1N1.hostiles![1000].parts).to.deep.equal([
            [ATTACK, HEAL, RANGED_ATTACK],
        ])
        expect(new HostileRecorder('W1N1').dangerLevel()).to.equal(3)
    })

    it('drops an expired record once nothing is in the room', () => {
        hostiles = [creep('Invader', [ATTACK])]
        new HostileRecorder('W1N1').record()
        hostiles = []
        Game.time += 1001
        new HostileRecorder('W1N1').record()
        expect(Memory.rooms.W1N1.hostiles).to.equal(undefined)
    })

    it('prunes expired records, and keeps the rest', () => {
        hostiles = [creep('Invader', [ATTACK])]
        new HostileRecorder('W1N1').record()
        pruneHostileRecord(Memory.rooms.W1N1)
        expect(Memory.rooms.W1N1.hostiles).to.not.equal(undefined)
        Game.time += 1001
        pruneHostileRecord(Memory.rooms.W1N1)
        expect(Memory.rooms.W1N1.hostiles).to.equal(undefined)
    })

    it('gives no danger for a room with no memory', () => {
        expect(HostileRecorder.getDangerLevel('W9N9')).to.equal(0)
    })
})
