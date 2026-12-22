import { expect } from 'chai'
import { SinonStub, restore, stub } from 'sinon'

import * as RoomUtils from '../../../src/utils/room'
import * as VirtualStorage from '../../../src/utils/virtual-storage'
import * as constructionFeatures from '../../../src/construction-features'
import BuildManager from '../../../src/managers/build-manager'

/* eslint-disable @typescript-eslint/no-explicit-any */

describe('BuildManager and the controller container', () => {
    let site: SinonStub
    let savedRoomPosition: unknown
    let built: { x: number; y: number }[]
    /** The controller is nearer to the storage than one source, and farther than the other */
    const plan = {
        storage: { x: 21, y: 12 },
        controller: { x: 37, y: 23 },
        sourceContainers: [
            { container: { x: 48, y: 12 }, link: { x: 47, y: 12 } },
            { container: { x: 30, y: 12 }, link: { x: 29, y: 12 } },
        ],
    }

    beforeEach(() => {
        savedRoomPosition = (global as any).RoomPosition
        ;(global as any).RoomPosition = class {
            constructor(public x: number, public y: number, public roomName: string) {}
        }
        site = stub(RoomUtils, 'makeConstructionSite').returns(OK)
        built = []
        stub(constructionFeatures, 'getCalculatedLinks').returns(plan as any)
    })

    afterEach(() => {
        restore()
        ;(global as any).RoomPosition = savedRoomPosition
    })

    const managerFor = (level: number, stored: number | null) => {
        const room: any = { name: 'W1N1', memory: {}, controller: { level } }
        room.find = () =>
            built.map(({ x, y }) => ({
                pos: { isEqualTo: (pos: any) => pos.x === x && pos.y === y },
            }))
        if (stored !== null) {
            room.storage = { store: { getUsedCapacity: () => stored } }
        }
        return new BuildManager(room, { type: 'base' } as any) as any
    }

    it('builds it where the controller link will be, up to RCL 5', () => {
        stub(VirtualStorage, 'getVirtualControllerLink').returns(null)
        expect(managerFor(4, 40000).canBuildControllerContainer()).to.equal(true)
        expect(managerFor(5, 80000).canBuildControllerContainer()).to.equal(true)
        expect(managerFor(6, 200000).canBuildControllerContainer()).to.equal(false)
        managerFor(4, 40000).buildControllerContainer()
        expect(site.firstCall.args[0]).to.include({ x: 37, y: 23 })
        expect(site.firstCall.args[1]).to.equal(STRUCTURE_CONTAINER)
    })

    it('needs a storage with energy to spare', () => {
        stub(VirtualStorage, 'getVirtualControllerLink').returns(null)
        expect(managerFor(3, null).canBuildControllerContainer()).to.equal(false)
        expect(managerFor(4, 9000).canBuildControllerContainer()).to.equal(false)
        // Rising, but the container's 5,000 would take it below the floor of 10,000
        const rising = managerFor(4, 14999)
        rising.room.memory.storageSamples = [
            [0, 10000],
            [1000, 14999],
        ]
        expect(rising.canBuildControllerContainer()).to.equal(false)
        rising.room.storage.store.getUsedCapacity = () => 15000
        expect(rising.canBuildControllerContainer()).to.equal(true)
    })

    it('needs a full container in place of the storage at RCL 3', () => {
        stub(VirtualStorage, 'getVirtualControllerLink').returns(null)
        let free = 0
        stub(VirtualStorage, 'getVirtualStorage').callsFake(
            () => ({ store: { getFreeCapacity: () => free } } as any),
        )
        expect(managerFor(3, null).canBuildControllerContainer()).to.equal(true)
        expect(managerFor(2, null).canBuildControllerContainer()).to.equal(false)
        free = 100
        expect(managerFor(3, null).canBuildControllerContainer()).to.equal(false)
    })

    it('builds only one', () => {
        stub(VirtualStorage, 'getVirtualControllerLink').returns({} as any)
        expect(managerFor(4, 40000).canBuildControllerContainer()).to.equal(false)
    })

    it('takes a container down only when the link on its tile is next', () => {
        const destroyed = (level: number, links: { x: number; y: number }[]) => {
            built = links
            const gone: number[] = []
            const manager = managerFor(level, null)
            manager.room.lookForAt = (_type: string, x: number) =>
                x === 37
                    ? [{ structureType: STRUCTURE_CONTAINER, destroy: () => gone.push(x) }]
                    : []
            const names = Object.getOwnPropertyNames(BuildManager.prototype)
            for (const name of [...names, ...Object.keys(manager)]) {
                if (name.startsWith('canBuild')) {
                    manager[name] = () => false
                }
            }
            manager.hasNonWallSite = () => false
            manager.removeLinkAheadOfTurn = () => false
            manager.canBuildLinks = () => true
            manager.buildNextStructure = stub().returns(true)
            // No site goes up in the tick a container goes: it would be for a later link
            expect(manager.ensureNonWallSite()).to.equal(gone.length === 0)
            return gone.length > 0
        }
        expect(destroyed(5, [])).to.equal(false)
        expect(destroyed(5, [plan.storage])).to.equal(false)
        expect(destroyed(6, [plan.storage])).to.equal(false)
        expect(destroyed(6, [plan.storage, plan.sourceContainers[0].link])).to.equal(true)
    })
})
