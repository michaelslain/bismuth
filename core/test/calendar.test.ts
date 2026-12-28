import { describe, expect, test } from 'bun:test'
import {
    parseCalendarFile,
    serializeCalendarFile,
    emptyCalendarFile,
    isCalendarBase,
    categoriesOf,
    eventsForDay,
    eventsForRange,
    eventsInWindow,
    searchEvents,
    detectOverlaps,
    addEvent,
    moveEvent,
    deleteEvent,
    overrideOccurrence,
    deleteOccurrence,
    findEvent,
    recurrenceFromRRule,
    addCategory,
    updateCategory,
    removeCategory,
    type CalendarEvent,
    type Recurrence,
} from '../src/calendar'
import { readBaseConfigRaw } from '../src/bases/baseFile'

function baseFile(
    events: CalendarEvent[],
    extraFm: Record<string, unknown> = {},
): string {
    return serializeCalendarFile(
        { type: 'base', view: 'calendar', ...extraFm },
        events,
    )
}

const rec = (over: Partial<Recurrence> = {}): Recurrence => ({
    type: 'daily',
    startDate: '2026-01-01',
    seriesId: 'series-1',
    ...over,
})

describe('parse/serialize', () => {
    test('round-trips events + preserves the whole frontmatter', () => {
        const text = `---
type: base
view: calendar
title: My Cal
customKey: keep-me
categories:
  - name: Work
    color: "#ff0000"
---

- id: e1
  title: Standup
  date: 2026-01-02
  startTime: "09:00"
  endTime: "09:30"
  category: Work
`
        const { frontmatter, events } = parseCalendarFile(text)
        expect(frontmatter.customKey).toBe('keep-me')
        expect(frontmatter.title).toBe('My Cal')
        expect(categoriesOf(frontmatter)).toEqual([
            { name: 'Work', color: '#ff0000' },
        ])
        expect(events).toHaveLength(1)
        expect(events[0]).toMatchObject({
            id: 'e1',
            title: 'Standup',
            date: '2026-01-02',
            startTime: '09:00',
            endTime: '09:30',
            category: 'Work',
        })

        // Re-serialize and re-parse: frontmatter (incl. customKey) survives.
        const out = serializeCalendarFile(frontmatter, events)
        const again = parseCalendarFile(out)
        expect(again.frontmatter.customKey).toBe('keep-me')
        expect(again.events[0].title).toBe('Standup')
    })

    test('recurrence round-trips through the JSON-string column', () => {
        const e: CalendarEvent = {
            id: 'r1',
            title: 'Daily',
            date: '2026-01-01',
            recurrence: rec(),
        }
        const parsed = parseCalendarFile(baseFile([e]))
        expect(parsed.events[0].recurrence).toEqual(rec())
    })
})

describe('add / move / delete', () => {
    test('addEvent stamps id + localUpdated', () => {
        const { events, event } = addEvent([], {
            title: 'New',
            date: '2026-01-05',
        })
        expect(events).toHaveLength(1)
        expect(event.id).toBeTruthy()
        expect(event.localUpdated).toBeTruthy()
    })

    test('moveEvent changes date/time and throws on unknown id', () => {
        const start = addEvent([], {
            title: 'A',
            date: '2026-01-05',
            startTime: '10:00',
            endTime: '11:00',
        }).events
        const id = start[0].id
        const next = moveEvent(start, id, {
            date: '2026-01-06',
            startTime: '12:00',
            endTime: '13:00',
        })
        expect(findEvent(next, id)).toMatchObject({
            date: '2026-01-06',
            startTime: '12:00',
            endTime: '13:00',
        })
        expect(() => moveEvent(start, 'nope', { date: '2026-01-07' })).toThrow()
    })

    test('deleteEvent removes by id and throws on unknown id', () => {
        const start = addEvent([], { title: 'A', date: '2026-01-05' }).events
        const id = start[0].id
        expect(deleteEvent(start, id)).toHaveLength(0)
        expect(() => deleteEvent(start, 'nope')).toThrow()
    })
})

