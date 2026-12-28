// The write half of the task edit modal: which fields changed, the status / patch / move writes
// that follow, and an undoable delete. Framework-free (only `api` + the task write seams) so the
// branching between a task LINE and a STORED row is unit-tested without a DOM. Every write to a
// line finds it by the words the row holds, since the note may have changed under the open modal.
import { api } from '../api'
import type { Row } from '../../../core/src/bases/types'
import type { TaskStatus } from '../../../core/src/tasks'
import { statusFromChar, statusToChar } from '../../../core/src/taskReorder'
import { leadingWidth, removeTaskItem, updateTaskLineFields } from '../../../core/src/taskEdit'
import { applyTaskToggle } from '../../../core/src/taskStatus'
import { todayISO } from '../../../core/src/dates'
import { restoreRowAt } from './restoreRow'
import { isProblemRow, setStoredTaskStatus, storedNote } from './taskWrite'
import { saveStoredTask, storedTarget } from './baseTaskWrites'
import { changeLine, noteTaskLine, pickAt, pickOf, rewrite, rewriteNoteTask, type LinePick } from './taskCancel'
import {
    patchedNote,
    updateTask,
    deleteTask,
    moveTask,
    type TaskPatch,
    type TaskPriority,
} from './taskEdit'
import { clamp } from '../math'

// A Record over the union, so adding a priority to `TaskPriority` is a compile error here.
const PRIORITY_KEYS: Record<TaskPriority, true> = {
    highest: true,
    high: true,
    medium: true,
    low: true,
    lowest: true,
}
export const TASK_PRIORITIES = Object.keys(PRIORITY_KEYS) as TaskPriority[]

export type TaskEditFields = {
    description: string
    statusChar: string
    due: string | null
    scheduled: string | null
    priority: TaskPriority | null
    category: string
    destPath: string
}

function normPriority(v: unknown): TaskPriority | null {
    const s = typeof v === 'string' ? v : ''
    return s && s !== 'none' ? (s as TaskPriority) : null
}

const isLine = (row: Row) => typeof row.note.line === 'number'

/** The form's starting values, read off the row. */
export function initialTaskFields(
    row: Row,
    categoryField: string,
): TaskEditFields {
    const n = row.note
    return {
        description: String(n.description ?? ''),
        statusChar: isLine(row)
            ? String(n.statusChar ?? ' ')
            : statusToChar(String(n.status ?? 'todo') as TaskStatus),
        due: (n.due as string) || null,
        scheduled: (n.scheduled as string) || null,
        priority: normPriority(n.priority),
        category: (n[categoryField] as string) || '',
        destPath: row.file.path,
    }
}

/** Writes a stored row's changed fields and its new status as one write. The fields go in first, so
 *  the next occurrence of a repeating task carries them too. */
async function writeStoredStatus(
    row: Row,
    patch: TaskPatch,
    statusChar: string,
    opts: { categoryField: string },
): Promise<void> {
    const target = storedTarget(row)
    if (!target) throw new Error('task is not editable')
    const patched = { ...row, note: patchedNote(row, patch, opts), derived: [] }
    await saveStoredTask(api, target, setStoredTaskStatus(patched, statusFromChar(statusChar), todayISO()))
}

/** Move a line task to the note `to` names, and resolve to the row it is there. The route goes by
 *  line number, so the line is found just before, and it refuses a line that reads something else by then.
 *  `follow`: more is to be written to the task, so it has to be found where it lands. `moved` hears of
 *  the move before that, with a row no line reads like, so a task lost there is never guessed at. */
async function moveNoteTask(
    row: Row,
    to: string,
    follow: boolean,
    moved: (lost: Row) => void,
): Promise<Row> {
    const path = row.file.path
    const text = await api.read(path)
    const line = noteTaskLine(text, pickOf(row))
    const head = text.split(/\r?\n/)[line]
    const dest = await moveTask({ ...row, note: { ...row.note, line, raw: head } }, to)
    if (!follow) return row
    const lost = { ...row.note, raw: '\n' }
    moved({ ...row, twin: undefined, file: { ...row.file, path: dest }, note: lost })
    // The move appends the block, so its head is the last line with this text.
    const landed = dest === path ? text : await api.read(dest)
    const there = pickAt(landed, dest === path ? line : landed.split(/\r?\n/).lastIndexOf(head))
    if (!there) throw new Error('the moved task was not found')
    return { ...rowAt(row, there), file: { ...row.file, path: dest } }
}

/** `row` standing at `pick`. */
const rowAt = (row: Row, { line, raw, twin }: LinePick): Row => ({
    ...row,
    twin,
    note: { ...row.note, line, raw },
})

/** Where a save that failed partway left the row's task and what it had written by then, so the next
 *  save of the same row goes on from there. */
const leftAt = new WeakMap<Row, { task: Row; saved: TaskEditFields }>()

/** A line task's new fields, then its move, then its status. With no move the fields and status are
 *  one write. The fields go in before the move, so a move that ends badly has not lost them; the
 *  status goes on last: it reorders the note and may add a line. */
