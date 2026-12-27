import { describe, expect, test } from 'bun:test'
import type { Row } from '../../../core/src/bases/types'
import { taskToRow } from '../../../core/src/bases/taskRow'
import { extractTasks } from '../../../core/src/taskParse'
import {
    eventDays,
    hourBlocks,
    hoursInUse,
    rowsThatFit,
    sliceAreas,
    sliceDates,
    sliceDays,
    sliceTime,
    taskAreaNames,
    taskAreas,
    taskDays,
    type SliceCalendar,
} from './slice'

const DAYS = sliceDates('2026-12-30', 3)
const row = (note: Record<string, unknown>): Row => ({ file: { path: 'Cal.base.jsonl' } as Row['file'], note, formula: {} })
const titles = (m: Map<string, { title: string }[]>) => [...m].map(([d, es]) => [d, ...es.map(e => e.title)])
const tasksIn = (path: string, text: string) => extractTasks(text, path).map(taskToRow)
const told = (m: Map<string, { row: Row }[]>) => [...m].map(([d, ts]) => [d, ...ts.map(t => t.row.note.description)])

test('the days run across a year end', () => {
    expect(DAYS).toEqual(['2026-12-30', '2026-12-31', '2027-01-01'])
})

describe('events', () => {
    const rows = [
        row({ title: 'late', date: '2026-12-30', startTime: '18:00', category: 'life' }),
        row({ title: 'early', date: '2026-12-30', startTime: '09:00', category: 'school' }),
        row({ title: 'whole day', date: '2026-12-30', category: 'life' }),
        row({ title: 'before', date: '2026-12-29', category: 'school' }),
        row({ title: 'after', date: '2027-01-02', category: 'school' }),
        row({ title: 'two', date: '2027-01-01', category: 'life', categories: '["life","School"]' }),
        row({
            title: 'daily',
            date: '2026-12-01',
            startTime: '08:00',
            category: 'gym',
            recurrence: '{"type":"daily","startDate":"2026-12-01","endDate":"2026-12-31","seriesId":"s"}',
        }),
    ]
    test('all-day first, then by time, repeats included, nothing from outside the days', () => {
        expect(titles(eventDays(rows, undefined, DAYS))).toEqual([
            ['2026-12-30', 'whole day', 'daily', 'early', 'late'],
            ['2026-12-31', 'daily'],
            ['2027-01-01', 'two'],
        ])
    })
    test('narrowed by any of its categories, whatever the case', () => {
        expect(titles(eventDays(rows, undefined, DAYS, ['school']))).toEqual([
            ['2026-12-30', 'early'],
            ['2026-12-31'],
            ['2027-01-01', 'two'],
        ])
    })
})

describe('tasks', () => {
    const rows = [
        ...tasksIn('tasks/school/algebra.md', '- [ ] set 6 [scheduled 2026-12-31]\n- [ ] late one [due 2026-12-20]\n- [x] old [due 2026-12-20]\n- [ ] no day'),
        ...tasksIn('tasks/studio/site.md', '- [ ] prices [due 2026-12-30]'),
    ]
    test('late ones sit on today; done ones and ones with no day do not', () => {
        expect(told(taskDays(rows, {}, DAYS))).toEqual([
            ['2026-12-30', 'late one', 'prices'],
            ['2026-12-31', 'set 6'],
            ['2027-01-01'],
        ])
    })
    test('a cancelled one is left out and a done one stays', () => {
        const today = tasksIn('t/a.md', '- [-] dropped [due 2026-12-30]\n- [x] finished [due 2026-12-30]\n- [-] dropped late [due 2026-12-20]')
        expect(told(taskDays(today, {}, DAYS))[0]).toEqual(['2026-12-30', 'finished'])
    })
    test('narrowed by folder or by note', () => {
        expect(told(taskDays(rows, {}, DAYS, ['School']))[0]).toEqual(['2026-12-30', 'late one'])
        expect(told(taskDays(rows, {}, DAYS, ['site']))[0]).toEqual(['2026-12-30', 'prices'])
    })
    test('the areas offered leave out a folder every task shares', () => {
        expect(taskAreaNames(rows)).toEqual(['school', 'algebra', 'studio', 'site'])
    })
})