describe('queries + overlap detection', () => {
    test('eventsForDay expands a daily recurrence to one instance', () => {
        const events: CalendarEvent[] = [
            {
                id: 'r1',
                title: 'Daily',
                date: '2026-01-01',
                startTime: '09:00',
                endTime: '09:30',
                recurrence: rec(),
            },
            {
                id: 's1',
                title: 'One-off',
                date: '2026-01-03',
                startTime: '14:00',
                endTime: '15:00',
            },
        ]
        const day = eventsForDay(events, '2026-01-03')
        expect(day.map(e => e.id).sort()).toEqual(['r1', 's1'])
        expect(day.find(e => e.id === 'r1')!.date).toBe('2026-01-03')
    })

    test('eventsForRange expands across multiple days', () => {
        const events: CalendarEvent[] = [
            { id: 'r1', title: 'Daily', date: '2026-01-01', recurrence: rec() },
        ]
        expect(eventsForRange(events, '2026-01-01', '2026-01-03')).toHaveLength(
            3,
        )
    })

    test('detectOverlaps finds intersecting timed events, ignores all-day', () => {
        const day: CalendarEvent[] = [
            {
                id: 'a',
                title: 'A',
                date: '2026-01-03',
                startTime: '09:00',
                endTime: '10:00',
            },
            {
                id: 'b',
                title: 'B',
                date: '2026-01-03',
                startTime: '09:30',
                endTime: '11:00',
            },
            {
                id: 'c',
                title: 'C',
                date: '2026-01-03',
                startTime: '11:00',
                endTime: '12:00',
            }, // touches b's end, no overlap
            { id: 'd', title: 'AllDay', date: '2026-01-03' },
        ]
        const pairs = detectOverlaps(day)
        expect(pairs).toHaveLength(1)
        expect([pairs[0].a.id, pairs[0].b.id].sort()).toEqual(['a', 'b'])
    })
})

