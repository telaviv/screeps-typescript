import { Game } from '../mock'
global.Game = Game

import { SinonStub, stub } from 'sinon'
import { expect } from 'chai'

import {
    DistanceTTL,
    EXPIRATION_TTL,
    FREE_BASE_REFRESH_TICKS,
    FREE_ROOM_REFRESH_TICKS,
    OTHER_BASE_REFRESH_TICKS,
    ScoutManager,
    findMostRewardingRoom,
    refreshTicks,
} from '../../../src/managers/scout-manager'
import * as roomUtils from '../../../src/utils/room'

/** Exits of a grid of rooms WxNy: each room leads to the rooms one step along x or y */
const gridExits = (roomName: string): ExitsInformation => {
    const [x, y] = roomName.match(/\d+/g)!.map(Number)
    const exits: Record<string, string> = { '1': `W${x}N${y + 1}`, '5': `W${x}N${y - 1}` }
    exits['3'] = `W${x - 1}N${y}`
    exits['7'] = `W${x + 1}N${y}`
    return exits as ExitsInformation
}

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

    /** The rooms the world finds around the owned rooms */
    let areaRooms: string[]

    const addScout = (name: string, destination?: string, room = HOME) => {
        globals.Game.creeps[name] = {
            name,
            room: { name: room },
            suicide: stub(),
            memory: {
                role: 'scout',
                tasks: destination ? [{ type: 'travel', destination, permanent: false }] : [],
            },
        }
    }

    const runManager = (time = 100) => {
        const world = {
            getClosestRooms: () => areaRooms.map((roomName) => ({ roomName, distance: 1 })),
            describeExits: gridExits,
        }
        new ScoutManager(world as any, new Map([[HOME, 0]]), {}, time).run()
    }

    const queuedRooms = () =>
        (globals.Memory.rooms[HOME].tasks ?? []).map((task: any) => task.data.room)

    beforeEach(() => {
        savedGame = globals.Game
        savedMemory = globals.Memory
        globals.Memory = { rooms: { [HOME]: {} } }
        areaRooms = ['W1N1', 'W2N2', 'W4N4', 'W5N3']
        globals.Game = {
            ...savedGame,
            creeps: {},
            rooms: { [HOME]: { name: HOME, memory: globals.Memory.rooms[HOME] } },
            map: {
                describeExits: gridExits,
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

    it('clears expired scout data only every SCOUT_CLEANUP_INTERVAL ticks', () => {
        const clear = stub(ScoutManager.prototype, 'clearOldScoutData')
        stubs.push(clear)
        const world = {
            getClosestRooms: () => areaRooms.map((roomName) => ({ roomName, distance: 1 })),
            describeExits: gridExits,
        }
        for (const time of [199, 200, 201]) {
            new ScoutManager(world as any, new Map([[HOME, 0]]), {}, time).run()
        }
        expect(clear.callCount).to.equal(1)
    })

    it('requests a scout when there are none, and does not queue a second', () => {
        runManager()
        runManager()
        expect(queuedRooms()).to.deep.equal(['W1N1'])
    })

    it('looks every 10 ticks whether to request one', () => {
        runManager(101)
        expect(queuedRooms()).to.deep.equal([])
        runManager(110)
        expect(queuedRooms()).to.deep.equal(['W1N1'])
    })

    it('gives a scout without work a room on any tick', () => {
        addScout('scout1')
        runManager(101)
        expect(globals.Game.creeps.scout1.memory).to.have.nested.property('tasks[0].destination')
    })

    it('requests a second scout once there are more than 20 rooms to scout', () => {
        addScout('scout1', 'W1N1')
        runManager()
        expect(queuedRooms()).to.deep.equal([])
        // 21 rooms: W10N1, W20N1 and W30N1 are highways, which are not scouted
        areaRooms = Array.from({ length: 24 }, (_, i) => `W${i + 1}N1`)
        runManager()
        expect(queuedRooms()).to.deep.equal(['W2N1'])
    })

    it('keeps no more than 3 scouts however many rooms there are to scout', () => {
        areaRooms = Array.from({ length: 100 }, (_, i) => `W${i + 1}N1`)
        addScout('scout1', 'W1N1')
        addScout('scout2', 'W2N1')
        addScout('scout3', 'W3N1')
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
        // Both are at home. The way to W1N1 passes W2N2, so the first goes there; the second
        // gets the nearest room left, and on a tie the one first in home order. W4N4 is a source
        // keeper room, so it is never scouted.
        expect(destinations).to.deep.equal(['W1N1', 'W2N2'])
        expect(queuedRooms()).to.deep.equal([])
    })

    it('sends a scout that is out to the room nearest to it, not the one nearest home', () => {
        addScout('scout1', undefined, 'W8N3')
        runManager()
        expect(globals.Game.creeps.scout1.memory.tasks[0].destination).to.equal('W5N3')
    })

    it('sends a scout with no room to scout within reach to the nearest one anyway', () => {
        addScout('scout1', undefined, 'W20N3')
        runManager()
        expect(globals.Game.creeps.scout1.memory.tasks[0].destination).to.equal('W5N3')
    })

    it('retires an idle scout when nothing is left to scout', () => {
        areaRooms = []
        addScout('scout1')
        runManager()
        expect(globals.Game.creeps.scout1.suicide.calledOnce).to.equal(true)
    })

    it('looks at a scouted room again once it is due, after rooms never scouted', () => {
        const scouted = { updatedAt: 1, version: '9.9.9' }
        globals.Memory.rooms.W1N1 = { scout: scouted }
        const features = { W1N1: { type: 'mine' } } as any
        const world = {
            getClosestRooms: () => areaRooms.map((roomName) => ({ roomName, distance: 1 })),
            describeExits: gridExits,
        }
        const at = (time: number) =>
            new ScoutManager(world as any, new Map([[HOME, 0]]), features, time)
        expect(at(FREE_ROOM_REFRESH_TICKS).findRoomsToScout(new Set())).to.deep.equal([
            'W2N2',
            'W5N3',
        ])
        expect(at(FREE_ROOM_REFRESH_TICKS + 1).findRoomsToScout(new Set())).to.deep.equal([
            'W2N2',
            'W5N3',
            'W1N1',
        ])
    })

    it('keeps old scout data inside the area, and clears it outside', () => {
        // The manager runs at tick 100
        const old = { updatedAt: 100 - EXPIRATION_TTL - 1, version: '9.9.9' }
        globals.Memory.rooms.W1N1 = { scout: { ...old } }
        globals.Memory.rooms.W31N31 = { scout: { ...old } }
        runManager()
        expect(globals.Memory.rooms.W1N1.scout).to.not.equal(undefined)
        expect(globals.Memory.rooms.W31N31.scout).to.equal(undefined)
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

describe('findMostRewardingRoom', () => {
    it('picks the room whose way there passes the most rooms that need scouting', () => {
        // From W5N5, W5N1 is 4 steps through W5N4, W5N3 and W5N2; W6N5 is next door
        const rooms = ['W6N5', 'W5N4', 'W5N2', 'W5N1']
        expect(findMostRewardingRoom('W5N5', rooms, gridExits)).to.equal('W5N1')
    })

    it('picks the nearer room when two ways pass as many rooms', () => {
        expect(findMostRewardingRoom('W5N5', ['W5N3', 'W5N4', 'W8N5'], gridExits)).to.equal('W5N3')
        expect(findMostRewardingRoom('W5N5', ['W6N5', 'W5N4'], gridExits)).to.equal('W6N5')
    })

    it('leaves out rooms more than MAX_ROAM_DISTANCE steps away', () => {
        expect(findMostRewardingRoom('W5N5', ['W5N11'], gridExits)).to.equal(null)
        expect(findMostRewardingRoom('W5N5', ['W5N10'], gridExits)).to.equal('W5N10')
    })

    it('does not count the way through rooms it cannot enter', () => {
        // Through W5N4, the way to W5N3 would pass 2 rooms that need scouting. W5N4 cannot be
        // entered, so it passes only W5N3, and W7N5 is as good and nearer
        const rooms = ['W5N4', 'W5N3', 'W7N5']
        expect(findMostRewardingRoom('W5N5', rooms, gridExits)).to.equal('W5N3')
        const exits = (room: string) => {
            const all = gridExits(room) as Record<string, string>
            return Object.fromEntries(
                Object.entries(all).filter(([, exit]) => exit !== 'W5N4'),
            ) as ExitsInformation
        }
        expect(findMostRewardingRoom('W5N5', rooms, exits)).to.equal('W7N5')
    })
})

describe('refreshTicks', () => {
    before(() => {
        ;(global as any).USERNAME = 'BigSean'
    })

    it("looks at another player's base about once a week", () => {
        expect(refreshTicks({ controllerOwner: 'Eltee' } as any)).to.equal(OTHER_BASE_REFRESH_TICKS)
        expect(OTHER_BASE_REFRESH_TICKS).to.be.within(120000, 150000)
    })

    it('looks at a free room planned as a base more often than other free rooms', () => {
        expect(refreshTicks({} as any, { type: 'base' } as any)).to.equal(FREE_BASE_REFRESH_TICKS)
        expect(refreshTicks({} as any, { type: 'mine' } as any)).to.equal(FREE_ROOM_REFRESH_TICKS)
        expect(FREE_BASE_REFRESH_TICKS).to.be.lessThan(FREE_ROOM_REFRESH_TICKS)
    })
})

describe('findBestRoomToCreateScout', () => {
    afterEach(() => {
        ;(roomUtils.hasNoSpawns as any).restore?.()
    })

    const manager = (rooms: Record<string, number>) => {
        ;(global as any).Game = {
            ...(global as any).Game,
            rooms: Object.fromEntries(
                Object.entries(rooms).map(([name, level]) => [
                    name,
                    { name, controller: { level } },
                ]),
            ),
        }
        stub(roomUtils, 'hasNoSpawns').returns(false)
        // The nearest owned room that passes the filter
        const world = {
            findBestOwnedRoom: (_room: string, _distance: number, _progress: any, opts: any) =>
                Object.keys(rooms).find(opts.filter) ?? null,
        }
        return new ScoutManager(world as any, new Map(), {}, 100)
    }

    it('spawns scouts from a base at RCL 3 or more, even a farther one', () => {
        expect(manager({ W1N1: 1, W2N1: 3 }).findBestRoomToCreateScout('W1N2')).to.equal('W2N1')
    })

    it('falls back to a younger base when no grown one can reach', () => {
        expect(manager({ W1N1: 1 }).findBestRoomToCreateScout('W1N2')).to.equal('W1N1')
    })
})
