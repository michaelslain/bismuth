import { parse as parseYaml, parseDocument, stringify as stringifyYaml, type Document } from 'yaml'
import type { Row } from './types'
import { syntheticBaseFile } from './types'
import { parseMarkdownTable, unreadTableLines } from './table'
import { readYamlDigits } from './exactNumbers'

// Re-export for callers that expect the helper to live here.
export { EMPTY_FILE, syntheticBaseFile } from './types'

// a GFM table: a header line with a pipe followed by a |---|---| separator
const TABLE_RE = /^([^\n]*\|[^\n]*)\n\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/m

/** Whether the body (trimmed) is a markdown table. In a YAML list, a table inside a value is that
 *  value's text: it is indented, or its first line opens the entry or the `|` block value. */
export function looksLikeTable(body: string): boolean {
    const header = TABLE_RE.exec(body)?.[1]
    if (header === undefined) return false
    const inEntry = /^(?:\s|-\s)/.test(header) || /:\s*\|[-+\d]*\s*$/.test(header)
    return !(inEntry && isRowList(body))
}

/** Whether the body (trimmed) is a YAML list of rows, one with a mistake in it included. */
export function isRowList(body: string): boolean {
    if (!/^(?:#[^\n]*\n\s*)*-(?:\s|$)/.test(body)) return false
    try {
        const doc: unknown = parseYaml(body)
        return Array.isArray(doc) && doc.some(r => r !== null && typeof r === 'object')
    } catch {
        return /^(?:#[^\n]*\n\s*)*-\s+[^|\n]*:(?:\s|$)/.test(body)
    }
}

/** What a body holds that its rows do not, so a rewrite from the rows would lose it. */
export type UnreadRows = {
    /** How many lines or list entries are unread; a list that does not parse counts 1. */
    count: number
    /** The first of them, in words a person can act on. */
    what: string
}

/** A body parsed as YAML: `body` is `before`, the text `doc` was parsed from, and `after`. */
export type ListSource = { doc: Document.Parsed; src: string; before: string; after: string }

/** Parse a body. Its last line break and first indent are part of it (a `|+` value, an indented
 *  list), so the trimmed text is only read when the whole does not parse. `forEdit` keeps the source
 *  tokens an edit in place needs. Throws the YAML error. */
export function parseListSource(body: string, forEdit = false): ListSource {
    const options = { keepSourceTokens: forEdit }
    const whole = parseDocument(body, options)
    if (!whole.errors.length) return { doc: whole, src: body, before: '', after: '' }
    const src = body.trim()
    const doc = parseDocument(src, options)
    if (doc.errors.length) throw doc.errors[0]
    const at = body.indexOf(src)
    return { doc, src, before: body.slice(0, at), after: body.slice(at + src.length) }
}

/** The rows of a body, and what of it they leave out. `firstLine` is the line of the file the
 *  body starts on; `list` is the parsed body of a YAML list. */
export function readBody(
    body: string,
    meta: { name: string; path: string },
    firstLine: number,
    forEdit = false,
): { rows: Row[]; unread: UnreadRows | null; list?: ListSource } {
    const trimmed = body.trim()
    if (trimmed === '') return { rows: [], unread: null }

    // Back-compat: a markdown table body.
    if (looksLikeTable(trimmed)) {
        const lost = unreadTableLines(body)
        return {
            rows: parseMarkdownTable(body, meta),
            unread: lost.length
                ? { count: lost.length, what: `line ${firstLine + lost[0]} does not fit the table` }
                : null,
        }
    }

    // Canonical: a YAML list of row objects.
    const trimmedAt = firstLine + body.slice(0, body.indexOf(trimmed)).split('\n').length - 1
    const unreadList = (line: number) => ({
        rows: [],
        unread: { count: 1, what: `the row list has an error on line ${line}` },
    })
    let list: ListSource
    let doc: unknown
    try {
        list = parseListSource(body, forEdit)
        doc = readYamlDigits(list.doc.toJS(), list.src)
    } catch (e) {
        const at = (e as { linePos?: { line: number }[] }).linePos?.[0]?.line ?? 1
        return unreadList(trimmedAt + at - 1)
    }
    // Only comments: no rows, and nothing unread, since a rewrite keeps them.
    if (doc === null && trimmed.startsWith('#')) return { rows: [], unread: null, list }
    if (!Array.isArray(doc)) return unreadList(trimmedAt)
    // A null entry holds nothing, so dropping it loses nothing.
    const bad = doc.flatMap((r, i) => (r !== null && typeof r !== 'object' ? [i] : []))
    // Base rows are not distinct notes — leave file.name empty (path keeps the base file
    // for write-back) so it isn't auto-shown as a meaningless repeated column.
    const rows = doc
        .filter(r => r && typeof r === 'object')
        .map((note, index) => ({
            file: syntheticBaseFile(meta.path),
            note: note as Record<string, unknown>,
            formula: {},
            index,
        }))
    return {
        rows,
        unread: bad.length
            ? { count: bad.length, what: `entry ${bad[0] + 1} of the row list is not a row` }
            : null,
        list,
    }
}

/**
 * Parse a base file's body into rows. The canonical form is a YAML list of objects;
 * a GFM markdown table is still read as a fallback (so older table-based bases load).
 * What does not parse is left out; `unreadBody` says whether anything was.
 */
export function parseRows(
    body: string,
    meta: { name: string; path: string },
): Row[] {
    return readBody(body, meta, 1).rows
}

/** Null when `parseRows` reads all of `body`. */
export function unreadBody(body: string, firstLine = 1): UnreadRows | null {
    return readBody(body, { name: '', path: '' }, firstLine).unread
}

/** A row's fields in the order a new row is written: `columnOrder` first, then the rest by name; as
 *  stored without one. Undefined values are dropped, so an empty cell is not written as null. */
export function orderedNote(note: Record<string, unknown>, columnOrder?: string[]): Record<string, unknown> {
    if (Array.isArray(note)) return note
    const own = Object.keys(note)
    const keys = columnOrder?.length
        ? [
              ...columnOrder.filter(k => Object.hasOwn(note, k)),
              ...own.filter(k => !columnOrder.includes(k)).sort(),
          ]
        : own
    return Object.fromEntries(keys.filter(k => note[k] !== undefined).map(k => [k, note[k]]))
}

/** New rows as the canonical YAML-list body. Rows a file already holds are written by
 *  `rewriteRowList`, which keeps their text. */
export function serializeRows(rows: Row[], columnOrder?: string[]): string {
    if (rows.length === 0) return ''
    return stringifyYaml(rows.map(r => orderedNote(r.note, columnOrder))).trimEnd()
}
