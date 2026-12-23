import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import type { Row } from './types'
import { syntheticBaseFile } from './types'
import { parseMarkdownTable, unreadTableLines } from './table'

// Re-export for callers that expect the helper to live here.
export { EMPTY_FILE, syntheticBaseFile } from './types'

// a GFM table: a header line with a pipe followed by a |---|---| separator
const TABLE_RE = /^([^\n]*\|[^\n]*)\n\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/m

/** Whether the body (trimmed) is a markdown table. In a YAML list, a table inside a value is that
 *  value's text: it is indented, or its first line opens the entry or the `|` block value. */
function looksLikeTable(body: string): boolean {
    const header = TABLE_RE.exec(body)?.[1]
    if (header === undefined) return false
    const inEntry = /^(?:\s|-\s)/.test(header) || /:\s*\|[-+\d]*\s*$/.test(header)
    return !(inEntry && isRowList(body))
}

/** Whether the body is a YAML list of rows, one with a mistake in it included. */
function isRowList(body: string): boolean {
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

/** The rows of a body, and what of it they leave out. `firstLine` is the line of the file the
 *  body starts on. */
function readBody(
    body: string,
    meta: { name: string; path: string },
    firstLine: number,
): { rows: Row[]; unread: UnreadRows | null } {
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
    let doc: unknown
    try {
        doc = parseYaml(trimmed)
    } catch (e) {
        const at = (e as { linePos?: { line: number }[] }).linePos?.[0]?.line ?? 1
        return unreadList(trimmedAt + at - 1)
    }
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

/**
 * Serialize rows to the canonical YAML-list body.
 * If `columnOrder` is provided, properties are serialized in that order,
 * with any additional properties appended alphabetically at the end.
 * This preserves user-configured column order across edits.
 */
export function serializeRows(rows: Row[], columnOrder?: string[]): string {
    if (rows.length === 0) return ''
    // Drop undefined values so empty cells don't serialize as `key: null`.
    const clean = rows.map(r => {
        const out: Record<string, unknown> = {}

        if (columnOrder && columnOrder.length > 0) {
            // First add keys in the specified order
            for (const key of columnOrder) {
                const v = r.note[key]
                if (v !== undefined) out[key] = v
            }
            // Then add any additional keys not in columnOrder, in alphabetical order
            const additionalKeys = Object.keys(r.note)
                .filter(k => !columnOrder.includes(k))
                .sort()
            for (const key of additionalKeys) {
                const v = r.note[key]
                if (v !== undefined) out[key] = v
            }
        } else {
            // No column order specified: use the original order (YAML preserves insertion order)
            for (const [k, v] of Object.entries(r.note))
                if (v !== undefined) out[k] = v
        }

        return out
    })
    return stringifyYaml(clean).trimEnd()
}
