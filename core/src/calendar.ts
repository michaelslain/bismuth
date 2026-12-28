// Headless, pure calendar-file logic — the API surface the daemon/agents drive through
// the `bismuth calendar …` CLI group instead of hand-editing raw YAML (which the app
// rewrites: strips quotes, adds localUpdated, and can't remove a single recurring
// occurrence). Ported from app/src/bases/calendarSerialize.ts + app/src/calendar/{dates,EventStore}.ts.
//
// A calendar lives in a `type: base` + `view: calendar` file, JSON Lines or markdown: events
// are the base's rows, categories a config key. The app parses and writes through this module
// too (app/src/bases/calendarSerialize.ts), so it stays pure. Every write preserves the WHOLE
// config and every column of every row, and a file that does not read in full is refused.
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import { parseRows, serializeRows } from './bases/rows'
import { rewriteRowList } from './bases/rowListEdit'
import { isRecord } from './isRecord'
import type { Row } from './bases/types'
import { isValidType } from './bases/types'
import { legacyView } from './bases/parse'
import {
    baseFormatOf,
    mutateBaseConfig,
    parseBaseJsonl,
    reassembleBaseJsonl,
    serializeBaseJsonl,
    unreadMarkdownBody,
    FRONTMATTER_RE,
    type BaseFormat,
} from './bases/baseFile'
import { addDaysISO } from './dates'
import { createError } from './error'
import { parseRRule, firstOccurrence } from './gcal/recurrence'
// The recurrence rule model + its date math live in ./bases/recurrence (the canonical copy, which
// bases/types.ts already re-exports and app/src/export/calendarHtml.ts already imports directly).
// This module used to carry a byte-identical second copy; it now re-exports that one so the two
// can't drift. `addDays` + `expandRecurrence` stay on calendar.ts's public surface for cli/src/commands;
// date formatting is `todayISO` from ./dates (the old `toDateStr` alias was folded into it).
import {
    daysBetween,
    expandRecurrence,
    readRecurrence,
    shiftRecurrence,
    tailAfter,
} from './bases/recurrence'
export { addDays, expandRecurrence } from './bases/recurrence'
export type { Recurrence, RecurrenceType } from './bases/recurrence'
import type { Recurrence } from './bases/recurrence'

export interface Category {
    name: string
    color: string
}

export interface CalendarEvent {
    id: string
    title: string
    date: string // "YYYY-MM-DD"
    startTime?: string // "HH:MM" — undefined = all-day
    endTime?: string
    location?: string
    link?: string
    description?: string
    category?: string
    categories?: string[]
    recurrence?: Recurrence
    localUpdated?: string // ISO timestamp stamped on every local create/edit
    /** The row's columns the calendar does not model, carried through every edit and split. */
    extra?: Record<string, unknown>
}

export interface ParsedCalendar {
    frontmatter: Record<string, unknown>
    events: CalendarEvent[]
    format: BaseFormat
}

// ── ids + time ──────────────────────────────────────────────────────────────

export const newId = (): string => crypto.randomUUID()
const now = (): string => new Date().toISOString()

// ── row ⇄ event mapping (mirrors calendarSerialize.ts) ────────────────────────

function str(v: unknown): string | undefined {
    return v === undefined || v === null || v === '' ? undefined : String(v)
}

// Which row columns carry each event field. Mirrors the calendar ViewConfig field
// overrides (dateField/startTimeField/…); when no view is passed every field falls
// back to its standard key.
export interface EventFieldMap {
    dateField?: string
    startTimeField?: string
    endTimeField?: string
    recurrenceField?: string
    categoryField?: string
}

// The row keys an event models; every other key on a row is carried through edits untouched.
const MODELED = new Set([
    'id',
    'title',
    'date',
    'startTime',
    'endTime',
    'location',
    'link',
    'description',
    'category',
    'categories',
    'recurrence',
    'localUpdated',
])

function extraOf(note: Record<string, unknown>): Record<string, unknown> {
    return Object.fromEntries(
        Object.entries(note).filter(([k]) => !MODELED.has(k)),
    )
}

/** Map a base Row to a CalendarEvent. `view` lets a calendar view override the date/time/
 *  recurrence/category columns; title/location/link/description always read their own keys. */
