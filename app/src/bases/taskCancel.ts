// Cancelling a task with a way back. A cancelled task leaves the calendar, so a misclick has nothing
// left there to click: the write hands back the function that undoes it.
//
// Undo puts the task back where it sat with the status it had, and takes away the next occurrence the
// cancel wrote for a repeating task. It works on the file as it is NOW, so an edit made in between
// stays, and it refuses (throws) when the cancelled task itself was changed since. The cancel and its
// undo are each ONE write of the whole text, refused when the file changed since it was read, so
// neither can land halfway or on top of another writer.
//
// Every other write to a task line in a note (a tick, an edit, a delete, a reschedule) finds its line
// and saves the same way, through `rewriteNoteTask`.
import { api } from '../api'
import { parseBaseFile } from '../../../core/src/bases/parse'
import { deleteRow, upsertRows } from '../../../core/src/bases/rowOps'
import type { Row } from '../../../core/src/bases/types'
import { neighboursOf, type TaskTwin } from '../../../core/src/taskParse'
import { readFences } from '../../../core/src/codeFences'
import { todayISO } from '../../../core/src/dates'
import { fileBasename } from '../../../core/src/pathUtils'
import { collectBlock, isResolvedStatus, taskBlockOrder } from '../../../core/src/taskReorder'
import { leadingWidth } from '../../../core/src/taskEdit'
import { applyTaskToggle, setTaskLineStatus } from '../../../core/src/taskStatus'
import { trackWrite } from '../writesUnderWay'
import { matchLines } from './lineMatch'
import { isProblemRow, setStoredTaskStatus, storedNote, type StoredTask } from './taskWrite'

const CHANGED = 'the task was changed since'
const CANCELLED = '-'
/** Another writer can land between the read and the write; past this many in a row, say so. */
const WRITE_TRIES = 5

/** What a cancel wrote: the text before and after it, where the task stood in `before`, and where it
 *  and the next occurrence stand in `after` (lines of a note, rows of a base). */
export type Cancelled = { before: string; after: string; from: number; at: number; next?: number }

/** Rewrite the file at `path` with what `edit` makes of its text, over again when another write got
 *  in between. Resolves to the last thing `edit` returned. */
export async function rewrite<T extends { after: string }>(path: string, edit: (text: string) => T): Promise<T> {
    for (let i = 0; i < WRITE_TRIES; i++) {
        const disk = await api.read(path)
        const done = edit(disk)
        if (!(await api.writeChecked(path, done.after, disk)).conflict) return done
    }
    throw new Error('the file is being written to, try again')
}

// ── A task line in a note ────────────────────────────────────────────────────

const splitLines = (text: string) => text.split(/\r?\n/)
const eolOf = (text: string) => (text.includes('\r\n') ? '\r\n' : '\n')

type Item = { start: number; lines: string[]; open: boolean }

/** The tasks of the list the task at `line` is in, itself included, each with the lines under it. */
function listOf(lines: string[], line: number): Item[] {
    const fences = readFences(lines)
    const itemsFrom = (start: number) => {
        let at = start
        return collectBlock(lines, start, fences).items.map(it => {
            const item = { start: at, lines: it.lines, open: !isResolvedStatus(it.status) }
            at += it.lines.length
            return item
        })
    }
    // Up to the blank line above, then down list by list to the one that holds the task.
    let i = line
    while (i > 0 && (lines[i - 1].trim() !== '' || fences.code[i - 1])) i--
    while (i < line) {
        const list = !fences.code[i] && leadingWidth(lines[i]) === leadingWidth(lines[line]) ? itemsFrom(i) : []
        if (list.some(it => it.start === line)) return list
        const last = list.at(-1)
        i = last ? last.start + last.lines.length : i + 1
    }
    return itemsFrom(line)
}

/** Each line as itself: `undefined` where it is only text quoted in a code block. */
function ownLines(lines: string[]): (string | undefined)[] {
    const { code } = readFences(lines)
    return lines.map((l, i) => (code[i] ? undefined : l))
}

/** The task at `line` with everything under it. */
const taskAt = (lines: string[], line: number, fences = readFences(lines)) =>
    collectBlock(lines, line, fences).items[0].lines

/** A cancel in a note also moves the lines of its lists: `moved` is where each line of `before` went. */
export type CancelledLine = Cancelled & { moved: number[] }

/** What a row says about its task's line: where it was, what it read, and which one it was of several
 *  that read the same. */
export type LinePick = { line: number; raw?: string; twin?: TaskTwin }

/** Where the task of `pick` stands in `text`. The task is the one
 *  line that reads as it did. A task that had twins is found by its place among them. Refused once
 *  the number that read the same changed, or the lines around that place did: one twin can go as
 *  another comes, and nothing says then which one it was. */
export function noteTaskLine(text: string, { line, raw, twin }: LinePick): number {
    if (raw === undefined) return line
    const lines = splitLines(text)
    const places = ownLines(lines).flatMap((l, i) => (l === raw ? [i] : []))
    if (places.length !== (twin?.of ?? 1)) throw new Error(CHANGED)
    const at = places[twin?.nth ?? 0]
    if (twin) {
        const { above, below } = neighboursOf(lines, at)
        if (above !== twin.above || below !== twin.below) throw new Error(CHANGED)
    }
    return at
}

