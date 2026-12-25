/**
 * Per-room accounting of CPU and energy, so bases and mines can be compared by what they cost
 * and what they bring in.
 *
 * Every creep is charged to one room: a remote hauler to its mine, a claimer or attacker to the
 * room it was sent to, a harvester to the room of its harvest position, and any other creep to
 * its home. Charged to that room are the CPU the creep uses and the energy its body cost to spawn.
 * The CPU of running a base or a mine is charged to that room.
 *
 * Energy comes from the room event logs of bases and mines: harvested from sources, delivered to
 * another room by remote haulers (charged to their mine), and spent on upgrading, building and
 * repairing. Renewing creeps is not counted.
 *
 * Totals are kept in windows of ACCOUNTING_WINDOW ticks, and the last ACCOUNTING_HISTORY windows
 * are kept in Memory.accounting. A base's spending is uneven: after reaching a new controller
 * level it spends mostly on building, and on upgrading after that. So totals are also kept for
 * each base and its mines over each whole controller level of the base, to compare whole cycles.
 */
import { wrap } from 'utils/profiling'

/** Ticks in one accounting window */
export const ACCOUNTING_WINDOW = 1500
/** Number of finished windows kept */
export const ACCOUNTING_HISTORY = 8

export interface RoomTotals {
    /** CPU used by the room's creeps and by running the room */
    cpu?: number
    /** Energy spent spawning the room's creeps */
    spawn?: number
    /** Energy harvested from sources in the room */
    harvest?: number
    /** Energy remote haulers of this mine delivered to another room */
    deliver?: number
    /** Control points from upgrading in the room */
    upgrade?: number
    /** Energy spent upgrading in the room */
    upgradeEnergy?: number
    /** Energy spent building in the room */
    build?: number
    /** Energy spent repairing in the room */
    repair?: number
}

type TotalsKey = keyof RoomTotals

export interface AccountingWindow {
    start: number
    ticks: number
    /** CPU used by the whole tick */
    cpu: number
    rooms: { [roomName: string]: RoomTotals }
}

/** Totals over one controller level of a base, for the base or one of its mines */
export interface LevelTotals extends RoomTotals {
    /** Ticks the room was accounted at this level */
    ticks?: number
    /** First tick at this level */
    start?: number
}

export interface AccountingMemory {
    current: AccountingWindow
    history: AccountingWindow[]
    /** By base, then by the base's controller level, then by room: the base or one of its mines */
    levels?: { [base: string]: { [level: string]: { [roomName: string]: LevelTotals } } }
}

declare global {
    interface Memory {
        accounting?: AccountingMemory
    }
    interface CreepMemory {
        spawnCounted?: true // Accounting: the creep's spawn cost has been counted
    }
    namespace NodeJS {
        interface Global {
            accounting: (windows?: number) => void
            accountingLevels: () => void
        }
    }
}

/** Memory fields that say which room a creep works for */
interface AccountedCreepMemory {
    home?: string
    remote?: string
    roomName?: string
    pos?: { roomName: string }
}

/** CPU used by measured calls nested in the ones in progress, innermost last */
let nestedCpu: number[] = []
/** Remote haulers this tick, by id, with the mine each works for */
let remoteHaulerMines = new Map<string, string>()
/** Rooms whose energy is accounted this tick, owned rooms and their mines, with their base */
let accountedRooms = new Map<string, { base: string; level: number }>()

function emptyWindow(): AccountingWindow {
    return { start: Game.time, ticks: 0, cpu: 0, rooms: {} }
}

function getAccounting(): AccountingMemory {
    if (!Memory.accounting) {
        Memory.accounting = { current: emptyWindow(), history: [] }
    }
    return Memory.accounting
}

function levelTotals(roomName: string): LevelTotals | null {
    const owner = accountedRooms.get(roomName)
    if (!owner) {
        return null
    }
    const accounting = getAccounting()
    const levels = accounting.levels ?? (accounting.levels = {})
    const byLevel = levels[owner.base] ?? (levels[owner.base] = {})
    const rooms = byLevel[owner.level] ?? (byLevel[owner.level] = {})
    return rooms[roomName] ?? (rooms[roomName] = { start: Game.time })
}

