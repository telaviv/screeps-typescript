import { expect } from 'chai'
import { isMarkedForTeardown } from '../../src/construction-features'
import EnergySinkManager from '../../src/managers/energy-sink-manager'
import { isDamaged } from '../../src/tower'

describe('repairs skip structures marked for teardown', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let room: any

    const structure = (
        structureType: string,
        x: number,
        y: number,
        hits: number,
        hitsMax: number,
    ) => ({ structureType, pos: { x, y }, hits, hitsMax, room } as unknown as Structure)

    beforeEach(() => {
        room = {
            name: 'W1N1',
            memory: {
                constructionFeaturesV3: {
                    version: '1.0.24',
                    type: 'base',
                    movement: {
                        [STRUCTURE_CONTAINER]: { moveTo: [], moveFrom: [{ x: 7, y: 32 }] },
                        [STRUCTURE_ROAD]: { moveTo: [], moveFrom: [{ x: 5, y: 5 }] },
                    },
                },
            },
            // The room has no towers, which are looked for with an object as the filter
            find: (_type: number, opts: { filter: unknown }) =>
                typeof opts.filter === 'function' ? room.structures.filter(opts.filter) : [],
            structures: [],
        }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        ;(global as any).Memory = { rooms: { W1N1: room.memory } }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        ;(global as any).Game = { time: 1, cpu: { getUsed: () => 0 } }
    })

    afterEach(() => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        delete (global as any).Memory
    })

    it('knows which structures are on the teardown list', () => {
        expect(isMarkedForTeardown(structure(STRUCTURE_CONTAINER, 7, 32, 1, 2))).to.equal(true)
        expect(isMarkedForTeardown(structure(STRUCTURE_CONTAINER, 15, 17, 1, 2))).to.equal(false)
        // A road on the same tile is not the container that is being torn down
        expect(isMarkedForTeardown(structure(STRUCTURE_ROAD, 7, 32, 1, 2))).to.equal(false)
    })

    it('is false for a room that is not moving anything', () => {
        delete room.memory.constructionFeaturesV3.movement
        expect(isMarkedForTeardown(structure(STRUCTURE_CONTAINER, 7, 32, 1, 2))).to.equal(false)
    })

    it('workers do not repair a container marked for teardown', () => {
        room.structures = [structure(STRUCTURE_CONTAINER, 7, 32, 100, 250000)]
        expect(EnergySinkManager.canRepairNonWalls(room)).to.equal(false)
        room.structures = [structure(STRUCTURE_CONTAINER, 15, 17, 100, 250000)]
        expect(EnergySinkManager.canRepairNonWalls(room)).to.equal(true)
    })

    it('leaves roads in a mine to decay that are on no route', () => {
        room.memory.constructionFeaturesV3 = {
            version: '1.0.24',
            type: 'mine',
            features: { [STRUCTURE_ROAD]: [{ x: 5, y: 5 }] },
        }
        room.structures = [structure(STRUCTURE_ROAD, 6, 6, 100, 5000)]
        expect(EnergySinkManager.canRepairNonWalls(room, 0.5)).to.equal(false)
        room.structures = [structure(STRUCTURE_ROAD, 5, 5, 100, 5000)]
        expect(EnergySinkManager.canRepairNonWalls(room, 0.5)).to.equal(true)
    })

    it('leaves the roads of a room with towers to them, and looks for the towers once', () => {
        const towers = [structure(STRUCTURE_TOWER, 20, 20, 3000, 3000)]
        let towerSearches = 0
        room.find = (_type: number, opts: { filter: unknown }) => {
            if (typeof opts.filter === 'function') {
                return room.structures.filter(opts.filter)
            }
            towerSearches++
            return towers
        }
        room.structures = [1, 2, 3].map((x) => structure(STRUCTURE_ROAD, x, 1, 100, 5000))
        expect(EnergySinkManager.canRepairNonWalls(room)).to.equal(false)
        expect(towerSearches).to.equal(1)
        room.structures.push(structure(STRUCTURE_CONTAINER, 15, 17, 100, 250000))
        expect(EnergySinkManager.canRepairNonWalls(room)).to.equal(true)
    })

    it('towers do not repair a road marked for teardown', () => {
        expect(isDamaged(structure(STRUCTURE_ROAD, 5, 5, 100, 5000))).to.equal(false)
        expect(isDamaged(structure(STRUCTURE_ROAD, 6, 6, 100, 5000))).to.equal(true)
    })
})
