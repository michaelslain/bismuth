// core/src/calendarPlan.ts
// Planning tasks into the free time of a calendar: what is free, which events are planned blocks that may still
// be moved, and whether a proposed plan keeps to the rules. The rules live here and not in a prompt, so a plan
// that covers one of the person's events, or moves a block the person took over, is refused whole.
// Pure: no I/O. `bismuth calendar plan` (cli/src/commands/calendarPlan.ts) reads and writes around it.
import { addCategory, categoriesOf, eventsForRange, newId, type CalendarEvent } from './calendar'
import { legacyView } from './bases/parse'
import { readRecurrence } from './bases/recurrence'
import { addDaysISO } from './dates'
import { isRecord } from './isRecord'
import { advanceDateByRecurrence } from './taskFields'
import type { Task } from './taskParse'

/** The column that marks an event as a planned block; its value is the key of the task it is for. */
export const PLANNED_FOR = 'plannedFor'
/** The category a block gets when it is added. */
export const PLANNED_CATEGORY = 'planned'
/** The shortest block, and the shortest free slot worth listing. */
export const MIN_BLOCK_MINUTES = 15
/** How long an event without an end time is drawn, so how long it is taken to last. */
const OPEN_EVENT_MINUTES = 60
const DAY_MINUTES = 24 * 60
/** How long after its day a block is still remembered. */
const FORGET_DAYS = 60
/** A task's words are cut here where they are listed or become a title; its key goes by all of them. */
const MAX_TEXT = 200

/** What was planned, as it was left: `.daemon/calendar-plan.json`, by event id. */
export type PlanState = { v: 1; blocks: Record<string, PlannedBlock> }
export type PlannedBlock = {
    /** {@link calendarKey} of the calendar it was put in. */
    calendar: string
    /** The key and due date of the task it is for. */
    task: string
    due: string
    /** Hash of the task's words, which find it again in another note. */
    words: string
    /** {@link placedWords} of the task: a note that moves writes its addresses anew. */
    placed?: string
    /** Hash of its note's path, by which a session tells a task that is hidden from it from one that is done. */
    note: string
    /** {@link blockPrint} of the event as it was written. A block that prints otherwise was changed by the person. */
    print: string
    /** Set before the calendar is written and cleared after, so a write cut short is not read as a deleted block. */
    pending?: true
}

export type Span = { start: string; end: string }
export type PlanWindow = {
    /** Local date and time now. */
    today: string
    minute: number
    /** How many days from today on. */
    days: number
    hours: Span[]
    /** 0 = Sunday. */
    weekdays: number[]
    /** Minutes kept free before and after an event; none when absent. */
    gap?: number
}

export type PlanTask = {
    task: string
    text: string
    /** The file it stands in: a note, or a base that keeps tasks as rows. */
    note: string
    /** The link that opens that file. */
    link: string
    due: string
    start?: string
    scheduled?: string
    priority?: string
    recurrence?: string
    /** Its note is hidden from an ai that may read the calendar, so its block names neither. */
    private?: true
    /** {@link placedWords} of all its words. Not shown. */
    placed?: string
}

/** One line of a proposed plan. */
export type PlanEntry = { task: string; date: string; start: string; end: string }

// ── what the command is given ───────────────────────────────────────────────

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']

/** `mon-fri`, `sat,sun` or `mon-wed,sat` as day numbers, or undefined when it is not that. */
export function readWeekdays(raw: string): number[] | undefined {
    const out = new Set<number>()
    for (const part of raw.toLowerCase().split(',')) {
        const [a, b, more] = part.trim().split('-').map(d => WEEKDAYS.indexOf(d.trim().slice(0, 3)))
        if (a === undefined || a < 0 || b === -1 || more !== undefined) return undefined
        for (let d = a; ; d = (d + 1) % 7) {
            out.add(d)
            if (d === (b ?? a)) break
        }
    }
    return [...out].sort()
}

/** `09:00-12:00,13:00-18:00` as spans in order, or undefined when it is not that. */
export function readHours(raw: string): Span[] | undefined {
    const spans = raw.split(',').map(part => {
        const [start, end, more] = part.trim().split('-')
        return { start: start.trim().padStart(5, '0'), end: (end ?? '').trim().padStart(5, '0'), more }
    })
    if (spans.some(s => s.more !== undefined || !TIME_RE.test(s.start) || !TIME_RE.test(s.end) || s.start >= s.end))
        return undefined
    const sorted = spans.map(({ start, end }) => ({ start, end })).sort((a, b) => a.start.localeCompare(b.start))
    return sorted.some((s, i) => i > 0 && s.start < sorted[i - 1].end) ? undefined : sorted
}

