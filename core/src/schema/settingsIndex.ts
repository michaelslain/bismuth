// core/src/schema/settingsIndex.ts
// Every setting as one flat list, and the search over it. The `.settings` editor's find bar and its
// completion, and `bismuth settings find`, all read this. Pure.
import { tokenDef } from '../theme/designTokens'
import { isLinkedSize } from '../theme/textSize'
import { SETTING_ABOUT, SETTING_ALSO } from './settingsAbout'
import type { Schema, SchemaEntry } from './types'

export type SettingKind = 'number' | 'enum' | 'boolean' | 'text'
export type Setting = {
    /** Dotted path, `appearance.textSize`. */
    id: string
    path: string[]
    key: string
    kind: SettingKind
    /** What it does, in a few plain words. */
    about: string
    default: unknown
    /** The words an enum takes; [] otherwise. */
    values: string[]
    min?: number
    max?: number
    /** How far one nudge moves a number. */
    step: number
    entry: SchemaEntry
}

export const TEXT_SIZE_ID = 'appearance.textSize'
/** Follows `textSize` while the file holds no line for it. */
export const isLinkedSetting = (s: Pick<Setting, 'path'>): boolean =>
    s.path.length === 2 && s.path[0] === 'appearance' && isLinkedSize(s.path[1]!)
/** A design token, `appearance.tokens.<key>`. */
export const isToken = (s: Pick<Setting, 'path'>): boolean => s.path[1] === 'tokens'

/** The most nudges it takes to cross a number's whole range. */
const NUDGES = 40
/** The smallest of 1, 2 or 5 times a power of ten that is at least `n`. */
function niceStep(n: number): number {
    const p = 10 ** Math.floor(Math.log10(n))
    const m = [1, 2, 5, 10].find(x => x * p >= n * (1 - 1e-9))!
    return Number((m * p).toPrecision(1))
}
function stepOf(e: SchemaEntry): number {
    const def = typeof e.default === 'number' ? e.default : 0
    const { min, max } = e
    const whole = [def, min ?? 0, max ?? 0].every(Number.isInteger)
    const range = min !== undefined && max !== undefined ? max - min : Math.max(Math.abs(def) * 3, 1)
    // a wide range around a small default (1 to 1440 around 15) steps by the default instead
    const step = niceStep(Math.min(range / NUDGES, def ? Math.abs(def) / 5 : Infinity))
    return whole ? Math.max(1, step) : step
}

/** The first clause of a schema doc, for a setting with no words of its own here (tokens, keybindings). */
function firstClause(doc: string): string {
    const s = doc.split(/(?<=[a-z)\]])[.:;] | — /)[0]!.trim().replace(/\.$/, '')
    return /^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s
}

/** Every setting in `schema`, in its order. A token another setting sets is left out: that setting is the one to find. */
export function settingsIndex(schema: Schema): Setting[] {
    const out: Setting[] = []
    const walk = (fields: Schema, prefix: string[]) => {
        for (const [key, entry] of Object.entries(fields)) {
            const path = [...prefix, key]
            const t = entry.type
            if (typeof t === 'object' && t.kind === 'object' && Object.keys(t.fields).length) {
                walk(t.fields, path)
                continue
            }
            const token = typeof t === 'object' && t.kind === 'token' ? tokenDef(t.token) : undefined
            if (token?.setting) continue
            const id = path.join('.')
            out.push({
                id,
                path,
                key,
                kind:
                    t === 'number' || t === 'boolean' ? t : typeof t === 'object' && t.kind === 'enum' ? 'enum' : 'text',
                about: SETTING_ABOUT[id] ?? firstClause(entry.doc ?? ''),
                // a map of the person's own keys (`folderIcons`) is empty until they add one
                default: token ? token.default : (entry.default ?? (typeof t === 'object' && t.kind === 'object' ? {} : undefined)),
                values: typeof t === 'object' && t.kind === 'enum' ? t.values : [],
                min: entry.min,
                max: entry.max,
                // half a pixel is the finest text size change that shows
                step: id !== TEXT_SIZE_ID && prefix[0] === 'appearance' && isLinkedSize(key) ? 0.5 : stepOf(entry),
                entry,
            })
        }
    }
    walk(schema, [])
    return out
}

const words = (s: string) =>
    s.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_.]/g, ' ').toLowerCase()

/** How well one typed word fits `s`; 0 = not at all. Its name beats the words people use for it, which
 *  beat its section, which beats what it does. A token answers by name alone: there are hundreds. */
function fit(s: Setting, w: string): number {
    const name = words(s.key)
    if (name.split(' ').some(p => p.startsWith(w)) || s.key.toLowerCase().startsWith(w)) return 10
    if (s.key.toLowerCase().includes(w)) return 8
    if (isToken(s) || w.length < 3) return 0
    const starts = (text: string) => words(text).split(/[^\p{L}\p{N}]+/u).some(p => p.startsWith(w))
    if (starts(SETTING_ALSO[s.id] ?? '')) return 7
    if (starts(s.path.slice(0, -1).join(' '))) return 4
    return starts(`${s.about} ${s.values.join(' ')}`) ? 3 : 0
}

/** The settings that answer every word of `query`, best first. */
export function findSettings(index: readonly Setting[], query: string): Setting[] {
    const q = query.toLowerCase().trim().split(/[\s.:]+/).filter(Boolean)
    if (!q.length) return []
    const scored: { s: Setting; n: number }[] = []
    for (const s of index) {
        const fits = q.map(w => fit(s, w))
        if (fits.includes(0)) continue
        let n = fits.reduce((a, b) => a + b, 0)
        // the size that moves all the others, then the sizes it moves
        if (s.id === TEXT_SIZE_ID) n += 6
        else if (isLinkedSetting(s)) n += 2
        if (isToken(s)) n -= 8
        scored.push({ s, n })
    }
    return scored.sort((a, b) => b.n - a.n).map(x => x.s)
}
