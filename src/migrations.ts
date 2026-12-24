declare global {
    interface Memory {
        version: string
    }
}

export default function migrate(): void {
    if (!Memory.version) {
        Memory.version = '1.0.0'
    }
    // Road graphs were saved in Memory before December 2026
    for (const memory of Object.values(Memory.rooms ?? {})) {
        delete (memory as { roadGraph?: unknown }).roadGraph
    }
}
