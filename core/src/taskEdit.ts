// Pure task LINE editing: rewrite a task's description/dates/priority in place, and find a
// task's BLOCK (the line plus any deeper-indented continuation/sub-task lines) for delete and
// move. Split out of tasks.ts (rather than added there) so the frontend can value-import these
// without dragging tasks.ts's fileAccess -> files.ts (node:fs/node:path) into the WebView
// bundle — same reasoning as taskFields.ts/taskReorder.ts/taskParse.ts (see their headers).
//
// `POST /tasks/update`/`/tasks/delete`/`/tasks/move` (core/src/server.ts) are the write-back
// seam for these; `app/src/bases/taskEdit.ts` is the frontend seam that calls those routes.
import type { Priority } from './tasks'
import { createError } from './error'
import { TASK_LINE, readFields } from './taskParse'
import { parseFields, formatDateField, DATE_KEYS } from './taskFields'
import { readFences } from './codeFences'
import { collectBlock, endWithCode, leadingWidth } from './taskReorder'
import { COMMENT_TOKEN, carryComments, commentTokens, editAroundComments } from './noteComments'

export type TaskPatch = {
    description?: string
    due?: string | null
    scheduled?: string | null
    start?: string | null
    priority?: Priority | null
}

const PRIORITY_BRACKET: Record<Exclude<Priority, 'none'>, string> = {
    highest: '[highest]',
    high: '[high]',
    medium: '[medium]',
    low: '[low]',
    lowest: '[lowest]',
}

/**
 * Rewrite one task line's description and/or `due`/`scheduled`/`start`/priority fields,
 * keeping the checkbox char, indentation, tags, and every OTHER bracket field (`done`,
 * `created`, `cancelled`, `every <rule>`) untouched. `patch.due`/`scheduled`/`start`/`priority`
 * set to `null` removes that field; `undefined` (the key simply absent) leaves it as-is.
 * `patch.description` replaces the description text (tags stay, same as parseFields.rest);
 * omitted leaves it as-is. The caller sees a description without its comments, so comments are
 * carried over to the new text. Fields are re-emitted in the canonical order
 * `taskMigrate.ts` already uses (dates due/scheduled/start/done/created/cancelled, then
 * priority, then recurrence) so re-editing a line repeatedly is idempotent in layout, not just
 * content. Throws `"not a task line"` if given a non-task line, matching setTaskLineDate/
 * setTaskLineStatus in tasks.ts.
 */
export function updateTaskLineFields(line: string, patch: TaskPatch): string {
    const cr = line.endsWith('\r') ? '\r' : ''
    const bare = cr ? line.slice(0, -1) : line
    const m = TASK_LINE.exec(bare)
    if (!m) throw createError('EINVAL', 'not a task line', 400)
    const [, indent, statusChar, body] = m
    const written = patch.description?.trim()
    const description = written === readFields(body).rest ? undefined : written
    const update = (carry: Carry) => editAroundComments(body, b => updateBody(b, { ...patch, description }, carry))
    let newBody = update(carryComments)
    if (description !== undefined) {
        // A lone %% or an open code span in the new words takes the marks of a comment after it: the
        // comments then go first.
        const left = commentTokens(newBody).map(t => newBody.slice(t.from, t.to))
        const kept = commentTokens(body).every(c => {
            const i = left.indexOf(body.slice(c.from, c.to))
            return i !== -1 && left.splice(i, 1)
        })
        if (!kept) newBody = update((old, next) => [...(old.match(COMMENT_TOKEN) ?? []), next].join(' '))
    }
    return `${indent}- [${statusChar}] ${newBody}${cr}`
}

type Carry = (old: string, next: string) => string

/** The new body for `patch`. `body` holds its comments as tokens, and `carry` puts them in a new description. */
function updateBody(body: string, patch: TaskPatch, carry: Carry): string {
    const fields = parseFields(body)
    const description =
        patch.description === undefined ? fields.rest : carry(fields.rest, patch.description)

    const dates = { ...fields.dates }
    for (const key of ['due', 'scheduled', 'start'] as const) {
        if (!(key in patch)) continue
        const value = patch[key]
        if (value === null || value === undefined) delete dates[key]
        else dates[key] = value
    }

    const priority =
        'priority' in patch ? (patch.priority ?? undefined) : fields.priority

    const parts: string[] = [description]
    for (const key of DATE_KEYS) {
        const iso = dates[key]
        if (iso) parts.push(formatDateField(key, iso))
    }
    if (priority && priority !== 'none') parts.push(PRIORITY_BRACKET[priority])
    if (fields.recurrence) parts.push(`[${fields.recurrence}]`)

    return parts
        .filter(p => p.length > 0)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
}

export { leadingWidth }

/** `content`, once its line `line` is known to read `raw`: the text of the task the caller means, without its
 *  line ending. 409 when it reads something else by now. With no `raw`, whatever the line reads. */
export function checkTaskLine(content: string, line: number, raw?: string): string {
    if (raw !== undefined && content.split(/\r?\n/)[line] !== raw)
        throw createError('ECONFLICT', 'the task was changed since', 409)
    return content
}

/**
 * The line range `[start, end)` of the task ITEM at `lines[start]`: the head line plus what
 * `collectBlock` (taskReorder.ts) keeps under it, never a sibling: the deeper-indented non-blank
 * lines, a child's code block whole, and code it holds under a blank line. A line that is not a task takes only those
 * deeper-indented lines.
 */
export function taskItemRange(
    lines: string[],
    start: number,
): { start: number; end: number } {
    const fences = readFences(lines)
    const item = collectBlock(lines, start, fences).items[0]
    if (item) return { start, end: endWithCode(lines, start, start + item.lines.length, fences) }
    const baseIndent = leadingWidth(lines[start])
    let end = start + 1
    while (
        end < lines.length &&
        lines[end].trim() !== '' &&
        leadingWidth(lines[end]) > baseIndent
    ) {
        end++
    }
    return { start, end }
}

/**
 * Remove the task item at `line` (head + its indented continuation, via `taskItemRange`) from
 * `content`. Returns the rewritten content and the removed lines (without their EOLs) — the
 * latter is what `POST /tasks/move` re-appends to the destination note. `line` out of range
 * throws (callers map this onto `EINVAL`, same as the other task routes).
 */
export function removeTaskItem(
    content: string,
    line: number,
): { content: string; removed: string[] } {
    const eol = content.includes('\r\n') ? '\r\n' : '\n'
    const lines = content.split(/\r?\n/)
    if (line < 0 || line >= lines.length) throw createError('EINVAL', 'line out of range', 400)
    const { start, end } = taskItemRange(lines, line)
    const removed = lines.slice(start, end)
    const rest = [...lines.slice(0, start), ...lines.slice(end)]
    return { content: rest.join(eol), removed }
}
