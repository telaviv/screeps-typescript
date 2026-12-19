import { expect } from 'chai'
import { PickupTarget } from '../../../src/tasks/pickup/target'
import { WithdrawObject } from '../../../src/tasks/withdraw/object'

/** Every test uses new ids, because the caches live for the whole module */
let nextId = 0

describe('pickup and withdraw caches', () => {
    let objects: Record<string, any>
    let creeps: Record<string, any>

    const tick = () => {
        Game.time += 1
    }

    const addCreep = () => {
        const name = `logistics:${nextId++}`
        creeps[name] = {
            name,
            memory: { role: 'logistics', tasks: [] },
            store: { getFreeCapacity: () => 150 },
        }
        return creeps[name]
    }

    beforeEach(() => {
        objects = {}
        creeps = {}
        ;(global as any).Game = {
            time: 1000 + nextId * 10,
            creeps,
            cpu: { limit: 100, getUsed: () => 0 },
            getObjectById: (id: string) => objects[id] ?? null,
        }
        ;(global as any).Memory = { creeps: {} }
    })

    describe('a dropped pile', () => {
        let id: string
        const setAmount = (amount: number) => {
            objects[id] = { id, amount, resourceType: RESOURCE_ENERGY }
        }

        beforeEach(() => {
            id = `pile-${nextId++}`
            setAmount(25)
        })

        it('sees the pile grow on later ticks', () => {
            expect(PickupTarget.get(id as any).resourcesAvailable()).to.equal(25)
            tick()
            setAmount(1882)
            expect(PickupTarget.get(id as any).resourcesAvailable()).to.equal(1882)
        })

        it('frees the energy of pickups that are finished', () => {
            setAmount(1000)
            const creep = addCreep()
            const task = PickupTarget.get(id as any).makeRequest(creep)
            creep.memory.tasks.push(task)
            tick()
            expect(PickupTarget.get(id as any).resourcesAvailable()).to.equal(850)
            creep.memory.tasks = []
            tick()
            expect(PickupTarget.get(id as any).resourcesAvailable()).to.equal(1000)
        })

        it('keeps one target per pile when a new pile appears later in the tick', () => {
            setAmount(1000)
            PickupTarget.get(id as any)
            tick()
            const listed = PickupTarget.get(id as any)
            const creep = addCreep()
            creep.memory.tasks.push(listed.makeRequest(creep))
            const newPile = `pile-${nextId++}`
            objects[newPile] = { id: newPile, amount: 50, resourceType: RESOURCE_ENERGY }
            PickupTarget.get(newPile as any)
            expect(PickupTarget.get(id as any)).to.equal(listed)
        })

        it('frees the energy of pickups whose creep died', () => {
            setAmount(1000)
            const creep = addCreep()
            creep.memory.tasks.push(PickupTarget.get(id as any).makeRequest(creep))
            delete creeps[creep.name]
            tick()
            expect(PickupTarget.get(id as any).resourcesAvailable()).to.equal(1000)
        })
    })

    describe('a container', () => {
        let id: string
        const setEnergy = (energy: number) => {
            objects[id] = {
                id,
                store: {
                    getUsedCapacity: (resource: string) =>
                        resource === RESOURCE_ENERGY ? energy : 0,
                },
            }
        }

        beforeEach(() => {
            id = `container-${nextId++}`
            setEnergy(100)
        })

        it('sees its store change on later ticks', () => {
            expect(WithdrawObject.get(id as any).resourcesAvailable()).to.equal(100)
            tick()
            setEnergy(2000)
            expect(WithdrawObject.get(id as any).resourcesAvailable()).to.equal(2000)
        })

        it('keeps one object per container when a new target appears later in the tick', () => {
            setEnergy(182)
            WithdrawObject.get(id as any)
            tick()
            // A list made early in the tick, as getTargetsInRoom does
            const listed = WithdrawObject.get(id as any)
            const first = addCreep()
            first.memory.tasks.push(listed.makeRequest(first))
            // A tombstone appears: the first new target of the tick rebuilds the task cache
            const tombstone = `tombstone-${nextId++}`
            objects[tombstone] = { id: tombstone, store: { getUsedCapacity: () => 0 } }
            WithdrawObject.get(tombstone as any)
            const again = WithdrawObject.get(id as any)
            expect(again).to.equal(listed)
            expect(again.resourcesAvailable()).to.equal(listed.resourcesAvailable())
        })

        it('frees the energy of withdraws that are finished', () => {
            setEnergy(1000)
            const creep = addCreep()
            creep.memory.tasks.push(WithdrawObject.get(id as any).makeRequest(creep))
            tick()
            expect(WithdrawObject.get(id as any).resourcesAvailable()).to.equal(850)
            creep.memory.tasks = []
            tick()
            expect(WithdrawObject.get(id as any).resourcesAvailable()).to.equal(1000)
        })
    })
})