describe('per-occurrence override of a recurring event', () => {
    test('override a middle occurrence splits the series into head + tail + single', () => {
        const events: CalendarEvent[] = [
            {
                id: 'r1',
                title: 'Daily',
                date: '2026-01-01',
                startTime: '09:00',
                endTime: '09:30',
                recurrence: rec(),
            },
        ]
        // Override Jan 3 → move to 14:00.
        const next = overrideOccurrence(events, 'r1', '2026-01-03', {
            startTime: '14:00',
            endTime: '15:00',
        })

        // Jan 2 still from the recurring head; Jan 3 is the single override; Jan 4 from the tail.
        const jan2 = eventsForDay(next, '2026-01-02')
        expect(jan2).toHaveLength(1)
        expect(jan2[0].startTime).toBe('09:00')

        const jan3 = eventsForDay(next, '2026-01-03')
        expect(jan3).toHaveLength(1)
        expect(jan3[0].startTime).toBe('14:00')
        expect(jan3[0].recurrence).toBeUndefined()

        const jan4 = eventsForDay(next, '2026-01-04')
        expect(jan4).toHaveLength(1)
        expect(jan4[0].startTime).toBe('09:00')
        // The tail keeps the SAME seriesId so it's still recognized as one series.
        expect(jan4[0].recurrence?.seriesId).toBe('series-1')
    })

    test('override the FIRST occurrence drops the head (no zombie with endDate < startDate)', () => {
        const events: CalendarEvent[] = [
            {
                id: 'r1',
                title: 'Daily',
                date: '2026-01-01',
                startTime: '09:00',
                endTime: '09:30',
                recurrence: rec(),
            },
        ]
        const next = overrideOccurrence(events, 'r1', '2026-01-01', {
            startTime: '14:00',
            endTime: '15:00',
        })
        const jan1 = eventsForDay(next, '2026-01-01')
        expect(jan1).toHaveLength(1)
        expect(jan1[0].startTime).toBe('14:00')
        // Jan 2 onward still recurs from the tail.
        expect(eventsForDay(next, '2026-01-02')).toHaveLength(1)
        // The original master (id r1) is gone.
        expect(findEvent(next, 'r1')).toBeUndefined()
    })

    test('deleteOccurrence removes a single day but keeps the rest of the series', () => {
        const events: CalendarEvent[] = [
            {
                id: 'r1',
                title: 'Daily',
                date: '2026-01-01',
                recurrence: rec({ endDate: '2026-01-05' }),
            },
        ]
        const next = deleteOccurrence(events, 'r1', '2026-01-03')
        expect(eventsForDay(next, '2026-01-03')).toHaveLength(0)
        expect(eventsForDay(next, '2026-01-02')).toHaveLength(1)
        expect(eventsForDay(next, '2026-01-04')).toHaveLength(1)
        // Range Jan 1–5 = 5 days minus the deleted one = 4 instances.
        expect(eventsForRange(next, '2026-01-01', '2026-01-05')).toHaveLength(4)
    })

    test('deleteOccurrence keeps a biweekly series on its own fortnight', () => {
        const events: CalendarEvent[] = [
            {
                id: 'b1',
                title: 'Every other Tuesday',
                date: '2026-12-08',
                recurrence: rec({ type: 'biweekly', startDate: '2026-12-08' }),
            },
        ]
        const next = deleteOccurrence(events, 'b1', '2026-12-08')
        expect(
            eventsForRange(next, '2026-12-01', '2027-01-31').map(e => e.date).sort(),
        ).toEqual(['2026-12-22', '2027-01-05', '2027-01-19'])
    })

    test('overrideOccurrence keeps the other days of a two-day biweekly series', () => {
        const events: CalendarEvent[] = [
            {
                id: 'b2',
                title: 'Tue and Thu',
                date: '2026-09-15',
                recurrence: rec({ type: 'biweekly', startDate: '2026-09-15', daysOfWeek: [2, 4] }),
            },
        ]
        const next = overrideOccurrence(events, 'b2', '2026-09-15', { title: 'Moved' })
        const days = eventsForRange(next, '2026-09-14', '2026-10-04')
        expect(days.map(e => `${e.date} ${e.title}`).sort()).toEqual([
            '2026-09-15 Moved',
            '2026-09-17 Tue and Thu',
            '2026-09-29 Tue and Thu',
            '2026-10-01 Tue and Thu',
        ])
        // The Thursday kept apart by the cut is still in the series, so a series-wide edit reaches it.
        const thu = next.find(e => e.date === '2026-09-17')!
        expect(thu.recurrence?.seriesId).toBe(events[0]!.recurrence!.seriesId)
    })

    test('override/delete throw on a non-recurring event', () => {
        const events: CalendarEvent[] = [
            { id: 's1', title: 'One-off', date: '2026-01-03' },
        ]
        expect(() =>
            overrideOccurrence(events, 's1', '2026-01-03', {}),
        ).toThrow()
        expect(() => deleteOccurrence(events, 's1', '2026-01-03')).toThrow()
    })
})

describe('an occurrence the series does not have', () => {
    // Mondays from Jan 5 to Jan 26, and a longer run that holds Mar 2.
    const weekly = (endDate = '2026-01-26'): CalendarEvent[] => [
        {
            id: 'w1',
            title: 'Weekly',
            date: '2026-01-05',
            recurrence: rec({ type: 'weekly', startDate: '2026-01-05', endDate }),
        },
    ]
    const edits = [
        (events: CalendarEvent[], date: string) => deleteOccurrence(events, 'w1', date),
        (events: CalendarEvent[], date: string) => overrideOccurrence(events, 'w1', date, { title: 'Once' }),
    ]

    test('is refused before, after and between occurrences', () => {
        for (const edit of edits) {
            for (const date of ['2025-12-01', '2026-03-02', '2026-01-07', '2026-1-12', 'monday'])
                expect(() => edit(weekly(), date)).toThrow(`does not occur on ${date}`)
            // Feb 30 reads as Mar 2, a Monday of this run.
            expect(() => edit(weekly('2026-03-30'), '2026-02-30')).toThrow('does not occur on 2026-02-30')
        }
    })

    test('the first, a middle and the last occurrence still edit', () => {
        const mondays = ['2026-01-05', '2026-01-12', '2026-01-19', '2026-01-26']
        for (const date of [mondays[0]!, mondays[2]!, mondays[3]!]) {
            const [deleted, overridden] = edits.map(edit =>
                eventsForRange(edit(weekly(), date), '2025-12-01', '2026-03-31'),
            )
            expect(deleted!.map(e => e.date)).toEqual(mondays.filter(d => d !== date))
            expect(overridden!.map(e => e.date)).toEqual(mondays)
            expect(overridden!.filter(e => e.title === 'Once').map(e => e.date)).toEqual([date])
        }
    })
})

