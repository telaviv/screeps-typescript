/* eslint-disable @typescript-eslint/no-unsafe-assignment */
/* eslint-disable @typescript-eslint/no-unsafe-return */
/* eslint-disable @typescript-eslint/no-unsafe-member-access */
/* eslint-disable @typescript-eslint/no-unsafe-call */

import sizeof from 'object-sizeof'
import { table } from 'table'
import * as Logger from 'utils/logger'

interface ProfilerData {
    [key: string]: { total: number; calls: number }
}

interface ProfilerMemory {
    recording: boolean
    data: ProfilerData
    start?: number
    stop?: number
    waitLength?: number
}

declare global {
    interface Memory {
        profiler: ProfilerMemory
    }
    namespace NodeJS {
        interface Global {
            profile: { start: (time: number) => void }
            calculateMemory: () => void
        }
    }
}

global.profile = { start: startRecordedProfiler }

function startRecordedProfiler(time = 5): void {
    if (time <= 0) {
        console.log('Invalid time ${time} for startRecordedProfiler')
        return
    }
    Memory.profiler.waitLength = time
    clear()
    start()
}

export function trackProfiler(): void {
    if (!Memory.profiler.start) {
        return
    }
    if (Game.time === Memory.profiler.start + (Memory.profiler.waitLength ?? 0)) {
        stop()
        output()
    }
}

function start(): void {
    Memory.profiler.recording = true
    Memory.profiler.start = Game.time
}

function stop(): void {
    Memory.profiler.recording = false
    Memory.profiler.stop = Game.time
}

function init(): void {
    if (!Memory.profiler) {
        Memory.profiler = { recording: false, data: {} }
    }
}

function clear(): void {
    Memory.profiler.data = {}
    Memory.profiler.recording = false
}

/**
 * Whether a profile is recorded this tick, looked up as the tick starts. Reading the CPU used takes
 * CPU itself, some 3 per tick over all wrapped calls, so wrapped functions are only measured then.
 */
let recording = false

/** Measures a function's CPU while a profile is recorded */
export function wrap<T extends (...args: any[]) => any>(
    fn: T,
    key: string,
): (...funcArgs: Parameters<T>) => ReturnType<T> {
    const measured = wrapAlways(fn, key)
    return (...args: Parameters<T>): ReturnType<T> =>
        // eslint-disable-next-line @typescript-eslint/no-unsafe-return
        recording ? measured(...args) : fn(...args)
}

/** Measures a function's CPU on every tick, for the log of expensive ticks: a tick's main steps */
export function wrapAlways<T extends (...args: any[]) => any>(
    fn: T,
    key: string,
): (...funcArgs: Parameters<T>) => ReturnType<T> {
    return (...args: Parameters<T>): ReturnType<T> => {
        const startCpu = Game.cpu.getUsed()
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const ret = fn(...args)
        const stopCpu = Game.cpu.getUsed()
        markProfileMemory(key, stopCpu - startCpu)
        // eslint-disable-next-line @typescript-eslint/no-unsafe-return
        return ret
    }
}

export function mprofile(key: string) {
    // eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types
    return (target: any, propertyKey: string, descriptor: PropertyDescriptor): any => {
        const originalMethod = descriptor.value
        descriptor.value = function (...args: any) {
            if (!recording) {
                return originalMethod.apply(this, args)
            }
            const startCpu = Game.cpu.getUsed()
            const ret = originalMethod.apply(this, args)
            const stopCpu = Game.cpu.getUsed()
            markProfileMemory(key, stopCpu - startCpu)
            return ret
        }
    }
}

function markProfileMemory(key: string, time: number) {
    const part = tickParts.get(key)
    if (part) {
        part.total += time
        part.calls += 1
    } else {
        tickParts.set(key, { total: time, calls: 1 })
    }

    // Skip profiling if Memory is not available (e.g., in test environment)
    if (typeof Memory === 'undefined') {
        return
    }

    if (!Memory.profiler) {
        init()
    }

    if (!Memory.profiler.recording) {
        return
    }

    const data = Memory.profiler.data
    if (!data[key]) {
        data[key] = { total: 0, calls: 0 }
    }
    data[key].total += time
    data[key].calls += 1
}

// eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types
export function profile(target: any, propertyKey: string, descriptor: PropertyDescriptor) {
    const originalMethod = descriptor.value
    // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
    const key = `${target.constructor.name}:${propertyKey}`
    descriptor.value = function (...args: any) {
        if (!recording) {
            return originalMethod.apply(this, args)
        }
        const startCpu = Game.cpu.getUsed()
        const ret = originalMethod.apply(this, args)
        const stopCpu = Game.cpu.getUsed()
        markProfileMemory(key, stopCpu - startCpu)
        return ret
    }
    // eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types
}

export function output(): void {
    if (!Memory.profiler.start) {
        console.log('process never started')
        return
    }

    if (!Memory.profiler.stop) {
        console.log('process never stopped')
        return
    }
    const totalTicks = Memory.profiler.stop - Memory.profiler.start
    const dataArray = Object.entries(Memory.profiler.data)
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    dataArray.sort(([_, dataa], [__, datab]) => datab.total - dataa.total)
    const outputData = []
    for (const [key, data] of dataArray.slice(0, 30)) {
        outputData.push([
            key,
            data.total / totalTicks,
            data.total / data.calls,
            data.calls / totalTicks,
            data.total,
        ])
    }
    console.log(table(outputData))
}

/**
 * A tick using more CPU than this is logged with its costliest parts. Normal ticks use about 50
 * of a 140 limit, so a tick over this drains the bucket.
 */
export const EXPENSIVE_TICK_CPU = 200

/** CPU and calls of each part measured in the current tick */
const tickParts = new Map<string, { total: number; calls: number }>()
/** CPU already used when the loop started: compiling and loading the code, on a reload */
let tickStartCpu = 0
/** Whether the loop has run since the code was loaded */
let loopRan = false

/** Starts a tick's part totals. Totals left by a tick that ran out of CPU are dropped */
export function startTickProfile(): void {
    recording = Memory.profiler?.recording ?? false
    tickParts.clear()
    tickStartCpu = Game.cpu.getUsed()
}

/** Logs the costliest parts of the tick if it used more than EXPENSIVE_TICK_CPU */
export function reportExpensiveTick(): void {
    const used = Game.cpu.getUsed()
    const reload = !loopRan
    loopRan = true
    if (used <= EXPENSIVE_TICK_CPU) return
    const parts = Array.from(tickParts.entries())
        .sort(([, a], [, b]) => b.total - a.total)
        .slice(0, 15)
        .map(([key, data]) => `${key} ${data.total.toFixed(1)} (${data.calls} calls)`)
    Logger.warning(
        `expensive-tick ${Game.time}${reload ? ' (first since reload)' : ''}: ` +
            `${used.toFixed(1)} CPU, ${tickStartCpu.toFixed(1)} before the loop, ` +
            `bucket ${Game.cpu.bucket}\n${parts.join('\n')}`,
    )
}

const calculateMemory = () => {
    console.log(`Memory used: ${sizeof(Memory) / 1024} KB`)
}

global.calculateMemory = calculateMemory
