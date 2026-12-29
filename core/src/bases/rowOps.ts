import { parseBaseFile, FRONTMATTER_RE } from './parse'
import { rewriteRowList } from './rowListEdit'
import { readBody, type ListSource } from './rows'
import {
    baseFormatOf,
    exactRowsOf,
    isBasePath,
    isBaseText,
    readBaseConfigRaw,
    reassembleBaseJsonl,
    unreadMarkdownBody,
} from './baseFile'
import { placeholderFile } from './types'
import type { Row } from './types'
import type { BaseConfig } from './types'
import { createError } from '../error'
import { ROW_CHANGED, rowKey } from './rowKey'
import { exactJson, losesDigits, readJson, roundedNumber, sameNumber } from './exactNumbers'

type Meta = { name: string; path: string }

const refuseUnread = (what: string, path = 'this base'): never => {
    throw createError('PARSE_ERROR', `${path}: ${what}, so no row was changed; fix it first`)
}

/** An empty `.base.jsonl` file gets a config line before its first row: without one the text is
 *  taken for markdown. Any other text there that is no base is refused. */
function withConfigLine(text: string, path: string): string {
    if (!isBasePath(path) || baseFormatOf(text) === 'jsonl' || isBaseText(text)) return text
    if (text.trim() === '') return '{"type":"base","view":"table"}\n'
    throw createError('PARSE_ERROR', `${path}: line 1 is not a JSON config object, so no row was changed; fix it first`)
}

type ForWrite = { text: string; rows: Row[]; config: BaseConfig; list?: ListSource; path?: string }

/** Parse a base for a row write. `text` is what the write starts from. */
function parseForWrite(given: string, meta: Meta): ForWrite {
    const text = withConfigLine(given, meta.path)
    // A JSON Lines line that does not read is kept by `reassembleBaseJsonl`, so nothing is refused.
    if (baseFormatOf(text) === 'jsonl') return { text, ...parseBaseFile(text, meta) }
    const head = text.match(FRONTMATTER_RE)?.[1] ?? ''
    const { rows, unread, list } = readBody(text.slice(head.length), meta, head.split('\n').length, true)
    if (unread) refuseUnread(unread.what, meta.path)
    return { text, config: parseBaseFile(head, meta).config, rows, list, path: meta.path }
}

/**
 * Rebuild the file in the format `text` is in, with `rows` for its rows. A row read from `text`
 * carries its position there (`Row.index`), and keeps its text where its content is unchanged; a row
 * with no index is new and is written in the order of the base's `order:`. Markdown keeps its
 * frontmatter block and comments, JSON Lines its line 1.
 * Throws PARSE_ERROR on a markdown body that does not parse in full, or that cannot be edited
 * without changing another row; with `mayRespell` the anchor's value is written out there instead.
 */
export function reassemble(
    text: string,
    rows: Row[],
    config?: BaseConfig,
    { path, mayRespell }: { path?: string; mayRespell?: boolean } = {},
): string {
    const unread = baseFormatOf(text) === 'md' && unreadMarkdownBody(text)
    if (unread) refuseUnread(unread.what, path)
    return rebuild({ text, rows, config: config ?? { view: { type: 'table' } }, path }, mayRespell)
}

function rebuild({ text, rows, config, list, path }: ForWrite, mayRespell = false): string {
    // Only the view's own `order` lists columns; `groupOrder` lists group keys.
    const columnOrder = config.view.order
    if (baseFormatOf(text) === 'jsonl')
        return reassembleBaseJsonl(
            text,
            rows.map(r => r.note),
            columnOrder,
            rows.map(r => r.index),
        )
    const m = text.match(FRONTMATTER_RE)
    const body = rewriteRowList(
        m ? m[3] : text,
        rows.map(r => ({ note: r.note, from: r.index })),
        columnOrder,
        { path, list, mayRespell },
    )
    const head = m ? m[1] : ''
    return head && body && !head.endsWith('\n') ? `${head}\n${body}` : head + body
}

/** What a row read when the caller last saw it. */
export type RowWas = Record<string, unknown>