async function saveLineTask(
    row: Row,
    patch: TaskPatch,
    saved: TaskEditFields,
    next: TaskEditFields,
): Promise<void> {
    const status = next.statusChar === saved.statusChar ? undefined : next.statusChar
    const today = todayISO()
    let task = leftAt.get(row)?.task ?? row
    let fieldsOwed = Object.keys(patch).length > 0
    if (next.destPath !== saved.destPath) {
        const { statusChar, destPath } = saved
        if (fieldsOwed) {
            const done = await rewriteNoteTask(task.file.path, pickOf(task), (text, at) => ({
                after: changeLine(text, at, l => updateTaskLineFields(l, patch)),
                at,
            }))
            const there = pickAt(done.after, done.at)
            if (there) task = rowAt(task, there)
            leftAt.set(row, { task, saved: { ...next, statusChar, destPath } })
            fieldsOwed = false
        }
        task = await moveNoteTask(task, next.destPath, status !== undefined, lost =>
            leftAt.set(row, { task: lost, saved: { ...next, statusChar } }),
        )
        leftAt.set(row, { task, saved: { ...next, statusChar } })
    }
    if (fieldsOwed || status !== undefined)
        await rewriteNoteTask(task.file.path, pickOf(task), (text, at) => {
            const edited = fieldsOwed ? changeLine(text, at, l => updateTaskLineFields(l, patch)) : text
            return { after: status === undefined ? edited : applyTaskToggle(edited, at, status, today) }
        })
    leftAt.delete(row)
}

/** Write only what differs between `initial` and `next`. A stored row: one write of the
 *  whole row. A line task: the fields, the move, then the status. Rejects on a write failure; the
 *  caller toasts it, and the next save of the row writes what differs from what got through. */
export async function saveTaskEdit(
    row: Row,
    opened: TaskEditFields,
    next: TaskEditFields,
    opts: { categoryField: string },
): Promise<void> {
    if (isProblemRow(row)) throw new Error('task is not editable')
    const initial = leftAt.get(row)?.saved ?? opened
    const patch: TaskPatch = {}
    if (next.description !== initial.description)
        patch.description = next.description
    if (next.due !== initial.due) patch.due = next.due
    if (next.scheduled !== initial.scheduled) patch.scheduled = next.scheduled
    if (next.priority !== initial.priority) patch.priority = next.priority
    if (!isLine(row) && next.category !== initial.category)
        patch.category = next.category || null
    if (isLine(row)) return saveLineTask(row, patch, initial, next)
    if (next.statusChar !== initial.statusChar)
        return writeStoredStatus(row, patch, next.statusChar, opts)
    if (Object.keys(patch).length)
        await updateTask(row, patch, { categoryField: opts.categoryField })
}

/** Put a removed task block back into `content`, verbatim. `anchor` is the line that sat directly
 *  above the block at delete time: if it is still above `index` the block goes at `index`; if the
 *  note shifted and the anchor occurs exactly once, the block goes right after it; otherwise
 *  `index`, clamped to the note's current length (before a trailing newline's empty tail), so a
 *  note that shrank since the delete still gets the block back rather than an error. Whichever
 *  way `at` was chosen it then steps past any lines indented deeper than the block's own head:
 *  at delete time the line after the block was at or above the block's indent, so a deeper line
 *  now sitting there is new and belongs to the line above, not to the block. Pure. */
export function reinsertTaskBlock(
    content: string,
    block: string[],
    index: number,
    anchor?: string,
): string {
    const eol = content.includes('\r\n') ? '\r\n' : '\n'
    const lines = content.split(/\r?\n/)
    const max =
        lines.length > 1 && lines[lines.length - 1] === ''
            ? lines.length - 1
            : lines.length
    let at = clamp(index, 0, max)
    if (anchor !== undefined && lines[index - 1] !== anchor) {
        const first = lines.indexOf(anchor)
        if (first !== -1 && first === lines.lastIndexOf(anchor)) at = first + 1
    }
    const head = leadingWidth(block[0] ?? '')
    while (
        at < lines.length &&
        lines[at].trim() !== '' &&
        leadingWidth(lines[at]) > head
    )
        at++
    lines.splice(at, 0, ...block)
    return lines.join(eol)
}

/** Delete now; resolves to the function that puts the task back EXACTLY. A line task's whole
 *  block (the line and its sub-tasks, verbatim) is snapshotted from the note first and undo
 *  re-inserts it at its original line index. A stored row returns at its original index (the
 *  rows API appends, then `rowReorder` moves it up). */
export async function deleteTaskUndoable(
    row: Row,
): Promise<() => Promise<void>> {
    if (isProblemRow(row)) throw new Error('task is not editable')
    const path = row.file.path
    if (isLine(row)) {
        const { removed, at, anchor } = await rewriteNoteTask(
            path,
            pickOf(row),
            (before, at) => {
                const { content, removed } = removeTaskItem(before, at)
                return { after: content, removed, at, anchor: before.split(/\r?\n/)[at - 1] }
            },
        )
        return async () => {
            await rewrite(path, text => ({ after: reinsertTaskBlock(text, removed, at, anchor) }))
        }
    }
    const note = { ...storedNote(row) }
    const index = row.index!
    await deleteTask(row)
    return async () => {
        await restoreRowAt(path, note, index)
    }
}
