// What a stored row reads by now, for a view that still shows it as it was before this window's own last
// write. A row write names its row by what it reads and is refused when no row reads so
// (core/src/bases/rowOps.ts), so a second write made before the rows are fetched again has to go out as an
// edit of what the first one left. Only writes that landed are remembered, and only until rows fetched after
// them arrive: with nothing remembered a write from an old list is refused, never sent to another row.
// No framework and no api.
import { rowKey } from '../../../core/src/bases/rowKey'
import { todayISO } from '../../../core/src/dates'

export type RowNote = Record<string, unknown>

/** An edit of the row shown as `was`. `sets` names fields the edit means to write even where `note` has them
 *  as they were shown, which is otherwise read as a field it leaves alone. */
export type RowEdit = { index: number; note: RowNote; was: RowNote; sets?: readonly string[] }

type Landed = { file: string; now: RowNote; at: number }

/** By file, place and what the row was shown as; every version of one row leads to one entry. */
const known = new Map<string, Landed>()
const keyOf = (file: string, index: number, note: RowNote) => `${file}\n${index}\n${rowKey(note)}`
let clock = 0

/** What the row shown as `was` reads by now, as far as this window knows. */
export const rowNow = (file: string, index: number, was: RowNote): RowNote => known.get(keyOf(file, index, was))?.now ?? was

/** `edit` as an edit of what its row reads by now. */
export function onRowNow(file: string, { index, note: given, was, sets: named }: RowEdit): { index: number; note: RowNote; was: RowNote } {
    const now = rowNow(file, index, was)
    const same = (a: unknown, b: unknown) => rowKey(a) === rowKey(b)
    // Done again after it was reopened: the date it is still shown with is that of the first time, gone from the row by now.
    const staleDone = !!named?.includes('status') && named.includes('done') && given.status === 'done' && 'done' in given && same(given.done, was.done) && !Object.hasOwn(now, 'done')
    const note = staleDone ? { ...given, done: todayISO() } : given
    // A row that is already done, set to done again, keeps the date it has, which may have been typed since.
    const keepsDone = !!named?.includes('status') && same(now.status, note.status) && Object.hasOwn(now, 'done') && Object.hasOwn(note, 'done')
    const sets = keepsDone ? named!.filter(k => k !== 'done') : named
    if (same(now, was)) return { index, note, was }
    // Nothing differs from what was shown, and still it is written: the row is put back to that.
    if (!sets && same(note, was)) return { index, note, was: now }
    const out = new Map(Object.entries(now))
    for (const k of new Set([...Object.keys(was), ...Object.keys(note)])) {
        if (keepsDone && k === 'done') continue
        const has = Object.hasOwn(note, k)
        if (!sets?.includes(k) && has === Object.hasOwn(was, k) && same(note[k], was[k])) continue
        if (has) out.set(k, note[k])
        else out.delete(k)
    }
    for (const k of sets ?? []) if (!Object.hasOwn(note, k)) out.delete(k)
    return { index, note: Object.fromEntries(out), was: now }
}

/** This window's write landed: the row shown as `was` reads `note`. `asked` is what the caller wrote, and what
 *  it takes the row to read. */
export function rowLanded(file: string, index: number, was: RowNote, note: RowNote, asked = note): void {
    const entry = known.get(keyOf(file, index, was)) ?? { file, now: was, at: 0 }
    entry.now = note
    entry.at = ++clock
    for (const v of [was, note, asked]) known.set(keyOf(file, index, v), entry)
}

/** The row shown as `was` is gone, or reads otherwise than this window believed. */
export function forgetRow(file: string, index: number, was: RowNote): void {
    const entry = known.get(keyOf(file, index, was))
    for (const [k, v] of known) if (v === entry) known.delete(k)
}

/** Call before asking for rows, and the answer once they are here: writes that landed before the question are
 *  in them, so the views that hold them need nothing remembered. `file` limits it to one base. */
export function rowsAsked(file?: string): () => void {
    const asked = clock
    return () => {
        for (const [k, v] of known) if (v.at <= asked && (file === undefined || v.file === file)) known.delete(k)
    }
}
