// The write paths for ONE row of a base, shared by every row view and the row editor modal.
// Moved out of openRowEditor.tsx (+ AddRowAction's createRow) so a view imports a writer, not a
// modal opener. Two targets, split by `canWriteStoredRow`: a row stored in the base's own body
// writes by INDEX (`api.rowUpdate`/`rowDelete`); a note row writes via `setProperty`/`move`/`del`,
// same as FileTree. Mirrors KanbanView's renameCard/setMetaProperty/deleteCard.
//
// Final signatures (existing parameter shapes kept, so no call site changed):
//   safeFilename(title: string): string
//   commitRename(row, view: ViewConfig, newTitle: string, onChanged?): Promise<string | undefined>
//   commitMeta(row, id: string, value: unknown, onChanged?): Promise<boolean>  // false: not written
//   commitDelete(row, onChanged?): Promise<() => Promise<void>>   // the UNDO; a failed delete
//                                                                 // toasts and returns a no-op
//   createRow(opts: CreateRowOptions): Promise<Row>
//   RowWriteCtx = { config, basePath?, onChanged? } — the shared base of CreateRowOptions
// Every delete is immediate and pushes an undo toast; the returned undo is the same action.
import { stringify as yamlStringify } from 'yaml'
import type { BaseConfig, ViewConfig, Row } from '../../../core/src/bases/types'
import { placeholderFile } from '../../../core/src/bases/types'
import type { RowPlace } from '../../../core/src/bases/rowOps'
import { declaredDefaults } from '../../../core/src/bases/properties'
import { baseNameOf } from '../../../core/src/bases/baseFile'
import { fileBasename } from '../../../core/src/pathUtils'
import { propertyNoteFor } from '../../../core/src/fileKinds'
import { BASE_EXT, isBasePath } from '../../../core/src/bases/baseFile'
import { canWriteStoredRow, isNoteTask, isProblemRow, storedNote } from './taskWrite'
import { storedTitleColumn, writableKey } from './kanbanMeta'
import { parentOf, joinPath } from '../fileTreeOps'
import { flushBeforeMove, flushEditorsAtOrUnder, flushSidecarsAtOrUnder } from '../editorRegistry'
import { moveOpen } from '../pendingMoves'
import { isTaken } from '../treeStore'
import { announceRename } from '../renameUndo'
import { moveUndo, newUndoId } from '../treeUndo'
import type { MovedLinks } from '../../../core/src/linkFollow'
import { api } from '../api'
import { pushFailureToast } from '../ui/toastStore'
import { pushUndoToast } from '../undoToast'
import { trackWrite, writeLost } from '../writesUnderWay'

export type RowWriteCtx = {
    config: BaseConfig
    basePath?: string
    onChanged?: () => void
}

