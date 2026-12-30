// The edits a person makes to a note's properties and a base's rows, for both ways the app reaches a vault: the
// server's routes and the iPad's in-process backend (localBackend.ts). Each one checks its request, holds the
// note, reads it, and writes it back whole. A note that exists and cannot be read stops the edit, so a passing
// disk error never has an empty text written over it.
//
// No static import of node or Bun: the iPad loads this module.
import { getFileAccess } from './fileAccess'
import { HOLD_LOST, holdNote } from './noteWriteLock'
import { AppError } from './error'
import { fileBasename } from './pathUtils'
import { isRecord } from './isRecord'
import { isBasePath } from './bases/basePath'
import { deleteBaseConfigKey, setBaseConfigKey } from './bases/baseFile'
import { parseBaseFile } from './bases/parse'
import { findRow, insertRow, reorderRow, takeRow, upsertRow, upsertRows, type RowPlace, type RowWas } from './bases/rowOps'
import { propertyNoteFor } from './fileKinds'
import { applyReviewToRow, scheduleFieldsFrom } from './srs/reviewRow'
import type { SrsConfig } from './srs/scheduler'
import type { ReviewResponse } from './srs/types'
import { todayISO } from './dates'

/** A note's text, or null when there is none. Any other failure to read it throws. */
export async function readIfThere(vault: string, path: string): Promise<string | null> {
    const files = await getFileAccess()
    try {
        return await files.readNote(vault, path)
    } catch (e) {
        const code = (e as { code?: unknown }).code
        if (code === 'ENOENT') return null
        // The iPad's file plugin rejects with a bare message, so ask whether the file is there.
        if (code === undefined && (await files.statNote(vault, path)) === null) return null
        throw e
    }
}

const notFound = () => new AppError('ENOENT', 'note not found', 404)

/** What `read` gives once `check` has passed on it with nothing changed under it: another editor, which takes no hold,
 *  can save while a check goes over the vault, and that save must not be written over. */
export async function readSettled(read: () => Promise<string[]>, check: (texts: string[]) => Promise<void>): Promise<string[]> {
    for (let tried = 1; ; tried++) {
        const texts = await read()
        await check(texts)
        const now = await read()
        if (now.every((text, i) => text === texts[i])) return texts
        if (tried === SETTLE_TRIES) throw new AppError('ECONFLICT', 'the note keeps changing; try again', 409)
    }
}

const SETTLE_TRIES = 5

/** Asked with a note's text once the edit holds the note, right before it is written: it throws to refuse the caller, who
 *  may have lost the right to the note while the edit waited for it. */
export type EditCheck = (text: string) => Promise<void>

/** What `read` gives, once `check` has passed on it. */
export async function readChecked(read: () => Promise<string>, check: EditCheck | undefined): Promise<string> {
    if (!check) return read()
    const [text] = await readSettled(async () => [await read()], ([t]) => check(t!))
    return text!
}

/** How often one edit is made again because its hold was lost before the write. */
const EDIT_TRIES = 3

/** Rewrite a note that must exist, or with `make` may be new. `change` runs again on what the note reads by then
 *  when the hold was lost before the write. */
export async function editNote(
    vault: string,
    path: string,
    change: (text: string) => string,
    { make = false, check }: { make?: boolean; check?: EditCheck } = {},
): Promise<void> {
    for (let tried = 1; ; tried++) {
        try {
            return await holdNote(vault, path, async () => {
                const read = async () => {
                    const text = (await readIfThere(vault, path)) ?? (make ? '' : null)
                    if (text === null) throw notFound()
                    return text
                }
                const text = await readChecked(read, check)
                await (await getFileAccess()).writeNote(vault, path, change(text))
            })
        } catch (e) {
            if ((e as { code?: unknown }).code !== HOLD_LOST || tried === EDIT_TRIES) throw e
        }
    }
}

/** `editNote` for the row at `index`. With no `was`, a try made again finds the row that the first one read there,
 *  since another writer may have moved the rows in between. */
