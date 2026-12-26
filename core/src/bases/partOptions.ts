// The view keys that say how a base is shown on a page: its title, toolbar and frame, a chart's axes,
// how a bar chart reads as gauges, how a tree is drawn. A config's values come from YAML; a flat block's are
// raw text, which `unquoted` reads first.
import type { ViewConfig } from './types'

export const GAUGE_LOOKS = ['line', 'stacked', 'number'] as const
export const TREE_LOOKS = ['lines', 'dots', 'boxes'] as const
const AGGREGATES = ['sum', 'avg', 'count', 'min', 'max'] as const
const BINS = ['day', 'week', 'month'] as const
export const CHART_LOOKS = { aggregate: AGGREGATES, bin: BINS }

export type PartOptions = Pick<
    ViewConfig,
    'title' | 'toolbar' | 'frame' | 'max' | 'warn' | 'stop' | 'gauge' | 'parent' | 'tree' | 'dot'
    | 'x' | 'y' | 'aggregate' | 'bin'
>

/** Each option key with what it accepts, in the words `base validate` prints. */
export const PART_KEYS: Record<keyof PartOptions, string> = {
    title: 'text',
    toolbar: 'true or false',
    frame: 'true or false',
    max: 'a number above 0, or a property',
    warn: 'a percentage of max',
    stop: 'a percentage of max',
    gauge: `one of: ${GAUGE_LOOKS.join(', ')}`,
    parent: 'a property',
    tree: `one of: ${TREE_LOOKS.join(', ')}`,
    dot: 'a property',
    x: 'a property',
    y: 'a property',
    aggregate: `one of: ${AGGREGATES.join(', ')}`,
    bin: `one of: ${BINS.join(', ')}`,
}

/** The options a block on a page writes about itself. A base file is not asked for them: a file's own
 *  `title:` is a property like any other, not a heading for every block that draws it. */
const BLOCK_ONLY = ['title', 'toolbar', 'frame'] as const satisfies (keyof PartOptions)[]

/** The chart keys, which a base file's view reads itself (parse.ts). */
const CHART_KEYS = ['x', 'y', 'aggregate', 'bin'] as const satisfies (keyof PartOptions)[]

const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim()) || undefined

/** A flat block's raw value without the one pair of quotes that holds all of it, by YAML's rules.
 *  `"Read" vs "Unread"` is not one quoted string, so it stays as written. */
export function unquoted(raw: string): string {
    const t = raw.trim()
    if (/^'(?:[^']|'')*'$/.test(t)) return t.slice(1, -1).replace(/''/g, "'")
    if (/^"(?:[^"\\]|\\.)*"$/.test(t))
        try {
            return JSON.parse(t) as string
        } catch {
            return t
        }
    return t
}

/** `key: value` for a flat block, quoted only when the plain text would read back as another value. */
export function flatPartLine(key: string, value: string | number | boolean): string {
    const plain = String(value)
    const safe = typeof value !== 'string' || (unquoted(plain) === plain && !/\n|^[|>][+-]?$/.test(plain))
    return `${key}: ${safe ? plain : JSON.stringify(plain)}`
}

/** A property's name. A link there is the note's own `parent:`, not the name of a property. */
const property = (v: unknown): string | undefined => (text(v)?.includes('[[') ? undefined : text(v))

/** A chart's axis, as written: the same string a base's own `x:` holds. */
const axis = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined)

const bool = (v: unknown): boolean | undefined => {
    const t = typeof v === 'string' ? text(v) : v
    return t === true || t === 'true' ? true : t === false || t === 'false' ? false : undefined
}

/** `75` and `75%` both read as 75. */
const percent = (v: unknown): number | undefined => {
    const t = typeof v === 'number' ? v : text(v)?.replace(/\s*%$/, '')
    const n = t === undefined || t === '' ? NaN : Number(t)
    return Number.isFinite(n) && n >= 0 ? n : undefined
}

function maxOf(v: unknown): number | string | undefined {
    const t = typeof v === 'number' ? v : text(v)
    if (t === undefined) return undefined
    const n = Number(t)
    if (Number.isNaN(n)) return t
    return Number.isFinite(n) && n > 0 ? n : undefined
}

const oneOf = <T extends string>(v: unknown, all: readonly T[]): T | undefined =>
    all.find(o => o === text(v))

/** The options `raw` holds. A key that is absent or cannot be read is left out, so laying the
 *  result over another view never clears what that view says. */
export function readPartOptions(raw: Record<string, unknown>): PartOptions {
    const all: PartOptions = {
        title: typeof raw.title === 'number' ? String(raw.title) : text(raw.title),
        toolbar: bool(raw.toolbar),
        frame: bool(raw.frame),
        max: maxOf(raw.max),
        warn: percent(raw.warn),
        stop: percent(raw.stop),
        gauge: oneOf(raw.gauge, GAUGE_LOOKS),
        parent: property(raw.parent),
        tree: oneOf(raw.tree, TREE_LOOKS),
        dot: property(raw.dot),
        x: axis(raw.x),
        y: axis(raw.y),
        aggregate: AGGREGATES.find(a => a === raw.aggregate),
        bin: BINS.find(b => b === raw.bin),
    }
    return Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined))
}

/** The options a base file can hold for every block drawn from it. */
export function readBaseFileOptions(raw: Record<string, unknown>): PartOptions {
    const options = readPartOptions(raw)
    for (const key of [...BLOCK_ONLY, ...CHART_KEYS]) delete options[key]
    return options
}

/** The option keys that are written and cannot be read, which drawing leaves out. */
export function unreadPartKeys(raw: Record<string, unknown>): (keyof PartOptions)[] {
    const read = readPartOptions(raw)
    return (Object.keys(PART_KEYS) as (keyof PartOptions)[]).filter(
        k => raw[k] !== undefined && raw[k] !== null && raw[k] !== '' && !(k in read),
    )
}

/** The layout that reads each option a base file can hold. */
const LAYOUT_OF: Partial<Record<keyof PartOptions, ViewConfig['type']>> = {
    max: 'bar',
    warn: 'bar',
    stop: 'bar',
    gauge: 'bar',
    parent: 'tree',
    tree: 'tree',
    dot: 'tree',
}

/** One line for each option key a base file's own layout reads and cannot make sense of. A `parent:`
 *  holding links is where the note itself is filed, so it is no mistake. */
export function partOptionErrors(raw: Record<string, unknown>, type: ViewConfig['type']): string[] {
    return unreadPartKeys(raw)
        .filter(k => LAYOUT_OF[k] === type)
        .filter(k => k !== 'parent' || !JSON.stringify(raw[k]).includes('[['))
        .map(k => `${k}: ${JSON.stringify(raw[k])} is not ${PART_KEYS[k]}`)
}
