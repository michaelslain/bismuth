// app/src/editor/jsonSchema.ts
// Asks a published JSON Schema what a config file may hold: the settings inside a place, the values one
// takes, and what in a file does not fit. Only what a person can act on is reported: a name the schema does
// not know where it lists them all, a value of the wrong type, and one outside a fixed set. A schema's
// other rules (required, patterns, conditions) are left to the program that reads the file.
import { likelyNames, nearestEnum } from '../../../core/src/schema/validate'
import type { ConfigKind, ConfigNode, ConfigPath, Span } from './configText'

export type JsonSchema = {
    $ref?: string
    type?: string | string[]
    description?: string
    default?: unknown
    enum?: unknown[]
    const?: unknown
    properties?: Record<string, JsonSchema | boolean>
    patternProperties?: Record<string, JsonSchema | boolean>
    additionalProperties?: JsonSchema | boolean
    items?: JsonSchema | JsonSchema[] | boolean
    allOf?: JsonSchema[]
    anyOf?: JsonSchema[]
    oneOf?: JsonSchema[]
    minimum?: number
    maximum?: number
}

export type SchemaProblem = Span & {
    message: string
    /** The names or values closest to what is there. */
    fixes: { name: string }[] | { value: unknown }[]
    /** The fixed values that would fit. */
    allowed?: unknown[]
    typed?: string
    /** A name the shape does not know. */
    unknown?: boolean
}

/** The schema a `$ref` names; one that leads outside this file allows anything. */
function deref(root: JsonSchema, s: JsonSchema, depth = 0): JsonSchema {
    if (!s.$ref) return s
    if (!s.$ref.startsWith('#') || depth > 20) return {}
    let at: unknown = root
    for (const part of s.$ref.slice(1).split('/').filter(Boolean)) {
        const key = decodeURIComponent(part).replaceAll('~1', '/').replaceAll('~0', '~')
        at = at && typeof at === 'object' ? (at as Record<string, unknown>)[key] : undefined
    }
    if (!at || typeof at !== 'object') return {}
    const { $ref: _, ...beside } = s
    return { ...deref(root, at as JsonSchema, depth + 1), ...beside }
}

/** Every plain schema `s` is made of: its own, and those behind `allOf`, `anyOf` and `oneOf`. */
export function branches(root: JsonSchema, s: JsonSchema | boolean | undefined, depth = 0): JsonSchema[] {
    if (!s || s === true || depth > 8) return []
    const at = deref(root, s)
    return [at, ...[...(at.allOf ?? []), ...(at.anyOf ?? []), ...(at.oneOf ?? [])].flatMap(b => branches(root, b, depth + 1))]
}

function child(at: JsonSchema, key: string | number): JsonSchema | boolean | undefined {
    if (typeof key === 'number') return Array.isArray(at.items) ? at.items[key] : at.items
    if (at.properties && Object.hasOwn(at.properties, key)) return at.properties[key]
    for (const [pattern, s] of Object.entries(at.patternProperties ?? {})) if (matches(pattern, key)) return s
    return at.additionalProperties
}

function matches(pattern: string, key: string): boolean {
    try {
        return new RegExp(pattern, 'u').test(key)
    } catch {
        return true
    }
}

/** The plain schemas in force at `path`. */
export function schemaAt(root: JsonSchema, path: ConfigPath): JsonSchema[] {
    let at = branches(root, root)
    for (const key of path)
        // A TOML header names what is in a list of tables without saying which one.
        at = at
            .flatMap(s => (typeof key === 'string' && s.items ? branches(root, child(s, 0)) : [s]))
            .flatMap(s => branches(root, child(s, key)))
    return at
}

const typesOf = (all: JsonSchema[]): string[] => [...new Set(all.flatMap(s => s.type ?? (s.properties ? 'object' : [])))]
const text = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v))

/** The fixed values `all` allow, or [] when anything of the type goes. */
export function valuesOf(all: JsonSchema[]): unknown[] {
    const named = all.flatMap(s => [...(s.enum ?? []), ...(s.const !== undefined ? [s.const] : [])])
    const out = typesOf(all).includes('boolean') ? [true, false, ...named] : named
    return [...new Set(out)].filter(v => v !== null && typeof v !== 'object')
}

export type SchemaSetting = {
    name: string
    /** What it takes: `string`, `low | medium | high`, `number 0–10`. */
    takes: string
    info: string
    kinds: string[]
    values: unknown[]
}

/** What `all` say a value is, short enough for a list row. */
export function takesOf(all: JsonSchema[]): string {
    const values = valuesOf(all).filter(v => typeof v !== 'boolean')
    const listed = values.map(text).join(' | ')
    if (values.length && listed.length <= 32) return listed
    const range = all.find(s => s.minimum !== undefined || s.maximum !== undefined)
    const { minimum: min, maximum: max } = range ?? {}
    const bounds = min !== undefined && max !== undefined ? ` ${min}–${max}` : min !== undefined ? ` ≥${min}` : max !== undefined ? ` ≤${max}` : ''
    return (values.length ? 'one of a list' : typesOf(all).filter(t => t !== 'null').join(' or ')) + bounds
}

/** The first description and default among `all`. */
export function infoOf(all: JsonSchema[]): string {
    const doc = all.find(s => s.description)?.description ?? ''
    const def = all.find(s => s.default !== undefined && s.default !== null)?.default
    return [doc, def === undefined || typeof def === 'object' ? '' : `default: ${JSON.stringify(def)}`].filter(Boolean).join('\n')
}

