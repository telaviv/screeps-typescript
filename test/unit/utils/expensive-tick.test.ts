import { expect } from 'chai'
import { restore, spy, stub } from 'sinon'
import * as Logger from '../../../src/utils/logger'
import {
    reportExpensiveTick,
    startTickProfile,
    wrap,
    wrapAlways,
} from '../../../src/utils/profiling'

describe('reportExpensiveTick', () => {
    const g = global as any
    let saved: unknown[]
    let cpu: number

    /** A main step of the tick that uses the given CPU */
    const part = (key: string, used: number, measure = wrapAlways) =>
        measure(() => {
            cpu += used
        }, key)

    beforeEach(() => {
        saved = [g.Game, g.Memory]
        cpu = 0
        g.Game = { time: 100, cpu: { getUsed: () => cpu, bucket: 5000 } }
        g.Memory = { profiler: { recording: false, data: {} } }
    })

    afterEach(() => {
        ;[g.Game, g.Memory] = saved
        restore()
    })

    it('logs the costliest parts of a tick over the threshold', () => {
        const warning = stub(Logger, 'warning')
        startTickProfile()
        part('cheap', 10)()
        part('costly', 250)()
        reportExpensiveTick()
        expect(warning.callCount).to.equal(1)
        const message = warning.firstCall.args[0] as string
        expect(message).to.contain('260.0 CPU')
        expect(message.indexOf('costly 250.0 (1 calls)')).to.be.lessThan(
            message.indexOf('cheap 10.0 (1 calls)'),
        )
        expect(g.Memory.profiler.data).to.deep.equal({})
    })

    it('reads the CPU of the other parts only while a profile is recorded', () => {
        startTickProfile()
        const getUsed = spy(g.Game.cpu, 'getUsed')
        part('detail', 10, wrap)()
        expect(getUsed.callCount).to.equal(0)
        expect(cpu).to.equal(10)

        g.Memory.profiler.recording = true
        startTickProfile()
        part('detail', 10, wrap)()
        expect(g.Memory.profiler.data).to.deep.equal({ detail: { total: 10, calls: 1 } })

        g.Memory.profiler.recording = false
        startTickProfile()
        part('detail', 10, wrap)()
        expect(g.Memory.profiler.data.detail.calls).to.equal(1)
    })

    it('stays quiet on a normal tick, and forgets the last tick', () => {
        const warning = stub(Logger, 'warning')
        startTickProfile()
        part('costly', 250)()
        startTickProfile()
        cpu = 0
        part('normal', 50)()
        reportExpensiveTick()
        expect(warning.callCount).to.equal(0)
    })
})
