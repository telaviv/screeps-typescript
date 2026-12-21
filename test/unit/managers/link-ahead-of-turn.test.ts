import { expect } from 'chai'
import { SinonStub, stub } from 'sinon'

import * as LinkManagerModule from '../../../src/managers/link-manager'
import BuildManager from '../../../src/managers/build-manager'

/* eslint-disable @typescript-eslint/no-explicit-any */

describe('BuildManager taking down a link ahead of its turn', () => {
    let find: SinonStub
    let destroy: SinonStub

    const run = (buildable: boolean): boolean => {
        const room = { name: 'W1N1', memory: {}, controller: { level: 6 } }
        const manager = new BuildManager(room as any, { type: 'base' } as any) as any
        manager.isBuildable = () => buildable
        return manager.removeLinkAheadOfTurn()
    }

    beforeEach(() => {
        destroy = stub().returns(OK)
        find = stub(LinkManagerModule, 'findLinkAheadOfTurn').returns({
            link: { pos: { x: 1, y: 1 }, destroy },
            missing: { x: 2, y: 2 },
        } as any)
    })

    afterEach(() => find.restore())

    it('destroys it for one the room can build, at the level it has', () => {
        expect(run(true)).to.equal(true)
        expect(find.firstCall.args[1]).to.equal(3)
        expect(destroy.calledOnce).to.equal(true)
    })

    it('keeps it when the missing link cannot be built', () => {
        expect(run(false)).to.equal(false)
        expect(destroy.called).to.equal(false)
    })

    it('does nothing when none is ahead of its turn', () => {
        find.returns(null)
        expect(run(true)).to.equal(false)
    })
})