// ── small pieces ────────────────────────────────────────────────────────────

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/
const toMinutes = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5))
/** An event's own time in minutes, read as loosely as the calendar draws it: `9:00` is nine o'clock. */
const eventTime = (time: unknown): number | undefined => {
    const m = /^\s*(\d{1,2}):(\d{1,2})/.exec(String(time ?? ''))
    return m && Number(m[1]) <= 24 && Number(m[2]) < 60 ? Math.min(Number(m[1]) * 60 + Number(m[2]), DAY_MINUTES) : undefined
}
const toTime = (m: number): string =>
    `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`

/** Two 32-bit FNV-style rounds: short, stable and the same in every process. Not for secrets. */
export function shortHash(s: string): string {
    let a = 0x811c9dc5
    let b = 0x1b873593
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i)
        a = Math.imul(a ^ c, 0x01000193)
        b = Math.imul(b ^ c, 0x5bd1e995) ^ (b >>> 15)
    }
    return (a >>> 0).toString(36).padStart(7, '0') + (b >>> 0).toString(36).padStart(7, '0')
}

/** How the state names a calendar. Its path stays out of the file, since a session that may not see the calendar can
 *  open the state. */
export const calendarKey = (path: string): string => shortHash(path)

/** `text` with each link by the name of its file alone, which stays the same when the file, or the note the link is in,
 *  moves to another folder. A web address stays whole. */
