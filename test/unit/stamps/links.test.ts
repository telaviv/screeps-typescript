import { expect } from 'chai'

import { Position } from '../../../src/types'
import { calculateLinks } from '../../../src/stamps/links'

describe('calculateLinks upgrader spot', () => {
    const controller = { x: 30, y: 10 }
    const source = { id: 'a', x: 5, y: 5 }

    /** A room that is open but for walls around the controller, with the given tiles left open */
    const plan = (open: Position[], upgrader: Position) => {
        const terrain = {
            get: (x: number, y: number): 0 | 1 | 2 =>
                Math.max(Math.abs(x - controller.x), Math.abs(y - controller.y)) <= 1 &&
                !open.some((pos) => pos.x === x && pos.y === y)
                    ? 1
                    : 0,
        }
        const buildings = new Map([
            ['storage', [{ x: 25, y: 25 }]],
            ['link', [{ x: 25, y: 23 }]],
        ])
        return calculateLinks(
            terrain,
            buildings,
            {
                sources: { a: { x: 6, y: 6 } },
                mineral: { x: 40, y: 40 },
                controllerLink: upgrader,
                storageLink: { x: 25, y: 24 },
            },
            [source],
            controller,
        )
    }

    it('keeps the planned spot when the link fits beside it', () => {
        const spot = { x: 29, y: 11 }
        const links = plan([spot, { x: 29, y: 10 }], spot)
        expect(links.upgrader).to.deep.equal(spot)
        expect(links.controller).to.deep.equal({ x: 29, y: 10 })
    })

    it('stands beside the link when the controller has a single open tile', () => {
        const only = { x: 29, y: 11 }
        const { controller: link, upgrader } = plan([only], only)
        expect(link).to.deep.equal(only)
        expect(Math.max(Math.abs(upgrader.x - link.x), Math.abs(upgrader.y - link.y))).to.equal(1)
        expect(
            Math.max(Math.abs(upgrader.x - controller.x), Math.abs(upgrader.y - controller.y)),
        ).to.be.at.most(3)
    })
})