describe('several calendars together', () => {
    const cal = (path: string, rows: Row[], names: string[]): SliceCalendar => ({
        path,
        tasks: false,
        view: { type: 'calendar' },
        rows,
        categories: names.map(name => ({ name, color: 'blue' })),
    })
    const at = (title: string, startTime: string, endTime?: string, category = 'school') =>
        row({ title, date: '2026-12-30', startTime, endTime, category })
    const calendars: SliceCalendar[] = [
        cal('A.base.jsonl', [at('noon', '12:00'), at('first', '08:00')], ['school']),
        { path: 'T.md', tasks: true, view: { type: 'calendar' }, rows: tasksIn('t/School/a.md', '- [ ] set 6 [due 2026-12-30]').concat(tasksIn('t/work/b.md', '- [ ] bill [due 2026-12-30]')) },
        cal('B.base.jsonl', [at('second', '09:00', undefined, 'gym')], ['Life']),
    ]
    test('events of all of them by time, each with the calendar it opens, then the tasks', () => {
        const [today] = sliceDays(calendars, DAYS)
        expect(today.events.map(e => [e.event.title, e.path])).toEqual([
            ['first', 'A.base.jsonl'],
            ['second', 'B.base.jsonl'],
            ['noon', 'A.base.jsonl'],
        ])
        expect(today.tasks.map(t => t.task.row.note.description)).toEqual(['set 6', 'bill'])
    })
    test('one area narrows events and tasks alike', () => {
        const [today] = sliceDays(calendars, DAYS, ['school'])
        expect(today.events.map(e => e.event.title)).toEqual(['first', 'noon'])
        expect(today.tasks.map(t => t.task.row.note.description)).toEqual(['set 6'])
    })
    test('an area two calendars share is offered once, and one no calendar declares is offered too', () => {
        expect(sliceAreas(calendars)).toEqual(['school', 'a', 'work', 'b', 'Life', 'gym'])
    })
})

describe('hours', () => {
    const day = (...times: [string, string?][]) =>
        sliceDays(
            [
                {
                    path: 'A',
                    tasks: false,
                    view: { type: 'calendar' },
                    rows: times.map(([startTime, endTime], i) => row({ title: `e${i}`, date: '2026-12-30', startTime, endTime })),
                },
            ],
            DAYS,
        )
    test('nine to five at least, stretched to the events, never past midnight', () => {
        expect(hoursInUse(day())).toEqual({ from: 9, to: 17 })
        expect(hoursInUse(day(['07:30', '08:00'], ['18:00', '19:30']))).toEqual({ from: 7, to: 20 })
        expect(hoursInUse(day(['23:45', '23:50']))).toEqual({ from: 9, to: 24 })
    })
    test('overlapping events take lanes; a short one is half an hour tall and stays inside the day', () => {
        const blocks = hourBlocks(day(['09:30', '10:30'], ['10:00', '10:05'], ['23:50', '23:55'])[0].events, 9)
        expect(blocks.map(({ at, length, lane, lanes }) => [at, +length.toFixed(2), lane, lanes])).toEqual([
            [0.5, 1, 0, 2],
            [1, 0.5, 1, 2],
            [14.5, 0.5, 0, 1],
        ])
    })
})

test('days wrap onto as many rows as the width needs', () => {
    expect(rowsThatFit([1, 2, 3, 4, 5], 200, 90)).toEqual([[1, 2], [3, 4], [5]])
    expect(rowsThatFit([1, 2, 3], 40, 90)).toEqual([[1], [2], [3]])
    expect(rowsThatFit([1, 2, 3], 0, 90)).toEqual([[1, 2, 3]])
})

test('a time says which half of the day it is in, unless the clock is 24-hour', () => {
    expect(['00:15', '09:00', '12:30', '18:00'].map(t => sliceTime(t, false))).toEqual(['12:15am', '9am', '12:30pm', '6pm'])
    expect(sliceTime('09:00', true)).toBe('09:00')
    expect(sliceTime(undefined, false)).toBe('all day')
})

test('a time without its leading zero still sorts as a time', () => {
    const rows = ['10:00', '9:30'].map(startTime => row({ title: startTime, date: '2026-12-30', startTime }))
    expect(eventDays(rows, undefined, DAYS).get('2026-12-30')!.map(e => e.title)).toEqual(['9:30', '10:00'])
})

test('a task narrows by its note even when it has a category column', () => {
    const [task] = tasksIn('t/Math, week 3.md', '- [ ] set 6 [due 2026-12-30]')
    expect(taskAreas({ ...task, note: { ...task.note, area: 'uni' } }, 'area')).toEqual(['t', 'Math, week 3', 'uni'])
})
