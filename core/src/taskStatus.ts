// The pure write-backs for a checkbox line's status and dates: toggle it, set it to one status, move
// one date, and the whole-note edit behind `POST /tasks/toggle`. No runtime IO, so the frontend can
// work out what a status write does to a note (app/src/bases/taskCancel.ts puts one back) without
// pulling in tasks.ts's fileAccess -> files.ts. Re-exported from ./tasks.
import { reorderTaskBlocks, isResolvedStatus, statusFromChar } from './taskReorder'
import { AppError, createError } from './error'
import { formatDateField, advanceDateByRecurrence, type FieldKey } from './taskFields'
import { TASK_LINE, parseTaskLine } from './taskParse'
import { editAroundComments } from './noteComments'

export type DateField = FieldKey

// Advance every schedulable date field present in a task body by one recurrence
// period. Returns the rewritten body plus a flag for whether any date was actually
// advanced — used to skip spawning a useless next occurrence when the recurring task
// has no reference date (Obsidian only rolls a recurrence that carries a date).
function advanceRecurringBody(
    body: string,
    rule: string,
): { body: string; advanced: boolean } {
    let advanced = false
    const out = editAroundComments(body, b => {
        let out = b
        // Only the schedulable dates roll forward — done/created/cancelled never recur.
        for (const key of ['due', 'scheduled', 'start'] as const) {
            const re = new RegExp(`\\[${key} (\\d{4}-\\d{2}-\\d{2})\\]`)
            const m = re.exec(out)
            if (m) {
                const next = advanceDateByRecurrence(m[1], rule)
                if (next) {
                    out = out.replace(m[0], formatDateField(key, next))
                    advanced = true
                }
            }
        }
        return out
    })
    return { body: out, advanced }
}

// A done date in either spelling: `[done 2026-09-08]` (what every writer emits) or a stale
// `✅ 2026-09-08`. The emoji arm is a CLEANUP path, not a read path — nothing in this module
// reads `✅` as a date any more, but a line can still carry one a user typed by hand or that
// migration has not reached yet, and un-completing must clear whatever marker is on the line
// rather than leaving a task that says both "not done" and "done 2026-09-08".
// The bracket alternative carries the same two guards `FIELD_SCAN` (taskFields.ts) uses —
// `(?<!\[)` so the second `[` of a `[[done 2026-09-08]] wikilink never matches, `(?!\()` so
// `[done 2026-09-08](url)` (a markdown link) doesn't either — because without them this
// matches INSIDE a wikilink or link and corrupts it. The emoji alternative needs neither:
// `✅` never appears in link/wikilink syntax.
// `️?` — VARIATION SELECTOR-16. Most keyboards and phones emit `✅️`, not a bare `✅`, and
// without this stripDone left the marker behind: un-completing produced a `- [ ]` line still
// carrying a done date, which reads as both todo and done at once. Optional rather than
// required so both spellings match. It cannot over-match, because the emoji arm already
// requires a trailing date.
const DONE_SOURCE =
    '\\s*(?:✅\\uFE0F?\\s*\\d{4}-\\d{2}-\\d{2}|(?<!\\[)\\[done \\d{4}-\\d{2}-\\d{2}\\](?!\\())'
// Non-global, for `.test()` — a global regex's `.test()` advances `lastIndex` on every call,
// so reusing one shared global instance across calls would silently alternate right/wrong.
const DONE_ANY = new RegExp(DONE_SOURCE)
// Global, for `.replace()` only — strips EVERY marker on the line, not just the first, so a
// hand-edited line carrying both a stale `✅` and a `[done …]` loses both.
const DONE_ANY_ALL = new RegExp(DONE_SOURCE, 'g')

function stripDone(body: string): string {
    return editAroundComments(body, b => b.replace(DONE_ANY_ALL, '').trimEnd())
}

function withDone(body: string, today: string): string {
    let done = false
    editAroundComments(body, b => {
        done = DONE_ANY.test(b)
        return b
    })
    return done
        ? body.trimEnd()
        : `${body.trimEnd()} ${formatDateField('done', today)}`
}

