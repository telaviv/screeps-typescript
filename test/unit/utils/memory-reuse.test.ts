import { expect } from 'chai'

import { keepMemory, reuseMemory } from '../../../src/utils/memory-reuse'

/** Stands in for the game: Memory is parsed on first use, and saved once the tick is over */
describe('reusing Memory between ticks', () => {
    const g = global as any
    const original = Object.getOwnPropertyDescriptor(g, 'Memory')!
    const originalGame = g.Game
    let saved: string
    let parses: number

    const tick = (time: number, play: () => void, afterLoop?: () => void) => {
        g.Game = { time }
        const raw: any = {
            set(value: string) {
                delete raw._parsed
                saved = value
            },
        }
        g.RawMemory = raw
        Object.defineProperty(g, 'Memory', {
            configurable: true,
            enumerable: true,
            get() {
                parses++
                raw._parsed = JSON.parse(saved)
                Object.defineProperty(g, 'Memory', {
                    configurable: true,
                    enumerable: true,
                    value: raw._parsed,
                })
                return raw._parsed
            },
        })
        reuseMemory()
        play()
        afterLoop?.()
        if (raw._parsed) {
            saved = JSON.stringify(raw._parsed)
        }
    }
    const count = () => {
        g.Memory.count++
        keepMemory()
    }

    beforeEach(() => {
        saved = '{"count":0}'
        parses = 0
        // Forgets what an earlier test kept
        tick(-100, () => undefined)
    })

    afterEach(() => {
        delete g.RawMemory
        Object.defineProperty(g, 'Memory', original)
        g.Game = originalGame
    })

    it('parses once, and saves every tick', () => {
        for (const time of [1, 2, 3]) {
            tick(time, count)
            expect(JSON.parse(saved).count).to.equal(time)
        }
        expect(parses).to.equal(1)
    })

    it('keeps what a console command changes after the loop', () => {
        tick(1, count, () => (g.Memory.count = 40))
        tick(2, count)
        expect(JSON.parse(saved).count).to.equal(41)
        expect(parses).to.equal(1)
    })

    it('parses again after another global ran a tick in between', () => {
        tick(1, count)
        saved = '{"count":70}'
        tick(3, count)
        expect(JSON.parse(saved).count).to.equal(71)
    })

    it('parses again after a tick that was cut short, whose changes were not saved', () => {
        tick(1, count)
        const before = saved
        tick(2, () => g.Memory.count++)
        saved = before
        tick(3, count)
        expect(JSON.parse(saved).count).to.equal(2)
    })

    it('parses again after RawMemory.set', () => {
        tick(1, count, () => g.RawMemory.set('{"count":10}'))
        tick(2, count)
        expect(JSON.parse(saved).count).to.equal(11)
    })
})