describe('calendar-base discovery + creation', () => {
    test('isCalendarBase reads the one view: view:, or a legacy views: first entry', () => {
        expect(isCalendarBase({ type: 'base', view: 'calendar' })).toBe(true)
        expect(
            isCalendarBase({ type: 'base', views: [{ type: 'calendar' }] }),
        ).toBe(true)
        // A base has one view: a legacy list's later entries are not its view.
        expect(
            isCalendarBase({
                type: 'base',
                views: [{ type: 'table' }, { type: 'calendar' }],
            }),
        ).toBe(false)
        expect(
            isCalendarBase({ type: 'base', views: [{ type: 'table' }] }),
        ).toBe(false)
        expect(isCalendarBase({ type: 'base', view: 'table' })).toBe(false)
        expect(isCalendarBase({ view: 'calendar' })).toBe(false) // not a base
        // Mirrors parseBaseFile: an explicit views: array wins over the view: shorthand.
        expect(
            isCalendarBase({
                type: 'base',
                view: 'calendar',
                views: [{ type: 'table' }],
            }),
        ).toBe(false)
    })

    test('emptyCalendarFile round-trips and is discovered as a calendar base', () => {
        const text = emptyCalendarFile({
            title: 'Team Cal',
            categories: [{ name: 'Work', color: '#f00' }],
        })
        const { frontmatter, events } = parseCalendarFile(text)
        expect(isCalendarBase(frontmatter)).toBe(true)
        expect(frontmatter.title).toBe('Team Cal')
        expect(categoriesOf(frontmatter)).toEqual([
            { name: 'Work', color: '#f00' },
        ])
        expect(events).toHaveLength(0)
    })
})

describe('raw window listing + search', () => {
    const events: CalendarEvent[] = [
        {
            id: 's1',
            title: 'Dentist',
            date: '2026-02-10',
            location: 'Downtown clinic',
        },
        {
            id: 's2',
            title: 'Flight',
            date: '2026-03-01',
            description: 'SFO to JFK',
        },
        {
            id: 'm1',
            title: 'Standup',
            date: '2026-01-01',
            category: 'Work',
            recurrence: rec({ endDate: '2026-02-01' }),
        },
        {
            id: 'm2',
            title: 'Gym',
            date: '2026-02-15',
            categories: ['Health'],
            recurrence: rec({ startDate: '2026-02-15', seriesId: 's-gym' }),
        },
    ]

    test('eventsInWindow keeps singles by date and masters by series intersection', () => {
        const feb = eventsInWindow(events, '2026-02-01', '2026-02-28')
        // s1 (Feb 10), m1 (series ends Feb 1 → still intersects), m2 (starts Feb 15, open-ended).
        expect(feb.map(e => e.id).sort()).toEqual(['m1', 'm2', 's1'])
        // Open-ended bounds.
        expect(
            eventsInWindow(events, '2026-03-01')
                .map(e => e.id)
                .sort(),
        ).toEqual(['m2', 's2'])
        expect(
            eventsInWindow(events, undefined, '2026-01-31').map(e => e.id),
        ).toEqual(['m1'])
        expect(eventsInWindow(events)).toHaveLength(4)
    })

    test('searchEvents matches title/description/location/category/categories, case-insensitively', () => {
        expect(searchEvents(events, 'dentist').map(e => e.id)).toEqual(['s1'])
        expect(searchEvents(events, 'sfo').map(e => e.id)).toEqual(['s2'])
        expect(searchEvents(events, 'CLINIC').map(e => e.id)).toEqual(['s1'])
        expect(searchEvents(events, 'work').map(e => e.id)).toEqual(['m1'])
        expect(searchEvents(events, 'health').map(e => e.id)).toEqual(['m2'])
        expect(searchEvents(events, 'nope')).toHaveLength(0)
        expect(searchEvents(events, '  ')).toHaveLength(0)
    })
})

