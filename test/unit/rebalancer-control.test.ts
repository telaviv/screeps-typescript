import { expect } from 'chai'
import { restore, stub } from 'sinon'

import * as constructionFeatures from '../../src/construction-features'
import * as creepUtils from '../../src/utils/creep'
import * as virtualStorage from '../../src/utils/virtual-storage'
import {
    CONTROL_WINDOW,
    nextTarget,
    rebalancerTarget,
    recordRebalancerDelivery,
    recordRebalancerIdle,
    recordRebalancerTick,
} from '../../src/rebalancer-control'

describe('rebalancer control', () => {
    const control = (
        target: number,
        sourceWait: number,
        rebalancerIdle: number,
        deliveries = 0,
        loadShare = 0,
        storageFull = 0,
    ) => ({
        target,
        ticks: 1500,
        sourceWait,
        storageFull,
        rebalancerIdle,
        deliveries,
        loadShare,
    })

    it('adds a rebalancer when energy waits at the sources, up to 2', () => {
        expect(nextTarget(control(1, 151, 0))).to.equal(2)
        expect(nextTarget(control(2, 1500, 0))).to.equal(2)
        expect(nextTarget(control(1, 150, 0))).to.equal(1)
    })

    it('drops a rebalancer once a whole rebalancer was idle, down to 1', () => {
        expect(nextTarget(control(2, 0, 1500))).to.equal(1)
        expect(nextTarget(control(2, 0, 1499))).to.equal(2)
        expect(nextTarget(control(1, 0, 3000))).to.equal(1)
    })

    it('drops a rebalancer when they run less than half full, down to 1', () => {
        expect(nextTarget(control(2, 0, 0, 40, 19))).to.equal(1)
        expect(nextTarget(control(1, 0, 0, 40, 19))).to.equal(1)
        expect(nextTarget(control(2, 0, 0, 40, 20))).to.equal(2)
    })

    it('keeps it while energy waits at the sources, however full they run', () => {
        expect(nextTarget(control(2, 151, 0, 40, 10))).to.equal(2)
    })

    it('drops a rebalancer while the storage is full most of the time, down to 1', () => {
        expect(nextTarget(control(2, 151, 0, 40, 40, 751))).to.equal(1)
        expect(nextTarget(control(1, 151, 0, 40, 40, 751))).to.equal(1)
        expect(nextTarget(control(2, 151, 0, 40, 40, 750))).to.equal(2)
    })

    describe('counting', () => {
        let sourceEnergy: number
        let storageFree: number
        let hasStorage: boolean
        let rebalancers: any[]
        let room: any

        beforeEach(() => {
            sourceEnergy = 0
            storageFree = 10000
            hasStorage = true
            rebalancers = [{ spawning: false, store: { getCapacity: () => 600 } }]
            room = {
                name: 'W1N1',
                memory: {},
                lookForAt: (type: string) =>
                    type === LOOK_STRUCTURES
                        ? [
                              {
                                  structureType: STRUCTURE_CONTAINER,
                                  store: { getUsedCapacity: () => sourceEnergy },
                              },
                          ]
                        : [{ resourceType: RESOURCE_ENERGY, amount: 0 }],
            }
            stub(creepUtils, 'getCreeps').callsFake(() => rebalancers)
            stub(constructionFeatures, 'getStationaryPointsBase').returns({
                type: 'base',
                version: '1',
                sources: { s1: { x: 10, y: 10 } },
                mineral: { x: 1, y: 1 },
                controllerLink: { x: 1, y: 2 },
                storageLink: { x: 1, y: 3 },
            })
            stub(virtualStorage, 'getStorageStructures').callsFake(
                () =>
                    (hasStorage ? [{ store: { getFreeCapacity: () => storageFree } }] : []) as any,
            )
        })

        afterEach(() => restore())

        it('counts a tick when a source holds more than a rebalancer carries', () => {
            sourceEnergy = 601
            recordRebalancerTick(room)
            sourceEnergy = 600
            recordRebalancerTick(room)
            expect(room.memory.rebalancerControl.ticks).to.equal(2)
            expect(room.memory.rebalancerControl.sourceWait).to.equal(1)
        })

        it('does not count energy waiting while the storage is full', () => {
            sourceEnergy = 2000
            storageFree = 100
            recordRebalancerTick(room)
            expect(room.memory.rebalancerControl.sourceWait).to.equal(0)
            expect(room.memory.rebalancerControl.storageFull).to.equal(1)
        })

        it('does not count ticks while the storage is still being built', () => {
            sourceEnergy = 2000
            hasStorage = false
            for (let i = 0; i < CONTROL_WINDOW - 1; i++) {
                recordRebalancerTick(room)
            }
            hasStorage = true
            for (let i = 0; i < CONTROL_WINDOW; i++) {
                recordRebalancerTick(room)
            }
            expect(rebalancerTarget(room)).to.equal(2)
        })

        it('does not measure a base without a rebalancer', () => {
            rebalancers = []
            recordRebalancerTick(room)
            expect(room.memory.rebalancerControl).to.equal(undefined)
        })

        it('sets the target at the end of the window', () => {
            sourceEnergy = 2000
            for (let i = 0; i < CONTROL_WINDOW; i++) {
                recordRebalancerTick(room)
            }
            expect(rebalancerTarget(room)).to.equal(2)
            expect(room.memory.rebalancerControl.ticks).to.equal(0)
        })

        it('counts how full a rebalancer sets out, on numbers saved before that too', () => {
            const saved = { target: 2, ticks: 9, sourceWait: 3, rebalancerIdle: 1 }
            room.memory.rebalancerControl = saved
            const creep = { store: { getUsedCapacity: () => 150, getCapacity: () => 600 } } as any
            recordRebalancerDelivery(room, creep)
            recordRebalancerDelivery(room, creep)
            const expected = { ...saved, deliveries: 2, loadShare: 0.5, storageFull: 0 }
            expect(room.memory.rebalancerControl).to.deep.equal(expected)
        })

        it('counts idle rebalancers', () => {
            recordRebalancerIdle(room)
            recordRebalancerIdle(room)
            expect(room.memory.rebalancerControl.rebalancerIdle).to.equal(2)
        })
    })
})
