// The tasks a base keeps as rows of its own: a collection in `mode: tasks`, whose rows stand for tasks the way a
// checkbox line does. Pure text in, tasks out, read as the app draws them (`normalizeStoredTaskRow`).
import type { Priority, Task } from '../tasks'
import { addDaysISO } from '../dates'
import { baseNameOf, isBaseText } from './baseFile'
import { parseBaseFile } from './parse'
import { normalizeStoredTaskRow, rowToTask } from './taskRow'
import { viewMode } from './types'

const PRIORITIES: readonly unknown[] = ['highest', 'high', 'medium', 'low', 'lowest'] satisfies Priority[]
const DATES = ['due', 'scheduled', 'start', 'done', 'created', 'cancelled'] as const

/** The two keys that `viewMode` reads tasks mode from. */
const TASKS_KEY = /\b(mode|calendarContent)["']?\s*:\s*["']?tasks\b/

/** `type: base`, also joined to the `---` above it or without its colon. */
const BASE_LINE = /^(?:-+[ \t]*)?["']?type["']?[ \t]*:?[ \t]*["']?base\b/m

/** The same without a list item's dash, which prose has too. */
const BASE_SETTING = /^(?:-{2,}[ \t]*)?["']?type["']?[ \t]*:?[ \t]*["']?base\b/m
/** `view: calendar`, or `type: calendar` in a list of views, as loosely. */
const CALENDAR_SETTING = /^(?:[ \t-]*|[ \t-]*\{(?:.*,)?[ \t]*|[ \t]*["']?views["']?[ \t]*:.*[{,][ \t]*)["']?(?:view|type)["']?[ \t]*:?[ \t]*["']?calendar\b/m
const TASKS_SETTING = /^[ \t-]*["']?(?:mode|calendarContent)["']?[ \t]*:?[ \t]*["']?tasks\b/m

/** Whether a markdown file whose settings do not parse may be a base that keeps tasks. Damage to a `---` line, or
 *  anything above it, leaves no telling where the settings end, so their two lines are looked for up to the first code
 *  fence: a note that shows a base has them inside one. */
export function mayKeepTasks(text: string): boolean {
    const open = beforeFence(text)
    return BASE_LINE.test(open) && TASKS_KEY.test(open)
}

/** The same for a calendar with events of its own, not one of tasks. Every plan is refused over one, so a note that only
 *  speaks of such settings must not pass: a line of dashes has to be left, and a colon. An event can say
 *  anything, so its row does not make one of tasks. */
export function mayKeepEvents(text: string): boolean {
    const open = beforeFence(text)
    const base = BASE_SETTING.exec(open)
    if (!base) return false
    const settings = open.slice(0, base.index) + open.slice(base.index).split(/^-[ \t]+(?!["']?type\b)/m, 1)[0]
    const calendar = CALENDAR_SETTING.exec(open)
    return !!calendar && /^--/m.test(open) && (base[0] + calendar[0]).includes(':') && !TASKS_SETTING.test(settings)
}

const beforeFence = (text: string): string => text.split(/^[ \t]*(?:```|~~~)/m, 1)[0]

/** Whether a base's rows are tasks of its own. One with a `source:` draws tasks that stand in notes. */
export function keepsTasks(text: string): boolean {
    // asked of every note in the vault, so the words come before the parse
    if (!TASKS_KEY.test(text) || !isBaseText(text)) return false
    const { config } = parseBaseFile(text, { name: '', path: '' })
    return viewMode(config.view) === 'tasks' && !config.source
}

/** The tasks stored in the base file `text`; none when it is no such base. A row can hold anything, so a date that is
 *  no date and a priority that is none of the five are read as absent. */
export function storedTasks(text: string, path: string): Task[] {
    if (!keepsTasks(text)) return []
    return parseBaseFile(text, { name: baseNameOf(path), path }).rows.map(row => {
        const { note } = row
        const task = rowToTask(normalizeStoredTaskRow(row))
        const dates = Object.fromEntries(DATES.map(k => [k, isDate(note[k]) ? note[k] : undefined]))
        return {
            ...task,
            ...dates,
            description: typeof note.description === 'string' || typeof note.description === 'number' ? String(note.description).replace(/\s+/g, ' ').trim() : '',
            priority: PRIORITIES.includes(note.priority) ? (note.priority as Priority) : 'none',
            recurrence: typeof note.recurrence === 'string' && note.recurrence ? note.recurrence : undefined,
        }
    })
}

const isDate = (v: unknown): v is string =>
    typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && addDaysISO(v, 0) === v
