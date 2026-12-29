// The task write seam BaseView hands down to every row-based view: ONE pair of handlers (toggle
// + status menu) plus the bar's "+ task", deciding by which handle the ROW carries — `note.line`
// (a scanned checkbox line in another note → `setNoteTask`) or `row.index` (a row stored in
// the base file's own table → POST /row/update). Every collaborator is INJECTED, so this module
// imports no framework runtime and no `api`, and a test can drive it with fakes.
//
// BOTH HANDLES COME FROM THE ROW, never `editPath()`: `Row.index` is minted next to the
// `file.path` it indexes into, and a `source: base` view holds rows whose index belongs to the
// REFERENCED base. Pairing that index with the open base would overwrite the wrong row. There is
// deliberately no fallback. Per ROW too: a row that fails `canWriteStoredRow` gets no write at all
// (an undefined index serialises to an APPEND on update and `splice(0,1)` on delete).
import type {
    BaseConfig,
    Row,
    ViewConfig,
} from '../../../core/src/bases/types'
import { statusFromChar } from '../../../core/src/taskReorder'
import {
    canWriteStoredRow,
    isProblemRow,
    setStoredTaskStatus,
    STATUS_KEYS,
    storedNote,
    toggleStoredTask,
    type StoredTask,
    type StoredTaskWrite,
} from './taskWrite'
import {
    newTaskVisible,
    prospectiveLineTaskRow,
    prospectiveStoredTaskRow,
} from './taskScope'

export type TaskWriteDeps = {
    api: {
        rowUpdate: (path: string, index: number, note: StoredTask, was: StoredTask, sets?: readonly string[]) => Promise<unknown>
        rowUpdateMany: (
            path: string,
            updates: ({ index: number; note: StoredTask; was: StoredTask; sets?: readonly string[] } | { index: null; note: StoredTask; after?: number })[],
        ) => Promise<unknown>
        rowCreate: (path: string, note: Record<string, unknown>) => Promise<unknown>
    }
    /** Puts the box of a task that lives in a note to `char`, or flips it with none, on the task
     *  the row shows (taskCancel.ts's `setNoteTaskStatus`). */
    setNoteTask: (row: Row, char?: string) => Promise<unknown>
    appendTaskLine: (file: string, text: string) => Promise<string>
    /** Opens the shared status menu; calls `pick` with the chosen BOX CHAR. */
    openStatusMenu: (x: number, y: number, current: string, pick: (char: string) => void) => void
    toast: (message: string) => void
    /** Says a refused write; `toast` when absent. */
    failureToast?: (message: string, err: unknown) => void
    /** Cancels a task and resolves to its undo, for a view a cancelled task leaves. With it, `-`
     *  from the status menu raises an undo toast; absent, a cancel is written like any status. */
    cancel?: (row: Row) => Promise<() => Promise<void>>
    undoToast?: (message: string, undo: () => Promise<void>) => void
    refetchAll: () => unknown
    refetchRows: () => unknown
    today: () => string
    editPath: () => string | undefined
    config: () => BaseConfig | undefined
    view: () => ViewConfig | undefined
    ownsRows: () => boolean
    /** Rows currently loaded — only seeds the prospective row's index for the scope check. */
    rowCount: () => number
}

export type TaskWrites = {
    toggleTaskRow: (row: Row, e: Event) => void
    setTaskRowStatus: (row: Row, e: MouseEvent) => void
    /** `toggleTaskRow` without the click that asked for it. */
    toggleTask: (row: Row) => void
    /** Put `row`'s box to `char`, for a view that opens its own status menu. */
    setTaskChar: (row: Row, char: string) => void
    /** Rewrite a stored row, and append the recurrence the write spawned. `sets`: see `saveStoredTask`. */
    writeStored: (target: StoredTarget, write: StoredTaskWrite, sets?: readonly string[]) => void
    addTask: () => Promise<void>
    writeFailed: (what: string) => (err: unknown) => void
}

/** Which stored row a write goes to: its file, its place, and what it read there. */
export type StoredTarget = { path: string; index: number; was: StoredTask }

export function storedTarget(row: Row): StoredTarget | null {
    const path = row.file.path
    const index = row.index
    if (!path || index === undefined || !canWriteStoredRow(row)) return null
    return { path, index, was: storedNote(row) }
}

/** Rewrite a stored row and append the next occurrence it spawned, as one write. `sets` names the fields the
 *  person chose, written even where the row already shows them so: the row may have changed since it was read.
 *  Without it, a field that is as it was shown is left as the file has it. */
export function saveStoredTask(
    api: Pick<TaskWriteDeps['api'], 'rowUpdate' | 'rowUpdateMany'>,
    { path, index, was }: StoredTarget,
    { note, next }: StoredTaskWrite,
    sets?: readonly string[],
): Promise<unknown> {
    return next
        ? api.rowUpdateMany(path, [{ index, note, was, sets }, { index: null, note: next, after: index }])
        : api.rowUpdate(path, index, note, was, sets)
}