/**
 * The open copy of a repeating task that takes over when `line` is resolved: same text, `due`,
 * `scheduled` and `start` moved forward one period, any done date dropped. Null when there is none
 * to write: not a task, no recurrence, no date that moves, or a line ALREADY done or cancelled
 * (whatever resolved it first wrote the next occurrence, and a second copy would double it).
 * The bullet is normalized to `-`; the copy carries no line ending.
 */
export function nextOccurrenceLine(line: string): string | null {
    const bare = line.endsWith('\r') ? line.slice(0, -1) : line
    const m = TASK_LINE.exec(bare)
    const task = m && parseTaskLine(bare, '', 0)
    if (!m || !task?.recurrence || isResolvedStatus(task.status)) return null
    const { body, advanced } = advanceRecurringBody(stripDone(m[3]), task.recurrence)
    return advanced ? `${m[1]}- [ ] ${body}` : null
}

// Shared by toggleTaskLine and setTaskLineStatus when a line becomes done or cancelled: the
// already-built `resolved` line with its CR reattached, under the next occurrence when `bare` (the
// CR-stripped line as it was) has one.
function spawnNextOccurrence(bare: string, cr: string, resolved: string): string {
    const next = nextOccurrenceLine(bare)
    return next === null ? `${resolved}${cr}` : `${next}${cr}\n${resolved}${cr}`
}

/**
 * Flip a task line between done and not-done.
 * - Completing: set the box to `x`; append `[done <today>]` unless a done-date is already
 *   present (either spelling). If the task carries a recurrence, a fresh NOT-done copy of
 *   the line (recurrence kept, due/scheduled/start dates advanced one period, no done date)
 *   is inserted ABOVE the completed one — matching the Obsidian Tasks plugin. The returned
 *   string then spans two lines. A cancelled task completes without a copy: cancelling it
 *   already wrote the next one.
 * - Un-completing: set the box to a space; strip any done-date signifier, either spelling.
 * The bullet is normalized to `-`. Throws if the line is not a task.
 */
export function toggleTaskLine(line: string, today: string): string {
    const cr = line.endsWith('\r') ? '\r' : ''
    const bare = cr ? line.slice(0, -1) : line
    const m = TASK_LINE.exec(bare)
    if (!m) throw createError('EINVAL', 'not a task line', 400)
    const [, indent, statusChar, body] = m
    const isDone = statusChar === 'x' || statusChar === 'X'
    if (isDone) {
        return `${indent}- [ ] ${stripDone(body)}${cr}`
    }
    const completed = `${indent}- [x] ${withDone(body, today)}`

    // Recurring task: spawn the next occurrence above the completed line. Each emitted
    // line keeps the original's trailing CR so CRLF files stay consistent. Skip when the
    // rule is unrecognized or there's no date to advance (nothing meaningful to roll).
    return spawnNextOccurrence(bare, cr, completed)
}

/**
 * Rewrite a single schedulable date field (`due`, `scheduled`, `start`) on a task line to a
 * new ISO date — the calendar's drag-to-reschedule write. Strips the bracket field currently
 * holding that value, wherever it sits on the line, then appends the bracket form with the new
 * date. A stale emoji date is NOT stripped: this module does not read one, so it cannot tell a
 * date from any other text, and eating characters it does not understand is how a description
 * loses content. A line carrying one therefore ends up with both until migration converts it.
 * Throws if the line is not a task.
 */
export function setTaskLineDate(
    line: string,
    field: DateField,
    iso: string,
): string {
    const cr = line.endsWith('\r') ? '\r' : ''
    const bare = cr ? line.slice(0, -1) : line
    const m = TASK_LINE.exec(bare)
    if (!m) throw createError('EINVAL', 'not a task line', 400)
    const [, indent, statusChar, body] = m
    // Same two guards as FIELD_SCAN/DONE_SOURCE: a wikilink or markdown link holding this
    // field's name must not be touched.
    const bracketRe = new RegExp(
        `\\s*(?<!\\[)\\[${field} \\d{4}-\\d{2}-\\d{2}\\](?!\\()`,
    )
    const stripped = editAroundComments(body, b => b.replace(bracketRe, '').trimEnd())
    return `${indent}- [${statusChar}] ${stripped} ${formatDateField(field, iso)}${cr}`
}

