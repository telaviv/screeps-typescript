import { expect } from 'chai'
import { getNonVirtualContainers, getStorageStructures } from '../../../src/utils/virtual-storage'

describe('storage structures of a base that moved', () => {
    const ROOM = 'W1N1'
    let structuresAt: Record<string, any[]>
    let originalRoomPosition: any

    const place = (id: string, x: number, y: number) => {
        const container = { id, structureType: STRUCTURE_CONTAINER, pos: { x, y, roomName: ROOM } }
        structuresAt[`${x},${y}`] = [container]
        return container
    }

    beforeEach(() => {
        structuresAt = {}
        originalRoomPosition = (global as any).RoomPosition
        ;(global as any).RoomPosition = class {
            constructor(public x: number, public y: number, public roomName: string) {}
            lookFor() {
                return structuresAt[`${this.x},${this.y}`] ?? []
            }
        }
        const room = {
            name: ROOM,
            find: () => Object.values(structuresAt).flat(),
            lookForAt: (_: string, x: number, y: number) => structuresAt[`${x},${y}`] ?? [],
        }
        ;(global as any).Game = { time: Math.floor(Math.random() * 1e9), rooms: { [ROOM]: room } }
        ;(global as any).Memory = {
            rooms: {
                [ROOM]: {
                    constructionFeaturesV3: {
                        version: '9.9.9',
                        type: 'base',
                        features: { storage: [{ x: 15, y: 17 }] },
                        points: {},
                        movement: { container: { moveTo: [], moveFrom: [{ x: 7, y: 32 }] } },
                    },
                },
            },
        }
    })

    afterEach(() => {
        ;(global as any).RoomPosition = originalRoomPosition
    })

    it('has only the old storage container until the new one is built', () => {
        const old = place('old', 7, 32)
        expect(getStorageStructures(ROOM)).to.deep.equal([old])
    })

    it('has both once the new one is built, new one first', () => {
        const old = place('old', 7, 32)
        const fresh = place('new', 15, 17)
        expect(getStorageStructures(ROOM)).to.deep.equal([fresh, old])
    })

    it('does not count either as an ordinary container', () => {
        place('old', 7, 32)
        place('new', 15, 17)
        const mining = place('mining', 31, 31)
        expect(getNonVirtualContainers(Game.rooms[ROOM]).map((c) => c.id)).to.deep.equal([
            mining.id,
        ])
    })
})