export function rowToEvent(
    row: Row,
    i: number,
    view?: EventFieldMap,
): CalendarEvent {
    const n = row.note
    // Multiple categories are stored as a JSON array string (same convention as
    // recurrence). Tolerate an already-parsed array or a bare single string too.
    const rawCats = n.categories
    let categories: string[] | undefined
    if (Array.isArray(rawCats)) {
        categories = rawCats.map(String)
    } else if (typeof rawCats === 'string' && rawCats) {
        try {
            const parsed = JSON.parse(rawCats)
            categories = Array.isArray(parsed) ? parsed.map(String) : [rawCats]
        } catch {
            categories = [rawCats]
        }
    }
    const extra = extraOf(n)
    return {
        id: str(n.id) ?? `row-${i}`,
        title: String(n.title ?? ''),
        date: String(n[view?.dateField || 'date'] ?? ''),
        startTime: str(n[view?.startTimeField || 'startTime']),
        endTime: str(n[view?.endTimeField || 'endTime']),
        location: str(n.location),
        link: str(n.link),
        description: str(n.description),
        category: str(n[view?.categoryField || 'category']),
        ...(categories && categories.length ? { categories } : {}),
        recurrence: readRecurrence(n[view?.recurrenceField || 'recurrence']),
        localUpdated: str(n.localUpdated),
        ...(Object.keys(extra).length ? { extra } : {}),
    }
}

function rowOf(note: Record<string, unknown>): Row {
    return {
        file: {
            name: '',
            basename: '',
            path: '',
            folder: '',
            ext: 'md',
            size: 0,
            ctime: 0,
            mtime: 0,
            tags: [],
            links: [],
        },
        note,
        formula: {},
    }
}

function eventToNote(e: CalendarEvent): Record<string, unknown> {
    return {
        ...(isRecord(e.extra) ? extraOf(e.extra) : {}),
        id: e.id,
        title: e.title,
        date: e.date,
        startTime: e.startTime,
        endTime: e.endTime,
        location: e.location,
        link: e.link,
        description: e.description,
        category: e.category,
        categories:
            e.categories && e.categories.length
                ? JSON.stringify(e.categories)
                : undefined,
        recurrence: e.recurrence ? JSON.stringify(e.recurrence) : undefined,
        localUpdated: e.localUpdated,
    }
}

function refuse(message: string): never {
    throw createError('PARSE_ERROR', message)
}

/** A markdown calendar's config. Frontmatter that does not read is refused, never read as empty:
 *  the next write would replace it. */
function readFrontmatter(yaml: string): Record<string, unknown> {
    let data: unknown
    try {
        data = parseYaml(yaml) ?? {}
    } catch {
        data = undefined
    }
    return isRecord(data)
        ? data
        : refuse('calendar frontmatter does not parse; fix it before editing')
}

export function parseCalendarFile(text: string): ParsedCalendar {
    const format = baseFormatOf(text)
    const meta = { name: '', path: '' }
    if (format === 'jsonl') {
        const { raw, rows, skipped } = parseBaseJsonl(text, meta)
        // Never drop data silently: a rewrite of this file would lose the unparseable lines.
        if (skipped > 0)
            refuse(
                `calendar has ${skipped} unparseable line${skipped === 1 ? '' : 's'} (not valid JSON); fix or remove before editing`,
            )
        return {
            frontmatter: raw,
            events: rows.map((r, i) => rowToEvent(r, i)),
            format,
        }
    }
    const m = text.match(FRONTMATTER_RE)
    const frontmatter = m ? readFrontmatter(m[2]) : {}
    const unread = unreadMarkdownBody(text)
    if (unread) refuse(`calendar is unparseable: ${unread.what}; fix it before editing`)
    const rows = parseRows(m ? m[3] : text, meta)
    return { frontmatter, events: rows.map((r, i) => rowToEvent(r, i)), format }
}

export function categoriesOf(frontmatter: Record<string, unknown>): Category[] {
    const c = frontmatter.categories
    return Array.isArray(c) ? (c as Category[]) : []
}

/**
 * Is this frontmatter a calendar base? Mirrors `parseBaseFile` (core/src/bases/parse.ts): a
 * base has one view, whose kind is `view:` — or, in a file still carrying a legacy `views:`
 * list, its first entry's valid `type:`, which always beat the shorthand.
 */
export function isCalendarBase(frontmatter: Record<string, unknown>): boolean {
    if (frontmatter.type !== 'base') return false
    const legacy = legacyView(frontmatter)
    const kind = isValidType(legacy?.type) ? legacy.type : frontmatter.view
    return kind === 'calendar'
}