/**
 * Set a task line's checkbox to a SPECIFIC status char (`" "`, `"x"`, `"/"`, `"-"`, …),
 * rather than the binary flip `toggleTaskLine` does.
 * - Target `x`/`X` on a line that is already done: only the box char is set.
 * - Target `x`/`X` (done): same as completing in `toggleTaskLine` — append `[done <today>]`
 *   (unless a done date is already present, either spelling) and spawn the next occurrence
 *   of a recurring task above it.
 * - Target `-` (cancelled): set the box, strip any done date, and spawn the next occurrence of a
 *   recurring task above it, so cancelling one occurrence never ends the series. A line that was
 *   already done spawns nothing (its next occurrence is written).
 * - Any other target (todo/in-progress/…): set the box and strip any
 *   done-date signifier, either spelling (it's no longer done).
 * The bullet is normalized to `-`. Throws if the line is not a task.
 */
export function setTaskLineStatus(
    line: string,
    status: string,
    today: string,
): string {
    // TASK_LINE's `.` never matches a line terminator, so a control character (other than
    // tab, which it matches fine) written into the checkbox makes the line unparseable —
    // the task silently vanishes from task list / collectVaultTasks. Reject at the source
    // so every caller (CLI, POST /tasks/toggle) inherits the guard.
    const code = status.length === 1 ? status.charCodeAt(0) : -1
    if (code < 0 || (code < 0x20 && code !== 0x09) || code === 0x7f) {
        throw new AppError(
            'EINVAL',
            `invalid task status: ${JSON.stringify(status)}`,
        )
    }
    const cr = line.endsWith('\r') ? '\r' : ''
    const bare = cr ? line.slice(0, -1) : line
    const m = TASK_LINE.exec(bare)
    if (!m) throw createError('EINVAL', 'not a task line', 400)
    const [, indent, statusChar, body] = m
    const isDone = status === 'x' || status === 'X'
    if (isDone && (statusChar === 'x' || statusChar === 'X'))
        return `${indent}- [${status}] ${body}${cr}`
    if (!isDone) {
        const line = `${indent}- [${status}] ${stripDone(body)}`
        return statusFromChar(status) === 'cancelled'
            ? spawnNextOccurrence(bare, cr, line)
            : `${line}${cr}`
    }
    const completed = `${indent}- [${status}] ${withDone(body, today)}`

    return spawnNextOccurrence(bare, cr, completed)
}

/**
 * The whole `POST /tasks/toggle` edit as one pure step, shared by the HTTP server and the
 * in-process (iPad) backend: detect the file's EOL, range-check `line` (EINVAL 400), set the
 * exact `status` char when one is given (the status menu) or plain-toggle otherwise, and sink
 * resolved tasks via reorderTaskBlocks. CRLF files keep CRLF.
 */
export function applyTaskToggle(
    content: string,
    line: number,
    status: string | undefined | null,
    today: string,
): string {
    const eol = content.includes('\r\n') ? '\r\n' : '\n'
    const lines = content.split(/\r?\n/)
    if (line < 0 || line >= lines.length)
        throw createError('EINVAL', 'line out of range', 400)
    // toggleTaskLine / setTaskLineStatus may return TWO lines (recurrence: the next
    // occurrence is inserted above the resolved one, separated by "\n"). Splicing the
    // result back as a single array slot keeps that ordering after join(eol).
    lines[line] =
        status != null
            ? setTaskLineStatus(lines[line], status, today)
            : toggleTaskLine(lines[line], today)
    return reorderTaskBlocks(lines.join(eol))
}
