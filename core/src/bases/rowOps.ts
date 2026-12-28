import { parseBaseFile, FRONTMATTER_RE } from './parse'
import { rewriteRowList } from './rowListEdit'
import { readBody, type ListSource } from './rows'
import {
    baseFormatOf,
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
        if (!Number.isInteger(index) || index < 0 || index >= rows.length)
            throw createError('EINVAL', `row index out of range: ${index}`)
        rows[index] = { ...newRow, index }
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
    updates: Array<{ index: number | null; note: Record<string, unknown> }>,
): string {
    if (!meta.name || !meta.path)
        throw createError('EINVAL', 'meta.name and meta.path are required')
    const base = parseForWrite(text, meta)
    const { rows } = base
    const blank = rows[0]?.file ?? placeholderFile(meta.name, meta.path)

    // Validate the whole batch first — nothing is mutated until every index is known good.
    for (const u of updates) {
        if (u.index === null) continue
        if (!Number.isInteger(u.index) || u.index < 0 || u.index >= rows.length)
            throw createError('EINVAL', `row index out of range: ${u.index}`)
    }

    for (const u of updates) {
        const row: Row = { file: blank, note: u.note, formula: {} }
        if (u.index === null) rows.push(row)
        else rows[u.index] = { ...row, index: u.index }
    }
    return rebuild(base)
}

/**
 * Merge `patch` into the ONE row whose `field` equals `value`, addressed by content instead of
 * position. A position goes stale the moment another writer adds, deletes or reorders a row, and
 * `upsertRow` then replaces the wrong row whole; a key match cannot hit the wrong row, and a merge
 * keeps every field the caller did not name. A `null` in `patch` removes that field.
 *
 * The match compares as strings, so `--match order=3` finds a numeric 3. No match → ENOENT;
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
    const hits = rows.filter(r => {
        const v = r.note[field]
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

/** Remove the row at `index` from a base file. */
export function deleteRow(text: string, meta: Meta, index: number): string {
    const base = parseForWrite(text, meta)
    const { rows } = base
    // `Number.isInteger` first, matching upsertRow and reorderRow: every comparison with NaN
    // is false, so the range check alone let `NaN` through to `splice(NaN, 1)` → `splice(0, 1)`
    // (row 0 deleted), and `2.5` through to `splice(2.5, 1)` (row 2 deleted). Neither is
    // reachable from today's four callers, which all guard at their own boundary — but the
    // next caller inherits whatever this function actually enforces, not what they enforce.
    if (!Number.isInteger(index) || index < 0 || index >= rows.length)
        throw createError('EINVAL', `row index out of range: ${index}`)
    rows.splice(index, 1)
    return rebuild(base)
}

/** Move the row at `from` to position `to` (drag-reorder), rewriting the row order. */
export function reorderRow(
    text: string,
    meta: Meta,
    from: number,
    to: number,
): string {
    const base = parseForWrite(text, meta)
    const { rows } = base
    // `Number.isInteger` first: every comparison with NaN is false, so a non-number `from`
    // sailed straight through the two range checks below and `rows.splice(undefined, 1)`
    // coerced to `splice(0, 1)` — moving row 0 whichever row the caller meant. Same shape as
    // the guard on the row update/delete routes.
    if (!Number.isInteger(from) || from < 0 || from >= rows.length)
        throw createError('EINVAL', `row index out of range: ${from}`)
    if (!Number.isInteger(to) || to < 0 || to >= rows.length)
        throw createError('EINVAL', `row index out of range: ${to}`)
    if (from === to) return text
    const [moved] = rows.splice(from, 1)
    rows.splice(to, 0, moved)
    return rebuild(base)
}