/** A fresh, empty calendar base file (`type: base` + `view: calendar`), as JSON Lines. */
export function emptyCalendarFile(
    opts: { title?: string; categories?: Category[] } = {},
): string {
    const fm: Record<string, unknown> = { type: 'base', view: 'calendar' }
    if (opts.title) fm.title = opts.title
    if (opts.categories && opts.categories.length)
        fm.categories = opts.categories
    return serializeCalendarFile(fm, [], 'jsonl')
}

const same = (a: unknown, b: unknown): boolean =>
    JSON.stringify(a) === JSON.stringify(b)

type PriorRow = { note: Record<string, unknown>; from: number }

/** The rows of a prior copy of the file and their positions, by event id (more than one only in a
 *  hand-edited file). */
function priorNotes(prior: string): Map<string, PriorRow[]> {
    const meta = { name: '', path: '' }
    const rows =
        baseFormatOf(prior) === 'jsonl'
            ? parseBaseJsonl(prior, meta).rows
            : parseRows(prior.match(FRONTMATTER_RE)?.[3] ?? prior, meta)
    const out = new Map<string, PriorRow[]>()
    rows.forEach((r, i) => {
        const id = str(r.note.id) ?? `row-${i}`
        out.set(id, [...(out.get(id) ?? []), { note: r.note, from: i }])
    })
    return out
}

/** Make `text`'s config read as `next`, keeping the comments and layout of what did not change. */
function withConfig(text: string, next: Record<string, unknown>): string {
    return mutateBaseConfig(text, raw => {
        for (const k of Object.keys(raw)) if (!(k in next)) delete raw[k]
        Object.assign(raw, next)
    })
}

/**
 * Re-emit the calendar base file in `format`: markdown (YAML frontmatter + the events list) or
 * JSON Lines (config line + one event per line). All config keys are preserved.
 *
 * `prior` is the file as it is on disk now. Columns an event does not model (`color`, `x-custom`)
 * are carried over from it by event id, a markdown file keeps its frontmatter's comments and
 * layout, and every unchanged event keeps its text byte for byte.
 */
export function serializeCalendarFile(
    frontmatter: Record<string, unknown>,
    events: CalendarEvent[],
    format: BaseFormat = 'md',
    prior?: string,
): string {
    const old = prior ? priorNotes(prior) : undefined
    // Under one id used twice, each event takes a row of its own, one with its other columns first.
    const taken = new Set<number>()
    const take = (rows: PriorRow[], e: CalendarEvent): PriorRow | undefined => {
        const free = rows.filter(p => !taken.has(p.from))
        const row = free.find(p => same(extraOf(p.note), e.extra ?? {})) ?? free[0]
        if (row) taken.add(row.from)
        return row
    }
    // unchanged: the original row as it was
    const unchangedRows = events.map(e =>
        take((old?.get(e.id) ?? []).filter(p =>
            same(
                { ...rowToEvent(rowOf(p.note), 0), id: e.id, extra: undefined },
                { ...e, extra: undefined },
            ),
        ), e),
    )
    const written = events.map((e, i): { note: Record<string, unknown>; from?: number } => {
        const note = eventToNote(e)
        const rows = old?.get(e.id) ?? []
        const kept = unchangedRows[i]
        if (kept) return kept
        const row = take(rows, e)
        // no row of its own, or two under one id and which was this one is unknown: its own `extra` stands
        if (!row || rows.length !== 1) return { note, from: row?.from }
        const extras = extraOf(row.note)
        // the file's own value of a column wins
        return { note: { ...extras, ...note, ...extras }, from: row.from }
    })
    const notes = written.map(w => w.note)
    const keeps = prior !== undefined && baseFormatOf(prior) === format
    if (format === 'jsonl') {
        if (!keeps) return serializeBaseJsonl(frontmatter, notes)
        const lines = reassembleBaseJsonl(
            prior,
            notes,
            undefined,
            written.map(w => w.from),
        ).split('\n')
        let unchanged = false
        try {
            unchanged = same(JSON.parse(lines[0]), frontmatter)
        } catch {
            // line 1 is rewritten below
        }
        if (!unchanged) lines[0] = JSON.stringify(frontmatter)
        return lines.join('\n')
    }
    const was = keeps ? prior.match(FRONTMATTER_RE) : null
    const head = !was
        ? `---\n${stringifyYaml(frontmatter).trimEnd()}\n---\n`
        : // an unchanged config keeps its bytes; a changed one is edited in place
          (same(readFrontmatter(was[2]), frontmatter)
              ? was[1]
              : (withConfig(prior!, frontmatter).match(FRONTMATTER_RE)?.[1] ?? '')
          ).replace(/\n*$/, '\n')
    if (keeps) return head + rewriteRowList(was ? was[3] : prior, written, undefined, { path: 'calendar' })
    const body = serializeRows(notes.map(rowOf))
    return body ? `${head}\n${body}\n` : head
}

