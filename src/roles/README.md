# Roles Directory

This directory contains creep role definitions. Each role defines the behavior pattern for a specific type of creep, determining what actions they perform each game tick.

## Files Overview

### harvester.ts

**Purpose**: Stationary energy harvesting creeps that sit on designated positions and harvest from sources.

Key features:

-   `HarvesterCreep` class manages harvester behavior
-   Harvests energy from assigned source at stationary position
-   Transfers energy to nearby links when full
-   Repairs containers at harvest position
-   Follows its mine's road once it is built, and searches for a path only at its position or when held up
-   Waits off the road, close to its position, while the harvester it replaces still stands there
-   Collects dropped energy and withdraws from containers
-   Body plans scale from 1 WORK/1 MOVE up to 11 WORK/11 MOVE based on available energy

### logistics.ts

**Purpose**: General-purpose worker creeps that handle multiple tasks dynamically.

Key features:

-   `RoleLogistics` class with task-based behavior switching
-   Task types: COLLECTING, HAULING, BUILDING, UPGRADING, REPAIRING, WALL_REPAIRS, TRAVELING
-   Preference system: creeps can prefer specific task types (worker, hauler, builder, etc.)
-   Automatic task assignment based on room needs
-   Suicide mechanism for idle workers to free population cap
-   The repairer of a mine goes to the base to be recycled once nothing there is below 90% health
-   Visual emojis display current task and preference

### mason.ts

**Purpose**: Dedicated wall and rampart repair creeps.

Key features:

-   Focuses exclusively on repairing walls and ramparts
-   Travels to remote rooms to assist with wall construction
-   Targets fragile walls below RCL-specific hit thresholds

### energy-hauler.ts

**Purpose**: Specialized creeps for hauling energy to spawns and extensions.

Key features:

-   Dedicated to filling spawn structures with energy
-   Higher priority than logistics creeps for critical energy delivery
-   Optimized body with CARRY and MOVE parts

### remote-hauler.ts

**Purpose**: Long-distance haulers for remote mining operations.

Key features:

-   Hauls energy from remote mining rooms back to home room
-   Manages travel between rooms
-   Drops energy at storage or spawn structures

### looter.ts

**Purpose**: Haulers that empty an abandoned room into the storage of their base.

Key features:

-   Sent while the base has a room to loot: `loot.declare('W1N1', 'W2N1', 'energy')`
-   Spawned before the creeps for the base's mines if the room is next door, after them if not
-   Takes energy first, then boosts, then the rest, from structures and ruins without a rampart
-   Attackers and mine crews leave what holds loot standing until the haulers are done
-   The base does not mine the room meanwhile, only defends it
-   If the room is one of the base's mines, its roads are built first: looters then carry twice as
    much for each MOVE

### remote-worker.ts

**Purpose**: Workers that operate in remote rooms (non-home rooms).

Key features:

-   Upgrades controllers in remote rooms
-   Assists with construction in newly claimed territories

### attacker.ts

**Purpose**: Combat creeps for attacking hostile structures and creeps.

Key features:

-   Attacks enemy structures and creeps
-   Used in war operations and room claiming
-   Targets invader cores and hostile spawns
-   Waits at home while a player that attacked may come back, then recycles itself

### healer.ts

**Purpose**: Support creeps that heal damaged friendly creeps.

Key features:

-   Heals injured creeps in combat situations
-   Follows attackers to provide support
-   Used in remote mining protection

### claimer.ts

**Purpose**: Creeps with CLAIM parts for reserving or claiming controllers.

Key features:

-   Claims neutral room controllers for expansion
-   Reserves remote mining room controllers
-   Attacks enemy controller reservations

### scout.ts

**Purpose**: Fast exploration creeps for gathering room intelligence.

Key features:

-   Single MOVE part for minimal cost
-   Travels to unexplored rooms
-   Records room data for scouting memory

### wrecker.ts

**Purpose**: Creeps specialized in dismantling structures.

Key features:

-   Uses WORK parts to dismantle enemy structures
-   Targets walls, ramparts, and other obstacles

### rebalancer.ts

**Purpose**: Energy redistribution creeps.

Key features:

-   Moves energy between storage structures
-   Balances energy across the room

### controller-hauler.ts

**Purpose**: Feeds the container that stands in for the controller link until that is built.

Key features:

-   Carries energy from the storage to that container, and does nothing else
-   One for each static upgrader there, sized to bring as much as it uses over the distance
-   Waits while the storage is below its floor, or its RCL 3 container below half
-   Takes the piles next to the storage first, as they decay

### static-link-hauler.ts

**Purpose**: Creeps that manage link-to-storage transfers.

Key features:

-   Stationed near storage and receiver links
-   Withdraws from links and deposits to storage
-   With the storage above its target, loads the storage link to feed the controller link
-   Minimal movement, optimized for throughput

### static-upgrader.ts

**Purpose**: Stationary controller upgrading creeps.

Key features:

-   Positioned near controller with link access
-   Withdraws energy from links
-   Upgrades every tick, refilling before it runs out
-   Its replacement is spawned early, by the time the walk to the spot took, and waits beside it
-   Mostly WORK parts; no bigger than one source can feed while the storage is below its target
-   With a controller link, a room keeps one for each time its storage holds its target, as far as
    the link can feed them and there are spots inside the walls (`utils/upgrader-spots.ts`)
-   With a container in the link's place it keeps up to two, each with its own hauler, and a third
    while the storage holds twice its target. Before RCL 4 up to two more, while the energy piling up
    at the full container in the storage's place decays as fast as they would use it
-   Fills the deepest spot first and moves up when one dies, so that nobody is shut out

## Shared Files

### logistics-constants.ts

Defines constants and types used by logistics role:

-   Task type constants (TASK_HAULING, TASK_BUILDING, etc.)
-   `LogisticsPreference` type for creep preferences
-   `LogisticsCreep` and `LogisticsMemory` interfaces

### utils.ts

Shared utility functions for role behaviors:

-   Common movement patterns
-   Target finding helpers

## Role Lifecycle

1. **Spawning**: Spawn strategies in `src/spawn/` determine when and which roles to spawn
2. **Initialization**: Creep memory is set with role-specific data on spawn
3. **Running**: Each tick, `main.ts` calls the appropriate role's `run()` function
4. **Cleanup**: Dead creep memory is periodically cleared

## Creating a New Role

1. Create a new file `src/roles/my-role.ts`
2. Define the creep memory interface extending `CreepMemory`
3. Export a role object with `run(creep)` and `create(spawn, ...)` methods
4. Add the role to `main.ts` in the `runCreep()` function
5. Add spawn logic in `src/spawn/strategy/`