/** Finds rows by what they read. A caller's index is a place in a list that can be older than the file. */
function rowFinder(rows: Row[]) {
    let placesOf: Map<string, number[]> | undefined
    /** The place of the row the caller means by `index`: that place when the row there reads as `was`, else
     *  the one row that does. Refused when none or several do. With no `was`, `index` itself. */
    return (index: number, was?: RowWas): number => {
        const inRange = Number.isInteger(index) && index >= 0 && index < rows.length
        if (was === undefined) {
            if (!inRange) throw createError('EINVAL', `row index out of range: ${index}`)
            return index
        }
        const key = rowKey(was)
        if (inRange && rowKey(rows[index].note) === key) return index
        placesOf ??= Map.groupBy(rows.keys(), i => rowKey(rows[i].note))
        const places = placesOf.get(key) ?? []
        if (places.length !== 1) throw createError('ECONFLICT', ROW_CHANGED, 409)
        return places[0]
    }
}

/** `rowFinder` for one row. */
export const findRow = (rows: Row[], index: number, was?: RowWas): number => rowFinder(rows)(index, was)

/**
 * Insert (index === null) or replace (0 <= index < rows.length) a row in a base file.
 *
 * An out-of-range index THROWS rather than appending, matching `deleteRow`/`reorderRow`.
 * Without the check `rows[index] = row` was silently destructive in both directions:
 * `index = 5` on a 3-row base left holes that `serializeRows` wrote out as literal `- null`
 * rows into the user's file, and `index = -1` set a non-index property, so the edit was
 * discarded while the file was still rewritten. Both are reachable from a STALE client
 * index — two windows on one base, or an SSE refresh racing a delete — so the index is not
 * always the caller's own bug.
 *
 * Appending is deliberately NOT the fallback for an out-of-range index: an index the file
 * cannot satisfy means the caller's view of the row list is stale, and appending would
 * create a row the user never asked for while losing the update they made. `null` stays the
 * one way to say "append", so the two intents can never be confused.
 */
export function upsertRow(
    text: string,
    meta: Meta,
    index: number | null,
    note: Record<string, unknown>,
    was?: RowWas,
): string {
    if (!meta.name || !meta.path)
        throw createError('EINVAL', 'meta.name and meta.path are required')
    const base = parseForWrite(text, meta)
    const { rows } = base
    const newRow: Row = {
        file: rows[0]?.file ?? placeholderFile(meta.name, meta.path),
        note,
        formula: {},
    }
    if (index == null) rows.push(newRow)
    else {
        const at = findRow(rows, index, was)
        rows[at] = { ...newRow, index: at }
    }
    return rebuild(base)
}

/**
 * Apply MANY row writes to one base file in a single parse + rewrite.
 *
 * The plural exists because a kanban drop is inherently a batch: the dragged card's new
 * status plus an `order` reindex across every sibling in the target column. Looping
 * `upsertRow` would re-parse and rewrite the file once per row, publish one SSE wave each,
 * and — if any write after the first failed — leave the user's base half-reordered on disk.
 * This is the row analogue of `POST /set-properties`, which exists for exactly the same
 * reason on the note side.
 *
 * Semantics, in order:
 *   - `index: number` replaces the row at that index; `index: null` appends.
 *   - Replacements are applied in call order, then appends in call order. Two updates naming
 *     the same index are not an error: the last one wins, matching a plain assignment.
 *   - ANY out-of-range or non-integer index throws BEFORE anything is applied, so the batch is
 *     all-or-nothing. That is the whole point of taking a list: a partially applied reorder is
 *     a worse outcome than a rejected one, because the caller cannot tell how far it got.
 *
 * `Number.isInteger`, not `typeof === 'number'`, for the same reason as `upsertRow`:
 * `typeof NaN` is `'number'`, and so is `2.5`.
 */