/** The settings that may stand inside `path`, in the schema's order. */
export function settingsAt(root: JsonSchema, path: ConfigPath): SchemaSetting[] {
    const out = new Map<string, SchemaSetting>()
    const at = schemaAt(root, path).flatMap(s => (s.items ? branches(root, child(s, 0)) : [s]))
    for (const s of at)
        for (const [name, sub] of Object.entries(s.properties ?? {})) {
            if (out.has(name) || sub === false) continue
            const all = branches(root, sub)
            out.set(name, { name, takes: takesOf(all), info: infoOf(all), kinds: typesOf(all), values: valuesOf(all) })
        }
    return [...out.values()]
}

const fits = (type: string, n: ConfigNode): boolean =>
    n.kind === 'other' || type === n.kind || (type === 'integer' && n.kind === 'number' && Number.isInteger(n.scalar))

const AN: Partial<Record<ConfigKind | 'integer', string>> = {
    object: 'a group of settings',
    array: 'a list',
    string: 'text',
    number: 'a number',
    integer: 'a whole number',
    boolean: 'true or false',
    null: 'null',
}

function check(root: JsonSchema, raw: JsonSchema | boolean | undefined, n: ConfigNode, depth: number): SchemaProblem[] {
    if (!raw || raw === true || depth > 40 || n.kind === 'other') return []
    const s = deref(root, raw)
    const either = s.anyOf ?? s.oneOf
    if (either) {
        const tried = either.map(b => check(root, b, n, depth + 1))
        if (tried.every(p => p.length)) {
            // Problems inside the value say more than "none of these", so the branch that got furthest speaks.
            const inside = tried.filter(p => p.every(x => x.from !== n.from || x.to !== n.to))
            return inside.length ? furthest(n, inside) : [wrong(n, either.flatMap(b => branches(root, b)))]
        }
    }
    const types = s.type === undefined ? [] : [s.type].flat()
    if (types.length && !types.some(t => fits(t, n))) return [wrong(n, [s])]
    const values = s.enum ?? (s.const !== undefined ? [s.const] : null)
    if (values && n.scalar !== undefined && !values.includes(n.scalar)) return [wrong(n, [s])]
    const out = (s.allOf ?? []).flatMap(b => check(root, b, n, depth + 1))
    n.items.forEach((item, i) => out.push(...check(root, child(s, i), item, depth + 1)))
    const open = s.additionalProperties !== false || !!s.allOf || !!either
    for (const f of n.fields) {
        if (f.name === '$schema') continue
        const sub = child(s, f.name)
        if (sub === false && !open) {
            const near = likelyNames(Object.keys(s.properties ?? {}), f.name).slice(0, 3)
            out.push({ ...f.key, message: `unknown setting: ${f.name}`, fixes: near.map(name => ({ name })), unknown: true })
        } else if (f.node) out.push(...check(root, sub, f.node, depth + 1))
    }
    return out
}

/** Shapes are told apart by a fixed value (`type: "command"`): the one whose value is there speaks, and when
 *  none is, that value is the problem, with every shape's own as what would fit. A wrong
 *  value says more than an unknown name, and a shape that does not know the telling setting speaks last. */
function furthest(n: ConfigNode, tried: SchemaProblem[][]): SchemaProblem[] {
    const fixed = new Set(tried.flat().flatMap(p => (p.allowed ? [p.from] : [])))
    const telling = new Set(n.fields.flatMap(f => (f.node && fixed.has(f.node.from) ? [f.key.from] : [])))
    const rank = (ps: SchemaProblem[]): number =>
        ps.some(p => telling.has(p.from)) ? 3 : ps.some(p => p.allowed) ? 2 : ps.some(p => p.unknown) ? 1 : 0
    const sorted = [...tried].sort((a, b) => rank(a) - rank(b) || a.length - b.length)
    return sorted[0]!.map(p => {
        if (!p.allowed) return p
        const same = tried.flat().filter(q => q.allowed && q.from === p.from)
        return outside(p, [...new Set(same.flatMap(q => q.allowed!))], p.typed)
    })
}

function outside({ from, to }: Span, allowed: unknown[], typed = ''): SchemaProblem {
    const words = allowed.map(text)
    const listed = words.length > 12 ? `${words.slice(0, 12).join(', ')} and ${words.length - 12} more` : words.join(', ')
    const fixes = nearestEnum(words, typed).slice(0, 3).map(w => ({ value: allowed[words.indexOf(w)] }))
    return { from, to, message: `expected one of: ${listed}`, fixes, allowed, typed }
}

function wrong(n: ConfigNode, all: JsonSchema[]): SchemaProblem {
    const { from, to } = n
    const values = valuesOf(all)
    const kinds = typesOf(all).filter(t => t !== 'null')
    // a fixed set is the whole answer only when no branch takes free text
    const free = all.some(s => s.type === 'string' && !s.enum && s.const === undefined)
    if (values.length && !values.every(v => typeof v === 'boolean') && !free && (n.kind === 'string' || !kinds.length))
        return outside(n, values, String(n.scalar ?? ''))
    const said = kinds.map(k => AN[k as ConfigKind] ?? k)
    // `"true"` in quotes is text; the switch it means is one step away
    const meant = kinds.includes('boolean') && /^(true|false)$/.test(String(n.scalar)) ? [{ value: n.scalar === 'true' }] : []
    return { from, to, message: `expected ${said.join(' or ') || 'another value'}`, fixes: meant }
}

/** What in the file does not fit the schema. */
export function schemaProblems(root: JsonSchema, file: ConfigNode): SchemaProblem[] {
    return check(root, root, file, 0)
}
