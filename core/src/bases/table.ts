import type { Row } from './types'
import { syntheticBaseFile } from './types'
import { jsonNumber, keepDigits, losesDigits } from './exactNumbers'

/** Coerce a raw table cell string to a value. Empty → undefined (column absent for that row). */
function coerce(raw: string): unknown {
    const s = raw.trim()
    if (s === '') return undefined
    if (s === 'true') return true
    if (s === 'false') return false
    // integers, decimals, and leading-decimal numbers (.5)
    if (/^-?(\d+(\.\d+)?|\.\d+)$/.test(s)) return Number(s)
    return s
}

// A private-use unicode code point that cannot occur in user-authored table
// text, so the escaped-pipe round-trip never corrupts a literal cell value.
const PIPE_PLACEHOLDER = '\uE000'

/** Split a table row on its unescaped pipes, honoring GFM `\|` escapes and the optional outer pipes. */
function splitRow(line: string): string[] {
    const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
    // protect escaped pipes, split on the rest, then restore as literal pipes
    return trimmed
        .split('\\|')
        .join(PIPE_PLACEHOLDER)
        .split('|')
        .map(c => c.split(PIPE_PLACEHOLDER).join('|').trim())
}

// A GFM table separator row: | --- | :--: | etc.
const SEP_RE = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/

/** Locate the header line index of the first GFM table in `lines`, or -1. */
function headerIndex(lines: string[]): number {
    for (let i = 0; i < lines.length; i++) {
        if (
            lines[i].includes('|') &&
            i + 1 < lines.length &&
            SEP_RE.test(lines[i + 1])
        )
            return i
    }
    return -1
}

/** Parse the first GFM table found in `body` into rows. file.name/path come from `meta`. */
export function parseMarkdownTable(
    body: string,
    meta: { name: string; path: string },
): Row[] {
    const lines = body.split('\n')
    const i = headerIndex(lines)
    if (i < 0) return []
    const headers = splitRow(lines[i])
    const rows: Row[] = []
    for (let j = i + 2; j < lines.length; j++) {
        const line = lines[j]
        if (!line.includes('|')) break // table ends at the first non-table line
        const cells = splitRow(line)
        const note: Record<string, unknown> = {}
        headers.forEach((h, k) => {
            const v = coerce(cells[k] ?? '')
            if (v !== undefined) note[h] = v
            if (typeof v === 'number' && losesDigits(cells[k])) keepDigits(note, h, jsonNumber(cells[k]))
        })
        rows.push({
            // Base rows are not distinct notes — empty file.name (path kept for write-back).
            file: syntheticBaseFile(meta.path),
            note,
            formula: {},
            // A markdown-table body IS "a row parsed out of an inline base body", so it
            // carries the same write-back handle the YAML-list path stamps. Without it every
            // row of a legacy table base reached the client with index: undefined, and the
            // row write path then had nothing to address — degrading the base to read-only
            // at best. `rows.length` is the position, not `j`: `j` counts source LINES.
            index: rows.length,
        })
    }
    return rows
}

/** The text of each cell of the first table in `body`, by header, row by row as `parseMarkdownTable`
 *  reads them. */
export function tableCellTexts(body: string): Record<string, string>[] {
    const lines = body.split('\n')
    const i = headerIndex(lines)
    if (i < 0) return []
    const headers = splitRow(lines[i])
    const out: Record<string, string>[] = []
    for (let j = i + 2; j < lines.length && lines[j].includes('|'); j++) {
        const cells = splitRow(lines[j])
        // A header used twice: the last cell with something in it is the one that is read.
        out.push(Object.fromEntries(headers.flatMap((h, k) => (cells[k] ? [[h, cells[k]]] : []))))
    }
    return out
}

/** The 0-based lines of `body` that `parseMarkdownTable` does not read in full: text outside the
 *  first table, and rows with more cells than the header. */
export function unreadTableLines(body: string): number[] {
    const lines = body.split('\n')
    const i = headerIndex(lines)
    const width = i < 0 ? 0 : splitRow(lines[i]).length
    const long: number[] = []
    let end = i < 0 ? 0 : i + 2
    for (; i >= 0 && end < lines.length && lines[end].includes('|'); end++)
        if (splitRow(lines[end]).slice(width).some(c => c !== '')) long.push(end)
    const outside = lines.flatMap((line, j) =>
        line.trim() !== '' && (i < 0 || j < i || j >= end) ? [j] : [],
    )
    return [...outside, ...long].sort((a, b) => a - b)
}