// ── date math (ported from app/src/calendar/dates.ts, local-midnight convention) ──

const dayBefore = (iso: string): string => addDaysISO(iso, -1)

// ── queries ───────────────────────────────────────────────────────────────

/** Concrete event instances in [rangeStart, rangeEnd] — recurrences expanded to one event per date. */
export function eventsForRange(
    events: CalendarEvent[],
    rangeStart: string,
    rangeEnd: string,
): CalendarEvent[] {
    const result: CalendarEvent[] = []
    for (const event of events) {
        if (!event.recurrence) {
            if (event.date >= rangeStart && event.date <= rangeEnd)
                result.push(event)
        } else {
            for (const date of expandRecurrence(
                event.recurrence,
                rangeStart,
                rangeEnd,
            ))
                result.push({ ...event, date })
        }
    }
    return result.sort(
        (a, b) =>
            a.date.localeCompare(b.date) ||
            (a.startTime ?? '').localeCompare(b.startTime ?? ''),
    )
}

/** Concrete instances on a single day, sorted by start time (all-day first). */
export function eventsForDay(
    events: CalendarEvent[],
    date: string,
): CalendarEvent[] {
    return eventsForRange(events, date, date)
}

/**
 * RAW stored events (recurring masters NOT expanded) intersecting [from, to] — for listing
 * events *as stored* (with their real ids) so a caller can pick an id to edit. A single
 * event matches when its date is inside the window; a recurring master when its series
 * window [startDate, endDate ?? ∞] intersects it. Bounds optional (missing = open-ended).
 */
export function eventsInWindow(
    events: CalendarEvent[],
    from?: string,
    to?: string,
): CalendarEvent[] {
    const lo = from ?? '0000-01-01'
    const hi = to ?? '9999-12-31'
    return events.filter(e => {
        if (!e.recurrence) return e.date >= lo && e.date <= hi
        return (
            e.recurrence.startDate <= hi &&
            (e.recurrence.endDate ?? '9999-12-31') >= lo
        )
    })
}

/**
 * Case-insensitive substring search over title / description / location / category /
 * categories. Works on raw events or expanded instances (the caller picks the input).
 */
export function searchEvents(
    events: CalendarEvent[],
    query: string,
): CalendarEvent[] {
    const q = query.trim().toLowerCase()
    if (!q) return []
    return events.filter(e =>
        [
            e.title,
            e.description,
            e.location,
            e.category,
            ...(e.categories ?? []),
        ]
            .filter((s): s is string => !!s)
            .join('\n')
            .toLowerCase()
            .includes(q),
    )
}

export interface OverlapPair {
    a: CalendarEvent
    b: CalendarEvent
}

/**
 * Timed events on a day whose [startTime, endTime) intervals intersect. All-day events
 * (no startTime/endTime) don't participate. "HH:MM" strings compare lexicographically.
 */
export function detectOverlaps(dayEvents: CalendarEvent[]): OverlapPair[] {
    const timed = dayEvents.filter(e => e.startTime && e.endTime)
    const pairs: OverlapPair[] = []
    for (let i = 0; i < timed.length; i++) {
        for (let j = i + 1; j < timed.length; j++) {
            const a = timed[i]
            const b = timed[j]
            if (a.startTime! < b.endTime! && b.startTime! < a.endTime!)
                pairs.push({ a, b })
        }
    }
    return pairs
}

// ── mutations (pure array transforms; caller re-serializes + writes) ──────────

export function findEvent(
    events: CalendarEvent[],
    id: string,
): CalendarEvent | undefined {
    return events.find(e => e.id === id)
}

