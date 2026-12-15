import { CalendarEvent, Category, EventsFile } from './types'
import {
    type Recurrence,
    expandRecurrence,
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
     * since a recurring event's days come from its rule.
     */
    async editSeries(
        seriesId: string,
        updates: Partial<CalendarEvent>,
        occurrenceDate?: string,
    ): Promise<void> {
        const { date, recurrence, ...rest } = updates
        const masters = this.data.events.filter(
            e => e.recurrence?.seriesId === seriesId,
        )
        const days = occurrenceDate && date ? daysBetween(occurrenceDate, date) : 0
        for (const m of masters) {
            // A series is several segments, each with its own span: the form's rule fields
            // apply to every segment, its start, end and seriesId (those of the segment it was
            // opened on) to none.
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
        const { seriesId, endDate: originalEndDate } = master.recurrence!
        await this.truncateSeriesBefore(master, occurrenceDate)
        // The tail resumes on a date that keeps the series on its days; occurrences before it
        // stay as one-off events.
        const tail = tailAfter(master.recurrence!, occurrenceDate)
        const { id, ...masterRest } = master
        // Each day before the tail resumes is a one-day segment of the same series, so series-wide
        // edits, deletes and undo still reach it.
        for (const date of tail.singles)
            await this.addEvent({
                ...masterRest,
                date,
                recurrence: { ...master.recurrence!, startDate: date, endDate: date, seriesId },
            })
        if (tail.start)
            await this.addEvent({
                ...masterRest,
                recurrence: {
                    ...master.recurrence!,
                    startDate: tail.start,
                    endDate: originalEndDate,
                    seriesId,
                },
            })
    }

    async editFollowing(
        masterId: string,
        occurrenceDate: string,
        updates: Partial<CalendarEvent>,
    ): Promise<void> {
        const master = this.data.events.find(e => e.id === masterId)
        if (!master?.recurrence) return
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
        const recurrence = shiftRecurrence(
            {
                ...master.recurrence,
                ...(updates.recurrence ?? {}),
                startDate: occurrenceDate,
                endDate: originalEndDate,
                seriesId: uuid(),
            },
            days,
        )
        // The old segment ends before whichever comes first, the dragged occurrence or the new
        // segment's first day: a series moved earlier must not overlap its own old tail.
        const cut =
            recurrence.startDate < occurrenceDate
                ? recurrence.startDate
                : occurrenceDate
        await this.truncateSeriesBefore(master, cut)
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
            await this.updateEvent(seg.id, {
                ...fields,
                date: addDaysISO(seg.date, days),
                recurrence: { ...shiftRecurrence(rule, days), seriesId: recurrence.seriesId },
            })
        }
        const { id: _mid, ...masterRest } = master
        const segment = keepFortnight(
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

/**
 * Where a new segment of a series starts so it falls on the same weeks as `before`, the series it
 * continues (already moved by any drag). A biweekly rule counts its fortnights from its start
 * date, so a segment starting mid-fortnight (the Thursday of a Tuesday and Thursday series) would
 * count from there and land on the other week. It starts instead on the next fortnight of the old
 * count, and the days before that in the current fortnight are kept apart as `singles`. Other
 * rules start where they are.
 */
function keepFortnight(
    before: Recurrence,
    rule: Recurrence,
): { rule: Recurrence; start: string | null; singles: string[] } {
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