export async function editRow(
    vault: string,
    file: string,
    index: number | null,
    was: RowWas | undefined,
    change: (text: string, was?: RowWas) => string,
    opts?: { make?: boolean; check?: EditCheck },
): Promise<void> {
    let first: string | undefined
    const meta = { name: fileBasename(file), path: file }
    await editNote(
        vault,
        file,
        text => {
            first ??= text
            const read = was || text === first || index === null ? was : parseBaseFile(first, meta).rows[index]?.note
            return change(text, read)
        },
        opts,
    )
}

// ---- properties -----------------------------------------------------------------------------------------

/** The file that holds `path`'s properties: a note or a base itself, the companion note of an image, PDF or
 *  epub, or null for a file that has none. Writing them into any other file would destroy it. */
export const propertyFileOf = (path: string): string | null => (isBasePath(path) ? path : propertyNoteFor(path))

/** {@link EditCheck} for an edit of any file: `file` is the one that is written. */
export type FileCheck = (file: string, text: string) => Promise<void>

/** Change the text that holds `path`'s properties. False when there is no such file; a companion note not made
 *  yet counts as empty while its image or PDF is there. */
async function editProperties(vault: string, path: string, change: (file: string, text: string) => string, check?: FileCheck): Promise<boolean> {
    const file = propertyFileOf(path)
    if (file === null) throw new AppError('EINVAL', `${path} has no properties`, 400)
    return holdNote(vault, file, async () => {
        const files = await getFileAccess()
        let isThere = true
        const read = async () => {
            const text = await readIfThere(vault, file)
            isThere = text !== null || (file !== path && (await files.statNote(vault, path)) !== null)
            return text ?? ''
        }
        const text = await readChecked(read, check && (text => check(file, text)))
        if (!isThere) return false
        const next = change(file, text)
        if (next !== text) await files.writeNote(vault, file, next)
        return true
    })
}

export async function setProperty(vault: string, path: string, key: string, value: unknown, check?: FileCheck): Promise<void> {
    if (!(await editProperties(vault, path, (file, text) => setBaseConfigKey(file, text, key, value), check))) throw notFound()
}

export async function deleteProperty(vault: string, path: string, key: string, check?: FileCheck): Promise<void> {
    if (!(await editProperties(vault, path, (file, text) => deleteBaseConfigKey(file, text, key), check))) throw notFound()
}

export type PropertyWrite = { path: string; key: string; value: unknown }

/** Set many properties, each note written once. A note that is gone, or a file with no properties, is
 *  `skipped` and the rest still land. So they do when a note refuses the write (broken frontmatter, a
 *  read-only file): the first such error is `failure`, for the caller to throw once it has told of `written`. */
export async function setProperties(
    vault: string,
    writes: PropertyWrite[],
    check?: FileCheck,
): Promise<{ written: string[]; skipped: string[]; failure?: unknown }> {
    const byPath = new Map<string, PropertyWrite[]>()
    for (const w of writes) byPath.set(w.path, [...(byPath.get(w.path) ?? []), w])
    const written: string[] = []
    const skipped: string[] = []
    let failure: unknown
    for (const [path, ops] of byPath) {
        const file = propertyFileOf(path)
        // one hold per note, never one around the batch
        try {
            const found =
                file !== null &&
                (await editProperties(vault, path, (f, text) => ops.reduce((t, op) => setBaseConfigKey(f, t, op.key, op.value), text), check))
            if (found) written.push(file)
            else skipped.push(path)
        } catch (e) {
            failure ??= e
        }
    }
    return { written, skipped, failure }
}

// ---- rows -----------------------------------------------------------------------------------------------

/** `was`: what the row read when the caller saw it. The write then goes to
 *  the row that reads so, wherever it is by now, or is refused (409). Without it, to whatever is at `index`. */
export type RowUpdate = { index?: number | null; note: Record<string, unknown>; was?: RowWas }

function checkedWas(was: unknown): RowWas | undefined {
    if (was === undefined || isRecord(was)) return was as RowWas | undefined
    throw new AppError('EINVAL', 'was must be the row as it was read, an object', 400)
}

/** A MISSING index is not an append. `JSON.stringify` drops an undefined value, so a caller holding a row with
 *  no write-back handle (Row.index) sends no `index` at all; read as an append, that duplicates the row the
 *  person was editing. Only an explicit null appends. */
function checkedIndex(index: unknown): number | null {
    if (index === null || Number.isInteger(index)) return index as number | null
    throw new AppError('EINVAL', `row index must be an integer or null to append, got ${JSON.stringify(index)}`, 400)
}

