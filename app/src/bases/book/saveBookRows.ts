// app/src/bases/book/saveBookRows.ts
// The page sorter's apply step for a book base: the staged tiles become row deletes, then row
// moves, written one at a time because every write shifts the positions the next one names.
// The writes are handed in, so this module imports no api and a test can record the calls.

import { planDeletes, planMoves } from '../bookRowPlan'

/** A tile of the page sorter. A PDF opened on its own edits the PDF itself, one page per tile; a
 *  book base edits its rows, one tile per row (a PDF row is all of its pages), and never the files. */
export type Staged =
    | { key: string; kind: 'page'; at: number }
    | { key: string; kind: 'file'; file: File }
    | { key: string; kind: 'blank' }
    // page `from` (0-based) of the newer version being merged in; `marksOf` = the page it replaces,
    // `textOf` = the same page, whose text it keeps (nothing new was written on it)
    | { key: string; kind: 'with'; from: number; marksOf?: number; textOf?: number }

export type BookRowWrites = {
    rowDelete: (base: string, index: number) => Promise<unknown>
    rowReorder: (base: string, from: number, to: number) => Promise<unknown>
    /** Copies a dropped file into the book; the paths it landed (none when it was rejected). */
    intake: (file: File, base: string) => Promise<string[]>
}

export type BookRowSource = {
    /** The base's rows, each with its stored position in the base file. Read afresh after every await. */
    rows: () => readonly { index?: number }[]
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
    const ids: (number | string)[] = [...all]
    const kept = new Set(list.flatMap(st => (st.kind === 'page' ? [st.at] : [])))
    const removed = new Set(
        source
            .refs()
            .flatMap((r, at) => (kept.has(at) ? [] : [source.rows()[r.rowIndex]?.index].filter((x): x is number => x !== undefined))),
    )
    const del = planDeletes(ids, removed)
    for (const o of del.ops) if (o.op === 'delete') await writes.rowDelete(base, o.index)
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
    for (const o of planMoves(rows, order)) if (o.op === 'move') await writes.rowReorder(base, o.from, o.to)
}
