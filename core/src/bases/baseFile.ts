// The on-disk format of a base file. A base is ONE file in one of two formats, told apart by
// content (not path): JSON Lines (`.base.jsonl`: line 1 is the config object, every later line
// one row object) or markdown (`type: base` frontmatter + a YAML-list or GFM-table body).
// Every text-in/text-out base function dispatches through `baseFormatOf`.
import { parse as parseYaml, parseDocument } from 'yaml'
import type { Row } from './types'
import { syntheticBaseFile } from './types'
import { looksLikeTable, readBody, unreadBody, type UnreadRows } from './rows'
import { tableCellTexts } from './table'
import { digitsAt, exactJS, exactJson, exactNumber, holdsDigits, losesDigits, parseExact, readJson } from './exactNumbers'
import { yamlComments } from './yamlCommentList'
import {
    mutateFrontmatter,
    setFrontmatterKey,
    deleteFrontmatterKey,
} from '../frontmatter'
import { flattenBaseViews } from './flattenViews'
import { createError } from '../error'
import { isRecord } from '../isRecord'
import { rowKey } from './rowKey'

import { BASE_EXT, isBasePath } from './basePath'

export { BASE_EXT, isBasePath }
export type BaseFormat = 'jsonl' | 'md'

/**
 * Single frontmatter-split regex shared by the base parser and the row rewriter (rowOps.ts)
 * so they slice the exact same boundary. Capture groups:
 *   [1] the whole frontmatter block including the `---` delimiters (rowOps keeps this verbatim)
 *   [2] the inner YAML between the delimiters
 *   [3] the body after the closing delimiter
 */
export const FRONTMATTER_RE = /^(---\r?\n([\s\S]*?)\r?\n---\r?\n?)([\s\S]*)$/

type Meta = { name: string; path: string }
type Raw = Record<string, unknown>

export function baseNameOf(rel: string): string {
    const file = rel.slice(rel.lastIndexOf('/') + 1)
    if (file.endsWith(BASE_EXT)) return file.slice(0, -BASE_EXT.length)
    return file.replace(/\.md$/i, '')
}

/** First non-whitespace character `{` means JSON Lines; anything else is markdown. */
export function baseFormatOf(text: string): BaseFormat {
    for (let i = 0; i < text.length; i++) {
        const c = text[i]
        if (
            c === ' ' ||
            c === '\t' ||
            c === '\n' ||
            c === '\r' ||
            c === '\uFEFF'
        )
            continue
        return c === '{' ? 'jsonl' : 'md'
    }
    return 'md'
}

function parseObjectLine(line: string): Raw | null {
    try {
        const v = readJson(line)
        return isRecord(v) ? v : null
    } catch {
        return null
    }
}

function safeYamlObject(text: string): Raw | null {
    try {
        const d = parseYaml(text)
        return isRecord(d) ? d : null
    } catch {
        return null
    }
}

/** Offsets of the config line (line 1) in JSONL text: it starts at the first non-whitespace
 *  character and ends before the newline that follows it. `end === text.length` when the
 *  file has a single line. */
function configLineSpan(text: string): { start: number; end: number } {
    let start = 0
    while (start < text.length && /\s/.test(text[start])) start++
    const nl = text.indexOf('\n', start)
    return { start, end: nl === -1 ? text.length : nl }
}

/** The config object of a base file: JSONL line 1, or the markdown frontmatter data. Null
 *  when neither parses. */
export function readBaseConfigRaw(text: string): Raw | null {
    if (baseFormatOf(text) === 'jsonl') {
        const { start, end } = configLineSpan(text)
        return parseObjectLine(text.slice(start, end).trim())
    }
    const m = text.match(FRONTMATTER_RE)
    return m ? safeYamlObject(m[2]) : null
}

export function isBaseText(text: string): boolean {
    return readBaseConfigRaw(text)?.type === 'base'
}

