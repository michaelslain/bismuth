// app/src/bases/book/saveBookRows.ts
// The page sorter's apply step for a book base: the staged tiles become row deletes, then row
// moves, written one at a time because every write shifts the positions the next one names.
// The writes are handed in, so this module imports no api and a test can record the calls.

import type { Row } from '../../../../core/src/bases/types'
import { applyRowOps, planDeletes, planMoves } from '../bookRowPlan'
import { storedNote } from '../taskWrite'

/** A tile of the page sorter. A PDF opened on its own edits the PDF itself, one page per tile; a
 *  book base edits its rows, one tile per row (a PDF row is all of its pages), and never the files. */
export type Staged =
    | { key: string; kind: 'page'; at: number }
    | { key: string; kind: 'file'; file: File }
    | { key: string; kind: 'blank' }
    // page `from` (0-based) of the newer version being merged in; `marksOf` = the page it replaces,
    // `textOf` = the same page, whose text it keeps (nothing new was written on it)
    | { key: string; kind: 'with'; from: number; marksOf?: number; textOf?: number }

type Note = Record<string, unknown>

export type BookRowWrites = {
    rowDelete: (base: string, index: number, was: Note) => Promise<unknown>
    rowReorder: (base: string, from: number, to: number, was: Note | undefined) => Promise<unknown>
    /** Copies a dropped file into the book; the paths it landed (none when it was rejected). */
    intake: (file: File, base: string) => Promise<string[]>
}

export type BookRowSource = {
    /** The base's rows, each with its stored position and what it reads in the base file. Read afresh after every await. */
    rows: () => readonly Pick<Row, 'index' | 'note' | 'derived'>[]
    /** The pages as the book reads them, each naming the row it came from. Read afresh after every await. */
    refs: () => readonly { rowIndex: number }[]
}

export async function saveBookRows(base: string, list: readonly Staged[], source: BookRowSource, writes: BookRowWrites): Promise<void> {
    // the base file's rows by their stored position; a page row is known by its ref
    const all = source
        .rows()
        .map(r => r.index)
        .filter((i): i is number => i !== undefined)
        .sort((a, b) => a - b)
    // what each of those rows reads: a write names its row by it, as well as by its place
    const notes = new Map<number | string, Note>(source.rows().flatMap(r => (r.index === undefined ? [] : [[r.index, storedNote(r)]])))
    const ids: (number | string)[] = [...all]
    const kept = new Set(list.flatMap(st => (st.kind === 'page' ? [st.at] : [])))
    const removed = new Set(
        source
            .refs()
            .flatMap((r, at) => (kept.has(at) ? [] : [source.rows()[r.rowIndex]?.index].filter((x): x is number => x !== undefined))),
    )
    const del = planDeletes(ids, removed)
    let left = ids
    for (const o of del.ops) {
        if (o.op !== 'delete') continue
        await writes.rowDelete(base, o.index, notes.get(left[o.index])!)
        left = applyRowOps(left, [o])
    }
    const rows = del.rows
    const order: (number | string)[] = []
    for (const st of list) {
        if (st.kind === 'page') {
            const idx = source.rows()[source.refs()[st.at]?.rowIndex ?? -1]?.index
            if (idx !== undefined) order.push(idx)
        } else if (st.kind === 'file') {
            const landed = await writes.intake(st.file, base)
            if (landed.length) {
                rows.push(st.key)
                order.push(st.key)
            }
        }
    }
    let now = rows
    for (const o of planMoves(rows, order)) {
        if (o.op !== 'move') continue
        await writes.rowReorder(base, o.from, o.to, notes.get(now[o.from]))
        now = applyRowOps(now, [o])
    }
}