export function upsertRows(
    text: string,
    meta: Meta,
    updates: Array<{ index: number | null; note: Record<string, unknown>; was?: RowWas }>,
): string {
    if (!meta.name || !meta.path)
        throw createError('EINVAL', 'meta.name and meta.path are required')
    const base = parseForWrite(text, meta)
    const { rows } = base
    const blank = rows[0]?.file ?? placeholderFile(meta.name, meta.path)

    // Find every row first — nothing is mutated until each update has one.
    const find = rowFinder(rows)
    const namedBy = new Map<number, number>()
    const places = updates.map(({ index, note, was }) => {
        if (index === null) return null
        // A row written back as it was read has nothing to save, so a change to it since stops nothing.
        if (was && rowKey(was) === rowKey(note)) return undefined
        const at = find(index, was)
        // Two rows of the caller's list that now lead to one: only one of them is still there.
        if ((namedBy.get(at) ?? index) !== index)
            throw createError('ECONFLICT', ROW_CHANGED, 409)
        namedBy.set(at, index)
        return at
    })
    if (places.every(at => at === undefined)) return text

    updates.forEach(({ note }, i) => {
        const at = places[i]
        const row: Row = { file: blank, note, formula: {} }
        if (at === null) rows.push(row)
        else if (at !== undefined) rows[at] = { ...row, index: at }
    })
    return rebuild(base)
}

/**
 * Merge `patch` into the ONE row whose `field` equals `value`, addressed by content instead of
 * position. A position goes stale the moment another writer adds, deletes or reorders a row, and
 * `upsertRow` then replaces the wrong row whole; a key match cannot hit the wrong row, and a merge
 * keeps every field the caller did not name. A `null` in `patch` removes that field.
 *
 * The match compares as strings, so `--match order=3` finds a numeric 3. A `value` with
 * more digits than JavaScript holds is compared by the digits in the file; one that JavaScript can hold may be
 * what a rounded number was printed as, so it stands for every row that rounds to it. No match → ENOENT;
 * several → EINVAL with the count, since editing an arbitrary one of them is the bug this exists
 * to prevent.
 */
export function patchRowWhere(
    text: string,
    meta: Meta,
    field: string,
    value: string,
    patch: Record<string, unknown>,
): string {
    if (!meta.name || !meta.path)
        throw createError('EINVAL', 'meta.name and meta.path are required')
    const raw = readBaseConfigRaw(text)
    if (raw?.type !== 'base')
        throw createError('EINVAL', `${meta.path} is not a base`)
    if (raw.source)
        throw createError(
            'EINVAL',
            `${meta.path} is a view: its rows are notes, so set the field on the note with bismuth prop set`,
        )
    const base = parseForWrite(text, meta)
    const { rows } = base
    const exact = /^[-+.\deE]+$/.test(value) && losesDigits(value) ? exactRowsOf(base.text) : undefined
    const hits = rows.filter((r, i) => {
        const v = r.note[field]
        if (exact && typeof v === 'number' && Number(value) === v) return sameNumber(JSON.stringify(exact[i][field]), value)
        const scalar =
            typeof v === 'string' ||
            typeof v === 'number' ||
            typeof v === 'boolean'
        return scalar && String(v) === value
    })
    if (hits.length === 0)
        throw createError('ENOENT', `no row has ${field} = ${value}`)
    if (hits.length > 1)
        throw createError(
            'EINVAL',
            `${hits.length} rows have ${field} = ${value}; match a field that is unique`,
        )
    const note: Record<string, unknown> = { ...hits[0].note }
    for (const [k, v] of Object.entries(patch)) {
        if (v === null) delete note[k]
        // defineProperty, so a `__proto__` key becomes a field instead of the prototype
        else
            Object.defineProperty(note, k, {
                value: v,
                enumerable: true,
                writable: true,
                configurable: true,
            })
    }
    rows[rows.indexOf(hits[0])] = { ...hits[0], note }
    return rebuild(base)
}

/** Where a deleted row stood: its place in the list, and what the rows on each side of it read, nearest first, each
 *  as `rowKey` has it; null is the end of the list. A delete names one row a side, and a window that deleted several
 *  adds the ones that are back (app/src/bases/rowPlaces.ts). `row` is the row as JSON when it holds a number
 *  JavaScript rounds, since the window that puts it back has only the rounded one. */
export type RowPlace = { index: number; above?: (string | null)[]; below?: (string | null)[]; row?: string }

/** Remove the row at `index` from a base file; with `was`, the row that reads so. `place` is where it stood, for
 *  `insertRow` to put it back. */