/** The pick of the task at `line` of `text`, or undefined when that line is quoted in a code block. */
export function pickAt(text: string, line: number): LinePick | undefined {
    const lines = splitLines(text)
    const own = ownLines(lines)
    const raw = own[line]
    if (raw === undefined) return undefined
    const places = own.flatMap((l, i) => (l === raw ? [i] : []))
    if (places.length === 1) return { line, raw }
    return { line, raw, twin: { nth: places.indexOf(line), of: places.length, ...neighboursOf(lines, line) } }
}

/** The line `row` was made from. */
export const pickOf = (row: Row): LinePick => ({
    line: row.note.line as number,
    raw: typeof row.note.raw === 'string' ? row.note.raw.replace(/\r$/, '') : undefined,
    twin: row.twin,
})

/** Rewrite the note at `path` around the task of `pick`: `edit` gets the note and the
 *  line the task stands on now, since lines may have moved after the row was read. */
export const rewriteNoteTask = <T extends { after: string }>(
    path: string,
    pick: LinePick,
    edit: (text: string, at: number) => T,
): Promise<T> =>
    // the read comes before the write, and a quit has to wait for both
    trackWrite(rewrite(path, text => edit(text, noteTaskLine(text, pick))))

/** `text` with its line `at` put through `change`. Pure. */
export function changeLine(text: string, at: number, change: (line: string) => string): string {
    const lines = splitLines(text)
    lines[at] = change(lines[at] ?? '')
    return lines.join(eolOf(text))
}

/** Put the box of a task that lives in a note to `char`, or flip it with no `char`, as
 *  `POST /tasks/toggle` does, but only on the task `row` shows. */
export async function setNoteTaskStatus(row: Row, char?: string): Promise<void> {
    const today = todayISO()
    await rewriteNoteTask(row.file.path, pickOf(row), (text, at) => ({
        after: applyTaskToggle(text, at, char, today),
    }))
}

/** `text` with the task of `pick` cancelled, found as `noteTaskLine` finds it. Pure. */
export function cancelTaskLine(text: string, pick: LinePick, today: string): CancelledLine {
    const lines = splitLines(text)
    const at = noteTaskLine(text, pick)
    const written = splitLines(setTaskLineStatus(lines[at] ?? '', CANCELLED, today))
    lines.splice(at, 1, ...written)
    // The same sink `applyTaskToggle` does, kept as an order so both lines can be found after it.
    const order = taskBlockOrder(lines)
    const placed: number[] = []
    order.forEach((i, to) => (placed[i] = to))
    const extra = written.length - 1
    return {
        before: text,
        from: at,
        after: order.map(i => lines[i]).join(eolOf(text)),
        at: placed[at + extra],
        next: extra ? placed[at] : undefined,
        moved: placed.filter((_, i) => !(extra && i === at)),
    }
}

/** `disk` with the cancel taken back. Pure. Throws when the cancelled task is not in `disk` any more. */
export function uncancelTaskLine(disk: string, done: CancelledLine): string {
    if (disk === done.after) return done.before
    const old = splitLines(done.before)
    const after = splitLines(done.after)
    const lines = splitLines(disk)
    // Every line is followed by where it stands: another task can read exactly the same.
    const afterList = listOf(after, done.at)
    let now = followTasks(after, lines, afterList)
    for (const i of [done.at, done.next])
        if (i !== undefined && lostTwin(afterList.map(it => it.lines[0]), after, lines, after[i])) now[i] = undefined
    const next = done.next === undefined ? undefined : now[done.next]
    // Ticked, edited or written under since, the next occurrence is the person's own and stays.
    if (next !== undefined && taskAt(lines, next).length === 1) {
        lines.splice(next, 1)
        now = now.map(i => (i === next ? undefined : i !== undefined && i > next ? i - 1 : i))
    }
    const at = now[done.at]
    if (at === undefined || readFences(lines).code[at]) throw new Error(CHANGED)

    // A cancel that left the task where it was in its list only changed its box.
    const wasList = listOf(old, done.from)
    const placeIn = (list: Item[], line: number) => list.findIndex(it => it.start === line)
    const sunkTo = placeIn(afterList, done.at) - (done.next === undefined ? 0 : 1)
    if (sunkTo === placeIn(wasList, done.from)) {
        lines[at] = old[done.from]
        return lines.join(eolOf(disk))
    }

    // It otherwise moved the task down its own list, so it goes back up in that list: under the
    // open task it stood under, else over the one it stood over, else over the finished ones.
    const mine = taskAt(lines, at)
    const list = listOf(lines, at)
    const left = (it: Item) => list.find(l => l.open && l.start === now[done.moved[it.start]])
    const open = wasList.filter(it => it.open && it.start !== done.from)
    const above = firstOf(open.filter(it => it.start < done.from).reverse(), left)
    const below = above ? undefined : firstOf(open.filter(it => it.start > done.from), left)
    const to = above ? above.start + above.lines.length : (below ?? list.find(it => !it.open)!).start

    lines.splice(at, mine.length)
    lines.splice(to > at ? to - mine.length : to, 0, old[done.from], ...mine.slice(1))
    return lines.join(eolOf(disk))
}

