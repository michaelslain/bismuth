// A slice of a calendar: the next few days as plain lists, for a ```query block with `days:`.
// Built from resolved rows, so slices and a full calendar on screen together share nothing.
import type { Row, ViewConfig } from '../../../core/src/bases/types'
import { rowToEvent } from '../../../core/src/calendar'
import type { EventFieldMap } from '../../../core/src/calendar'
import { addDaysISO } from '../../../core/src/dates'
import { EventStore, MemoryBackend } from './EventStore'
import { eventCategoryColors, eventCategoryNames } from './categoryColor'
import { computeLanes, eventMinutes } from './components/views/timeGridLayout'
import { formatTime, parseLocalDate } from './dates'
import { taskCategoryColors, taskCategoryName, taskCategoryNames } from './taskCategory'
import { placeRows, type PlacedTask } from './taskPlacement'
import type { CalendarEvent, Category } from './types'

/** The `n` days from `today`, as ISO dates. */
export function sliceDates(today: string, n: number): string[] {
    return Array.from({ length: n }, (_, i) => addDaysISO(today, i))
}

const wanted = (names: string[], only: string[] | undefined) => {
    if (!only?.length) return true
    const have = new Set(names.map(n => n.toLowerCase()))
    return only.some(o => have.has(o.toLowerCase()))
}

/** The names a task can be narrowed by: its note, every folder it sits in, and its category
 *  column. */
export function taskAreas(row: Row, categoryField?: string): string[] {
    const note = typeof row.note.line === 'number' ? [...row.file.folder.split('/').filter(Boolean), row.file.name] : []
    const category = taskCategoryName(row, categoryField)
    return [...new Set(category === undefined ? note : [...note, category])]
}

/** The minute an event starts at; an all-day one comes before them all. */
const startOf = (e: CalendarEvent) => (e.startTime ? eventMinutes(e).startMin : -1)

/** Each day's events, all-day ones first and then by start time. */
export function eventDays(
    rows: Row[],
    view: EventFieldMap | undefined,
    dates: string[],
    only?: string[],
): Map<string, CalendarEvent[]> {
    const events = rows.map((r, i) => rowToEvent(r, i, view)).filter(e => wanted(eventCategoryNames(e), only))
    const backend = new MemoryBackend()
    backend.save({ events, categories: [] })
    const store = new EventStore(backend)
    void store.load()
    const days = new Map<string, CalendarEvent[]>(dates.map(d => [d, []]))
    for (const e of store.getEventsForRange(dates[0], dates[dates.length - 1])) days.get(e.date)?.push(e)
    for (const list of days.values())
        list.sort((a, b) => startOf(a) - startOf(b) || a.title.localeCompare(b.title))
    return days
}

/** Each day's tasks, placed the way the task calendar places them: late ones on today. */
export function taskDays(
    rows: Row[],
    view: { dateField?: string; categoryField?: string } | undefined,
    dates: string[],
    only?: string[],
    prev?: Map<string, PlacedTask[]>,
): Map<string, PlacedTask[]> {
    const mine = rows.filter(r => wanted(taskAreas(r, view?.categoryField), only))
    const placed = placeRows(mine, dates[0], view?.dateField, prev, view?.categoryField)
    return new Map(dates.map(d => [d, placed.get(d) ?? []]))
}

/** One calendar of a slice, with its rows filtered and sorted. */
export type SliceCalendar = {
    path: string
    /** A task calendar: its rows are tasks, not events. */
    tasks: boolean
    view: ViewConfig
    rows: Row[]
    categories?: { name: string; color: string }[]
}
export type SliceEvent = { event: CalendarEvent; color: string; categories: Category[]; path: string }
export type SliceTask = {
    task: PlacedTask
    color: string
    /** Its calendar's category column, and the names in use there. */
    categoryField?: string
    categories: string[]
}
export type SliceDay = { date: string; events: SliceEvent[]; tasks: SliceTask[] }

const UNCATEGORISED = 'var(--faint)'

