import { expect } from 'chai'

import { CONSTRUCTION_FEATURES_V3_VERSION } from '../../src/construction-features'
import { assignRoomFeatures } from '../../src/surveyor'

/* eslint-disable @typescript-eslint/no-explicit-any */

describe('the order rooms are planned in', () => {
    it('is our own rooms first, one each time', () => {
        const oldPlan = () => ({
            scout: { version: '1.2.0' },
            constructionFeaturesV3: { version: '1.0.0', type: 'none' },
        })
        ;(global as any).Memory = { rooms: { W1N1: oldPlan(), W2N2: oldPlan() } }
        ;(global as any).Game = {
            time: 1,
            cpu: { bucket: 9000, getUsed: () => 0 },
            rooms: { W2N2: { name: 'W2N2', controller: { my: true } } },
        }
        const planned = () =>
            Object.keys(Memory.rooms).filter(
                (name) =>
                    Memory.rooms[name].constructionFeaturesV3?.version ===
                    CONSTRUCTION_FEATURES_V3_VERSION,
            )
        assignRoomFeatures()
        expect(planned()).to.deep.equal(['W2N2'])
        assignRoomFeatures()
        expect(planned()).to.deep.equal(['W1N1', 'W2N2'])
    })
})