describe('recurrenceFromRRule (gcal RRULE subset)', () => {
    test('weekly BYDAY parses and normalizes startDate to the first valid weekday', () => {
        // 2026-01-01 is a Thursday; BYDAY=MO → first occurrence is Monday 2026-01-05.
        const r = recurrenceFromRRule('FREQ=WEEKLY;BYDAY=MO', '2026-01-01')
        expect(r.type).toBe('weekly')
        expect(r.daysOfWeek).toEqual([1])
        expect(r.startDate).toBe('2026-01-05')
        expect(r.seriesId).toBeTruthy()
    })

    test('RRULE: prefix optional, lowercase tolerated, UNTIL → endDate, INTERVAL=2 → biweekly', () => {
        const r = recurrenceFromRRule(
            'rrule:freq=weekly;interval=2;byday=tu,th;until=20260301',
            '2026-01-06',
        )
        expect(r.type).toBe('biweekly')
        expect(r.daysOfWeek).toEqual([2, 4])
        expect(r.endDate).toBe('2026-03-01')
        expect(recurrenceFromRRule('FREQ=DAILY', '2026-01-01').type).toBe(
            'daily',
        )
        expect(recurrenceFromRRule('FREQ=MONTHLY', '2026-01-15').type).toBe(
            'monthly',
        )
    })

    test('unsupported rules throw (YEARLY, COUNT, arbitrary INTERVAL)', () => {
        expect(() => recurrenceFromRRule('FREQ=YEARLY', '2026-01-01')).toThrow()
        expect(() =>
            recurrenceFromRRule('FREQ=DAILY;COUNT=10', '2026-01-01'),
        ).toThrow()
        expect(() =>
            recurrenceFromRRule('FREQ=DAILY;INTERVAL=3', '2026-01-01'),
        ).toThrow()
    })

    test('expandRecurrence agrees with a parsed weekly rule', () => {
        const r = recurrenceFromRRule('FREQ=WEEKLY;BYDAY=MO,WE', '2026-01-05')
        const events: CalendarEvent[] = [
            { id: 'w1', title: 'W', date: r.startDate, recurrence: r },
        ]
        const week = eventsForRange(events, '2026-01-05', '2026-01-11')
        expect(week.map(e => e.date)).toEqual(['2026-01-05', '2026-01-07'])
    })
})