function add(roomName: string, key: TotalsKey, amount: number): void {
    const rooms = getAccounting().current.rooms
    const totals = rooms[roomName] ?? (rooms[roomName] = {})
    totals[key] = (totals[key] ?? 0) + amount
    const level = levelTotals(roomName)
    if (level) {
        level[key] = (level[key] ?? 0) + amount
    }
}

function rounded(window: AccountingWindow): AccountingWindow {
    const rooms: AccountingWindow['rooms'] = {}
    for (const [roomName, totals] of Object.entries(window.rooms)) {
        const result: RoomTotals = {}
        for (const [key, value] of Object.entries(totals) as [TotalsKey, number][]) {
            result[key] = key === 'cpu' ? Math.round(value * 10) / 10 : Math.round(value)
        }
        rooms[roomName] = result
    }
    return { ...window, cpu: Math.round(window.cpu * 10) / 10, rooms }
}

/** The room a creep's CPU and spawn cost are charged to */
export function accountingRoom(memory: CreepMemory): string {
    const m = memory as AccountedCreepMemory
    return m.remote ?? m.roomName ?? m.pos?.roomName ?? m.home ?? 'unknown'
}

/**
 * Starts the tick: moves a full window into history, and works out which rooms and remote
 * haulers are accounted this tick. Call before anything else is measured.
 */
export const startAccountingTick = wrap((): void => {
    nestedCpu = []
    const accounting = getAccounting()
    if (Game.time - accounting.current.start >= ACCOUNTING_WINDOW) {
        accounting.history.push(rounded(accounting.current))
        accounting.history = accounting.history.slice(-ACCOUNTING_HISTORY)
        accounting.current = emptyWindow()
    }

    accountedRooms = new Map()
    for (const room of Object.values(Game.rooms)) {
        if (room.controller?.my) {
            const owner = { base: room.name, level: room.controller.level }
            accountedRooms.set(room.name, owner)
            for (const mine of room.memory.mines ?? []) {
                accountedRooms.set(mine.name, owner)
            }
        }
    }
    for (const roomName of accountedRooms.keys()) {
        const level = levelTotals(roomName) as LevelTotals
        level.ticks = (level.ticks ?? 0) + 1
    }

    remoteHaulerMines = new Map()
    for (const creep of Object.values(Game.creeps)) {
        const remote = (creep.memory as AccountedCreepMemory).remote
        if (remote && creep.memory.role === 'remote-hauler') {
            remoteHaulerMines.set(creep.id, remote)
        }
    }
}, 'accounting:startTick')

/** Ends the tick: counts the tick and the CPU it used so far */
export function endAccountingTick(): void {
    const current = getAccounting().current
    current.ticks += 1
    current.cpu += Game.cpu.getUsed()
}

/**
 * Runs fn and charges the CPU it used to roomName. CPU charged by a measured call nested inside
 * fn is not charged again to roomName.
 */
export function chargeCpu<T>(roomName: string, fn: () => T): T {
    const start = Game.cpu.getUsed()
    nestedCpu.push(0)
    const result = fn()
    const nested = nestedCpu.pop() ?? 0
    const used = Game.cpu.getUsed() - start
    add(roomName, 'cpu', used - nested)
    if (nestedCpu.length > 0) {
        nestedCpu[nestedCpu.length - 1] += used
    }
    return result
}

/** Charges a spawning creep's body cost to its room, once */
export function recordSpawnCost(creep: Creep): void {
    if (!creep.spawning) {
        if (creep.memory.spawnCounted) {
            delete creep.memory.spawnCounted
        }
        return
    }
    if (creep.memory.spawnCounted) {
        return
    }
    creep.memory.spawnCounted = true
    const cost = creep.body.reduce((sum, part) => sum + BODYPART_COST[part.type], 0)
    add(accountingRoom(creep.memory), 'spawn', cost)
}

