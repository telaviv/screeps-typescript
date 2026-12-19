import { Game } from '../mock'
global.Game = Game

import { SinonStub, stub } from 'sinon'
import { expect } from 'chai'

import { DistanceTTL, ScoutManager } from '../../../src/managers/scout-manager'

describe.skip('ScoutManager', () => {
    describe('findNextRoomToScout', () => {
        it('should return null if getClosestRooms returns an empty array', () => {
            const world = { getClosestRooms: stub() }
            world.getClosestRooms.returns([])
            // Mock the scout room data
            const scoutManager = new ScoutManager(world as any, new Map(), {}, 100)
            const nextRoomToScout = scoutManager.findNextRoomToScout()
            expect(nextRoomToScout).to.be.null
        })

        it('should return the closest room', () => {
            const ownedRoomProgress = new Map()
            ownedRoomProgress.set('W5N8', 0)
            ownedRoomProgress.set('W3N8', 0)
            const world = { getClosestRooms: stub() }
            world.getClosestRooms.returns([
                { roomName: 'W5N8', distance: 1 },
                { roomName: 'W3N8', distance: 2 },
            ])

            const scoutManager = new ScoutManager(world as any, ownedRoomProgress, {}, 100)
            const nextRoomToScout = scoutManager.findNextRoomToScout()
            expect(nextRoomToScout).to.equal('W5N8')
        })

        it('should return the room that has not been scouted', () => {
            const ownedRoomProgress = new Map()
            ownedRoomProgress.set('W5N8', 0)
            ownedRoomProgress.set('W3N8', 0)
            const world = { getClosestRooms: stub() }
            let scoutRoomData = {
                W5N8: { updatedAt: 1 },
            }
            const featureRoomData = {
                W5N8: true,
                W3N8: true,
            }
            world.getClosestRooms.returns([
                { roomName: 'W5N8', distance: 1 },
                { roomName: 'W3N8', distance: 2 },
            ])
            const scoutManager = new ScoutManager(
                world as any,
                ownedRoomProgress,
                featureRoomData as any,
                2,
            )
            const nextRoomToScout = scoutManager.findNextRoomToScout()
            expect(nextRoomToScout).to.equal('W3N8')
        })

        it('should return the room that has no features', () => {
            const ownedRoomProgress = new Map()
            ownedRoomProgress.set('W5N8', 0)
            ownedRoomProgress.set('W3N8', 0)
            const world = { getClosestRooms: stub() }
            let scoutRoomData = {
                W5N8: { updatedAt: 1 },
                W3N8: { updatedAt: 1 },
            }
            const featureRoomData = {
                W5N8: true,
                W3N8: false,
            }
            world.getClosestRooms.returns([
                { roomName: 'W5N8', distance: 1 },
                { roomName: 'W3N8', distance: 2 },
            ])
            const scoutManager = new ScoutManager(
                world as any,
                ownedRoomProgress,
                featureRoomData as any,
                2,
            )
            const nextRoomToScout = scoutManager.findNextRoomToScout()
            expect(nextRoomToScout).to.equal('W3N8')
        })

        it('should return the room that has expired their ttl', () => {
            const ownedRoomProgress = new Map()
            ownedRoomProgress.set('W5N8', 0)
            ownedRoomProgress.set('W3N8', 0)
            const world = { getClosestRooms: stub() }
            let scoutRoomData = {
                W5N8: { updatedAt: DistanceTTL[1] },
                W3N8: { updatedAt: 0 }, // should be passed ttl
            }
            let featureRoomData = {
                W5N8: true,
                W3N8: true,
            }
            world.getClosestRooms.returns([
                { roomName: 'W5N8', distance: 1 },
                { roomName: 'W3N8', distance: 2 },
            ])
            const scoutManager = new ScoutManager(
                world as any,
                ownedRoomProgress,
                featureRoomData as any,
                DistanceTTL[2] + 1,
            )
            const nextRoomToScout = scoutManager.findNextRoomToScout()
            expect(nextRoomToScout).to.equal('W3N8')
        })
    })
})

