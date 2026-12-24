import { expect } from 'chai'

import { LinksResult, calculateLinks } from '../../../src/stamps/links'
import { getNeighbors, getRange, toKey } from '../../../src/stamps/tiles'
import { Position } from '../../../src/types'
import { calculateRamparts } from '../../../src/stamps/ramparts'

describe('controller link', () => {
    const controller = { x: 30, y: 10 }
    const source = { id: 'a', x: 5, y: 25 }
    const points = {
        sources: { a: { x: 6, y: 25 } },
        mineral: { x: 40, y: 40 },
        storageLink: { x: 25, y: 24 },
    }

    const makeTerrain = (isWall: (x: number, y: number) => boolean) => ({
        get: (x: number, y: number): 0 | 1 | 2 =>
            isWall(x, y) || (x === controller.x && y === controller.y) ? 1 : 0,
    })
    const makeBuildings = (extra: [string, Position[]][] = []) =>
        new Map<string, Position[]>([
            ['storage', [{ x: 25, y: 25 }]],
            ['link', [{ x: 25, y: 23 }]],
            ...extra,
        ])
    const plan = (
        isWall: (x: number, y: number) => boolean,
        extra?: [string, Position[]][],
    ): LinksResult =>
        calculateLinks(makeTerrain(isWall), makeBuildings(extra), points, [source], controller)

    it('stands closest to the storage of the tiles that can keep as many upgraders busy', () => {
        const { controller: link, upgrader, storage } = plan(() => false)
        // Next to it are 5 tiles in upgrade range: 4 upgraders and the road
        expect(link.y).to.equal(13)
        expect(getRange(link, storage)).to.equal(10)
        expect(getRange(upgrader, link)).to.equal(1)
        expect(getRange(upgrader, controller)).to.be.at.most(3)
    })

    it('puts the first upgrader behind the link, away from the storage', () => {
        const { controller: link, upgrader } = plan(() => false)
        expect(upgrader.y).to.equal(link.y - 1)
    })

    it('goes where more upgraders fit, even farther from the storage', () => {
        // Below and beside the controller are only lanes, one tile wide
        const isWall = (x: number, y: number) => y >= 9 && y <= 14 && x % 4 !== 0
        const { controller: link } = plan(isWall)
        expect(link.y).to.be.below(controller.y)
    })

    it('does not go farther away for more open tiles than it can feed upgraders on', () => {
        // Below the controller only 5 tiles next to a link are in range, above it all 8
        const isWall = (x: number, y: number) =>
            (y === 11 && x > 24 && x < 36) || (y === 10 && (x < 28 || x > 45))
        const { controller: link } = plan(isWall)
        expect(link.y).to.equal(13)
    })

    it('counts the way around walls, not the distance', () => {
        // Closest to the storage is left of the wall, but the way there leads around its upper end
        const isWall = (x: number, y: number) =>
            (x === 29 && y > 2 && y < 22) || (y === 21 && x < 29)
        const { controller: link } = plan(isWall)
        expect(link.x).to.be.above(29)
    })

    it('leaves roads and buildings out of the tiles it counts', () => {
        const extensions: Position[] = []
        for (let x = 26; x <= 34; x++) {
            extensions.push({ x, y: 13 })
        }
        const { controller: link, upgrader } = plan(
            () => false,
            [
                ['extension', extensions.slice(0, 5)],
                ['road', extensions.slice(5)],
            ],
        )
        // One tile up from where it stands without them
        expect(link.y).to.equal(12)
        expect(extensions.map(toKey)).to.not.include(toKey(upgrader))
    })

    it('does not cut off part of the room', () => {
        // The only way up is a lane beside the controller, one tile wide
        const isLane = (x: number, y: number) => x === 32 && y > 5 && y < 14
        const { controller: link, upgrader } = plan((x, y) => y > 5 && y < 14 && !isLane(x, y))
        expect(link.y).to.equal(14)
        expect(link.x).to.not.equal(32)
        expect(upgrader).to.deep.equal({ x: 32, y: 13 })
    })

    it('stays where a base has it', () => {
        const keep = { controller: { x: 20, y: 20 }, upgrader: { x: 21, y: 20 } }
        const buildings = makeBuildings()
        const terrain = makeTerrain(() => false)
        const links = calculateLinks(terrain, buildings, points, [source], controller, keep)
        expect(links.controller).to.deep.equal(keep.controller)
        expect(links.upgrader).to.deep.equal(keep.upgrader)
        expect(buildings.get('link')).to.deep.include(keep.controller)
    })

    it('fails when no upgrader can get near the controller', () => {
        expect(() => plan((_, y) => y < 16)).to.throw('controller link')
    })

    it('has ramparts on it and on every tile around it', () => {
        const buildings = makeBuildings()
        const terrain = makeTerrain((x) => x === 28)
        const { controller: link } = calculateLinks(
            terrain,
            buildings,
            points,
            [source],
            controller,
        )
        const ramparts = calculateRamparts(terrain, buildings, points, link, [source], controller, {
            x: 41,
            y: 41,
        }).map(toKey)
        const around = [link, ...getNeighbors(link)].filter(
            ({ x, y }) => terrain.get(x, y) !== TERRAIN_MASK_WALL,
        )
        expect(ramparts).to.include.members(around.map(toKey))
    })
})