/**
 * Parse an iCalendar/Google RRULE string into a Bismuth Recurrence (same subset the gcal
 * two-way sync supports: FREQ=DAILY|WEEKLY|MONTHLY, INTERVAL=2 only as weekly→biweekly,
 * BYDAY with DAILY or WEEKLY, UNTIL — no COUNT/YEARLY/RDATE/EXDATE and no ordinal days). The `RRULE:` prefix is optional. The
 * returned startDate is normalized to the first VALID occurrence on/after `startDate`
 * (Google's DTSTART semantics), so a weekly BYDAY rule never starts on an off-day.
 * Throws CALENDAR_RRULE_FORMAT_ERROR on an unsupported rule.
 */
export function recurrenceFromRRule(
    rrule: string,
    startDate: string,
): Recurrence {
    const body = rrule.trim().replace(/^rrule:/i, '')
    const parsed = parseRRule(
        [`RRULE:${body.toUpperCase()}`],
        startDate,
        newId(),
    )
    if (!parsed) {
        throw createError(
            'CALENDAR_RRULE_FORMAT_ERROR',
            `unsupported RRULE: ${rrule} (supported: FREQ=DAILY|WEEKLY|MONTHLY, INTERVAL=2 with FREQ=WEEKLY for biweekly, BYDAY with DAILY or WEEKLY and no ordinal like 2TU, UNTIL; a biweekly rule whose BYDAY names a day earlier in the week than the start needs WKST=<the start\'s weekday>)`,
        )
    }
    return { ...parsed, startDate: firstOccurrence(parsed) }
}

function stamp(
    e: Omit<CalendarEvent, 'id' | 'localUpdated'> & { id?: string },
): CalendarEvent {
    return { ...e, id: e.id ?? newId(), localUpdated: now() }
}

const TEXT_FIELDS = [
    'id',
    'title',
    'date',
    'startTime',
    'endTime',
    'location',
    'link',
    'description',
    'category',
] as const

/**
 * Refuse event fields of the wrong shape before they are written. A `categories` given as one
 * string (`"Work"`, or `'["Work"]'` quoted a second time) would otherwise be stored as a single
 * category whose name carries the quotes, which matches no category and draws uncoloured.
 * Throws EINVAL naming the field and the shape it takes.
 */
export function checkEventFields(fields: Record<string, unknown>): void {
    const bad = (msg: string) => {
        throw createError('EINVAL', msg)
    }
    for (const key of TEXT_FIELDS) {
        const v = fields[key]
        if (v !== undefined && v !== null && typeof v !== 'string')
            bad(`${key} must be a string, got ${JSON.stringify(v)}`)
    }
    const cats = fields.categories
    if (cats === undefined || cats === null) return
    if (!Array.isArray(cats) || cats.some(c => typeof c !== 'string'))
        bad(
            `categories must be an array of category names, like ["Work","Health"], got ${JSON.stringify(cats)}; ` +
                'use category for one name',
        )
}

export function addEvent(
    events: CalendarEvent[],
    event: Omit<CalendarEvent, 'id' | 'localUpdated'> & { id?: string },
): { events: CalendarEvent[]; event: CalendarEvent } {
    const created = stamp(event)
    return { events: [...events, created], event: created }
}

/** Update start/end/date (and any other fields) of an event by id. A new `date` on a repeating
 *  event moves its whole series, so the first occurrence lands on it. Throws if not found. */
export function moveEvent(
    events: CalendarEvent[],
    id: string,
    updates: Partial<CalendarEvent>,
): CalendarEvent[] {
    if (!findEvent(events, id))
        throw createError('CALENDAR_EVENT_NOT_FOUND', `no event with id ${id}`)
    const clean = { ...updates }
    delete (clean as Partial<CalendarEvent>).id
    return events.map(e => {
        if (e.id !== id) return e
        const next = { ...e, ...clean, localUpdated: now() }
        // A series falls on its rule's dates, not on `date`, so the rule is what moves.
        const rec = e.recurrence
        if (rec && clean.date && clean.date !== e.date && !('recurrence' in clean)) {
            const days = daysBetween(firstOccurrence(rec), clean.date)
            if (Number.isFinite(days)) next.recurrence = shiftRecurrence(rec, days)
        }
        return next
    })
}

export function deleteEvent(
    events: CalendarEvent[],
    id: string,
): CalendarEvent[] {
    if (!findEvent(events, id))
        throw createError('CALENDAR_EVENT_NOT_FOUND', `no event with id ${id}`)
    return events.filter(e => e.id !== id)
}