export function takeRow(text: string, meta: Meta, index: number, was?: RowWas): { text: string; place: RowPlace } {
    const base = parseForWrite(text, meta)
    const { rows } = base
    // The index is checked by the finder: `splice(undefined, 1)` and `splice(NaN, 1)` remove row 0.
    const at = findRow(rows, index, was)
    const [gone] = rows.splice(at, 1)
    const out = rebuild(base) // first: it refuses a row that holds itself, which has no key
    const beside = (i: number) => [rows[i] ? rowKey(rows[i].note) : null]
    return { text: out, place: { index: at, above: beside(at - 1), below: beside(at), ...exactRow(gone.note) } }
}

/** `row` for a place: the row as JSON when it holds a number JavaScript rounds. */
function exactRow(note: Record<string, unknown>): Pick<RowPlace, 'row'> {
    try {
        const row = exactJson(note)
        return roundedNumber(row) === undefined ? {} : { row }
    } catch {
        return {} // nested too deep to walk
    }
}

/** `takeRow` for a caller that never puts the row back. */
export const deleteRow = (text: string, meta: Meta, index: number, was?: RowWas): string =>
    takeRow(text, meta, index, was).text

/** The row to put back: the one `place` holds with every digit, as long as it is the row the caller means. */
function rowBack(note: Record<string, unknown>, { row }: RowPlace): Record<string, unknown> {
    if (row === undefined) return note
    try {
        const exact = readJson(row) as Record<string, unknown>
        return rowKey(exact) === rowKey(note) ? exact : note
    } catch {
        return note
    }
}

/** Put a deleted row back where it stood. Rows may have been added, removed or moved since, so it goes next to
 *  the rows it stood between, on each side the nearest that is still there: where both are still side by side, else
 *  beside one that reads like no other, else beside one of several that read alike; the nearest to its old place each time, and that place itself when
 *  neither is there any more. */
export function insertRow(text: string, meta: Meta, note: Record<string, unknown>, place: RowPlace): string {
    const base = parseForWrite(text, meta)
    const { rows } = base
    const keys = rows.map(r => rowKey(r.note))
    const { index } = place
    const there = new Set<string | null>(keys).add(null)
    const [above, below] = [place.above, place.below].map(side => side?.find(key => there.has(key)))
    const spotsBy = (test: (at: number) => boolean) => {
        const spots = Array.from({ length: rows.length + 1 }, (_, at) => at).filter(test)
        return spots.sort((a, b) => Math.abs(a - index) - Math.abs(b - index))
    }
    const only = (key: string) => keys.indexOf(key) === keys.lastIndexOf(key)
    const under = (at: number) => at > 0 && keys[at - 1] === above
    const over = (at: number) => at < rows.length && keys[at] === below
    const near =
        spotsBy(at => (above === null ? at === 0 : under(at)) && (below === null ? at === rows.length : over(at)))[0] ??
        spotsBy(at => (under(at) && only(keys[at - 1])) || (over(at) && only(keys[at])))[0] ??
        spotsBy(at => under(at) || over(at))[0] ??
        index
    const file = rows[0]?.file ?? placeholderFile(meta.name, meta.path)
    rows.splice(Math.max(0, Math.min(rows.length, near)), 0, { file, note: rowBack(note, place), formula: {} })
    return rebuild(base)
}

/** Move the row at `from` to position `to` (drag-reorder), rewriting the row order. `to` is a place in the
 *  list `from` is in: when `was` finds the row further down or up, `to` moves with it. */
export function reorderRow(
    text: string,
    meta: Meta,
    from: number,
    to: number,
    was?: RowWas,
): string {
    const base = parseForWrite(text, meta)
    const { rows } = base
    const at = findRow(rows, from, was)
    if (!Number.isInteger(to) || to < 0 || to >= rows.length)
        throw createError('EINVAL', `row index out of range: ${to}`)
    const end = Math.max(0, Math.min(rows.length - 1, to + at - from))
    if (at === end) return text
    const [moved] = rows.splice(at, 1)
    rows.splice(end, 0, moved)
    return rebuild(base)
}