describe('category mutations', () => {
    const fm = () => ({
        type: 'base',
        view: 'calendar',
        keep: 'me',
        categories: [
            { name: 'Work', color: '#f00' },
            { name: 'Home', color: 'teal' },
        ],
    })
    const evts = (): CalendarEvent[] => [
        { id: 'a', title: 'A', date: '2026-01-01', category: 'Work' },
        {
            id: 'b',
            title: 'B',
            date: '2026-01-02',
            categories: ['Work', 'Home'],
        },
        {
            id: 'c',
            title: 'C',
            date: '2026-01-03',
            category: 'Home',
            localUpdated: '2020-01-01T00:00:00.000Z',
        },
    ]

    test('addCategory appends; duplicate name throws; other frontmatter preserved', () => {
        const next = addCategory(fm(), { name: 'Gym', color: '#0f0' })
        expect(categoriesOf(next).map(c => c.name)).toEqual([
            'Work',
            'Home',
            'Gym',
        ])
        expect(next.keep).toBe('me')
        expect(() =>
            addCategory(next, { name: 'Work', color: '#fff' }),
        ).toThrow()
        expect(() => addCategory(next, { name: '  ', color: '#fff' })).toThrow()
    })

    test('updateCategory recolors without touching events', () => {
        const { frontmatter, events } = updateCategory(fm(), evts(), 'Work', {
            color: '#00f',
        })
        expect(categoriesOf(frontmatter)).toContainEqual({
            name: 'Work',
            color: '#00f',
        })
        expect(events).toEqual(evts()) // untouched — no rename
    })

    test('updateCategory rename cascades into category + categories and stamps localUpdated only on changed events', () => {
        const { frontmatter, events } = updateCategory(fm(), evts(), 'Work', {
            name: 'Job',
        })
        expect(categoriesOf(frontmatter).map(c => c.name)).toEqual([
            'Job',
            'Home',
        ])
        const a = events.find(e => e.id === 'a')!
        const b = events.find(e => e.id === 'b')!
        const c = events.find(e => e.id === 'c')!
        expect(a.category).toBe('Job')
        expect(a.localUpdated).toBeTruthy()
        expect(b.categories).toEqual(['Job', 'Home'])
        expect(b.localUpdated).toBeTruthy()
        expect(c.category).toBe('Home') // untouched
        expect(c.localUpdated).toBe('2020-01-01T00:00:00.000Z')
    })

    test('updateCategory throws on unknown name or rename collision', () => {
        expect(() =>
            updateCategory(fm(), evts(), 'Nope', { color: '#000' }),
        ).toThrow()
        expect(() =>
            updateCategory(fm(), evts(), 'Work', { name: 'Home' }),
        ).toThrow()
    })

    test('removeCategory clears the category from events (and dedups categories)', () => {
        const { frontmatter, events } = removeCategory(fm(), evts(), 'Work')
        expect(categoriesOf(frontmatter).map(c => c.name)).toEqual(['Home'])
        expect(events.find(e => e.id === 'a')!.category).toBeUndefined()
        expect(events.find(e => e.id === 'b')!.categories).toEqual(['Home'])
    })

    test('removeCategory --reassign rewrites references; invalid targets throw', () => {
        const { events } = removeCategory(fm(), evts(), 'Work', 'Home')
        expect(events.find(e => e.id === 'a')!.category).toBe('Home')
        expect(events.find(e => e.id === 'b')!.categories).toEqual(['Home']) // deduped
        expect(() => removeCategory(fm(), evts(), 'Work', 'Nope')).toThrow()
        expect(() => removeCategory(fm(), evts(), 'Work', 'Work')).toThrow()
        expect(() => removeCategory(fm(), evts(), 'Nope')).toThrow()
    })

    test('category rename survives a serialize/parse round-trip', () => {
        const { frontmatter, events } = updateCategory(fm(), evts(), 'Work', {
            name: 'Job',
        })
        const text = serializeCalendarFile(frontmatter, events)
        const again = parseCalendarFile(text)
        expect(categoriesOf(again.frontmatter).map(c => c.name)).toEqual([
            'Job',
            'Home',
        ])
        expect(again.events.find(e => e.id === 'b')!.categories).toEqual([
            'Job',
            'Home',
        ])
        expect(again.frontmatter.keep).toBe('me')
    })
})