describe('ScoutManager.run spawn requests', () => {
    const HOME = 'W3N3'
    const globals = global as any
    let savedGame: any
    let savedMemory: any
    let stubs: SinonStub[]

    const addScout = (name: string, destination?: string, room = HOME) => {
        globals.Game.creeps[name] = {
            name,
            room: { name: room },
            memory: {
                role: 'scout',
                tasks: destination ? [{ type: 'travel', destination, permanent: false }] : [],
            },
        }
    }

    const runManager = () => {
        const world = {
            getClosestRooms: () =>
                ['W1N1', 'W2N2', 'W4N4', 'W5N3'].map((roomName) => ({ roomName, distance: 1 })),
        }
        new ScoutManager(world as any, new Map([[HOME, 0]]), {}, 100).run()
    }

    const queuedRooms = () =>
        (globals.Memory.rooms[HOME].tasks ?? []).map((task: any) => task.data.room)

    beforeEach(() => {
        savedGame = globals.Game
        savedMemory = globals.Memory
        globals.Memory = { rooms: { [HOME]: {} } }
        globals.Game = {
            ...savedGame,
            creeps: {},
            rooms: { [HOME]: { name: HOME, memory: globals.Memory.rooms[HOME] } },
            map: {
                getRoomLinearDistance: (a: string, b: string) => {
                    const [ax, ay] = a.match(/\d+/g)!.map(Number)
                    const [bx, by] = b.match(/\d+/g)!.map(Number)
                    return Math.max(Math.abs(ax - bx), Math.abs(ay - by))
                },
            },
        }
        const proto = ScoutManager.prototype as any
        stubs = [
            stub(proto, 'recordScoutData'),
            stub(proto, 'checkFirstBaseScoutingComplete'),
            stub(proto, 'findBestRoomToCreateScout').returns(HOME),
        ]
    })

    afterEach(() => {
        stubs.forEach((s) => s.restore())
        globals.Game = savedGame
        globals.Memory = savedMemory
    })

    it('requests a scout when there are none, and does not queue a second', () => {
        runManager()
        runManager()
        expect(queuedRooms()).to.deep.equal(['W1N1'])
    })

    it('requests a second scout while only one is busy', () => {
        addScout('scout1', 'W1N1')
        runManager()
        expect(queuedRooms()).to.deep.equal(['W2N2'])
    })

    it("does not request another scout while both of a room's scouts are busy", () => {
        addScout('scout1', 'W1N1')
        addScout('scout2', 'W2N2')
        runManager()
        expect(queuedRooms()).to.deep.equal([])
    })

    it('gives every idle scout a different room', () => {
        addScout('scout1')
        addScout('scout2')
        runManager()
        const destinations = ['scout1', 'scout2'].map(
            (name) => globals.Game.creeps[name].memory.tasks[0].destination,
        )
        // Both are at home: the nearest rooms to it, and on a tie the one first in home order.
        // W4N4 is a source keeper room, so it is never scouted.
        expect(destinations).to.deep.equal(['W2N2', 'W1N1'])
        expect(queuedRooms()).to.deep.equal([])
    })

    it('sends a scout that is out to the room nearest to it, not the one nearest home', () => {
        addScout('scout1', undefined, 'W8N3')
        runManager()
        expect(globals.Game.creeps.scout1.memory.tasks[0].destination).to.equal('W5N3')
    })

    it('leaves a scout too far from every room waiting, and sends one from a closer base', () => {
        addScout('scout1', undefined, 'W20N3')
        runManager()
        expect(globals.Game.creeps.scout1.memory.tasks).to.deep.equal([])
        expect(queuedRooms()).to.deep.equal(['W1N1'])
    })

    it('passes over a room no base can send a scout to', () => {
        stubs[2].withArgs('W1N1').returns(null)
        runManager()
        expect(queuedRooms()).to.deep.equal(['W2N2'])
    })

    it('gives no room to a scout whose search just failed', () => {
        addScout('scout1')
        globals.Game.time = 100
        globals.Game.creeps.scout1.memory.noPathAt = 80
        runManager()
        expect(globals.Game.creeps.scout1.memory.tasks).to.deep.equal([])
        globals.Game.creeps.scout1.memory.noPathAt = 40
        runManager()
        expect(globals.Game.creeps.scout1.memory.tasks).to.have.length(1)
    })
})