export function parseBaseJsonl(
    text: string,
    meta: Meta,
): { raw: Raw; rows: Row[]; skipped: number } {
    const { start, end } = configLineSpan(text)
    let skipped = 0
    let raw = parseObjectLine(text.slice(start, end).trim())
    if (!raw) {
        raw = {}
        if (text.slice(start, end).trim() !== '') skipped++
    }
    const rows: Row[] = []
    for (const line of text.slice(end).split('\n')) {
        const t = line.trim()
        if (t === '') continue
        const note = parseObjectLine(t)
        if (!note) {
            skipped++
            continue
        }
        rows.push({
            file: syntheticBaseFile(meta.path),
            note,
            formula: {},
            index: rows.length,
        })
    }
    return { raw, rows, skipped }
}

/** What a markdown base's body holds that its rows do not, with line numbers of the file. */
export function unreadMarkdownBody(text: string): UnreadRows | null {
    const body = text.match(FRONTMATTER_RE)?.[3] ?? text
    return unreadBody(body, text.slice(0, text.length - body.length).split('\n').length)
}

/** The lines of a JSON Lines base that are not a JSON object, line 1 included, numbered from 1. */
export function unreadableLines(text: string): number[] {
    const first = text.slice(0, configLineSpan(text).start).split('\n').length
    return text
        .split('\n')
        .flatMap((line, i) => (i + 1 >= first && line.trim() !== '' && !parseObjectLine(line.trim()) ? [i + 1] : []))
}

/** How much of a base file's rows did not parse: 0 means every row was read. JSON Lines: the
 *  lines that are not a JSON object, line 1 included. Markdown: see `unreadBody`; a body that
 *  does not parse counts at least 1. Anything that rebuilds a file from its rows asks this first. */
export function unreadableRows(text: string): number {
    if (baseFormatOf(text) === 'jsonl')
        return parseBaseJsonl(text, { name: '', path: '' }).skipped
    return unreadMarkdownBody(text)?.count ?? 0
}

/** The text of each field's value in a line that holds one JSON object. */
function fieldTexts(line: string): Map<string, string> {
    const out = new Map<string, string>()
    const stringEnd = (at: number) => {
        let i = at + 1
        while (line[i] !== '"') i += line[i] === '\\' ? 2 : 1
        return i + 1
    }
    let i = line.indexOf('{') + 1
    while (i < line.length) {
        const from = line.indexOf('"', i)
        if (from === -1) break
        const to = stringEnd(from)
        const start = line.indexOf(':', to) + 1
        let depth = 0
        for (i = start; i < line.length; ) {
            const c = line[i]
            if (c === '"') {
                i = stringEnd(i)
                continue
            }
            if (depth === 0 && (c === ',' || c === '}')) break
            if (c === '{' || c === '[') depth++
            else if (c === '}' || c === ']') depth--
            i++
        }
        out.set(JSON.parse(line.slice(from, to)), line.slice(start, i).trim())
        i++
    }
    return out
}

/** One object as a compact JSON line: keys in `columnOrder` first, then the rest in stored order;
 *  undefined values dropped. A field that `was` (the line it is written over) holds with the same
 *  value keeps its text there, so a number JSON.parse rounds keeps its digits. */
function rowLine(note: Raw, columnOrder: string[] = [], was?: string): string {
    const old = (was !== undefined && parseObjectLine(was)) || {}
    const texts = was !== undefined ? fieldTexts(was) : undefined
    const keys = new Set([...columnOrder.filter(k => Object.hasOwn(note, k)), ...Object.keys(note)])
    const fields = [...keys].flatMap(k => {
        // one given by its digits says which number it is, which may not be the one there
        const kept = Object.hasOwn(old, k) && !holdsDigits(note[k]) && rowKey(old[k]) === rowKey(note[k]) ? texts?.get(k) : undefined
        const text = note[k] === undefined ? undefined : (kept ?? digitsAt(note, k) ?? exactJson(note[k]))
        return text === undefined ? [] : [`${JSON.stringify(k)}:${text}`]
    })
    return `{${fields.join(',')}}`
}

