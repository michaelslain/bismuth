// core/src/schema/validate.ts
import type {
    PropertyType,
    Schema,
    SchemaEntry,
    Diagnostic,
    ValidateContext,
    ValidateMode,
} from './types'
import { isRealCalendarDate } from '../dates'
import { extractWikilinks } from '../wikilinks'
import { parseList } from './coerce'
import { cronScheduleProblem, cronTimeoutProblem } from './cronSchema'
import { checkTokenValue, suggestTokenKey, tokenDef } from '../theme/designTokens'
import {
    loadSchemaSet,
    normalizeFolder,
    unknownFolderBindings,
} from './namedSchemas'

/** Pull the link target from a value: "[[Target|Display]]" -> "Target", else the raw string. */
function linkTarget(value: string): string {
    const links = extractWikilinks(value)
    if (links.length > 0) return links[0]
    return value.trim()
}

/** Levenshtein distance for nearest-match enum suggestions. */
function editDistance(a: string, b: string): number {
    const m = a.length
    const n = b.length
    const row = Array.from({ length: n + 1 }, (_, j) => j)
    for (let i = 1; i <= m; i++) {
        let prev = row[0]
        row[0] = i
        for (let j = 1; j <= n; j++) {
            const tmp = row[j]
            row[j] = Math.min(
                row[j] + 1,
                row[j - 1] + 1,
                prev + (a[i - 1] === b[j - 1] ? 0 : 1),
            )
            prev = tmp
        }
    }
    return row[n]
}

/** The names close enough to `name` to be what was meant, nearest first. */
export function likelyNames(names: string[], name: string): string[] {
    const most = Math.ceil(name.length / 3)
    return nearestEnum(names, name).filter(n => editDistance(n.toLowerCase(), name.toLowerCase()) <= most)
}