/** Write rows of one base, in one write. A base not made yet is made by its first row. */
export async function updateRows(vault: string, file: string, updates: unknown, check?: EditCheck): Promise<void> {
    if (!Array.isArray(updates)) throw new AppError('EINVAL', 'updates must be an array', 400)
    const rows = (updates as RowUpdate[]).map(u => ({ index: checkedIndex(u.index), note: u.note, was: checkedWas(u.was) }))
    const meta = { name: fileBasename(file), path: file }
    let first: string | undefined
    await editNote(
        vault,
        file,
        text => {
            first ??= text
            if (text === first) return upsertRows(text, meta, rows)
            // made again after another writer: each row is the one that was read at its place (editRow)
            const read = parseBaseFile(first, meta).rows
            return upsertRows(text, meta, rows.map(u => (u.index === null || u.was ? u : { ...u, was: read[u.index]?.note })))
        },
        { make: true, check },
    )
}

export async function updateRow(vault: string, file: string, index: unknown, note: Record<string, unknown>, was?: unknown, check?: EditCheck): Promise<void> {
    const at = checkedIndex(index)
    const read = checkedWas(was)
    await editRow(vault, file, at, read, (text, was) => upsertRow(text, { name: fileBasename(file), path: file }, at, note, was), { make: true, check })
}

function checkedPlace(at: unknown): RowPlace {
    const keys = (v: unknown) => v === undefined || (Array.isArray(v) && v.every(k => k === null || typeof k === 'string'))
    if (isRecord(at) && Number.isInteger(at.index) && keys(at.above) && keys(at.below) && (at.row === undefined || typeof at.row === 'string'))
        return at as RowPlace
    throw new AppError('EINVAL', 'at must be the place a row delete answered, {index, above?, below?, row?}', 400)
}

/** Put a deleted row back at the place `removeRow` answered. The base must still be there. */
export async function restoreRow(vault: string, file: string, note: Record<string, unknown>, at: unknown, check?: EditCheck): Promise<void> {
    const place = checkedPlace(at)
    await editNote(vault, file, text => insertRow(text, { name: fileBasename(file), path: file }, note, place), { check })
}

/** Resolves to where the row stood. The index is checked here because `rows.splice(undefined, 1)` removes the
 *  FIRST row. */
export async function removeRow(vault: string, file: string, index: unknown, was?: unknown, check?: EditCheck): Promise<RowPlace> {
    if (!Number.isInteger(index))
        throw new AppError('EINVAL', `row index must be an integer, got ${JSON.stringify(index)}`, 400)
    const read = checkedWas(was)
    let place: RowPlace = { index: index as number }
    await editRow(vault, file, index as number, read, (text, was) => {
        const out = takeRow(text, { name: fileBasename(file), path: file }, index as number, was)
        place = out.place
        return out.text
    }, { check })
    return place
}

export async function moveRow(vault: string, file: string, from: number, to: number, was?: unknown, check?: EditCheck): Promise<void> {
    const read = checkedWas(was)
    await editRow(vault, file, from, read, (text, was) => reorderRow(text, { name: fileBasename(file), path: file }, from, to, was), { check })
}

export type RowReview = { response: ReviewResponse; was?: RowWas; dueField?: string; easeField?: string; intervalField?: string }

/** Review the card a base's row holds: advance the scheduling columns the review names. Resolves to the row
 *  as it now reads. */
export async function reviewRow(
    vault: string,
    file: string,
    index: number,
    review: RowReview,
    srs: SrsConfig,
    check?: EditCheck,
): Promise<Record<string, unknown>> {
    let note: Record<string, unknown> = {}
    await editRow(vault, file, index, checkedWas(review.was), (text, was) => {
        const base = { name: fileBasename(file), path: file }
        const { rows } = parseBaseFile(text, base)
        if (!was && !rows[index]) throw new AppError('EINVAL', `row not found: ${file}#${index}`, 400)
        const at = findRow(rows, index, was)
        note = applyReviewToRow(rows[at].note, review.response, todayISO(), srs, scheduleFieldsFrom(review))
        return upsertRow(text, base, at, note)
    }, { check })
    return note
}