/** Adds the energy in the room's event log to the accounts, for owned rooms and their mines */
export const recordRoomEvents = wrap((room: Room): void => {
    if (!accountedRooms.has(room.name)) {
        return
    }
    let sourceIds: Set<string> | null = null
    for (const event of room.getEventLog()) {
        switch (event.event) {
            case EVENT_HARVEST: {
                if (!sourceIds) {
                    sourceIds = new Set(room.find(FIND_SOURCES).map((s) => s.id as string))
                }
                if (sourceIds.has(event.data.targetId)) {
                    add(room.name, 'harvest', event.data.amount)
                }
                break
            }
            case EVENT_TRANSFER: {
                const mine = remoteHaulerMines.get(event.objectId)
                if (mine && mine !== room.name && event.data.resourceType === RESOURCE_ENERGY) {
                    add(mine, 'deliver', event.data.amount)
                }
                break
            }
            case EVENT_UPGRADE_CONTROLLER:
                add(room.name, 'upgrade', event.data.amount)
                add(room.name, 'upgradeEnergy', event.data.energySpent)
                break
            case EVENT_BUILD:
                // Building costs 1 energy per point of progress
                add(room.name, 'build', event.data.amount)
                break
            case EVENT_REPAIR:
                add(room.name, 'repair', event.data.energySpent)
                break
            default:
                break
        }
    }
}, 'accounting:recordRoomEvents')

/** Totals and ticks over the current window and the last `windows` finished ones */
export function summarize(windows = ACCOUNTING_HISTORY): AccountingWindow {
    const accounting = getAccounting()
    const included = [...accounting.history.slice(-windows), accounting.current]
    const summary: AccountingWindow = { start: included[0].start, ticks: 0, cpu: 0, rooms: {} }
    for (const window of included) {
        summary.ticks += window.ticks
        summary.cpu += window.cpu
        for (const [roomName, totals] of Object.entries(window.rooms)) {
            const into = summary.rooms[roomName] ?? (summary.rooms[roomName] = {})
            for (const [key, value] of Object.entries(totals) as [TotalsKey, number][]) {
                into[key] = (into[key] ?? 0) + value
            }
        }
    }
    return summary
}

/** Average of one total a tick for a room, over the last finished window and the current one */
export function recentPerTick(roomName: string, key: TotalsKey): number {
    const { current, history } = getAccounting()
    const windows = [...history.slice(-1), current]
    const ticks = windows.reduce((all, window) => all + window.ticks, 0)
    const total = windows.reduce((all, { rooms }) => all + (rooms[roomName]?.[key] ?? 0), 0)
    return ticks > 0 ? total / ticks : 0
}

/** One line of the report: per-tick figures for a room or a group of rooms */
export interface ReportRow {
    name: string
    cpu: number
    spawn: number
    harvest: number
    deliver: number
    upgrade: number
    build: number
    repair: number
    /** Mines: energy delivered less spawn cost. Bases and groups: control points */
    net: number
    /** net per CPU */
    perCpu: number
}

function row(name: string, totals: RoomTotals[], ticks: number, isMine: boolean): ReportRow {
    const sum = (key: TotalsKey) => totals.reduce((s, t) => s + (t[key] ?? 0), 0) / ticks
    const cpu = sum('cpu')
    const net = isMine ? sum('deliver') - sum('spawn') : sum('upgrade')
    return {
        name,
        cpu,
        spawn: sum('spawn'),
        harvest: sum('harvest'),
        deliver: sum('deliver'),
        upgrade: sum('upgrade'),
        build: sum('build'),
        repair: sum('repair'),
        net,
        perCpu: cpu > 0 ? net / cpu : 0,
    }
}

/**
 * Per-tick report: for each owned room, the base, each of its mines, and the base with its mines
 * together. Then rooms charged that are neither, and CPU not charged to any room.
 */