describe('calendar file formats', () => {
    const ev = (id: string, date: string, over: Partial<CalendarEvent> = {}) =>
        ({ id, title: `t-${id}`, date, ...over }) as CalendarEvent
    const events = [
        ev('a', '2026-05-04', { startTime: '09:00', category: 'Work' }),
        ev('b', '2026-05-04', { recurrence: rec() }),
        ev('c', '2026-05-05'),
    ]
    const fm = {
        type: 'base',
        view: 'calendar',
        categories: [{ name: 'Work', color: '#f00' }],
    }

    for (const format of ['md', 'jsonl'] as const) {
        test(`${format} round-trips byte-stably on a second pass`, () => {
            const once = serializeCalendarFile(fm, events, format)
            const parsed = parseCalendarFile(once)
            expect(parsed.format).toBe(format)
            expect(parsed.events.map(e => e.id)).toEqual(['a', 'b', 'c'])
            const twice = serializeCalendarFile(
                parsed.frontmatter,
                parsed.events,
                parsed.format,
            )
            expect(twice).toBe(once)
        })
    }

    test('serializeCalendarFile defaults to markdown', () => {
        expect(serializeCalendarFile(fm, events).startsWith('---')).toBe(true)
    })

    test('jsonl has one event per line, so a date greps to its event count', () => {
        const out = serializeCalendarFile(fm, events, 'jsonl')
        const hits = out
            .split('\n')
            .filter(l => l.includes('"date":"2026-05-04"'))
        expect(hits).toHaveLength(2)
    })

    test('emptyCalendarFile is JSONL and discovered as a calendar base', () => {
        const text = emptyCalendarFile({ title: 'X' })
        expect(text.startsWith('{')).toBe(true)
        expect(isCalendarBase(readBaseConfigRaw(text)!)).toBe(true)
        expect(parseCalendarFile(text).format).toBe('jsonl')
    })
})

describe('calendar jsonl refuses garbage lines', () => {
    test('a garbage event line throws instead of being dropped', () => {
        const src = '{"type":"base","view":"calendar"}\nnot json\n'
        expect(() => parseCalendarFile(src)).toThrow('not valid JSON')
    })
    test('a garbage config line throws', () => {
        expect(() => parseCalendarFile('{"type":\n')).toThrow('not valid JSON')
    })
})