export function serializeBaseJsonl(
    raw: Raw,
    notes: Record<string, unknown>[],
    columnOrder?: string[],
): string {
    const lines = [
        JSON.stringify(raw),
        ...notes.map(n => rowLine(n, columnOrder)),
    ]
    return lines.join('\n') + '\n'
}

/**
 * Rewrite a JSONL base with new rows. Line 1 and every row whose content is unchanged keep
 * their ORIGINAL bytes, so a one-row edit is a one-line diff. Only new or changed rows are
 * serialized (in `columnOrder`). `from[i]` is the row `notes[i]` was read as; a changed row keeps
 * the text of the fields it did not change. Unparseable lines are kept verbatim after the rows.
 */
export function reassembleBaseJsonl(
    text: string,
    notes: Record<string, unknown>[],
    columnOrder?: string[],
    from: (number | undefined)[] = [],
): string {
    const { start, end } = configLineSpan(text)
    const head = text.slice(start, end).replace(/\r$/, '')
    const ordinal: { key: string; line: string; used: boolean }[] = []
    const unparsed: string[] = []
    for (const line of text.slice(end).split('\n')) {
        const t = line.trim()
        if (t === '') continue
        const note = parseObjectLine(t)
        if (!note) {
            unparsed.push(t)
            continue
        }
        const key = rowKey(note)
        ordinal.push({ key, line: t, used: false })
    }
    const lines = [head]
    const keys = notes.map(rowKey)
    const picked: (string | undefined)[] = keys.map((key, i) => {
        const same = ordinal[from[i] ?? i]
        if (!same || same.key !== key) return undefined
        same.used = true
        return same.line
    })
    const unused = new Map<string, string[]>()
    for (const o of ordinal) {
        if (o.used) continue
        const list = unused.get(o.key)
        if (list) list.push(o.line)
        else unused.set(o.key, [o.line])
    }
    const cursor = new Map<string, number>()
    keys.forEach((key, i) => {
        if (picked[i] !== undefined) return
        const at = cursor.get(key) ?? 0
        const line = unused.get(key)?.[at]
        if (line === undefined) return
        cursor.set(key, at + 1)
        picked[i] = line
    })
    notes.forEach((note, i) => {
        lines.push(picked[i] ?? rowLine(note, columnOrder, ordinal[from[i] ?? -1]?.line))
    })
    lines.push(...unparsed)
    return lines.join('\n') + '\n'
}

function sameJson(a: unknown, b: unknown): boolean {
    return JSON.stringify(a) === JSON.stringify(b)
}

/** Edit the base's config. JSONL: rewrites line 1 only, every row line stays byte-identical.
 *  Markdown: edits the frontmatter via `mutateFrontmatter`, keeping comments and key order. */
export function mutateBaseConfig(
    text: string,
    mutate: (raw: Raw) => void,
): string {
    if (baseFormatOf(text) === 'jsonl') {
        const { start, end } = configLineSpan(text)
        const raw = parseObjectLine(text.slice(start, end).trim())
        if (!raw)
            throw createError(
                'PARSE_ERROR',
                'base config (line 1) is not a JSON object; fix it before editing',
            )
        mutate(raw)
        return text.slice(0, start) + rowLine(raw, [], text.slice(start, end).trim()) + text.slice(end)
    }
    const fm = text.match(FRONTMATTER_RE)
    if (fm && fm[2].trim() !== '' && !safeYamlObject(fm[2]))
        throw createError(
            'PARSE_ERROR',
            'base config (frontmatter) does not parse; fix it before editing',
        )
    return mutateFrontmatter(text, (doc, data) => {
        const prev = (data ?? {}) as Raw
        const next = structuredClone(prev)
        mutate(next)
        for (const k of Object.keys(prev)) if (!(k in next)) doc.delete(k)
        for (const k of Object.keys(next))
            if (!sameJson(next[k], prev[k])) doc.set(k, next[k])
        return { keep: Object.keys(next).length > 0, result: '' }
    })
}

