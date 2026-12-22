import { expect } from 'chai'
import { SinonStub, restore, stub } from 'sinon'

import * as LinkManagerModule from '../../../src/managers/link-manager'
import * as RoomUtils from '../../../src/utils/room'
import * as VirtualStorage from '../../../src/utils/virtual-storage'
import * as constructionFeatures from '../../../src/construction-features'
import BuildManager from '../../../src/managers/build-manager'

/* eslint-disable @typescript-eslint/no-explicit-any */

describe('BuildManager and the controller container', () => {
    let site: SinonStub
    let savedRoomPosition: unknown

    beforeEach(() => {
        savedRoomPosition = (global as any).RoomPosition
        ;(global as any).RoomPosition = class {
            constructor(public x: number, public y: number, public roomName: string) {}
        }
        site = stub(RoomUtils, 'makeConstructionSite').returns(OK)
        stub(constructionFeatures, 'getCalculatedLinks').returns({
            controller: { x: 37, y: 23 },
        } as any)
    })

    afterEach(() => {
        restore()
        ;(global as any).RoomPosition = savedRoomPosition
    })

    const managerFor = (level: number, stored: number | null) => {
        const room: any = { name: 'W1N1', memory: {}, controller: { level } }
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
    })

    it('builds only one', () => {
        stub(VirtualStorage, 'getVirtualControllerLink').returns({} as any)
        expect(managerFor(4, 40000).canBuildControllerContainer()).to.equal(false)
    })

    it('takes containers down only where a link can be built', () => {
        const order = [
            { x: 1, y: 1 },
            { x: 2, y: 2 },
            { x: 37, y: 23 },
        ]
        stub(LinkManagerModule, 'getLinkBuildOrder').returns(order)
        const destroyed = (level: number) => {
            const gone: number[] = []
            const manager = managerFor(level, null)
            manager.room.lookForAt = (_type: string, x: number) => [
                { structureType: STRUCTURE_CONTAINER, destroy: () => gone.push(x) },
            ]
            for (const name of Object.getOwnPropertyNames(BuildManager.prototype)) {
                if (name.startsWith('canBuild')) {
                    manager[name] = () => false
                }
            }
            for (const name of Object.keys(manager)) {
                if (name.startsWith('canBuild')) {
                    manager[name] = () => false
                }
            }
            manager.hasNonWallSite = () => false
            manager.removeLinkAheadOfTurn = () => false
            manager.canBuildLinks = () => true
            manager.buildNextStructure = () => true
            manager.ensureNonWallSite()
            return gone
        }
        expect(destroyed(5)).to.deep.equal([1, 2])
        expect(destroyed(6)).to.deep.equal([1, 2, 37])
    })
})