const copies = (all: string[], words: string) => all.filter(l => l === words).length

/** Whether one of several copies in `list` is gone from `now`. Nothing says which one it was, so the one
 *  that is left is never written to. */
const lostTwin = (list: string[], was: string[], now: string[], words: string) =>
    copies(list, words) > 1 && copies(now, words) < copies(was, words)

/** Where each line of `after` is in `lines`. A write that ticks or cancels a task of `list` moves it past
 *  its neighbours, which can cost them their match; one that has no match is then the task of that same
 *  list with its words, when there is only one such before and now and it is no other line's match. */
function followTasks(after: string[], lines: string[], list: Item[]): (number | undefined)[] {
    const now = matchLines(after, lines)
    const known = firstOf(list, it => now[it.start])
    if (known === undefined || list.every(it => now[it.start] !== undefined)) return now
    // Each task's words with its line, or -1 for words that stand there twice.
    const byWords = (items: Item[]) => {
        const at = new Map<string, number>()
        for (const it of items) at.set(it.lines[0], at.has(it.lines[0]) ? -1 : it.start)
        return at
    }
    const nowAt = byWords(listOf(lines, known))
    for (const [words, was] of byWords(list)) {
        const to = nowAt.get(words) ?? -1
        if (was === -1 || to === -1 || now[was] !== undefined || now.includes(to)) continue
        // A twin that lost its match as well, in another list, could be the one that is left.
        if (after.some((l, i) => l === words && i !== was && now[i] === undefined)) continue
        now[was] = to
    }
    return now
}

function firstOf<T, R>(all: T[], pick: (it: T) => R | undefined): R | undefined {
    for (const it of all) {
        const found = pick(it)
        if (found !== undefined) return found
    }
}

// ── A task stored as a row of a base ─────────────────────────────────────────

const metaOf = (path: string) => ({ name: fileBasename(path), path })

/** A stored row's note as text two copies of it share, whatever order their columns are in. */
const rowText = (note: StoredTask) =>
    JSON.stringify(
        Object.entries(note)
            .filter(([, v]) => v !== undefined)
            .sort(([a], [b]) => (a < b ? -1 : 1)),
    )
const rowTexts = (text: string, path: string) => parseBaseFile(text, metaOf(path)).rows.map(r => rowText(r.note))

/** `text` with `row` cancelled. When the row at its place is another one now, the task is the one row
 *  that holds the same. Pure. */
export function cancelStoredRow(text: string, row: Row, today: string): Cancelled {
    const path = row.file.path
    const rows = rowTexts(text, path)
    const mine = rowText(storedNote(row))
    let at = row.index!
    if (rows[at] !== mine) {
        at = rows.indexOf(mine)
        if (at === -1 || at !== rows.lastIndexOf(mine)) throw new Error(CHANGED)
    }
    const write = setStoredTaskStatus(row, 'cancelled', today)
    const updates: Parameters<typeof upsertRows>[2] = [{ index: at, note: write.note }]
    if (write.next) updates.push({ index: null, note: write.next })
    return {
        before: text,
        after: upsertRows(text, metaOf(path), updates),
        from: at,
        at,
        next: write.next ? rows.length : undefined,
    }
}

/** `disk` with the cancel of a stored row taken back. Pure. Throws when that row is not in `disk` any
 *  more. */
export function uncancelStoredRow(disk: string, done: Cancelled, path: string, was: StoredTask): string {
    if (disk === done.after) return done.before
    const after = rowTexts(done.after, path)
    const rows = rowTexts(disk, path)
    const found = matchLines(after, rows)
    const now = (i: number) => (lostTwin(after, after, rows, after[i]) ? undefined : found[i])
    const at = now(done.at)
    if (at === undefined) throw new Error(CHANGED)
    const text = upsertRows(disk, metaOf(path), [{ index: at, note: was }])
    const next = done.next === undefined ? undefined : now(done.next)
    return next === undefined ? text : deleteRow(text, metaOf(path), next)
}

/** Cancel now; resolves to the function that puts the task back. A repeating task's next occurrence
 *  is written with the cancel and taken away with the undo. */
export async function cancelTaskUndoable(row: Row): Promise<() => Promise<void>> {
    if (isProblemRow(row)) throw new Error('task is not editable')
    const path = row.file.path
    const today = todayISO()
    if (typeof row.note.line === 'number') {
        const done = await rewrite(path, text => cancelTaskLine(text, pickOf(row), today))
        return () => rewrite(path, disk => ({ after: uncancelTaskLine(disk, done) })).then(() => {})
    }
    const was = storedNote(row)
    const done = await rewrite(path, text => cancelStoredRow(text, row, today))
    return () => rewrite(path, disk => ({ after: uncancelStoredRow(disk, done, path, was) })).then(() => {})
}
