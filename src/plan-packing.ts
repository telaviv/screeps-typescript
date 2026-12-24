import { ConstructionFeatures, ConstructionFeaturesV3, MinePathEntry } from 'construction-features'
import { Position } from 'types'

/**
 * Room plans are most of Memory, which the game writes out as text at the end of every tick. Their
 * position lists are written as short text instead, two characters for a tile. This only changes
 * how they are saved: in Memory they stay the usual lists, unpacked when the game parsed Memory.
 *
 * The text is made once, so plans must be replaced and not changed in place, apart from
 * `movement`, which is saved as it is.
 */

/** One character per coordinate, 0 to 49. None of them needs escaping in JSON */
const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmn'

/** The lists of a plan that are saved as text */
type PackedList = ConstructionFeatures | Record<string, MinePathEntry[]>

function packPosition({ x, y }: Position): string {
    if (DIGITS[x] === undefined || DIGITS[y] === undefined) {
        throw new Error(`cannot pack position ${x},${y}`)
    }
    return DIGITS[x] + DIGITS[y]
}

/** "type:" and the tiles for each structure type, such as "spawn:5A;road:5B5C" */
export function packFeatures(features: ConstructionFeatures): string {
    return Object.entries(features)
        .filter(([, positions]) => positions)
        .map(([type, positions]) => `${type}:${positions.map(packPosition).join('')}`)
        .join(';')
}

export function unpackFeatures(text: string): ConstructionFeatures {
    const features: Record<string, Position[]> = {}
    for (const part of splitParts(text, ';')) {
        const [type, tiles] = part.split(':')
        const positions: Position[] = []
        for (let i = 0; i < tiles.length; i += 2) {
            positions.push({ x: DIGITS.indexOf(tiles[i]), y: DIGITS.indexOf(tiles[i + 1]) })
        }
        features[type] = positions
    }
    return features
}

/**
 * "key=" and the steps for each path, such as "storage:source-W1N1-id=W1N2:5A74;W1N1:...". Steps
 * are grouped by room: a tile, dx and dy as one digit (3 * (dx + 1) + dy + 1) and the direction.
 */
export function packPaths(paths: Record<string, MinePathEntry[]>): string {
    return Object.entries(paths)
        .map(([key, steps]) => {
            let text = ''
            let room = ''
            for (const step of steps) {
                if (step.roomName !== room) {
                    text += `${room && ';'}${step.roomName}:`
                    room = step.roomName
                }
                text += `${packPosition(step)}${3 * (step.dx + 1) + step.dy + 1}${step.direction}`
            }
            return `${key}=${text}`
        })
        .join('|')
}

export function unpackPaths(text: string): Record<string, MinePathEntry[]> {
    const paths: Record<string, MinePathEntry[]> = {}
    for (const part of splitParts(text, '|')) {
        const [key, rooms] = part.split('=')
        const steps: MinePathEntry[] = []
        for (const inRoom of splitParts(rooms, ';')) {
            const [roomName, tiles] = inRoom.split(':')
            for (let i = 0; i < tiles.length; i += 4) {
                const delta = Number(tiles[i + 2])
                steps.push({
                    roomName,
                    x: DIGITS.indexOf(tiles[i]),
                    y: DIGITS.indexOf(tiles[i + 1]),
                    dx: Math.floor(delta / 3) - 1,
                    dy: (delta % 3) - 1,
                    direction: Number(tiles[i + 3]) as DirectionConstant,
                })
            }
        }
        paths[key] = steps
    }
    return paths
}

function splitParts(text: string, separator: string): string[] {
    return text === '' ? [] : text.split(separator)
}

/** Has JSON.stringify, and so the game, write the list as text. The text is made on first use */
function saveAs<T extends PackedList>(list: T, pack: (list: T) => string): void {
    let text: string | undefined
    Object.defineProperty(list, 'toJSON', {
        configurable: true,
        enumerable: false,
        value: () => (text = text ?? pack(list)),
    })
}

/** Has a new plan saved packed. Call it for every plan put into Memory */
export function savePacked<T extends ConstructionFeaturesV3>(plan: T): T {
    const { features, minePaths } = plan as Lists
    if (features) saveAs(features, packFeatures)
    if (minePaths) saveAs(minePaths, packPaths)
    return plan
}

interface Lists {
    features?: ConstructionFeatures
    minePaths?: Record<string, MinePathEntry[]>
}

/** Turns the packed plans in Memory back into lists. Call it whenever the game parsed Memory */
export function unpackPlans(): void {
    for (const { constructionFeaturesV3: plan } of Object.values(Memory.rooms)) {
        if (!plan) continue
        const lists = plan as { features?: unknown; minePaths?: unknown }
        if (typeof lists.features === 'string') {
            lists.features = unpackFeatures(lists.features)
        }
        if (typeof lists.minePaths === 'string') {
            lists.minePaths = unpackPaths(lists.minePaths)
        }
        savePacked(plan)
    }
}

/**
 * Has all plans saved as plain lists, until the code is loaded again. For going back to code from
 * before plans were packed: run it in the console, and upload that code a tick later.
 */
export function savePlansUnpacked(): void {
    for (const { constructionFeaturesV3 } of Object.values(Memory.rooms)) {
        const { features, minePaths } = (constructionFeaturesV3 ?? {}) as Lists
        for (const list of [features, minePaths]) {
            if (list) delete (list as { toJSON?: unknown }).toJSON
        }
    }
    console.log('Plans are saved unpacked until the code is loaded again')
}
