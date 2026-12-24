import { expect } from 'chai'
import { SinonStub, restore, stub } from 'sinon'
import * as constructionFeatures from '../../../src/construction-features'
import * as mineTravel from '../../../src/utils/mine-travel'
import * as travel from '../../../src/utils/travel'
import BuildManager from '../../../src/managers/build-manager'
import { RemoteHaulerCreep } from '../../../src/roles/remote-hauler'

const BASE = 'W1N1'
const MINE = 'W2N1'
const SOURCE = 'source1'

describe('mine paths before the roads are built', () => {
    let roadsBuilt: boolean
    let followMinePath: SinonStub
    let moveToRoomForMineTravel: SinonStub
    let moveToRoom: SinonStub

    beforeEach(() => {
        roadsBuilt = false
        const features: Record<string, unknown> = {
            [BASE]: {
                type: 'base',
                miner: { [MINE]: { exitPosition: { x: 0, y: 20, roomName: BASE } } },
            },
            [MINE]: {
                type: 'mine',
                minee: { miner: BASE, entrancePosition: { x: 49, y: 20, roomName: MINE } },
                minePaths: {
                    [mineTravel.getSourcePathKey(MINE, SOURCE)]: [
                        { x: 25, y: 20, roomName: BASE },
                        { x: 30, y: 20, roomName: MINE },
                    ],
                },
            },
        }
        stub(constructionFeatures, 'getConstructionFeaturesV3').callsFake(
            (room: Room | string) =>
                (features[typeof room === 'string' ? room : room.name] ?? null) as any,
        )
        stub(constructionFeatures, 'getMinePaths').callsFake(
            (room: Room | string) => ((features[room as string] as any)?.minePaths ?? null) as any,
        )
        stub(BuildManager, 'allRoadsBuilt').callsFake(() => roadsBuilt)
        followMinePath = stub(mineTravel, 'followMinePath').returns(OK)
        moveToRoomForMineTravel = stub(travel, 'moveToRoomForMineTravel').returns(OK)
        moveToRoom = stub(travel, 'moveToRoom').returns(OK)
        ;(global as any).Game = {
            time: 1000,
            cpu: { getUsed: () => 0 },
            rooms: { [BASE]: { name: BASE }, [MINE]: { name: MINE } },
        }
        ;(global as any).Memory = { rooms: {}, creeps: {} }
    })

    afterEach(() => restore())

    it('treats a base and its mine as a pair before every road is built', () => {
        expect(travel.isMinePair(BASE, MINE)).to.equal(true)
        expect(travel.isMinePair(MINE, BASE)).to.equal(true)
        expect(travel.isMineTravel(MINE, BASE)).to.equal(false)
        roadsBuilt = true
        expect(travel.isMineTravel(MINE, BASE)).to.equal(true)
    })

    it('has no road-only matrices for a mine two rooms away', () => {
        roadsBuilt = true
        ;(global as any).Memory.rooms[BASE] = { mines: [{ name: MINE, via: 'W1N2' }] }
        expect(travel.getMinePair(BASE, MINE)?.via).to.equal('W1N2')
        expect(travel.isMineTravel(MINE, BASE)).to.equal(false)
    })

    it('does not pair rooms that are not a base and its mine', () => {
        expect(travel.isMinePair(BASE, 'W3N1')).to.equal(false)
    })

    it('sends a remote hauler home along its mine path while roads are being built', () => {
        const creep: any = {
            name: 'remote-hauler:1',
            room: { name: MINE },
            pos: { x: 30, y: 20, roomName: MINE },
            memory: {
                role: 'remote-hauler',
                home: BASE,
                remote: MINE,
                tasks: [],
                pickupTracker: { [SOURCE]: 1 },
            },
        }
        new RemoteHaulerCreep(creep).goToHome()
        expect(followMinePath.calledOnce).to.equal(true)
        expect(moveToRoom.called).to.equal(false)
        expect(moveToRoomForMineTravel.called).to.equal(false)
    })
})
