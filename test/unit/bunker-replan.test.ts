import { expect } from 'chai'
import {
    CONSTRUCTION_FEATURES_V3_VERSION,
    constructionFeaturesV3NeedsUpdate,
} from '../../src/construction-features'
import { BUNKER_PLACEMENT_VERSION } from '../../src/stamps/placement'

describe('replanning rooms the bunker did not fit', () => {
    const ROOM = 'W2N2'
    const mineStub = (extra: Record<string, unknown> = {}) => ({
        version: CONSTRUCTION_FEATURES_V3_VERSION,
        type: 'mine',
        ...extra,
    })

    beforeEach(() => {
        ;(global as any).Memory = {
            rooms: {
                W1N1: { mines: [] },
                [ROOM]: { scout: { sourceCount: 2 }, constructionFeaturesV3: mineStub() },
            },
        }
    })

    it('replans an unmined two-source room tried under older placement rules', () => {
        expect(constructionFeaturesV3NeedsUpdate(ROOM)).to.equal(true)
        Memory.rooms[ROOM].constructionFeaturesV3 = mineStub({
            placement: BUNKER_PLACEMENT_VERSION - 1,
        }) as any
        expect(constructionFeaturesV3NeedsUpdate(ROOM)).to.equal(true)
    })

    it('does not replan a room already tried under the current rules', () => {
        Memory.rooms[ROOM].constructionFeaturesV3 = mineStub({
            placement: BUNKER_PLACEMENT_VERSION,
        }) as any
        expect(constructionFeaturesV3NeedsUpdate(ROOM)).to.equal(false)
    })

    it('leaves rooms that are mined alone', () => {
        Memory.rooms.W1N1.mines = [{ name: ROOM }] as any
        expect(constructionFeaturesV3NeedsUpdate(ROOM)).to.equal(false)
        Memory.rooms.W1N1.mines = []
        Memory.rooms[ROOM].constructionFeaturesV3 = mineStub({ features: {} }) as any
        expect(constructionFeaturesV3NeedsUpdate(ROOM)).to.equal(false)
    })

    describe('base plans', () => {
        const base = (placement?: number) =>
            ({
                version: CONSTRUCTION_FEATURES_V3_VERSION,
                type: 'base',
                features: {},
                points: {},
                miner: {},
                placement,
            } as any)

        beforeEach(() => {
            ;(global as any).Game = { rooms: {} }
            ;(global as any).USERNAME = 'me'
        })

        it('replans a room not yet ours planned under older placement rules', () => {
            Memory.rooms[ROOM].constructionFeaturesV3 = base(BUNKER_PLACEMENT_VERSION - 1)
            expect(constructionFeaturesV3NeedsUpdate(ROOM)).to.equal(true)
            Memory.rooms[ROOM].constructionFeaturesV3 = base(BUNKER_PLACEMENT_VERSION)
            expect(constructionFeaturesV3NeedsUpdate(ROOM)).to.equal(false)
        })

        it('never replans an owned base for placement rules alone', () => {
            const plan = base(undefined)
            plan.features = { extension: [{ x: 25, y: 25 }] }
            Memory.rooms[ROOM].constructionFeaturesV3 = plan
            ;(Memory.rooms[ROOM].scout as any).controllerOwner = 'me'
            expect(constructionFeaturesV3NeedsUpdate(ROOM)).to.equal(false)
        })

        it('replans an owned base with buildings the game refuses next to an exit', () => {
            ;(Game as any).map = { getRoomTerrain: () => ({ get: () => 0 }) }
            const plan = base(undefined)
            plan.features = { road: [{ x: 1, y: 20 }], extension: [{ x: 1, y: 27 }] }
            Memory.rooms[ROOM].constructionFeaturesV3 = plan
            ;(Memory.rooms[ROOM].scout as any).controllerOwner = 'me'
            expect(constructionFeaturesV3NeedsUpdate(ROOM)).to.equal(true)
            // Once planned under the current rules it is left alone
            plan.placement = BUNKER_PLACEMENT_VERSION
            expect(constructionFeaturesV3NeedsUpdate(ROOM)).to.equal(false)
        })
    })

    it('leaves rooms with one source alone', () => {
        Memory.rooms[ROOM].scout = { sourceCount: 1 } as any
        expect(constructionFeaturesV3NeedsUpdate(ROOM)).to.equal(false)
    })
})
