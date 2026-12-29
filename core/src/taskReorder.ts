// Pure task-status and task-block primitives, split out of tasks.ts so the FRONTEND
// (app/src/editor/taskFold.ts, app/src/bases/taskWrite.ts) can value-import them without
// dragging tasks.ts's fileAccess → files.ts (node:path / node:fs) into the WebView bundle.
// This module imports nothing with runtime IO: a type from tasks.ts (erased at build) and the
// import-free codeFences.ts.
import type { TaskStatus } from './tasks'
import { columnOf, readFences, type Fences } from './codeFences'

// `- `, `* `, or `+ ` bullet, then `[<one char>]`, then a space and the body. Mirrors
// tasks.ts's TASK_LINE — kept local here so this module stays IO-free (no tasks.ts runtime).
const TASK_LINE = /^(\s*)[-*+] \[(.)\] (.*)\r?$/

/** The TaskStatus a checkbox char means. Lives here rather than in tasks.ts so its inverse
 *  (`statusToChar`) can sit beside it AND both stay importable from the WebView bundle —
 *  `core/src/bases/taskRow.ts` needs the char for a task STORED as a base row, which never
 *  passed through a checkbox line at all. Re-exported from tasks.ts for existing importers. */
export function statusFromChar(c: string): TaskStatus {
    switch (c) {
        case ' ':
            return 'todo'
        case 'x':
        case 'X':
            return 'done'
        case '/':
            return 'in-progress'
        case '-':
            return 'cancelled'
        default:
            return 'other'
    }
}

/** The checkbox char a TaskStatus writes. The inverse of `statusFromChar` for the four
 *  canonical statuses; "other" has NO inverse (statusFromChar maps every unrecognised char
 *  onto it), so it falls back to the todo box and `status` stays the truth. */
export function statusToChar(status: TaskStatus | string): string {
    switch (status) {
        case 'done':
            return 'x'
        case 'in-progress':
            return '/'
        case 'cancelled':
            return '-'
        default:
            return ' '
    }
}

/** The TaskStatus of a checkbox line, or null when the line isn't a checkbox task. */
function taskStatusOf(line: string): TaskStatus | null {
    const m = TASK_LINE.exec(line)
    return m ? statusFromChar(m[2]) : null
}

/** A done ([x]/[X]) or cancelled ([-]) task is "resolved" — eligible to sink/archive. */
export function isResolvedStatus(status: TaskStatus): boolean {
    return status === 'done' || status === 'cancelled'
}

// A task "item" is a head task line plus any following lines indented deeper than it
// (sub-tasks / wrapped continuation). Grouping by item keeps a parent and its children
// together when we reorder or archive a block.
export interface TaskBlockItem {
    status: TaskStatus
    lines: string[]
}

export function leadingWidth(line: string): number {
    const m = /^[ \t]*/.exec(line)
    return m ? m[0].length : 0
}

// Split a contiguous run of task lines (starting at `lines[start]`, whose heads share the
// same base indent) into items. Returns the items and the index just past the block. A
// line joins the current item if it's deeper-indented than the head; a task line at the
// base indent starts a new item; anything else ends the block. A code block a child line opens
// joins the item whole, through its closing fence at any indent, so moving or removing the item
// never splits it. A fence nothing closes gets no such pass: its lines go by indent like any
// other, so a stray one never takes the rest of the note with it. `fences` is the note's
// `readFences`, computed when absent.
export function collectBlock(
    lines: string[],
    start: number,
    fences: Fences = readFences(lines),
): { items: TaskBlockItem[]; end: number } {
    const baseIndent = leadingWidth(lines[start])
    const items: TaskBlockItem[] = []
    let i = start
    while (i < lines.length) {
        const line = lines[i]
        const status = taskStatusOf(line)
        const indent = leadingWidth(line)
        const closer =
            items.length > 0 && indent > baseIndent ? (fences.closer.get(i) ?? -1) : -1
        if (closer >= 0) {
            items[items.length - 1].lines.push(...lines.slice(i, closer + 1))
            i = closer + 1
        } else if (status !== null && indent === baseIndent) {
            items.push({ status, lines: [line] })
            i++
        } else if (
            items.length > 0 &&
            indent > baseIndent &&
            line.trim() !== ''
        ) {
            items[items.length - 1].lines.push(line)
            i++
        } else {
            break
        }
    }
    return { items, end: i }
}

const ITEM_MARK = /^(?:[ \t]*>)*[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]+|$)/

/** Where the item at `lines[start]`, whose own lines end at `end`, ends when it goes: after the last
 *  code block it holds under a blank line, and the text right under that, else at `end`. Left behind, that code would read as code
 *  of something else, or as text, and could take in the tasks under it. A list item after the blank
 *  line stays, and so does the code in it. */
export function endWithCode(lines: string[], start: number, end: number, fences: Fences = readFences(lines)): number {
    const mark = ITEM_MARK.exec(lines[start])
    if (!mark || fences.code[start]) return end
    const column = columnOf(mark[0])
    let last = end
    for (let i = end; i < lines.length; i++) {
        if (!lines[i].trim()) continue
        const outside = !fences.code[i] || fences.closer.has(i)
        if (columnOf(/^[ \t]*/.exec(lines[i])![0]) < column) break
        if (outside && ITEM_MARK.test(lines[i])) break
        if (!outside || fences.closer.has(i) || (last > end && last === i)) last = i + 1
    }
    return last
}

/**
 * Sink resolved (done/cancelled) task items to the bottom of each contiguous task block,
 * preserving the relative order within the open and resolved groups (stable). Non-task
 * regions, fenced code included, pass through untouched. Pure and idempotent once sorted — keeps completed and
 * cancelled todos pinned to the bottom of their list automatically.
 */
export function reorderTaskBlocks(content: string): string {
    const eol = content.includes('\r\n') ? '\r\n' : '\n'
    const lines = content.split(/\r?\n/)
    return taskBlockOrder(lines).map(i => lines[i]).join(eol)
}

/** The order reorderTaskBlocks puts `lines` in: for each line of the result, its index in `lines`. */
export function taskBlockOrder(lines: string[]): number[] {
    const fences = readFences(lines)
    const out: number[] = []
    let i = 0
    while (i < lines.length) {
        if (fences.code[i] || taskStatusOf(lines[i]) === null) {
            out.push(i)
            i++
            continue
        }
        const { items, end } = collectBlock(lines, i, fences)
        const open: number[] = []
        const done: number[] = []
        for (const it of items)
            for (const _ of it.lines) (isResolvedStatus(it.status) ? done : open).push(i++)
        out.push(...open, ...done)
        i = end
    }
    return out
}