/** The rows of a markdown body, each number JavaScript would round held as its digits. */
function exactRows(body: string): Raw[] {
    const { rows, list } = readBody(body, { name: '', path: '' }, 1)
    if (!rows.length) return []
    if (list) return (exactJS(list.doc) as unknown[]).filter(r => r && typeof r === 'object').map(r => ({ ...(r as Raw) }))
    const cells = tableCellTexts(body)
    return rows.map((r, i) =>
        Object.fromEntries(
            Object.entries(r.note).map(([k, v]) => {
                const text = typeof v === 'number' ? cells[i]?.[k] : undefined
                return [k, text !== undefined && losesDigits(text) ? exactNumber(text) : v]
            }),
        ),
    )
}

/** The rows of a base file in the order `parseBaseFile` reads them, each number JavaScript would round held as
 *  its digits: `JSON.stringify` writes them. */
export function exactRowsOf(text: string): Raw[] {
    if (baseFormatOf(text) === 'md') return exactRows(text.match(FRONTMATTER_RE)?.[3] ?? text)
    return text
        .slice(configLineSpan(text).end)
        .split('\n')
        .map(line => line.trim())
        .filter(line => parseObjectLine(line))
        .map(line => parseExact(line) as Raw)
}

/** The comments of a markdown base, which JSON Lines has no place for, with their lines in the file. */
export function mdBaseComments(mdText: string): { line: number; text: string }[] {
    const m = mdText.match(FRONTMATTER_RE)
    const body = m ? m[3] : mdText
    return [
        ...(m ? yamlComments(m[2], 2) : []),
        ...(looksLikeTable(body.trim()) ? [] : yamlComments(body, mdText.slice(0, mdText.length - body.length).split('\n').length)),
    ]
}

/** A markdown base (frontmatter + YAML-list or GFM-table body) as a JSONL base, every number with the digits
 *  it has there. Its comments are lost: `mdBaseComments` lists them. Throws PARSE_ERROR, naming `path`, on a
 *  body that does not read in full. */
export function convertMdBaseToJsonl(mdText: string, path = 'this base'): string {
    const m = mdText.match(FRONTMATTER_RE)
    const raw = m && safeYamlObject(m[2]) ? (exactJS(parseDocument(m[2])) as Raw) : {}
    const body = m ? m[3] : mdText
    const rows = exactRows(body)
    const unread =
        unreadMarkdownBody(mdText) ??
        (rows.length === 0 && body.trim().startsWith('#') ? { what: 'only comments' } : null)
    if (unread)
        throw createError(
            'PARSE_ERROR',
            rows.length
                ? `${path}: ${unread.what}, so it was not converted; fix it first`
                : `${path} has body text but no parseable rows (${unread.what}); fix the table or list first`,
        )
    return serializeBaseJsonl(raw, rows)
}

/** Set one config key: line 1 of a JSON Lines base (rows untouched), else a frontmatter key.
 *  JSONL handling needs BOTH a base path and JSONL content, so a plain note that happens to
 *  start with `{` is still edited as markdown. A markdown base with a `views:` list is
 *  flattened first. */
export function setBaseConfigKey(
    path: string,
    text: string,
    key: string,
    value: unknown,
): string {
    if (isBasePath(path) && baseFormatOf(text) === 'jsonl')
        return mutateBaseConfig(text, raw => {
            raw[key] = value
        })
    return setFrontmatterKey(flattenBaseViews(text), key, value)
}

export function deleteBaseConfigKey(
    path: string,
    text: string,
    key: string,
): string {
    if (isBasePath(path) && baseFormatOf(text) === 'jsonl')
        return mutateBaseConfig(text, raw => {
            delete raw[key]
        })
    return deleteFrontmatterKey(flattenBaseViews(text), key)
}