/**
 * Split a recurring series around `occurrenceDate`: drop the master entirely when
 * `occurrenceDate` equals the series startDate (no head segment), else truncate the
 * master's recurrence.endDate to dayBefore(occurrenceDate); then re-add a tail segment
 * from `tailAfter`, which resumes on a date that keeps the series on its days, plus a one-off
 * event for each occurrence before that date. Shared by overrideOccurrence (which then appends the edited single
 * event) and deleteOccurrence (which does not). Throws on a date the series does not fall on:
 * splitting there adds events.
 */
function splitSeriesAt(
    events: CalendarEvent[],
    master: CalendarEvent,
    recurrence: Recurrence,
    masterId: string,
    occurrenceDate: string,
): CalendarEvent[] {
    // includes, not length: a day its month lacks (02-30) expands to a later one
    if (!expandRecurrence(recurrence, occurrenceDate, occurrenceDate).includes(occurrenceDate))
        throw createError(
            'CALENDAR_NOT_AN_OCCURRENCE',
            `event ${masterId} does not occur on ${occurrenceDate}`,
        )
    let list = events.slice()
    const { seriesId, endDate: originalEndDate } = recurrence
    if (occurrenceDate === recurrence.startDate) {
        // Editing the FIRST occurrence: no head segment — drop the master entirely.
        list = list.filter(e => e.id !== masterId)
    } else {
        list = list.map(e =>
            e.id === masterId
                ? {
                      ...e,
                      recurrence: {
                          ...recurrence,
                          endDate: dayBefore(occurrenceDate),
                      },
                      localUpdated: now(),
                  }
                : e,
        )
    }
    const tail = tailAfter(recurrence, occurrenceDate)
    const { id: _id, ...masterRest } = master
    // Each day before the tail resumes is a one-day segment of the same series, so series-wide
    // edits, deletes and undo still reach it.
    for (const date of tail.singles)
        list.push(stamp({ ...masterRest, date, recurrence: { ...recurrence, startDate: date, endDate: date, seriesId } }))
    if (tail.start)
        list.push(
            stamp({
                ...masterRest,
                recurrence: {
                    ...recurrence,
                    startDate: tail.start,
                    endDate: originalEndDate,
                    seriesId,
                },
            }),
        )
    return list
}

/**
 * Override ONE occurrence of a recurring master: split the series around `occurrenceDate`
 * (truncate the head, re-add the tail as its own segment keeping the same seriesId) and
 * insert a standalone single event for that date carrying `updates`. This is how you edit
 * one day of a daily/weekly event without the recurring "ghost" fighting your edit.
 * Ported from EventStore.editOccurrence. Throws if the id isn't a recurring event.
 */
export function overrideOccurrence(
    events: CalendarEvent[],
    masterId: string,
    occurrenceDate: string,
    updates: Partial<CalendarEvent>,
): CalendarEvent[] {
    const master = findEvent(events, masterId)
    if (!master?.recurrence)
        throw createError(
            'CALENDAR_NOT_RECURRING',
            `event ${masterId} is not a recurring event`,
        )
    const list = splitSeriesAt(
        events,
        master,
        master.recurrence,
        masterId,
        occurrenceDate,
    )
    const { id: _mid, recurrence: _mrec, ...rest } = master
    const single = { ...updates }
    delete (single as Partial<CalendarEvent>).recurrence
    delete (single as Partial<CalendarEvent>).id
    list.push(stamp({ ...rest, ...single, date: occurrenceDate }))
    return list
}

/**
 * Delete ONE occurrence of a recurring master by splitting the series around it (no
 * replacement single event). Ported from EventStore.deleteOccurrence.
 */
export function deleteOccurrence(
    events: CalendarEvent[],
    masterId: string,
    occurrenceDate: string,
): CalendarEvent[] {
    const master = findEvent(events, masterId)
    if (!master?.recurrence)
        throw createError(
            'CALENDAR_NOT_RECURRING',
            `event ${masterId} is not a recurring event`,
        )
    return splitSeriesAt(
        events,
        master,
        master.recurrence,
        masterId,
        occurrenceDate,
    )
}

