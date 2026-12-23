import { CalendarEvent, Category, EventsFile } from './types'
import {
    type Recurrence,
    expandRecurrence,
    matchesRecurrence,
    daysBetween,
    shiftRecurrence,
    tailAfter,
} from '../../../core/src/bases/recurrence'
import { addDaysISO } from '../../../core/src/dates'

export const uuid = () => crypto.randomUUID()

export interface CalendarStorage {
    load(): EventsFile | null
    save(data: EventsFile): void
}

export class MemoryBackend implements CalendarStorage {
    private data: EventsFile | null = null
    load() {
        return this.data
    }
    save(d: EventsFile) {
        this.data = structuredClone(d)
    }
}

export class EventStore {
    private data: EventsFile = { events: [], categories: [] }
    constructor(private storage: CalendarStorage = new MemoryBackend()) {}

    async load(): Promise<void> {
        const raw = this.storage.load()
        this.data = {
            events: raw?.events ?? [],
            categories: raw?.categories ?? [],
        }
    }
    /** The stored rows, a recurring series as its segments rather than its occurrences. */
    rows(): CalendarEvent[] {
        return this.data.events
    }

    private async save(): Promise<void> {
        this.storage.save(this.data)
    }

    getEventsForRange(rangeStart: string, rangeEnd: string): CalendarEvent[] {
        const result: CalendarEvent[] = []
        for (const event of this.data.events) {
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
        return result
    }

    // Return a fresh array, not the live internal one: callers assign this straight to
    // a Solid signal (`categories.value = store.getCategories()`), and Solid skips the
    // update if the reference is unchanged — so an in-place category edit would never
    // re-render. A new array each call makes those assignments actually propagate.
    getCategories(): Category[] {
        return [...this.data.categories]
    }

    async addEvent(event: Omit<CalendarEvent, 'id'>): Promise<CalendarEvent> {
        const newEvent = {
            ...event,
            id: uuid(),
            localUpdated: new Date().toISOString(),
        }
        this.data.events.push(newEvent)
        await this.save()
        return newEvent
    }

    async updateEvent(
        id: string,
        updates: Partial<CalendarEvent>,
    ): Promise<void> {
        const idx = this.data.events.findIndex(e => e.id === id)
        if (idx !== -1) {
            this.data.events[idx] = {
                ...this.data.events[idx],
                ...updates,
                localUpdated: new Date().toISOString(),
            }
            await this.save()
        }
    }

    async deleteEvent(id: string): Promise<void> {
        this.data.events = this.data.events.filter(e => e.id !== id)
        await this.save()
    }

    async editOccurrence(
        masterId: string,
        occurrenceDate: string,
        updates: Partial<CalendarEvent>,
    ): Promise<void> {
        const master = this.data.events.find(e => e.id === masterId)
        if (!master?.recurrence) return
        await this.splitSeriesAroundOccurrence(master, occurrenceDate)
        const { id, recurrence, ...rest } = master
        const { recurrence: _excluded, ...singleUpdates } =
            updates as CalendarEvent
        // A drag or a date edit names the day the occurrence moves to; without one it stays put.
        await this.addEvent({
            ...rest,
            ...singleUpdates,
            date: updates.date ?? occurrenceDate,
        })
    }

    /**
     * Apply `updates` to every segment of a series. When `occurrenceDate` is given and
     * `updates.date` moves that occurrence to another day, the whole series moves by the same
     * number of days (start, end and weekdays); `date` itself is never copied onto the masters,
     * since a recurring event's days come from its rule. A changed end date ends or extends the
     * series there, and `recurrence: undefined` leaves one event on the opened day.
     */
    async editSeries(
        seriesId: string,
        updates: Partial<CalendarEvent>,
        occurrenceDate?: string,
    ): Promise<void> {
        const { date, recurrence, ...rest } = updates
        let masters = this.segmentsOf(seriesId)
        // The segment the form was opened on: its end is the one the form showed.
        const opened = occurrenceDate
            ? masters.find(e => fallsOn(e, occurrenceDate))
            : undefined
        if ('recurrence' in updates && !recurrence) {
            const kept = opened ?? masters[0]
            if (!kept) return
            this.data.events = this.data.events.filter(e => e === kept || !masters.includes(e))
            await this.updateEvent(kept.id, { ...updates, date: date ?? occurrenceDate ?? kept.date })
            return
        }
        const days = occurrenceDate && date ? daysBetween(occurrenceDate, date) : 0
        if (opened && recurrence && 'endDate' in recurrence && recurrence.endDate !== opened.recurrence!.endDate) {
            // the move below shifts every end by `days`, so the typed one lands as typed
            const end = recurrence.endDate && addDaysISO(recurrence.endDate, -days)
            if (end && !masters.some(m => expandRecurrence(m.recurrence!, m.recurrence!.startDate, end).length))
                throw new Error('The end date is before the series starts')
            await this.endSeries(seriesId, end)
            masters = this.segmentsOf(seriesId)
        }
        if (recurrence && masters.length > 1 && ruleChanges(masters, recurrence)) {
            await this.redoSeries(masters, recurrence)
            return this.editSeries(seriesId, { ...rest, ...(days ? { date } : {}) }, occurrenceDate)
        }
        for (const m of masters) {
            // A series is several segments, each with its own span: the form's rule fields
            // apply to every segment, its start and seriesId (those of the segment it was opened
            // on) to none, and its end only through endSeries above.
            const rule = recurrence
                ? { ...m.recurrence!, type: recurrence.type, daysOfWeek: recurrence.daysOfWeek }
                : m.recurrence!
            await this.updateEvent(m.id, {
                ...rest,
                recurrence: rule,
                ...(days
                    ? {
                          date: addDaysISO(m.date, days),
                          recurrence: shiftRecurrence(rule, days),
                      }
                    : {}),
            })
        }
    }

    private segmentsOf(seriesId: string): CalendarEvent[] {
        return this.data.events.filter(e => e.recurrence?.seriesId === seriesId)
    }

    /** Ends a series on `end`, or never when undefined: segments starting later go, the rest stop
     *  there, and a later end carries on from the last one. Days cut out before stay out. */
    private async endSeries(seriesId: string, end: string | undefined): Promise<void> {
        const segs = this.segmentsOf(seriesId)
        const open = segs.some(e => !e.recurrence!.endDate)
        const reach = segs.reduce((a, e) => ((e.recurrence!.endDate ?? '') > a ? e.recurrence!.endDate! : a), '')
        if (end) {
            this.data.events = this.data.events.filter(
                e => e.recurrence?.seriesId !== seriesId || e.recurrence.startDate <= end,
            )
            await this.save()
            for (const seg of this.segmentsOf(seriesId))
                if (!seg.recurrence!.endDate || seg.recurrence!.endDate > end)
                    await this.updateEvent(seg.id, { recurrence: { ...seg.recurrence!, endDate: end } })
        }
        if (open || (end && end <= reach)) return
        const rows = this.segmentsOf(seriesId).sort((a, b) =>
            a.recurrence!.startDate.localeCompare(b.recurrence!.startDate),
        )
        const last = rows.find(e => e.recurrence!.endDate === reach)!
        if (!isOneDay(last)) {
            await this.updateEvent(last.id, { recurrence: { ...last.recurrence!, endDate: end } })
            return
        }
        const anchor = rows.findLast(e => !isOneDay(e)) ?? last
        await this.resumeSeries(anchor, { ...anchor.recurrence!, endDate: end }, reach)
    }

    /** Adds the rows that carry `row`'s series on after `date` under `rule`. */
    private async resumeSeries(row: CalendarEvent, rule: Recurrence, date: string): Promise<void> {
        // The tail resumes on a date that keeps the series on its days; occurrences before it
        // stay as one-off events.
        const tail = tailAfter(rule, date)
        const { id, ...fields } = row
        // Each day before the tail resumes is a one-day segment of the same series, so series-wide
        // edits, deletes and undo still reach it.
        for (const day of tail.singles)
            await this.addEvent({
                ...fields,
                date: day,
                recurrence: { ...rule, startDate: day, endDate: day },
            })
        if (tail.start)
            await this.addEvent({
                ...fields,
                recurrence: { ...rule, startDate: tail.start },
            })
    }

    /**
     * Give a cut series a new rule. Its segments, the one-day ones kept apart on the old weekdays
     * included, are replaced by the new rule over the series' whole span; a day the old rule had
     * and the series no longer has (deleted, or edited apart into an event of its own) stays out.
     */
    private async redoSeries(
        masters: CalendarEvent[],
        recurrence: Partial<Recurrence>,
    ): Promise<void> {
        const segs = [...masters].sort((a, b) =>
            a.recurrence!.startDate.localeCompare(b.recurrence!.startDate),
        )
        const anchor = segs.find(e => !isOneDay(e)) ?? segs[0]
        const old = anchor.recurrence!
        const first = segs[0].recurrence!.startDate
        // A biweekly series counts its fortnights from the anchor; the redo starts on the fortnight
        // that holds the first day left, and the old days before that day count as gone.
        const from =
            old.type === 'biweekly'
                ? addDaysISO(old.startDate, -14 * Math.ceil(daysBetween(first, old.startDate) / 14))
                : first
        const open = segs.some(e => !e.recurrence!.endDate)
        const ends = segs.flatMap(e => [e.recurrence!.startDate, e.recurrence!.endDate ?? ''])
        const last = ends.reduce((a, b) => (b > a ? b : a))
        const present = new Set(segs.flatMap(e => expandRecurrence(e.recurrence!, from, last)))
        const gone = occurrencesOf(old, from, last).filter(d => !present.has(d))
        const segment = keepPlace(old, {
            ...old,
            type: recurrence.type ?? old.type,
            daysOfWeek: recurrence.daysOfWeek,
            startDate: from,
            endDate: open ? undefined : last,
        })
        const { id, date: _d, recurrence: _r, ...fields } = anchor
        this.data.events = this.data.events.filter(e => e === anchor || !segs.includes(e))
        if (segment.start)
            await this.updateEvent(anchor.id, {
                date: segment.start,
                recurrence: { ...segment.rule, startDate: segment.start },
            })
        else await this.deleteEvent(anchor.id)
        for (const date of segment.singles)
            await this.addEvent({
                ...fields,
                date,
                recurrence: { ...segment.rule, startDate: date, endDate: date },
            })
        for (const date of gone) {
            const row = this.data.events.find(
                e =>
                    e.recurrence?.seriesId === old.seriesId &&
                    expandRecurrence(e.recurrence, date, date).length > 0,
            )
            if (row) await this.deleteOccurrence(row.id, date)
        }
    }

    /** The rows of a series that start after `date`: the segments a "this and following" edit or
     *  delete from `date` replaces. */
    private laterSegments(seriesId: string, date: string): CalendarEvent[] {
        return this.data.events.filter(
            e => e.recurrence?.seriesId === seriesId && e.recurrence.startDate > date,
        )
    }

    private async truncateSeriesBefore(
        master: CalendarEvent,
        occurrenceDate: string,
    ): Promise<void> {
        // A cut at or before the FIRST occurrence leaves no head segment to keep, so drop the
        // master entirely rather than leaving a zombie with endDate < startDate.
        if (occurrenceDate <= master.recurrence!.startDate) {
            await this.deleteEvent(master.id)
            return
        }
        await this.updateEvent(master.id, {
            recurrence: {
                ...master.recurrence!,
                endDate: addDaysISO(occurrenceDate, -1),
            },
        })
    }

    /**
     * Split a recurring series around ONE occurrence: drop-or-truncate the head segment, then re-add
     * the tail segment when the series continued past that date.
     *
     * Shared verbatim by editOccurrence and deleteOccurrence, which carried byte-identical copies of
     * this block (the only difference was the word "Editing" vs "Deleting" in the comment).
     * editOccurrence is exactly this plus one extra addEvent for the edited occurrence itself.
     */
    private async splitSeriesAroundOccurrence(
        master: CalendarEvent,
        occurrenceDate: string,
    ): Promise<void> {
        await this.truncateSeriesBefore(master, occurrenceDate)
        await this.resumeSeries(master, master.recurrence!, occurrenceDate)
    }

    async editFollowing(
        masterId: string,
        occurrenceDate: string,
        updates: Partial<CalendarEvent>,
    ): Promise<void> {
        const master = this.data.events.find(e => e.id === masterId)
        if (!master?.recurrence) return
        if ('recurrence' in updates && !updates.recurrence) {
            // repeat none: the series ends before this day, which stays as one event
            await this.deleteFollowing(masterId, occurrenceDate)
            const { id, ...row } = master
            await this.addEvent({ ...row, ...updates, date: updates.date ?? occurrenceDate })
            return
        }
        const end = updates.recurrence?.endDate
        const endChanged =
            !!updates.recurrence && 'endDate' in updates.recurrence && end !== master.recurrence.endDate
        if (endChanged && end && end < (updates.date ?? occurrenceDate))
            throw new Error('The end date is before this event')
        // A cut series is several segments; "following" reaches the ones after this one too.
        // Each keeps its own span, so the days deleted or edited apart between them stay so.
        const later = this.laterSegments(master.recurrence.seriesId, occurrenceDate)
        const originalEndDate = master.recurrence.endDate
        // A one-day segment's own start counts no fortnights; a longer segment's does.
        const anchor = [master, ...later].find(e => !isOneDay(e)) ?? master
        // The new segment moves by as many days as the occurrence did, so a drag from Wednesday
        // to Tuesday makes the rest of the series fall on Tuesdays.
        const days = updates.date
            ? daysBetween(occurrenceDate, updates.date)
            : 0
        let recurrence = shiftRecurrence(
            {
                ...master.recurrence,
                ...(updates.recurrence ?? {}),
                startDate: occurrenceDate,
                endDate: originalEndDate,
                seriesId: uuid(),
            },
            days,
        )
        // A monthly drag sets the day of the month; the segment ends on its last month's moved day,
        // so a month cut from the series does not come back.
        if (days && recurrence.type === 'monthly')
            recurrence = {
                ...recurrence,
                ...monthlyEnd(master.recurrence, Number(recurrence.startDate.slice(8)), occurrenceDate),
            }
        // The old segment ends before the dragged occurrence: its days before that one stay.
        await this.truncateSeriesBefore(master, occurrenceDate)
        const { id, date: _d, recurrence: _r, ...fields } = updates
        for (const seg of later) {
            // A one-day segment holds a day kept apart on the old rule's weekdays; a new rule would
            // drop it, so it keeps its own.
            const rule = isOneDay(seg)
                ? seg.recurrence!
                : {
                      ...seg.recurrence!,
                      type: recurrence.type,
                      daysOfWeek: recurrence.daysOfWeek,
                  }
            let moved = shiftRecurrence(rule, days)
            // A monthly series dragged off a clamped day (Feb 28 of a 31st series to Feb 27) takes
            // the dragged day's day of the month; shifting each later segment by the same days
            // would put those on the 30th.
            if (days && moved.type === 'monthly') {
                const day = Number(recurrence.startDate.slice(8))
                const start = withDay(moved.startDate, day)
                moved = { ...moved, startDate: start, ...monthlyEnd(rule, day) }
                if (isOneDay(seg)) moved.endDate = start
            }
            await this.updateEvent(seg.id, {
                ...fields,
                date: isOneDay(seg) ? moved.startDate : addDaysISO(seg.date, days),
                recurrence: { ...moved, seriesId: recurrence.seriesId },
            })
        }
        const { id: _mid, ...masterRest } = master
        const segment = keepPlace(
            shiftRecurrence(anchor.recurrence!, days),
            recurrence,
        )
        // Each day before the new segment's first fortnight is a one-day segment of the new
        // series, so its series-wide edits, deletes and undo still reach it.
        for (const date of segment.singles)
            await this.addEvent({
                ...masterRest,
                ...updates,
                date,
                recurrence: { ...segment.rule, startDate: date, endDate: date },
            })
        if (segment.start)
            await this.addEvent({
                ...masterRest,
                ...updates,
                date: segment.start,
                recurrence: { ...segment.rule, startDate: segment.start },
            })
        // A series moved earlier lands on days before the dragged occurrence; an old occurrence on
        // one of those days is replaced by the moved one, never doubled.
        if (recurrence.startDate < occurrenceDate)
            await this.dropDoubled(
                master.recurrence.seriesId,
                recurrence.seriesId,
                recurrence.startDate,
                addDaysISO(occurrenceDate, -1),
            )
        if (endChanged) await this.endSeries(recurrence.seriesId, end)
    }

    /** Takes out of series `oldId` each of its days in [from, to] that series `newId` also has. */
    private async dropDoubled(oldId: string, newId: string, from: string, to: string): Promise<void> {
        const daysOf = (id: string) =>
            this.data.events
                .filter(e => e.recurrence?.seriesId === id)
                .flatMap(e => expandRecurrence(e.recurrence!, from, to))
        const moved = new Set(daysOf(newId))
        for (const date of new Set(daysOf(oldId))) {
            if (!moved.has(date)) continue
            const row = this.data.events.find(
                e =>
                    e.recurrence?.seriesId === oldId &&
                    expandRecurrence(e.recurrence, date, date).length > 0,
            )
            if (row) await this.deleteOccurrence(row.id, date)
        }
    }

    async deleteOccurrence(
        masterId: string,
        occurrenceDate: string,
    ): Promise<void> {
        const master = this.data.events.find(e => e.id === masterId)
        if (!master?.recurrence) return
        await this.splitSeriesAroundOccurrence(master, occurrenceDate)
    }

    async deleteSeries(seriesId: string): Promise<void> {
        this.data.events = this.data.events.filter(
            e => e.recurrence?.seriesId !== seriesId,
        )
        await this.save()
    }

    async deleteFollowing(
        masterId: string,
        occurrenceDate: string,
    ): Promise<void> {
        const master = this.data.events.find(e => e.id === masterId)
        if (!master?.recurrence) return
        const later = this.laterSegments(master.recurrence.seriesId, occurrenceDate)
        this.data.events = this.data.events.filter(e => !later.includes(e))
        await this.truncateSeriesBefore(master, occurrenceDate)
    }

    /** Puts snapshot rows back with their ORIGINAL ids: a row with the same id is replaced,
     *  anything else is appended. */
    async restoreEvents(rows: CalendarEvent[]): Promise<void> {
        for (const row of structuredClone(rows)) {
            const at = this.data.events.findIndex(e => e.id === row.id)
            if (at >= 0) this.data.events[at] = row
            else this.data.events.push(row)
        }
        await this.save()
    }

    async addCategory(category: Category, index?: number): Promise<void> {
        if (index === undefined) this.data.categories.push(category)
        else this.data.categories.splice(index, 0, category)
        await this.save()
    }

    async updateCategory(
        name: string,
        updates: Partial<Category>,
    ): Promise<void> {
        const idx = this.data.categories.findIndex(c => c.name === name)
        if (idx !== -1) {
            this.data.categories[idx] = {
                ...this.data.categories[idx],
                ...updates,
            }
            if (updates.name && updates.name !== name) {
                const renamed = updates.name
                this.data.events = this.data.events.map(e => {
                    let ev = e
                    if (e.category === name) ev = { ...ev, category: renamed }
                    if (e.categories?.includes(name))
                        ev = {
                            ...ev,
                            categories: ev.categories!.map(c =>
                                c === name ? renamed : c,
                            ),
                        }
                    return ev
                })
            }
            await this.save()
        }
    }

    async deleteCategory(name: string, reassignTo?: string): Promise<void> {
        this.data.categories = this.data.categories.filter(c => c.name !== name)
        this.data.events = this.data.events.map(e => {
            let ev = e
            if (e.category === name)
                ev = { ...ev, category: reassignTo ?? undefined }
            if (e.categories?.includes(name)) {
                const next = ev
                    .categories!.map(c => (c === name ? reassignTo : c))
                    .filter((c): c is string => !!c)
                ev = { ...ev, categories: [...new Set(next)] }
            }
            return ev
        })
        await this.save()
    }
}

/** A one-day segment: a day a cut kept apart from the rest of its series. */
const isOneDay = (e: CalendarEvent): boolean =>
    !!e.recurrence && e.recurrence.startDate === e.recurrence.endDate

/** Whether giving `recurrence`'s type and weekdays to the segments of a series changes its days. */
function ruleChanges(masters: CalendarEvent[], recurrence: Partial<Recurrence>): boolean {
    // A weekly or biweekly rule with no weekdays falls on its start's weekday; other rules have none.
    const key = (r: Recurrence) =>
        r.type === 'weekly' || r.type === 'biweekly'
            ? `${r.type} ${(r.daysOfWeek?.length ? [...r.daysOfWeek] : [weekdayOf(r.startDate)])
                  .sort((a, b) => a - b)
                  .join(',')}`
            : `${r.type}`
    return masters.some(
        m =>
            key(m.recurrence!) !==
            key({ ...m.recurrence!, type: recurrence.type ?? m.recurrence!.type, daysOfWeek: recurrence.daysOfWeek }),
    )
}

/** The end of a monthly segment moved onto `day`: its last occurrence's month, on that day. */
function monthlyEnd(rule: Recurrence, day: number, from = rule.startDate): { endDate?: string } {
    if (!rule.endDate) return {}
    const last = expandRecurrence(rule, from, rule.endDate).at(-1)
    return last ? { endDate: withDay(last, day) } : {}
}

/** `iso`'s month on `day`, or on the month's last day when it is shorter. */
function withDay(iso: string, day: number): string {
    const y = Number(iso.slice(0, 4))
    const m = Number(iso.slice(5, 7))
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
    return `${iso.slice(0, 8)}${String(Math.min(day, last)).padStart(2, '0')}`
}

const fallsOn = (e: CalendarEvent, date: string): boolean =>
    expandRecurrence(e.recurrence!, date, date).length > 0

const weekdayOf = (iso: string): number => new Date(`${iso}T00:00:00Z`).getUTCDay()

/** The days in [from, to] a rule falls on, counted as if it ran back before its own start. */
function occurrencesOf(rec: Recurrence, from: string, to: string): string[] {
    let rule = rec
    if (rec.type === 'biweekly' && rec.startDate > from)
        rule = {
            ...rec,
            startDate: addDaysISO(rec.startDate, -14 * Math.ceil(daysBetween(from, rec.startDate) / 14)),
        }
    const out: string[] = []
    for (let d = from; d <= to; d = addDaysISO(d, 1)) if (matchesRecurrence(rule, d)) out.push(d)
    return out
}

/**
 * Where a new segment of a series starts so it falls on the same days as `before`, the series it
 * continues (already moved by any drag). A monthly rule takes its day of the month from its start
 * date, so a segment starting on a clamped day (Feb 28 of a 31st series) would move to the 28th: it
 * starts instead on the next month that has the day, and the clamped day is kept apart. A
 * biweekly rule counts its fortnights from its start date, so a segment starting mid-fortnight
 * (the Thursday of a Tuesday and Thursday series) would count from there and land on the other
 * week. It starts instead on the next fortnight of the old
 * count, and the days before that in the current fortnight are kept apart as `singles`. Other
 * rules start where they are.
 */
function keepPlace(
    before: Recurrence,
    rule: Recurrence,
): { rule: Recurrence; start: string | null; singles: string[] } {
    if (before.type === 'monthly' && rule.type === 'monthly') {
        // Only a clamped day of `before` itself: a day the series was dragged to sets a new day.
        if (
            before.startDate.slice(8) === rule.startDate.slice(8) ||
            !matchesRecurrence(before, rule.startDate)
        )
            return { rule, start: rule.startDate, singles: [] }
        const tail = tailAfter({ ...before, endDate: rule.endDate }, rule.startDate)
        return {
            rule: tail.start ? { ...rule, startDate: tail.start } : rule,
            start: tail.start,
            singles: [rule.startDate, ...tail.singles],
        }
    }
    if (before.type !== 'biweekly' || rule.type !== 'biweekly')
        return { rule, start: rule.startDate, singles: [] }
    const into = ((daysBetween(before.startDate, rule.startDate) % 14) + 14) % 14
    if (!into) return { rule, start: rule.startDate, singles: [] }
    // Name the weekdays, so a rule anchored on another day of the week keeps the same ones.
    const fixed: Recurrence = {
        ...rule,
        daysOfWeek: rule.daysOfWeek ?? [new Date(`${rule.startDate}T00:00:00Z`).getUTCDay()],
    }
    const fortnight = addDaysISO(rule.startDate, -into)
    let start: string | null = addDaysISO(fortnight, 14)
    if (rule.endDate && start > rule.endDate) start = null
    const until = start ? addDaysISO(start, -1) : rule.endDate!
    const singles = expandRecurrence(
        { ...fixed, startDate: fortnight, endDate: until },
        rule.startDate,
        until,
    )
    return { rule: fixed, start, singles }
}