export function createTaskWrites(deps: TaskWriteDeps): TaskWrites {
    // A rejected write must be LEGIBLE: `httpTransport` throws on `!res.ok`, and an unhandled
    // rejection is a checkbox that flicks back with no explanation.
    const writeFailed = (what: string) => (err: unknown) => {
        const message = `Could not ${what}: ${err instanceof Error ? err.message : String(err)}`
        if (deps.failureToast) deps.failureToast(message, err)
        else deps.toast(message)
    }

    // Rewrite the row, then APPEND a spawned recurrence if the write produced one (appended, not
    // inserted: a base's rows carry their own sort). Both in ONE write, so a repeating task is never
    // left resolved with no next occurrence.
    const writeStored = (target: StoredTarget, write: StoredTaskWrite, sets?: readonly string[]) => {
        void saveStoredTask(deps.api, target, write, sets)
            .catch(writeFailed('save the task'))
            .finally(() => void deps.refetchAll())
    }

    // A task LINE lives in ANOTHER note, so the base file is untouched and its parse is still
    // good — rows alone. The stored branch writes the base file itself and keeps the document
    // refetch (an own-rows view reads its rows OUT of the document).
    const writeLine = (row: Row, what: string, char?: string) =>
        void deps
            .setNoteTask(row, char)
            .catch(writeFailed(what))
            .finally(() => void deps.refetchRows())

    const toggleTask = (row: Row) => {
        if (isProblemRow(row)) return
        if (typeof row.note.line === 'number') return writeLine(row, 'save the task')
        const target = storedTarget(row)
        if (!target) return
        writeStored(target, toggleStoredTask(row, deps.today()), STATUS_KEYS)
    }
    const toggleTaskRow = (row: Row, e: Event) => {
        e.stopPropagation()
        toggleTask(row)
    }

    const cancelTask = (row: Row, cancel: NonNullable<TaskWriteDeps['cancel']>) => {
        const refetch = typeof row.note.line === 'number' ? deps.refetchRows : deps.refetchAll
        void cancel(row)
            .then(undo =>
                deps.undoToast?.(`cancelled ${String(row.note.description || row.file.name)}`, () =>
                    undo().finally(() => void refetch()),
                ),
            )
            .catch(writeFailed('set the status'))
            .finally(() => void refetch())
    }

    // The menu hands back a BOX CHAR; `setStoredTaskStatus` takes a status NAME, bridged by
    // `statusFromChar` (core/src/taskReorder — core/src/tasks would drag `node:fs` into the WebView).
    const setTaskChar = (row: Row, char: string) => {
        if (isProblemRow(row)) return
        const line = row.note.line
        if (char === '-' && deps.cancel && (typeof line === 'number' || storedTarget(row)))
            return cancelTask(row, deps.cancel)
        if (typeof line === 'number') return writeLine(row, 'set the status', char)
        const target = storedTarget(row)
        if (!target) return
        writeStored(target, setStoredTaskStatus(row, statusFromChar(char), deps.today()), STATUS_KEYS)
    }
    const setTaskRowStatus = (row: Row, e: MouseEvent) => {
        e.preventDefault()
        e.stopPropagation() // don't also open the pane's context menu underneath
        if (isProblemRow(row)) return
        if (typeof row.note.line !== 'number' && !storedTarget(row)) return
        const cur = String(row.note.statusChar ?? ' ') || ' '
        deps.openStatusMenu(e.clientX, e.clientY, cur, char => setTaskChar(row, char))
    }

    // "+ task" writes to the destination the view's ORIGIN names: a self-owned base gets a ROW,
    // a sourced one a checkbox LINE appended to its declared `taskFile`. A sourced view naming
    // no `taskFile` has nowhere to write and does nothing rather than guess a file.
    const addTask = async () => {
        const path = deps.editPath()
        const cfg = deps.config()
        const view = deps.view()
        let prospective: Row | null = null
        let dest = ''
        let wroteBaseFile = false
        if (deps.ownsRows()) {
            if (!path) return
            const note = { description: 'New task', status: 'todo' }
            dest = path
            prospective = prospectiveStoredTaskRow(path, note, deps.rowCount())
            await deps.api.rowCreate(path, note)
            wroteBaseFile = true
        } else {
            const file = view?.taskFile
            if (!file) return
            dest = await deps.appendTaskLine(file, 'New task')
            prospective = prospectiveLineTaskRow(dest, 'New task')
        }
        // The write happened; this only says where it went. A task that cannot match this
        // view's filters is invisible HERE, not lost — name the file it landed in.
        if (cfg && prospective && !newTaskVisible(cfg, prospective))
            deps.toast(
                `Added to ${dest} — it does not match this view's filters, so it will not appear here`,
            )
        if (wroteBaseFile) await deps.refetchAll()
        else await deps.refetchRows()
    }

    return {
        toggleTaskRow,
        setTaskRowStatus,
        toggleTask,
        setTaskChar,
        writeStored,
        addTask,
        writeFailed,
    }
}