// ── category mutations (pure; mirror app/src/calendar/EventStore.ts semantics) ──
//
// Categories live in frontmatter as [{name, color}] and are referenced from events via
// `category` (primary) + `categories` (extra). `color` is any CSS color or a theme token
// (accent/green/…) — passed through unvalidated, exactly like the app. Rename/remove
// CASCADE into events; every event actually changed gets a fresh `localUpdated` stamp so
// the gcal sync (whose content signature includes `category`) treats it as a local edit
// and resolves conflicts correctly.

export interface CalendarPatch {
    frontmatter: Record<string, unknown>
    events: CalendarEvent[]
}

/** Add a category. Throws CALENDAR_CATEGORY_EXISTS on a duplicate name. */
export function addCategory(
    frontmatter: Record<string, unknown>,
    category: Category,
): Record<string, unknown> {
    const name = category.name?.trim()
    if (!name)
        throw createError(
            'CALENDAR_CATEGORY_FORMAT_ERROR',
            'category name required',
        )
    const cats = categoriesOf(frontmatter)
    if (cats.some(c => c.name === name))
        throw createError(
            'CALENDAR_CATEGORY_EXISTS',
            `category ${name} already exists`,
            409,
        )
    return {
        ...frontmatter,
        categories: [...cats, { name, color: category.color }],
    }
}

/**
 * Rename and/or recolor a category. A rename cascades into every event's `category` /
 * `categories` (stamping localUpdated on the events it changes). Throws if `name` is
 * unknown or the new name collides with another category.
 */
export function updateCategory(
    frontmatter: Record<string, unknown>,
    events: CalendarEvent[],
    name: string,
    updates: Partial<Category>,
): CalendarPatch {
    const cats = categoriesOf(frontmatter)
    const idx = cats.findIndex(c => c.name === name)
    if (idx === -1)
        throw createError(
            'CALENDAR_CATEGORY_NOT_FOUND',
            `no category named ${name}`,
            404,
        )
    const nextName = updates.name?.trim()
    if (nextName && nextName !== name && cats.some(c => c.name === nextName)) {
        throw createError(
            'CALENDAR_CATEGORY_EXISTS',
            `category ${nextName} already exists`,
            409,
        )
    }
    const nextCats = cats.slice()
    nextCats[idx] = {
        ...nextCats[idx],
        ...(nextName ? { name: nextName } : {}),
        ...(updates.color !== undefined ? { color: updates.color } : {}),
    }
    let nextEvents = events
    if (nextName && nextName !== name) {
        nextEvents = events.map(e => {
            let ev = e
            if (e.category === name) ev = { ...ev, category: nextName }
            if (e.categories?.includes(name))
                ev = {
                    ...ev,
                    categories: e.categories.map(c =>
                        c === name ? nextName : c,
                    ),
                }
            return ev === e ? e : { ...ev, localUpdated: now() }
        })
    }
    return {
        frontmatter: { ...frontmatter, categories: nextCats },
        events: nextEvents,
    }
}

/**
 * Remove a category, clearing it from events (or reassigning them to `reassignTo`, which
 * must be another existing category). Changed events get a fresh localUpdated stamp.
 */
export function removeCategory(
    frontmatter: Record<string, unknown>,
    events: CalendarEvent[],
    name: string,
    reassignTo?: string,
): CalendarPatch {
    const cats = categoriesOf(frontmatter)
    if (!cats.some(c => c.name === name))
        throw createError(
            'CALENDAR_CATEGORY_NOT_FOUND',
            `no category named ${name}`,
            404,
        )
    if (reassignTo !== undefined) {
        if (reassignTo === name)
            throw createError(
                'CALENDAR_CATEGORY_FORMAT_ERROR',
                'cannot reassign to the category being removed',
            )
        if (!cats.some(c => c.name === reassignTo)) {
            throw createError(
                'CALENDAR_CATEGORY_NOT_FOUND',
                `no category named ${reassignTo} to reassign to`,
                404,
            )
        }
    }
    const nextEvents = events.map(e => {
        let ev = e
        if (e.category === name) ev = { ...ev, category: reassignTo }
        if (e.categories?.includes(name)) {
            const mapped = e.categories
                .map(c => (c === name ? reassignTo : c))
                .filter((c): c is string => !!c)
            const deduped = [...new Set(mapped)]
            ev = { ...ev, categories: deduped.length ? deduped : undefined }
        }
        return ev === e ? e : { ...ev, localUpdated: now() }
    })
    return {
        frontmatter: {
            ...frontmatter,
            categories: cats.filter(c => c.name !== name),
        },
        events: nextEvents,
    }
}