/** Closest configured value(s) to `value`, nearest first. */
export function nearestEnum(values: string[], value: string): string[] {
    return [...values]
        .map(v => ({
            v,
            d: editDistance(v.toLowerCase(), value.toLowerCase()),
        }))
        .sort((a, b) => a.d - b.d)
        .map(x => x.v)
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function err(message: string, suggestions?: string[]): Diagnostic {
    return { path: [], severity: 'error', message, suggestions }
}

function warn(message: string, suggestions?: string[]): Diagnostic {
    return { path: [], severity: 'warning', message, suggestions }
}

/**
 * Validate a single value against a property type.
 * Returns null when valid. The returned Diagnostic always has path:[]; the
 * caller (validateDocument) fills in the real path.
 * null/undefined is ALWAYS valid here (the required check lives in validateDocument).
 */
export function validateValue(
    type: PropertyType,
    value: unknown,
    ctx?: ValidateContext,
): Diagnostic | null {
    if (value === null || value === undefined) return null

    if (typeof type === 'string') {
        switch (type) {
            case 'string':
            case 'icon': // a Phosphor icon name OR an emoji — any string is valid, never flagged
            case 'keybind': // a shortcut combo like "Mod+Shift+D" — validated leniently (any string)
                return null
            case 'number':
                return typeof value === 'number' && !Number.isNaN(value)
                    ? null
                    : err('expected a number')
            case 'boolean':
                return typeof value === 'boolean'
                    ? null
                    : err('expected true or false')
            case 'date': {
                if (value instanceof Date) {
                    return Number.isNaN(value.getTime())
                        ? err('expected a date (YYYY-MM-DD)')
                        : null
                }
                if (typeof value === 'string' && DATE_RE.test(value)) {
                    const [y, m, d] = value.split('-').map(Number)
                    if (isRealCalendarDate(y, m, d)) return null
                }
                return err('expected a date (YYYY-MM-DD)')
            }
            case 'datetime': {
                if (value instanceof Date) {
                    return Number.isNaN(value.getTime())
                        ? err('expected a date-time (ISO-8601)')
                        : null
                }
                if (
                    typeof value === 'string' &&
                    !Number.isNaN(Date.parse(value))
                ) {
                    return null
                }
                return err('expected a date-time (ISO-8601)')
            }
            case 'cron': {
                const p = cronScheduleProblem(value)
                if (!p) return null
                return p.severity === 'error' ? err(p.message) : warn(p.message)
            }
            case 'timeout': {
                const p = cronTimeoutProblem(value)
                return p ? err(p) : null
            }
            case 'file': {
                if (!ctx?.resolveLink) return null
                const target =
                    typeof value === 'string'
                        ? linkTarget(value)
                        : String(value)
                return ctx.resolveLink(target)
                    ? null
                    : warn(`"${target}" not found in vault`)
            }
        }
    }

    // A path is any string — we never flag it (it may name a path you're about to
    // create). Completion (settingsComplete.ts) is where the type does its real work.
    if (type.kind === 'path') return null

    if (type.kind === 'token') {
        const def = tokenDef(type.token)
        if (!def) return null
        const r = checkTokenValue(def, value)
        return r.ok ? null : err(r.problem)
    }

    if (type.kind === 'enum') {
        const str = String(value)
        const match = type.caseInsensitive
            ? type.values.some(v => v.toLowerCase() === str.toLowerCase())
            : type.values.includes(str)
        if (match) return null
        if (type.allowPrefixes?.some(p => str.startsWith(p))) return null
        return err(
            `expected one of: ${type.values.join(', ')}`,
            nearestEnum(type.values, str).slice(0, 3),
        )
    }

    if (type.kind === 'list') {
        const items = Array.isArray(value) ? value : parseList(value)
        if (!type.item) return null
        for (let i = 0; i < items.length; i++) {
            const inner = validateValue(type.item, items[i], ctx)
            if (inner) return { ...inner, path: [String(i)] }
        }
        return null
    }

    if (type.kind === 'object') {
        if (
            typeof value !== 'object' ||
            value === null ||
            Array.isArray(value)
        ) {
            return err('expected an object')
        }
        const obj = value as Record<string, unknown>
        for (const [key, entry] of Object.entries(type.fields)) {
            // token leaves are validated one by one in collectUnknownKeys
            if (typeof entry.type === 'object' && entry.type.kind === 'token')
                continue
            // validateEntry (not validateValue) so nested fields get soft min/max
            // range checks too — our settings.yaml nests every tunable under a section.
            const inner = validateEntry(entry, obj[key], ctx)
            if (inner) return { ...inner, path: [key, ...inner.path] }
        }
        if (type.values) {
            for (const [key, v] of Object.entries(obj)) {
                if (Object.hasOwn(type.fields, key)) continue
                const inner = validateValue(type.values, v, ctx)
                if (inner) return { ...inner, path: [key, ...inner.path] }
            }
        }
        return null
    }

    return null
}

/**
 * Validate a value against a full SchemaEntry: the type check first, then a
 * soft min/max range warning for numeric values. Returns null when clean.
 */
export function validateEntry(
    entry: SchemaEntry,
    value: unknown,
    ctx?: ValidateContext,
): Diagnostic | null {
    const typeDiag = validateValue(entry.type, value, ctx)
    if (typeDiag) return typeDiag
    if (typeof value === 'number') {
        if (entry.min !== undefined && value < entry.min) {
            return warn(`expected a value >= ${entry.min}`)
        }
        if (entry.max !== undefined && value > entry.max) {
            return warn(`expected a value <= ${entry.max}`)
        }
    }
    return null
}

/**
 * Recursively flag keys absent from the schema, at every object-nesting level.
 * Top-level unknown sections AND unknown nested keys (e.g. a stale `graph.viewMode`)
 * are both reported. Open-map object types — those with empty `fields`, like
 * `properties` / `folderIcons`, which legitimately hold arbitrary user keys — are
 * never recursed into, so their contents are never flagged.
 */
function collectUnknownKeys(
    obj: Record<string, unknown>,
    fields: Schema,
    mode: ValidateMode,
    basePath: string[],
    out: Diagnostic[],
): void {
    for (const [key, value] of Object.entries(obj)) {
        const entry = Object.hasOwn(fields, key) ? fields[key] : undefined
        if (basePath.join('.') === 'appearance.tokens') {
            const def = tokenDef(key)
            if (!def) {
                // The token registry owns the did-you-mean for a misspelt token key.
                const hint = suggestTokenKey(key)
                out.push({
                    path: [...basePath, key],
                    severity: 'warning',
                    message: `unknown token: ${key}`,
                    ...(hint ? { suggestions: [hint] } : {}),
                })
                continue
            }
            if (value !== undefined && value !== null) {
                const r = checkTokenValue(def, value)
                if (!r.ok)
                    out.push({
                        path: [...basePath, key],
                        severity: 'error',
                        message: r.problem,
                    })
            }
            continue
        }
        if (!entry) {
            out.push({
                path: [...basePath, key],
                severity: mode === 'settings' ? 'warning' : 'info',
                message: `unknown property: ${key}`,
            })
            continue
        }
        const type = entry.type
        if (
            typeof type === 'object' &&
            type.kind === 'object' &&
            Object.keys(type.fields).length > 0 &&
            value !== null &&
            typeof value === 'object' &&
            !Array.isArray(value)
        ) {
            collectUnknownKeys(
                value as Record<string, unknown>,
                type.fields,
                mode,
                [...basePath, key],
                out,
            )
        }
    }
}

/**
 * Walk a parsed document object against a Schema and collect diagnostics.
 * - Known keys: validated via validateEntry (type + range).
 * - Unknown keys (at any nesting depth): info (frontmatter) / warning (settings).
 * - Missing required keys: ignored (frontmatter) / error (settings).
 */
export function validateDocument(
    parsed: unknown,
    schema: Schema,
    opts: { mode: ValidateMode; ctx?: ValidateContext },
): Diagnostic[] {
    if (
        typeof parsed !== 'object' ||
        parsed === null ||
        Array.isArray(parsed)
    ) {
        return []
    }
    const obj = parsed as Record<string, unknown>
    const out: Diagnostic[] = []

    // Unknown keys at every nesting level (recursive; open-map sections excluded).
    collectUnknownKeys(obj, schema, opts.mode, [], out)

    for (const [key, value] of Object.entries(obj)) {
        const entry = schema[key]
        if (!entry) continue // unknown keys already reported by collectUnknownKeys
        const diag = validateEntry(entry, value, opts.ctx)
        if (diag) out.push({ ...diag, path: [key, ...diag.path] })
    }

    for (const [key, entry] of Object.entries(schema)) {
        if (!entry.required) continue
        const v = obj[key]
        if (v === undefined || v === null) {
            out.push({
                path: [key],
                severity: 'error',
                message: `missing required property: ${key}`,
            })
        }
    }

    if (opts.mode === 'settings') {
        // A folderSchemas binding naming an undeclared schema binds nothing — the same silent
        // no-op as a typo'd type name, so say so where the binding is written.
        const set = loadSchemaSet(obj)
        const declared = Object.keys(set.schemas)
        for (const { folder, name } of unknownFolderBindings(set)) {
            const rawKey =
                Object.keys(
                    (obj.folderSchemas ?? {}) as Record<string, unknown>,
                ).find(k => normalizeFolder(k) === folder) ?? folder
            const suggestions = nearestEnum(declared, name).slice(0, 3)
            out.push({
                path: ['folderSchemas', rawKey],
                severity: 'warning',
                message: `unknown schema: ${name}`,
                ...(suggestions.length ? { suggestions } : {}),
            })
        }

        // Toolbar items may carry either `command` (single) or `commands` (list); a
        // non-empty `commands` wins at runtime. Setting both is a no-op-prone mistake,
        // so warn (the generic field validator can't see across sibling fields).
        if (Array.isArray(obj.toolbar)) {
            obj.toolbar.forEach((item, i) => {
                if (
                    item &&
                    typeof item === 'object' &&
                    'command' in item &&
                    Array.isArray((item as { commands?: unknown }).commands) &&
                    (item as { commands: unknown[] }).commands.length > 0
                ) {
                    out.push({
                        path: ['toolbar', String(i)],
                        severity: 'warning',
                        message:
                            'toolbar item sets both `command` and `commands`; `command` is ignored when `commands` is non-empty.',
                    })
                }
            })
        }
    }

    return out
}