export function buildReport(windows = ACCOUNTING_HISTORY): { ticks: number; rows: ReportRow[] } {
    const summary = summarize(windows)
    const ticks = Math.max(summary.ticks, 1)
    const rows: ReportRow[] = []
    const listed = new Set<string>()
    const bases = Object.keys(Memory.rooms ?? {}).filter((name) => Game.rooms[name]?.controller?.my)
    for (const base of bases) {
        const mines = (Memory.rooms[base].mines ?? []).map((m) => m.name)
        const baseTotals = summary.rooms[base] ?? {}
        rows.push(row(base, [baseTotals], ticks, false))
        for (const mine of mines) {
            rows.push(row(`  ${mine}`, [summary.rooms[mine] ?? {}], ticks, true))
        }
        const group = [base, ...mines].map((name) => summary.rooms[name] ?? {})
        rows.push(row(`  = ${base} + mines`, group, ticks, false))
        listed.add(base)
        mines.forEach((mine) => listed.add(mine))
    }
    const others = Object.keys(summary.rooms).filter((name) => !listed.has(name))
    for (const name of others) {
        rows.push(row(`${name} (other)`, [summary.rooms[name]], ticks, false))
    }
    const charged = Object.values(summary.rooms).reduce((s, t) => s + (t.cpu ?? 0), 0)
    rows.push(row('not charged to a room', [{ cpu: summary.cpu - charged }], ticks, false))
    rows.push(row('whole tick', [{ cpu: summary.cpu }], ticks, false))
    return { ticks: summary.ticks, rows }
}

/**
 * Per-tick report over each whole controller level of each base: the base, its mines, and both
 * together.
 */
export function buildLevelReport(): ReportRow[] {
    const rows: ReportRow[] = []
    for (const [base, byLevel] of Object.entries(getAccounting().levels ?? {})) {
        for (const [level, rooms] of Object.entries(byLevel)) {
            const baseTotals = rooms[base] ?? {}
            const ticks = Math.max(baseTotals.ticks ?? 0, 1)
            rows.push(
                row(
                    `${base} RCL ${level} (${baseTotals.ticks ?? 0} ticks)`,
                    [baseTotals],
                    ticks,
                    false,
                ),
            )
            const mines = Object.keys(rooms).filter((name) => name !== base)
            for (const mine of mines) {
                // A mine is only accounted while visible: count its ticks, not the base's
                const mineTicks = Math.max(rooms[mine].ticks ?? 0, 1)
                rows.push(
                    row(
                        `  ${mine} (${rooms[mine].ticks ?? 0} ticks)`,
                        [rooms[mine]],
                        mineTicks,
                        true,
                    ),
                )
            }
            if (mines.length > 0) {
                rows.push(row(`  = with mines`, Object.values(rooms), ticks, false))
            }
        }
    }
    return rows
}

function formatRows(title: string, rows: ReportRow[]): string {
    const header = ['room', 'cpu', 'spawn', 'harvest', 'deliver', 'upgrade', 'build', 'repair']
    const lines = [
        title,
        [...header, 'net', 'net/cpu']
            .map((h, i) => (i === 0 ? h.padEnd(34) : h.padStart(8)))
            .join(''),
    ]
    for (const r of rows) {
        const values = [r.cpu, r.spawn, r.harvest, r.deliver, r.upgrade, r.build, r.repair, r.net]
        lines.push(
            r.name.padEnd(34) +
                values.map((v) => v.toFixed(1).padStart(8)).join('') +
                r.perCpu.toFixed(1).padStart(8),
        )
    }
    return lines.join('\n')
}

/** Console command: prints per-tick totals over each whole controller level of each base */
function printAccountingLevels(): void {
    console.log(
        formatRows(
            'Accounting by controller level, per tick. Mine net: delivered less spawn cost. ' +
                'Base net: control points.',
            buildLevelReport(),
        ),
    )
}

/** Console command: prints the accounting report over the last `windows` windows */
function printAccounting(windows = ACCOUNTING_HISTORY): void {
    const { ticks, rows } = buildReport(windows)
    console.log(
        formatRows(
            `Accounting over ${ticks} ticks, per tick. Mine net: delivered less spawn cost. ` +
                'Base net: control points.',
            rows,
        ),
    )
}

global.accounting = printAccounting
global.accountingLevels = printAccountingLevels