/** Make a title safe as a filename: strip path/YAML-hostile chars, collapse whitespace. */
export function safeFilename(title: string): string {
    const s = title
        .replace(/[\\/:*?"<>|#[\]]/g, '-')
        .replace(/\s+/g, ' ')
        .replace(/^\.+/, '')
        .trim()
    return s.slice(0, 120) || 'Untitled'
}

/** The extension a rename keeps: `.md` for a note, the file's own for an attachment
 *  (`.png`, `.pdf`), and `.base.jsonl` whole for a base. */
function extOf(path: string): string {
    if (isBasePath(path)) return BASE_EXT
    const name = path.slice(path.lastIndexOf('/') + 1)
    const dot = name.lastIndexOf('.')
    return dot > 0 ? name.slice(dot) : ''
}

/** A typed title that already ends in the file's extension (`photo.png` for an image whose
 *  name shows it) is not given it twice. */
function stripExt(title: string, path: string): string {
    const ext = extOf(path)
    return ext && ext !== '.md' && title.toLowerCase().endsWith(ext.toLowerCase())
        ? title.slice(0, -ext.length)
        : title
}

/** Returns the row's note path AFTER a successful rename (or the unchanged path when nothing
 *  moved), or `undefined` on failure — so a caller racing `open note` against a pending
 *  rename can wait on the real destination instead of dispatching the stale old path. */
export async function commitRename(
    row: Row,
    view: ViewConfig,
    newTitle: string,
    onChanged?: () => void,
): Promise<string | undefined> {
    // the note's own name is not the row's, nor that of a task in it
    if (isProblemRow(row) || isNoteTask(row)) return row.file.path
    const t = newTitle.trim()
    if (!t) return row.file.path
    if (canWriteStoredRow(row)) {
        const key = writableKey(storedTitleColumn(view.order ?? []))
        if (key === null) return row.file.path
        const note = { ...storedNote(row), [key]: t }
        try {
            await api.rowUpdate(row.file.path, row.index!, note, storedNote(row))
            onChanged?.()
            return row.file.path
        } catch (e) {
            pushFailureToast(`Rename failed: ${(e as Error).message}`, e)
            return undefined
        }
    }
    if (t === row.file.name) return row.file.path
    const dir = parentOf(row.file.path)
    const desired = `${dir ? dir + '/' : ''}${safeFilename(stripExt(t, row.file.path))}${extOf(row.file.path)}`
    if (desired === row.file.path) return row.file.path
    try {
        // refused before the tabs are told: one open on the note that has the name stays on it
        if (await isTaken(desired)) throw new Error(`${desired} already exists`)
        await flushBeforeMove(row.file.path)
        // made before the move is asked for, which it then follows like any other
        const undo = moveUndo(newUndoId(), row.file.path, true)
        let links: MovedLinks = { notes: [], left: [] }
        await moveOpen(row.file.path, desired, async () => (links = await api.move(row.file.path, desired)))
        announceRename(undo, links)
        onChanged?.()
        return desired
    } catch (e) {
        pushFailureToast(`Rename failed: ${(e as Error).message}`, e)
        return undefined
    }
}

/** Commit a single property's value for `row` — the ONE write helper shared by every row
 *  view's inline/modal editors. Owned rows write by index (the whole stored note, minus derived
 *  keys); note rows write/clear the frontmatter key directly.
 *
 *  Skips the write entirely when the normalized next value already matches what is stored, so
 *  an Escape that reverts a draft back to its original value does not round-trip an identical
 *  write to the server.
 *
 *  Resolves to false when the row does not hold the value: the write failed (and toasted), or
 *  this row takes none. */
export const commitMeta = (row: Row, id: string, value: unknown, onChanged?: () => void): Promise<boolean> =>
    trackWrite(writeMeta(row, id, value, onChanged)) // it may read the note first, which a quit has to wait for too

/** Whether `row` already has `value` in `key`; an empty value is an absent one. */
const sameValue = (row: Row, key: string, value: unknown): boolean =>
    JSON.stringify(value === '' ? null : (value ?? null)) ===
    JSON.stringify((row.note as Record<string, unknown>)[key] ?? null)

async function writeMeta(
    row: Row,
    id: string,
    value: unknown,
    onChanged?: () => void,
): Promise<boolean> {
    // its properties are the problem's or the task's, not the note's
    if (isProblemRow(row) || isNoteTask(row)) return false
    const key = writableKey(id)
    if (key === null) return false
    if (sameValue(row, key, value)) return true // unchanged — no write
    const next = value === '' ? null : (value ?? null)
    try {
        if (canWriteStoredRow(row)) {
            const note = { ...storedNote(row) }
            if (next === null) delete note[key]
            else note[key] = next
            await api.rowUpdate(row.file.path, row.index!, note, storedNote(row))
        } else {
            // An image's or PDF's properties live in its companion note, made on the first
            // write; a file with no property note (a drawing, a sheet, a base) takes none.
            const target = propertyNoteFor(row.file.path)
            if (target === null) return false
            const existing =
                target === row.file.path
                    ? ''
                    : await api.read(target).then(
                          t => t,
                          () => null,
                      )
            if (existing === null) {
                if (next === null) return true
                await api.write(target, `---\n${yamlStringify({ [key]: next })}---\n`)
            } else if (next === null) {
                await api.deleteProperty(target, key)
            } else {
                await api.setProperty(target, key, next)
            }
        }
        onChanged?.()
        return true
    } catch (e) {
        writeLost()
        pushFailureToast(`Save failed: ${(e as Error).message}`, e)
        return false
    }
}

/** The writes one open editor makes to one row, run in order, each built on the row as the ones
 *  before it left it. The editor's own copy of the row is stale until a refetch: writing from it
 *  moves a path that is gone, or rewrites a stored row without the previous edit.
 *  `row` is the latest row from the server; `titleCol` is the stored column a title lives in. */
export function createRowWriter(opts: {
    row: () => Row
    titleCol: string
    rename: (row: Row, title: string) => Promise<string | undefined>
    setMeta: (row: Row, id: string, value: unknown) => Promise<unknown> | void
}) {
    let written: Row | undefined
    let seen: Row | undefined // the server row the last write started beside
    let pending = 0
    let queue: Promise<unknown> = Promise.resolve()

    const run = (step: (r: Row) => Promise<Row> | Row): Promise<Row> => {
        const chained = pending++ > 0
        const next = queue.then(async () => {
            const server = opts.row()
            const base =
                written && (chained || server === seen) ? written : server
            seen = server
            try {
                return (written = await step(base))
            } finally {
                pending--
            }
        })
        queue = next.catch(() => {})
        return trackWrite(next)
    }

    const without = (r: Row, key: string) => r.derived?.filter(k => k !== key)

    return {
        run,
        /** A title the row already has writes nothing, so a second commit of one title is one move. */
        rename: (newTitle: string): Promise<Row> =>
            run(async r => {
                const title = newTitle.trim()
                const stored = canWriteStoredRow(r)
                const key = stored ? writableKey(opts.titleCol) : null
                const current = stored
                    ? String((key && (r.note as Record<string, unknown>)[key]) ?? '')
                    : r.file.name
                if (!title || title === current) return r
                const path = await opts.rename(r, title)
                if (path === undefined) return r // failed and toasted: nothing moved
                if (stored)
                    return key
                        ? { ...r, note: { ...r.note, [key]: title }, derived: without(r, key) }
                        : r
                if (path === r.file.path) return r
                const name = path.split('/').pop()?.replace(/\.md$/, '') ?? r.file.name
                return { ...r, file: { ...r.file, path, name, basename: name } }
            }),
        setMeta: (id: string, value: unknown): Promise<Row> =>
            run(async r => {
                // A value that did not land is not carried into the next write.
                if ((await opts.setMeta(r, id, value)) === false) return r
                const key = writableKey(id)
                // Nor is one the row already had: nothing was written, so a computed column stays computed.
                if (key === null || sameValue(r, key, value)) return r
                const note = { ...(r.note as Record<string, unknown>) }
                if (value === null || value === undefined || value === '') delete note[key]
                else note[key] = value
                // An edited computed column is a stored one from here on.
                return { ...r, note: note as Row['note'], derived: without(r, key) }
            }),
    }
}

/** Delete this row at once and offer an undo toast. A stored row goes by index (undo re-creates
 *  it); a note row goes to the trash after flushing any pending editor/sidecar write (undo
 *  restores it). Returns the undo, so a caller can offer its own affordance; on failure it
 *  toasts and returns a no-op. */
export async function commitDelete(
    row: Row,
    onChanged?: () => void,
    /** Names a STORED row in the toast (`deleted <title>`); default `deleted row`. */
    title?: string,
): Promise<() => Promise<void>> {
    if (isProblemRow(row) || isNoteTask(row)) return async () => {} // never trash the note a problem or a task is in
    const path = row.file.path
    const fail = (e: unknown): (() => Promise<void>) => {
        pushFailureToast(`Delete failed: ${(e as Error).message}`, e)
        return async () => {}
    }
    let undo: () => Promise<void>
    let message: string
    if (canWriteStoredRow(row)) {
        const note = storedNote(row)
        let place: RowPlace
        try {
            place = await api.rowDelete(path, row.index!, note)
        } catch (e) {
            return fail(e)
        }
        undo = async () => {
            await api.rowRestore(path, note, place)
            onChanged?.()
        }
        message = title === undefined ? 'deleted row' : `deleted ${title}`
    } else {
        const name = row.file.name
        let trashPath: string
        try {
            await Promise.all([
                flushEditorsAtOrUnder(path),
                flushSidecarsAtOrUnder(path),
            ])
            trashPath = (await api.del(path)).trashPath
        } catch (e) {
            return fail(e)
        }
        undo = async () => {
            await api.restore(trashPath, path)
            onChanged?.()
        }
        message = `deleted ${name}`
    }
    onChanged?.()
    pushUndoToast(message, undo)
    return undo
}

/** Where a new NOTE row lands when the caller names no folder: the base's own directory, or —
 *  for a base file at the vault root — a folder named after it. Same fallback as KanbanView's
 *  `boardFolder()` for a source with no rows yet. */
function defaultFolder(basePath: string): string {
    return parentOf(basePath) || baseNameOf(basePath)
}

/** Write `contents` to the first free `<folder>/<name>[ N].md`. `writeChecked` against an empty
 *  base text only succeeds when nothing is there yet, so a second `Untitled` never overwrites the
 *  first. */
async function writeFreshNote(
    folder: string,
    name: string,
    contents: string,
): Promise<string> {
    for (let n = 1; n < 500; n++) {
        const path = joinPath(folder, n === 1 ? `${name}.md` : `${name} ${n}.md`)
        const res = await api.writeChecked(path, contents, '', { fresh: true })
        if (!res.conflict) return path
    }
    throw new Error(`no free name for ${name} in ${folder || 'the vault root'}`)
}

export type CreateRowOptions = RowWriteCtx & {
    basePath: string
    /** True when the base owns its rows (no `source:` — a new row is a row in the base file's own
     *  body, not a note). */
    ownsRows: boolean
    /** Extra properties merged over the base's declared defaults — a map pin's lat/lng. */
    note?: Record<string, unknown>
    /** Folder a new NOTE row is written into (ignored for owned rows). Defaults to the base's
     *  own folder; a caller that knows where its rows live (MapView, from an existing row)
     *  passes that, so the new note lands beside its siblings. */
    folder?: string
}

/** Create ONE row — the single create path behind the bar's `+` and the map's `Add pin`.
 *  An owned row is appended to the base file's own table; a note row is a new `Untitled` note.
 *  Returns the prospective Row (a note row's real path; an owned row's `index` is unknown until
 *  a refetch, so it is left unset). Throws on failure — the caller owns the toast. */
export async function createRow(opts: CreateRowOptions): Promise<Row> {
    const front = { ...declaredDefaults(opts.config), ...(opts.note ?? {}) }
    if (opts.ownsRows) {
        await api.rowCreate(opts.basePath, front)
        opts.onChanged?.()
        return {
            file: { ...placeholderFile('', opts.basePath) },
            note: front,
            formula: {},
        }
    }
    const name = safeFilename('Untitled')
    const path = await writeFreshNote(
        opts.folder ?? defaultFolder(opts.basePath),
        name,
        `---\n${yamlStringify(front)}---\n`,
    )
    opts.onChanged?.()
    return { file: placeholderFile(fileBasename(path), path), note: front, formula: {} }
}