/** The days of every calendar put together: each day's events by time, then its tasks. */
export function sliceDays(calendars: SliceCalendar[], dates: string[], only?: string[]): SliceDay[] {
    const days: SliceDay[] = dates.map(date => ({ date, events: [], tasks: [] }))
    for (const cal of calendars) {
        if (cal.tasks) {
            const field = cal.view.categoryField
            const categories = taskCategoryNames(cal.rows, field)
            const colors = taskCategoryColors(categories, cal.categories)
            const placed = taskDays(cal.rows, cal.view, dates, only)
            for (const day of days)
                for (const task of placed.get(day.date) ?? [])
                    day.tasks.push({
                        task,
                        color: colors.get(taskCategoryName(task.row, field) ?? '') ?? UNCATEGORISED,
                        categoryField: field,
                        categories,
                    })
        } else {
            const placed = eventDays(cal.rows, cal.view, dates, only)
            for (const day of days)
                for (const event of placed.get(day.date) ?? [])
                    day.events.push({
                        event,
                        color: eventCategoryColors(event, cal.categories ?? [])[0] ?? UNCATEGORISED,
                        categories: cal.categories ?? [],
                        path: cal.path,
                    })
        }
    }
    for (const day of days) day.events.sort((a, b) => startOf(a.event) - startOf(b.event))
    return days
}

/** What the area picker offers: every event category, and the folders and notes the tasks sit in.
 *  Names that differ only in case are one area. */
export function sliceAreas(calendars: SliceCalendar[]): string[] {
    const names = calendars.flatMap(cal =>
        cal.tasks
            ? taskAreaNames(cal.rows, cal.view.categoryField)
            : [
                  ...(cal.categories ?? []).map(c => c.name),
                  ...cal.rows.flatMap((r, i) => eventCategoryNames(rowToEvent(r, i, cal.view))),
              ],
    )
    const seen = new Set<string>()
    return names.filter(n => !seen.has(n.toLowerCase()) && seen.add(n.toLowerCase()))
}

/** The folders and notes tasks can be narrowed by. A folder every task shares narrows nothing. */
export function taskAreaNames(rows: Row[], categoryField?: string): string[] {
    const areas = rows.map(r => taskAreas(r, categoryField))
    const all = [...new Set(areas.flat())]
    return all.filter(n => !areas.every(a => a.includes(n)))
}

/** The hours the days' events cover, never less than nine to five: `to` is the hour it ends at. */
export function hoursInUse(days: SliceDay[]): { from: number; to: number } {
    const spans = days.flatMap(d => d.events.filter(e => e.event.startTime).map(e => eventMinutes(e.event)))
    return {
        from: Math.floor(Math.min(9 * 60, ...spans.map(s => s.startMin)) / 60),
        to: Math.min(24, Math.ceil(Math.max(17 * 60, ...spans.map(s => Math.max(s.endMin, s.startMin + 30))) / 60)),
    }
}

/** A timed event's place in its day's hours: its start and length in hours, and its lane where
 *  events overlap. */
export type HourBlock = { item: SliceEvent; at: number; length: number; lane: number; lanes: number }

/** A day's timed events as blocks. One under half an hour is drawn half an hour tall, moved up where
 *  that would run past midnight. */
export function hourBlocks(events: SliceEvent[], from: number): HourBlock[] {
    const timed = events.filter(e => e.event.startTime)
    const spans = timed.map((e, i) => {
        const { startMin: start, endMin } = eventMinutes(e.event)
        const startMin = Math.min(start, 24 * 60 - 30)
        return { id: String(i), startMin, endMin: Math.max(endMin, startMin + 30) }
    })
    const lanes = computeLanes(spans)
    return timed.map((item, i) => ({
        item,
        at: spans[i].startMin / 60 - from,
        length: (spans[i].endMin - spans[i].startMin) / 60,
        ...lanes.get(String(i))!,
    }))
}

/** `items` in rows of as many as fit at `least` px each, at least one. Unmeasured (0) is one row. */
export function rowsThatFit<T>(items: T[], width: number, least: number): T[][] {
    const fit = width && least ? Math.max(1, Math.floor(width / least)) : items.length
    const rows: T[][] = []
    for (let i = 0; i < items.length; i += fit) rows.push(items.slice(i, i + fit))
    return rows
}

/** A time on its own, with no hours beside it to say which half of the day it is in: `9:30am`. */
export function sliceTime(time: string | undefined, military: boolean): string {
    if (!time) return 'all day'
    if (military) return time
    return `${formatTime(time, false).replace(':00', '')}${Number(time.split(':')[0]) < 12 ? 'am' : 'pm'}`
}

/** `wed` */
export function weekday(date: string): string {
    return parseLocalDate(date).toLocaleDateString(undefined, { weekday: 'short' }).toLowerCase()
}

/** What a slice's parts can do to the vault and the window. */
export type SliceActions = {
    /** Opens a calendar on a day: `path`, or the slice's first calendar. */
    openDay: (date: string, path?: string) => void
    toggle: (row: Row, e: Event) => void
    setStatus: (row: Row, e: MouseEvent) => void
    /** A task was edited in its editor. */
    changed: () => void
}