describe('a calendar write never loses a column, an event or the config', () => {
    const jsonl = [
        '{"type":"base","view":"calendar"}',
        '{"id":"a","title":"One","date":"2026-03-02","room":"B2"}',
        '{"id":"b","title":"Two","date":"2026-03-03", "color":"red"}',
    ].join('\n') + '\n'
    const md = [
        '---',
        '# keep this comment',
        'type: base',
        'view: calendar',
        'tags: [a, b]',
        '---',
        '',
        '- id: a',
        '  title: One',
        '  date: 2026-03-02',
        '  room: B2',
        '',
    ].join('\n')

    test('jsonl: unmodelled columns survive and unchanged rows keep their line', () => {
        const c = parseCalendarFile(jsonl)
        const next = moveEvent(c.events, 'a', { title: 'Moved' })
        const out = serializeCalendarFile(c.frontmatter, next, c.format, jsonl).split('\n')
        expect(out[1]).toContain('"room":"B2"')
        expect(out[2]).toBe(jsonl.split('\n')[2])
    })

    test('markdown: columns, frontmatter comments and flow arrays survive an edit', () => {
        const c = parseCalendarFile(md)
        const next = addEvent(c.events, { title: 'New', date: '2026-03-04' }).events
        const fm = addCategory(c.frontmatter, { name: 'Work', color: 'teal' })
        const out = serializeCalendarFile(fm, next, c.format, md)
        expect(out).toContain('# keep this comment')
        expect(out).toContain('tags: [a, b]')
        expect(out).toContain('name: Work')
        expect(out).toContain('room: B2')
        const same = serializeCalendarFile(c.frontmatter, c.events, c.format, md)
        expect(same.split('---')[1]).toBe(md.split('---')[1]) // an unchanged config keeps its bytes
    })

    test('markdown and jsonl: an edit keeps every other event, and the fields it does not name, byte for byte', () => {
        const list = `---
type: base
view: calendar
---

# spring
- id: a
  title: One # with Ana
  date: 2026-03-02
  room: 007
# later
- {id: b, title: Two, date: 2026-03-03, fee: 1.50}
`
        const c = parseCalendarFile(list)
        const moved = moveEvent(c.events, 'a', { title: 'Moved' })
        const written = serializeCalendarFile(c.frontmatter, moved, c.format, list)
        expect(written.replace(/^  localUpdated: .*\n/m, '')).toBe(list.replace('One #', 'Moved #'))
        expect(serializeCalendarFile(c.frontmatter, c.events, c.format, list)).toBe(list)

        const lines = '{"type":"base","view":"calendar"}\n{"id":"a","title":"One","date":"2026-03-02","ref":9007199254740993}\n'
        const j = parseCalendarFile(lines)
        const out = serializeCalendarFile(j.frontmatter, moveEvent(j.events, 'a', { title: 'Moved' }), j.format, lines)
        expect(out).toContain('"title":"Moved"')
        expect(out).toContain('"ref":9007199254740993')
    })

    test('an edit under an id used twice keeps digits, comments and the other row', () => {
        const row = (title: string) => `- id: a # ${title}\n  title: ${title}\n  date: 2026-03-02\n  big: 12345678901234567890\n`
        const list = `---\ntype: base\nview: calendar\n---\n${row('One')}${row('Two')}`
        const c = parseCalendarFile(list)
        const next = c.events.map((e, i) => (i === 0 ? { ...e, title: 'New' } : e))
        expect(serializeCalendarFile(c.frontmatter, next, c.format, list)).toBe(list.replace('title: One', 'title: New'))
        const single = `---\ntype: base\nview: calendar\n---\n${row('One')}`
        const more = [parseCalendarFile(single).events[0], { ...c.events[1], extra: { color: 'blue' } }]
        expect(serializeCalendarFile(c.frontmatter, more, c.format, single)).toBe(`${single}- color: blue\n  id: a\n  title: Two\n  date: 2026-03-02\n`)
        const alike = c.events.map(e => ({ ...e, title: 'One' }))
        expect(serializeCalendarFile(c.frontmatter, alike, c.format, list)).toBe(list.replace('title: Two', 'title: One'))
    })

    test('splitting a series carries its columns to every piece', () => {
        const events = parseCalendarFile(
            '{"type":"base","view":"calendar"}\n{"id":"s","title":"S","date":"2026-03-02","room":"B2","recurrence":{"type":"weekly","daysOfWeek":[1],"startDate":"2026-03-02","seriesId":"x"}}\n',
        ).events
        const next = overrideOccurrence(events, 's', '2026-03-09', { title: 'Once' })
        const out = serializeCalendarFile({ type: 'base', view: 'calendar' }, next, 'jsonl')
        const rows = out.trim().split('\n').slice(1)
        expect(rows.length).toBe(3)
        for (const row of rows) expect(row).toContain('"room":"B2"')
    })

    test('broken frontmatter or a row list that does not parse is refused', () => {
        for (const text of [
            '---\ntype: base\ntags: [a\n---\n\n- id: a\n',
            '---\ntype: base\nview: calendar\n---\n\n- id: a\n  title: "half\n',
            '---\ntype: base\nview: calendar\n',
            '---\ntype: base\nview: calendar\n---\n\njust a paragraph\n',
        ])
            expect(() => parseCalendarFile(text)).toThrow(expect.objectContaining({ code: 'PARSE_ERROR' }))
    })

    test('moving a repeating event to a new date moves the series', () => {
        const rec = { type: 'weekly' as const, daysOfWeek: [1], startDate: '2026-03-02', endDate: '2026-03-09', seriesId: 'x' }
        const events = [{ id: 's', title: 'S', date: '2026-03-02', recurrence: rec }]
        const next = moveEvent(events, 's', { date: '2026-03-05' })
        expect(eventsForRange(next, '2026-03-01', '2026-03-31').map(e => e.date)).toEqual(['2026-03-05', '2026-03-12'])
        // a tail segment keeps the old anchor date: the shift is measured from its first occurrence
        const tail = [{ id: 't', title: 'S', date: '2026-02-02', recurrence: rec }]
        expect(eventsForRange(moveEvent(tail, 't', { date: '2026-03-03' }), '2026-03-01', '2026-03-31').map(e => e.date)).toEqual(['2026-03-03', '2026-03-10'])
    })
})