const linksByName = (text: string): string =>
    text.replace(/(\[\[)[^\[\]|#\n]*\//g, '$1').replace(/(\]\(<?)(?![a-z][a-z0-9+.-]*:|\/\/)[^()<>#\n]*\//gi, '$1')

/** The path from the vault's top that `address`, written in the note `note`, reads as. */
function fromTop(address: string, note: string): string {
    const out = note.split('/').slice(0, -1)
    for (const part of address.split('/')) {
        if (part === '..') out.pop()
        else if (part !== '.') out.push(part)
    }
    return out.join('/')
}

/** Hash of a task's words with its addresses from the vault's top, as they read whichever folder its note is in.
 *  Undefined for one that has none in another folder's terms. */
function placedWords(words: string, note: string): string | undefined {
    const placed = words.replace(
        /(\]\(<?)(?![a-z][a-z0-9+.-]*:|[/#])([^()<>#\n]+)/gi,
        (_, open: string, address: string) => open + fromTop(address, note),
    )
    return placed === words && !/\]\(/.test(words) ? undefined : shortHash(placed)
}

/** What a block looked like when it was written: everything the person can change on it but its
 *  category and columns of their own. The folder of a link in it is not theirs: it follows a move. */
export const blockPrint = (e: CalendarEvent): string => printOf({ ...e, title: linksByName(e.title), description: linksByName(e.description ?? '') })

const printOf = (e: CalendarEvent): string =>
    shortHash(
        JSON.stringify([
            e.title,
            e.date,
            e.startTime ?? '',
            e.endTime ?? '',
            e.location ?? '',
            e.link ?? '',
            (e.description ?? '').trim(),
            e.recurrence ? 1 : 0,
        ]),
    )

/** Whether `e` stands as `b` says it was written. A print of before links went by name holds the text as it was. */
export const isAsWritten = (e: CalendarEvent, b: PlannedBlock): boolean => b.print === blockPrint(e) || b.print === printOf(e)

const taskOf = (e: CalendarEvent): string | undefined => {
    const key = e.extra?.[PLANNED_FOR]
    return typeof key === 'string' && key ? key : undefined
}

/** Whether `e` is a block that stands exactly as it was planned. */
export const isUntouchedBlock = (e: CalendarEvent, state: PlanState): boolean =>
    taskOf(e) !== undefined && Object.hasOwn(state.blocks, e.id) && isAsWritten(e, state.blocks[e.id])

const isLongPast = (date: string, today: string): boolean => date < addDaysISO(today, -FORGET_DAYS)

/** Whether `e` is a block that stood untouched so long that the state let go of it. */
export const isForgottenBlock = (e: CalendarEvent, state: PlanState, today: string): boolean =>
    taskOf(e) !== undefined && !Object.hasOwn(state.blocks, e.id) && isLongPast(e.date, today)

/** A plan state read from its file. Anything unreadable is an empty state, which makes every block the person's. */
export function readPlanState(text: string): PlanState {
    const blocks: Record<string, PlannedBlock> = {}
    try {
        const raw: unknown = JSON.parse(text)
        if (isRecord(raw) && isRecord(raw.blocks))
            for (const [id, b] of Object.entries(raw.blocks))
                if (
                    isRecord(b) &&
                    [b.calendar, b.task, b.due, b.words, b.note, b.print].every(v => typeof v === 'string')
                )
                    blocks[id] = b as unknown as PlannedBlock
    } catch {
        // an empty state is the safe reading
    }
    return { v: 1, blocks }
}

const linkTo = (path: string): string => `[[${path.replace(/\.(md|base\.jsonl)$/i, '')}]]`

const keyOf = (t: Task): string => shortHash(`${t.path}\0${t.description}`).slice(0, 10)
const doneTime = (key: string, due: string): string => `${key.split('-')[0]} ${due}`

/** The due dates of repeating tasks that were done or cancelled, each with its task: what tells one that was done from one put off. */
export const doneTimes = (tasks: Task[]): string[] =>
    tasks.flatMap(t => ((t.status === 'done' || t.status === 'cancelled') && t.due && t.recurrence ? [doneTime(keyOf(t), t.due)] : []))

/** Open tasks with a due date, each with a key that stays the same while its note and its words do. */
export function planTasks(tasks: Task[]): PlanTask[] {
    const seen = new Map<string, number>()
    const out: PlanTask[] = []
    for (const t of tasks) {
        if (!t.due || !t.description.trim() || t.status === 'done' || t.status === 'cancelled') continue
        const base = keyOf(t)
        const placed = placedWords(t.description, t.path)
        const nth = (seen.get(base) ?? 0) + 1
        seen.set(base, nth)
        out.push({
            task: nth === 1 ? base : `${base}-${nth}`,
            text: t.description.length > MAX_TEXT ? `${[...t.description].slice(0, MAX_TEXT).join('')}…` : t.description,
            note: t.path,
            link: linkTo(t.path),
            due: t.due,
            ...(placed && { placed }),
            ...(t.start ? { start: t.start } : {}),
            ...(t.scheduled ? { scheduled: t.scheduled } : {}),
            ...(t.priority !== 'none' ? { priority: t.priority } : {}),
            ...(t.recurrence ? { recurrence: t.recurrence } : {}),
        })
    }
    return out
}

// ── reading a calendar ──────────────────────────────────────────────────────

const FIELD_KEYS = { dateField: 'date', startTimeField: 'startTime', endTimeField: 'endTime' } as const

/** A calendar's config with its keys at the top, also when the file still nests them in a `views:` list. */
export const flatConfig = (config: Record<string, unknown>): Record<string, unknown> => ({ ...legacyView(config), ...config })

/** Whether the calendar keeps its dates or times in columns of its own naming. No block is planned into one. */
export function hasOwnColumns(frontmatter: Record<string, unknown>): boolean {
    const config = flatConfig(frontmatter)
    return Object.entries({ ...FIELD_KEYS, recurrenceField: 'recurrence' }).some(([f, std]) => {
        const v = config[f]
        return typeof v === 'string' && v !== '' && v !== std
    })
}

/** The events with their dates and times read from the columns the calendar names. */
export function eventsAsDrawn(frontmatter: Record<string, unknown>, events: CalendarEvent[]): CalendarEvent[] {
    if (!hasOwnColumns(frontmatter)) return events
    const config = flatConfig(frontmatter)
    const text = (v: unknown) => (v === undefined || v === null || v === '' ? undefined : String(v))
    return events.map(e => {
        const own = (f: string) => {
            const column = config[f]
            return typeof column === 'string' && column ? e.extra?.[column] : undefined
        }
        return {
            ...e,
            date: text(own('dateField')) ?? e.date,
            startTime: text(own('startTimeField')) ?? e.startTime,
            endTime: text(own('endTimeField')) ?? e.endTime,
            recurrence: readRecurrence(own('recurrenceField')) ?? e.recurrence,
        }
    })
}

/** `gap`: the minutes kept free on both sides of it. */
type Busy = { date: string; from: number; to: number; title: string; gap: number }

/** The minutes an event takes on its day; undefined for an all-day event, which takes no time. An end before the start
 *  is an event that runs past midnight: it takes the rest of its day. */
function minutesOf(e: CalendarEvent): { from: number; to: number } | undefined {
    const from = eventTime(e.startTime)
    if (from === undefined) return undefined
    const to = eventTime(e.endTime)
    if (to === undefined) return { from, to: Math.min(from + OPEN_EVENT_MINUTES, DAY_MINUTES) }
    return { from, to: to > from ? to : to === from ? from : DAY_MINUTES }
}

/** The busy times of what no plan may move. The gap is kept around events, not around blocks as they were planned: two
 *  tasks may follow each other, also once the first has started. The part of an event past midnight is busy on the next day. */
function busyTimes(input: PlanInput): Busy[] {
    const { window: w, state } = input
    const from = w.today
    const to = windowDates(w).at(-1)!
    const out: Busy[] = []
    for (const e of eventsForRange(fixedEvents(input), addDaysISO(from, -1), to)) {
        const m = minutesOf(e)
        if (!m) continue
        const gap = isUntouchedBlock(e, state) ? 0 : (w.gap ?? 0)
        if (m.to > m.from) out.push({ date: e.date, ...m, title: e.title, gap })
        const end = eventTime(e.endTime)
        if (end !== undefined && end < m.from) out.push({ date: addDaysISO(e.date, 1), from: 0, to: end, title: e.title, gap })
    }
    return out
}

export type PlanInput = {
    window: PlanWindow
    tasks: PlanTask[]
    /** What {@link doneTimes} read. */
    done?: string[]
    /** The calendar that takes the blocks. */
    calendar: string
    events: CalendarEvent[]
    /** The events of every other calendar. */
    others: CalendarEvent[]
    /** The paths of those calendars. */
    otherCalendars: string[]
    /** The paths of the notes the caller sees, whether anything in the vault is hidden from it, and the bases whose task
     *  rows did not all read. */
    notes: { seen: string[]; someHidden: boolean; unread?: string[] }
    state: PlanState
}

const windowDates = (w: PlanWindow): string[] =>
    Array.from({ length: w.days }, (_, i) => addDaysISO(w.today, i))
const weekday = (date: string): number => new Date(`${date}T00:00:00`).getDay()

const started = (e: CalendarEvent, w: PlanWindow): boolean =>
    e.date < w.today || (e.date === w.today && (minutesOf(e)?.from ?? 0) <= w.minute)

/** Whether a block's task may stand in a note hidden from the caller: its note is not among those the caller sees, so
 *  it is hidden, was moved to where the caller cannot see it, or was deleted. */
const mayBeHidden = (note: string, { seen, someHidden }: PlanInput['notes']): boolean =>
    someHidden && !seen.some(p => shortHash(p) === note)

/** Whether the task of a block may stand in a row that did not read. Another task with the same words does not count,
 *  but where the block's file is gone: that one may be the base that did not read, or its task went to another note. */
function mayBeUnread(e: CalendarEvent, input: PlanInput): boolean {
    const b = input.state.blocks[e.id]
    const { seen, unread } = input.notes
    if (!unread?.length || input.tasks.some(t => t.task === b.task)) return false
    if (unread.some(p => shortHash(p) === b.note)) return true
    return !seen.some(p => shortHash(p) === b.note) && !taskFor(e, input)
}

/** Whether the caller can tell what became of the task of a block that the state holds. */
const knowsTask = (e: CalendarEvent, input: PlanInput): boolean =>
    !mayBeHidden(input.state.blocks[e.id].note, input.notes) && !mayBeUnread(e, input)

/** Whether a plan may move or drop `e`: a block in the window that nobody changed and that has not started. */
const isMovable = (e: CalendarEvent, input: PlanInput): boolean =>
    isUntouchedBlock(e, input.state) &&
    !e.recurrence &&
    !started(e, input.window) &&
    e.date <= windowDates(input.window).at(-1)! &&
    knowsTask(e, input)

/** Everything a plan works around. */
const fixedEvents = (input: PlanInput): CalendarEvent[] => [...input.others, ...input.events.filter(e => !isMovable(e, input))]

/** The task a block is for. A task that was moved to another note has a new key, so its words are asked too. The key on
 *  the event is the one it was planned with, which another task may have by now: the state knows better, until the file it
 *  names is gone, as after a move that was taken back. */
function taskFor(e: CalendarEvent, { tasks, state, notes }: PlanInput): PlanTask | undefined {
    const key = taskOf(e)
    if (key === undefined) return undefined
    if (Object.hasOwn(state.blocks, e.id)) {
        const b = state.blocks[e.id]
        const isGone = () => !notes.seen.some(p => shortHash(p) === b.note)
        return taskNamed(b, tasks) ?? (isGone() ? tasks.find(t => t.task === key) : undefined)
    }
    const words = shortHash(e.title)
    return tasks.find(t => t.task === key) ?? only(tasks.filter(t => shortHash(t.text) === words))
}

/** The task `b` was last known to be for, else the one with links to the same files in the words of `b`, or with those
 *  words. */
const taskNamed = (b: PlannedBlock, tasks: PlanTask[]): PlanTask | undefined =>
    tasks.find(t => t.task === b.task) ??
    (b.placed ? likeOf(b, tasks.filter(t => t.placed === b.placed)) : undefined) ??
    likeOf(b, tasks.filter(t => shortHash(t.text) === b.words))

/** The only one of `like`. Of lines with the same words in one note, the one that is due when the task of `b` was, or of
 *  several due then the one that stands where it stood among such lines. */
function likeOf(b: PlannedBlock, like: PlanTask[]): PlanTask | undefined {
    if (like.length < 2) return like[0]
    const [first, nth] = [like[0].task.split('-')[0], b.task.split('-')[1]]
    if (!like.every(t => t.task.split('-')[0] === first)) return undefined
    const due = like.filter(t => t.due === b.due)
    return only(due) ?? due.find(t => t.task.split('-')[1] === nth)
}

/** Tasks the person took off the calendar by deleting a block of theirs, until the due date changes. */
function takenOff(input: PlanInput): Set<string> {
    const here = new Set(input.events.map(e => e.id))
    const out = new Set<string>()
    for (const [id, b] of Object.entries(input.state.blocks)) {
        if (b.pending || b.calendar !== calendarKey(input.calendar) || here.has(id)) continue
        const task = taskNamed(b, input.tasks)
        if (task?.due === b.due) out.add(task.task)
    }
    return out
}

const only = <T>(list: T[]): T | undefined => (list.length === 1 ? list[0] : undefined)

/** What the state keeps of the task of a block. */
export const taskFields = (task: PlanTask) => ({
    task: task.task,
    due: task.due,
    words: shortHash(task.text),
    note: shortHash(task.note),
    placed: task.placed,
})

/** Whether a repeating task due on `was` is due a whole turn later now, so was not just put off by a day or two. */
function isNextTurn(was: string, task: PlanTask): boolean {
    if (!task.recurrence || !isDay(was)) return false
    try {
        return task.due >= (advanceDateByRecurrence(was, task.recurrence) ?? addDaysISO(was, 1))
    } catch {
        return false // a rule that runs past the last date there is
    }
}

const isTwin = (a: PlanTask, b: PlanTask): boolean => a !== b && a.task.split('-')[0] === b.task.split('-')[0]

/** Whether the time a repeating task was due on `was` is done, so its due date of now is another time. A done line does
 *  not say which of two tasks with the same words it was, so with a twin the date has to be a whole turn on as well. */
const isDoneTime = (was: string, task: PlanTask, input: PlanInput): boolean =>
    !!task.recurrence &&
    task.due > was &&
    !!input.done?.includes(doneTime(task.task, was)) &&
    (isNextTurn(was, task) || !input.tasks.some(t => isTwin(t, task)))

const asShown = ({ placed: _, ...task }: PlanTask): PlanTask => task

/** The state brought up to date with what the person did since: a calendar that was renamed keeps its blocks, and a
 *  block that still stands goes by its task's note and due date of now. The due date of a repeating task whose
 *  time was done, or that is due a whole turn later, is left as it was: now is the next time, which the block was not for.
 *  The same object when nothing changed. */
export function refreshState(input: PlanInput): PlanState {
    const here = new Map(input.events.map(e => [e.id, e]))
    const key = calendarKey(input.calendar)
    const known = new Set([key, ...input.otherCalendars.map(calendarKey)])
    const blocks = Object.entries(input.state.blocks)
    const oldNames = new Set(blocks.filter(([id, b]) => here.has(id) && !known.has(b.calendar)).map(([, b]) => b.calendar))
    let changed = false
    const next = blocks.map(([id, b]): [string, PlannedBlock] => {
        const calendar = oldNames.has(b.calendar) ? key : b.calendar
        const event = calendar === key ? here.get(id) : undefined
        const task = event && knowsTask(event, input) ? taskFor(event, input) : undefined
        const now: PlannedBlock = { ...b, calendar }
        if (task) Object.assign(now, taskFields(task), isNextTurn(b.due, task) || isDoneTime(b.due, task, input) ? { due: b.due } : {})
        // the calendar was written and the state after it was not
        if (event && isAsWritten(event, b)) delete now.pending
        if (JSON.stringify(now) === JSON.stringify(b)) return [id, b]
        changed = true
        return [id, now]
    })
    return changed ? { v: 1, blocks: Object.fromEntries(next) } : input.state
}

export type PlanBlockView = {
    id: string
    task: string | null
    title: string
    date: string
    start: string
    end: string
    /** False: it started already, or the person changed it. It stays where it is. */
    movable: boolean
    /** Why a movable block cannot stay where it is. */
    problem?: string
}
export type PlanView = {
    calendar: string
    today: string
    now: string
    free: { date: string; slots: Span[] }[]
    allDay: { date: string; title: string }[]
    tasks: PlanTask[]
    blocks: PlanBlockView[]
    /** How many open tasks are past their due date. */
    overdue: number
    /** Tasks whose block the person deleted: they are not planned again until their due date changes. */
    takenOff: PlanTask[]
    /** How many open tasks are due after the window. */
    dueLater: number
}

/** A repeating task that was done is due again later: its block was for the time before. `refreshState` keeps that date.
 *  One that was only put off keeps its block. */
function timeGoneBy(e: CalendarEvent, input: PlanInput): string[] {
    const task = taskFor(e, input)
    const was = input.state.blocks[e.id].due
    return task && isDoneTime(was, task, input) ? [`it was for the time due ${was}, and the task is due again on ${task.due}`] : []
}

/** The free time, the tasks to plan and the blocks there are. */
export function planView(input: PlanInput): PlanView {
    const { window: w, tasks } = input
    const dates = windowDates(w)
    const last = dates[dates.length - 1]
    const busy = busyTimes(input)
    const off = takenOff(input)
    const check = entryCheck(input)
    const free = dates
        .filter(d => w.weekdays.includes(weekday(d)))
        .map(date => ({ date, slots: freeSlots(date, busy, w) }))
        .filter(d => d.slots.length > 0)
    return {
        calendar: input.calendar,
        today: w.today,
        now: toTime(w.minute),
        free,
        allDay: eventsForRange(fixedEvents(input), w.today, last)
            .filter(e => minutesOf(e) === undefined)
            .map(e => ({ date: e.date, title: e.title })),
        tasks: tasks.filter(t => t.due >= w.today && t.due <= last && !off.has(t.task)).map(asShown),
        // a block in another calendar gives its task time too, and is not this plan's to move
        blocks: [
            ...input.events.filter(e => taskOf(e) !== undefined && (e.date >= w.today || taskFor(e, input) !== undefined)),
            ...input.others.filter(e => taskFor(e, input) !== undefined),
        ].map(e => {
            // the time of a block whose row did not read counts for no other task with its words
            const lost = isUntouchedBlock(e, input.state) && mayBeUnread(e, input)
            const task = lost ? null : (taskFor(e, input)?.task ?? null)
            const at = { date: e.date, start: e.startTime ?? '', end: e.endTime ?? '' }
            const movable = input.events.includes(e) && isMovable(e, input)
            const problem = movable ? [...timeGoneBy(e, input), ...check({ task: task ?? '', ...at })].join('; ') : ''
            return { id: e.id, task, title: e.title, ...at, movable, ...(problem ? { problem } : {}) }
        }),
        overdue: tasks.filter(t => t.due < w.today).length,
        takenOff: tasks.filter(t => off.has(t.task)).map(asShown),
        dueLater: tasks.filter(t => t.due > last).length,
    }
}

function freeSlots(date: string, busy: Busy[], w: PlanWindow): Span[] {
    const taken = busy.filter(b => b.date === date).sort((a, b) => a.from - a.gap - (b.from - b.gap))
    const out: Span[] = []
    for (const h of w.hours) {
        let at = toMinutes(h.start)
        // a slot opens on a five-minute mark, never in a minute that is already going
        if (date === w.today) at = Math.max(at, Math.ceil((w.minute + 1) / 5) * 5)
        const end = toMinutes(h.end)
        const add = (to: number) => {
            if (to - at >= MIN_BLOCK_MINUTES) out.push({ start: toTime(at), end: toTime(to) })
        }
        for (const b of taken) {
            if (b.to + b.gap <= at || b.from - b.gap >= end) continue
            add(b.from - b.gap)
            at = Math.max(at, b.to + b.gap)
        }
        add(end)
    }
    return out
}

// ── writing a plan ──────────────────────────────────────────────────────────

/** The entries of `--set`, or what is wrong with them. */
export function readEntries(raw: unknown): { entries: PlanEntry[] } | { problems: string[] } {
    if (!Array.isArray(raw)) return { problems: ['the plan must be a JSON list of {"task","date","start","end"}'] }
    const problems: string[] = []
    raw.forEach((e, i) => {
        const at = `entry ${i + 1}`
        if (!isRecord(e)) return problems.push(`${at} is not an object`)
        const extra = Object.keys(e).filter(k => !['task', 'date', 'start', 'end'].includes(k))
        if (extra.length) problems.push(`${at}: unknown field ${extra.join(', ')}`)
        if (typeof e.task !== 'string' || !e.task) problems.push(`${at}: task must be a task key`)
        if (typeof e.date !== 'string' || !isDay(e.date)) problems.push(`${at}: date must be YYYY-MM-DD`)
        for (const k of ['start', 'end'] as const)
            if (typeof e[k] !== 'string' || !TIME_RE.test(e[k])) problems.push(`${at}: ${k} must be HH:MM`)
    })
    return problems.length ? { problems } : { entries: raw as PlanEntry[] }
}

const isDay = (s: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(s) && addDaysISO(s, 0) === s

/** What is wrong with one entry on its own, whatever else is planned. Empty: nothing. */
function entryCheck(input: PlanInput): (e: PlanEntry) => string[] {
    const { window: w, tasks } = input
    const last = windowDates(w).at(-1)!
    const busy = busyTimes(input)
    const off = takenOff(input)
    // of a task with one block deleted, the other blocks may stay where they are
    const stands = (p: PlanEntry) =>
        input.events.some(
            e => isMovable(e, input) && e.date === p.date && e.startTime === p.start && e.endTime === p.end && taskFor(e, input)?.task === p.task,
        )
    return e => {
        const why: string[] = []
        const say = (reason: string) => why.push(reason)
        const from = toMinutes(e.start)
        const to = toMinutes(e.end)
        const task = tasks.find(t => t.task === e.task)
        if (!task) say('no open task with a due date has this key')
        else if (off.has(e.task) && !stands(e)) say('the person deleted its block, so it stays off the calendar')
        else {
            if (e.date > task.due) say(`it is after the task's due date, ${task.due}`)
            if (task.start && e.date < task.start) say(`the task starts on ${task.start}`)
        }
        if (to - from < MIN_BLOCK_MINUTES) say(`a block ends at least ${MIN_BLOCK_MINUTES} minutes after it starts`)
        if (e.date < w.today || (e.date === w.today && from <= w.minute)) say('it is in the past')
        else if (e.date > last) say(`it is after ${last}, the last day planned`)
        else if (!w.weekdays.includes(weekday(e.date))) say('that weekday is not planned')
        if (!w.hours.some(h => from >= toMinutes(h.start) && to <= toMinutes(h.end)))
            say(`it is outside ${w.hours.map(h => `${h.start}-${h.end}`).join(', ')}`)
        // what the person left of a task they took off may stay where it is, but not move away from an event
        const mayTouch = off.has(e.task) && stands(e)
        for (const b of busy) {
            const gap = mayTouch ? 0 : b.gap
            if (b.date !== e.date || from >= b.to + gap || to <= b.from - gap) continue
            const event = `"${b.title}" (${toTime(b.from)}-${toTime(b.to)})`
            say(from < b.to && to > b.from ? `it covers ${event}` : `it is less than ${gap} minutes from ${event}`)
        }
        return why
    }
}

/** Every reason `entries` cannot be the plan. Empty: it can. */
export function planProblems(input: PlanInput, entries: PlanEntry[]): string[] {
    const check = entryCheck(input)
    return entries.flatMap((e, i) => {
        const overlaps = entries
            .slice(0, i)
            .filter(o => o.date === e.date && toMinutes(e.start) < toMinutes(o.end) && toMinutes(e.end) > toMinutes(o.start))
            .map(o => `it overlaps the block at ${o.start}-${o.end} for ${o.task}`)
        return [...check(e), ...overlaps].map(why => `${e.date} ${e.start}-${e.end} for ${e.task}: ${why}`)
    })
}

export type PlanResult = {
    events: CalendarEvent[]
    frontmatter: Record<string, unknown>
    /** The state to save before the calendar is written, and the one after. */
    before: PlanState
    after: PlanState
    added: CalendarEvent[]
    moved: { event: CalendarEvent; from: Span & { date: string } }[]
    removed: CalendarEvent[]
    kept: number
}

/** The calendar with `entries` as the whole of its movable blocks. Every other event is carried through as it is.
 *  `entries` has passed {@link planProblems}. */
export function applyPlan(input: PlanInput, frontmatter: Record<string, unknown>, entries: PlanEntry[]): PlanResult {
    const movable = input.events.filter(e => isMovable(e, input))
    const left = [...entries]
    const next = new Map<string, PlanEntry>()
    const take = (fits: (e: CalendarEvent, p: PlanEntry) => boolean) => {
        for (const e of movable) {
            if (next.has(e.id)) continue
            const i = left.findIndex(p => p.task === taskFor(e, input)?.task && fits(e, p))
            if (i >= 0) next.set(e.id, left.splice(i, 1)[0])
        }
    }
    // a block that stays is matched before one that moves, so the fewest blocks change
    take((e, p) => e.date === p.date && e.startTime === p.start && e.endTime === p.end)
    take(() => true)

    const moved: PlanResult['moved'] = []
    const removed: CalendarEvent[] = []
    let kept = 0
    const blocks: PlanState['blocks'] = { ...input.state.blocks }
    const events = input.events.flatMap(e => {
        if (!movable.includes(e)) return [e]
        const p = next.get(e.id)
        if (!p) {
            removed.push(e)
            delete blocks[e.id]
            return []
        }
        if (e.date === p.date && e.startTime === p.start && e.endTime === p.end) {
            kept++
            return [e]
        }
        const event = { ...e, date: p.date, startTime: p.start, endTime: p.end, localUpdated: new Date().toISOString() }
        moved.push({ event, from: { date: e.date, start: e.startTime ?? '', end: e.endTime ?? '' } })
        return [event]
    })
    const added = left.map((p): CalendarEvent => {
        const task = input.tasks.find(t => t.task === p.task)!
        return {
            id: newId(),
            title: task.private ? 'private task' : task.text,
            date: p.date,
            startTime: p.start,
            endTime: p.end,
            description: task.private
                ? `Planned, due ${task.due}.`
                : `Planned from ${task.link}, due ${task.due}.`,
            category: PLANNED_CATEGORY,
            localUpdated: new Date().toISOString(),
            extra: { [PLANNED_FOR]: task.task },
        }
    })
    const record = (e: CalendarEvent): PlannedBlock => ({
        calendar: calendarKey(input.calendar),
        ...taskFields(taskFor(e, input)!),
        print: blockPrint(e),
    })
    // a block that is kept is for the task as it is due now
    for (const e of input.events) if (next.has(e.id) && events.includes(e)) blocks[e.id] = record(e)
    const written = [...added, ...moved.map(m => m.event)]
    // a block long past is the person's record now; nothing asks about it again
    for (const e of events) if (isLongPast(e.date, input.window.today) && isUntouchedBlock(e, input.state)) delete blocks[e.id]
    const before = { ...blocks }
    const after = { ...blocks }
    for (const e of written) {
        after[e.id] = record(e)
        before[e.id] = { ...record(e), pending: true }
    }
    const needsCategory = added.length > 0 && !categoriesOf(frontmatter).some(c => c.name === PLANNED_CATEGORY)
    return {
        events: [...events, ...added],
        frontmatter: needsCategory ? addCategory(frontmatter, { name: PLANNED_CATEGORY, color: 'teal' }) : frontmatter,
        before: { v: 1, blocks: before },
        after: { v: 1, blocks: after },
        added,
        moved,
        removed,
        kept,
    }
}

/** Save a plan: the state first, since a write cut short between the two leaves blocks that count as the person's. A
 *  calendar that could not be written puts the state back to `was`. */
export async function savePlan(
    r: PlanResult,
    was: PlanState,
    io: { state: (s: PlanState) => Promise<void>; calendar: () => Promise<unknown> },
): Promise<void> {
    await io.state(r.before)
    try {
        await io.calendar()
    } catch (e) {
        await io.state(was)
        throw e
    }
    await io.state(r.after)
}

/** `state` without the blocks the person deleted from `calendar`, so their tasks are planned again. */
export function forgetDeleted(state: PlanState, calendar: string, events: CalendarEvent[]): PlanState {
    const here = new Set(events.map(e => e.id))
    return {
        v: 1,
        blocks: Object.fromEntries(
            Object.entries(state.blocks).filter(([id, b]) => b.calendar !== calendarKey(calendar) || here.has(id)),
        ),
    }
}
