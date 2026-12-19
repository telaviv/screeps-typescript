import { expect } from 'chai'
import {
    ACCOUNTING_HISTORY,
    ACCOUNTING_WINDOW,
    accountingRoom,
    buildLevelReport,
    buildReport,
    chargeCpu,
    endAccountingTick,
    recordRoomEvents,
    recordSpawnCost,
    startAccountingTick,
} from '../../src/accounting'

describe('accounting', () => {
    let cpu: number
    let base: any
    let mine: any
    let events: { [room: string]: any[] }

    const rooms = () => (Memory as any).accounting.current.rooms
    const levels = () => (Memory as any).accounting.levels

    const room = (name: string, controller?: any) => ({
        name,
        controller,
        memory: Memory.rooms[name],
        getEventLog: () => events[name] ?? [],
        find: () => [{ id: 'source1' }],
    })

    beforeEach(() => {
        cpu = 0
        events = {}
        ;(global as any).Memory = {
            rooms: { W1N1: { mines: [{ name: 'W2N1' }] }, W2N1: {} },
            creeps: {},
        }
        base = room('W1N1', { my: true, level: 4 })
        mine = room('W2N1', { my: false })
        ;(global as any).Game = {
            time: 1000,
            cpu: { getUsed: () => cpu },
            rooms: { W1N1: base, W2N1: mine },
            creeps: {
                hauler: {
                    id: 'h1',
                    memory: { role: 'remote-hauler', home: 'W1N1', remote: 'W2N1' },
                },
            },
        }
        startAccountingTick()
    })

    describe('which room a creep is charged to', () => {
        it('charges a remote hauler to its mine', () => {
            expect(
                accountingRoom({ role: 'remote-hauler', home: 'W1N1', remote: 'W2N1' } as any),
            ).to.equal('W2N1')
        })

        it('charges claimers and attackers to the room they were sent to', () => {
            expect(
                accountingRoom({ role: 'claimer', home: 'W1N1', roomName: 'W2N1' } as any),
            ).to.equal('W2N1')
        })

        it('charges a harvester to the room of its harvest position', () => {
            const memory = {
                role: 'harvester',
                home: 'W1N1',
                pos: { x: 1, y: 1, roomName: 'W2N1' },
            }
            expect(accountingRoom(memory as any)).to.equal('W2N1')
        })

        it('charges other creeps to their home', () => {
            expect(accountingRoom({ role: 'logistics', home: 'W1N1' } as any)).to.equal('W1N1')
        })
    })

    describe('CPU', () => {
        it('does not charge nested CPU twice', () => {
            chargeCpu('W1N1', () => {
                cpu += 2
                chargeCpu('W2N1', () => {
                    cpu += 3
                })
                cpu += 1
            })
            expect(rooms().W1N1.cpu).to.equal(3)
            expect(rooms().W2N1.cpu).to.equal(3)
        })

        it('counts the whole tick', () => {
            cpu = 40
            endAccountingTick()
            expect((Memory as any).accounting.current.ticks).to.equal(1)
            expect((Memory as any).accounting.current.cpu).to.equal(40)
        })
    })

    describe('spawn cost', () => {
        it('counts a spawning creep once, and forgets it once spawned', () => {
            const creep: any = {
                spawning: true,
                body: [{ type: WORK }, { type: CARRY }, { type: MOVE }],
                memory: { role: 'logistics', home: 'W1N1' },
            }
            recordSpawnCost(creep)
            recordSpawnCost(creep)
            expect(rooms().W1N1.spawn).to.equal(200)
            creep.spawning = false
            recordSpawnCost(creep)
            expect(creep.memory.spawnCounted).to.equal(undefined)
            expect(rooms().W1N1.spawn).to.equal(200)
        })
    })

    describe('room events', () => {
        it('counts harvesting from sources, not minerals', () => {
            events.W2N1 = [
                { event: EVENT_HARVEST, objectId: 'x', data: { targetId: 'source1', amount: 10 } },
                { event: EVENT_HARVEST, objectId: 'x', data: { targetId: 'mineral1', amount: 5 } },
            ]
            recordRoomEvents(mine)
            expect(rooms().W2N1.harvest).to.equal(10)
        })

        it('charges energy a remote hauler delivers to another room to its mine', () => {
            events.W1N1 = [
                {
                    event: EVENT_TRANSFER,
                    objectId: 'h1',
                    data: { resourceType: RESOURCE_ENERGY, amount: 500 },
                },
                {
                    event: EVENT_TRANSFER,
                    objectId: 'other',
                    data: { resourceType: RESOURCE_ENERGY, amount: 50 },
                },
            ]
            events.W2N1 = [
                {
                    event: EVENT_TRANSFER,
                    objectId: 'h1',
                    data: { resourceType: RESOURCE_ENERGY, amount: 70 },
                },
            ]
            recordRoomEvents(base)
            recordRoomEvents(mine)
            expect(rooms().W2N1.deliver).to.equal(500)
            expect(rooms().W1N1).to.equal(undefined)
        })

        it('counts upgrading, building and repairing', () => {
            events.W1N1 = [
                { event: EVENT_UPGRADE_CONTROLLER, data: { amount: 30, energySpent: 15 } },
                { event: EVENT_BUILD, data: { amount: 25 } },
                { event: EVENT_REPAIR, data: { amount: 400, energySpent: 4 } },
            ]
            recordRoomEvents(base)
            expect(rooms().W1N1).to.deep.equal({
                upgrade: 30,
                upgradeEnergy: 15,
                build: 25,
                repair: 4,
            })
        })

        it('ignores rooms that are neither owned nor mines', () => {
            const other: any = room('W3N1')
            Memory.rooms.W3N1 = {} as any
            events.W3N1 = [{ event: EVENT_BUILD, data: { amount: 25 } }]
            recordRoomEvents(other)
            expect(rooms().W3N1).to.equal(undefined)
        })
    })

    describe('windows', () => {
        it('moves a full window into history and keeps the last few', () => {
            for (let i = 0; i < ACCOUNTING_HISTORY + 2; i++) {
                chargeCpu('W1N1', () => {
                    cpu += 1.234
                })
                endAccountingTick()
                Game.time += ACCOUNTING_WINDOW
                startAccountingTick()
            }
            const accounting = (Memory as any).accounting
            expect(accounting.history).to.have.length(ACCOUNTING_HISTORY)
            expect(accounting.history[0].rooms.W1N1.cpu).to.equal(1.2)
            expect(accounting.current.ticks).to.equal(0)
        })

        it('reports a mine by what it delivers less what its creeps cost to spawn', () => {
            events.W1N1 = [
                {
                    event: EVENT_TRANSFER,
                    objectId: 'h1',
                    data: { resourceType: RESOURCE_ENERGY, amount: 900 },
                },
            ]
            recordRoomEvents(base)
            recordSpawnCost({
                spawning: true,
                body: [{ type: CARRY }, { type: MOVE }],
                memory: { role: 'remote-hauler', home: 'W1N1', remote: 'W2N1' },
            } as any)
            chargeCpu('W2N1', () => {
                cpu += 4
            })
            for (let i = 0; i < 10; i++) {
                endAccountingTick()
            }
            const mineRow = buildReport().rows.find((r) => r.name.trim() === 'W2N1')
            expect(mineRow?.net).to.equal(80)
            expect(mineRow?.perCpu).to.equal(200)
        })
    })

    describe('controller levels', () => {
        it('keeps totals for each level of the base, mines included', () => {
            events.W1N1 = [
                { event: EVENT_UPGRADE_CONTROLLER, data: { amount: 10, energySpent: 10 } },
            ]
            recordRoomEvents(base)
            base.controller.level = 5
            Game.time += 1
            startAccountingTick()
            recordRoomEvents(base)
            expect(levels().W1N1['4'].W1N1).to.include({ upgrade: 10, ticks: 1 })
            expect(levels().W1N1['4'].W2N1.ticks).to.equal(1)
            expect(levels().W1N1['5'].W1N1).to.include({ upgrade: 10, ticks: 1, start: 1001 })
            const names = buildLevelReport().map((r) => r.name)
            expect(names[0]).to.match(/^W1N1 RCL 4/)
            expect(names).to.include('  = with mines')
        })
    })
})
