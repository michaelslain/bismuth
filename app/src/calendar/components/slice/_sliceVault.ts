// A made-up vault with a calendar and a task calendar, for the calendar slice stories.
import { parseBaseFile } from '../../../../../core/src/bases/parse'
import { taskToRow } from '../../../../../core/src/bases/taskRow'
import type { SourceSpec } from '../../../../../core/src/bases/types'
import { addDaysISO, todayISO } from '../../../../../core/src/dates'
import { extractTasks } from '../../../../../core/src/taskParse'
import type { Transport } from '../../../api'
import { fakeTransport } from '../../../ui/_fakeTransport'
import { sliceDates, sliceDays, type SliceActions, type SliceCalendar, type SliceDay } from '../../slice'

const day = (n: number) => addDaysISO(todayISO(), n)
const event = (n: number, startTime: string, endTime: string, title: string, category: string, location?: string) =>
    JSON.stringify({ id: `${title}-${n}`, title, date: day(n), startTime, endTime, category, location })

const CATEGORIES = [
    { name: 'school', color: 'blue' },
    { name: 'studio', color: 'violet' },
    { name: 'life', color: 'green' },
]
const CALENDAR = `${[
    JSON.stringify({ type: 'base', view: 'calendar', categories: CATEGORIES }),
    event(0, '09:30', '10:45', 'linear algebra', 'school', 'hall 204'),
    event(0, '10:15', '11:00', 'office hours', 'school', 'room 3'),
    event(0, '13:00', '13:30', 'call with the printer', 'studio'),
    event(0, '18:00', '19:30', 'climbing with Ana', 'life'),
    event(1, '11:00', '12:15', 'typography seminar', 'school', 'room 12'),
    event(1, '15:00', '16:00', 'studio review', 'studio'),
    event(2, '09:30', '10:45', 'linear algebra', 'school', 'hall 204'),
    event(2, '', '', 'poster handoff', 'studio'),
    event(4, '10:00', '12:00', 'algebra midterm', 'school', 'gym'),
    event(5, '16:00', '17:00', 'dentist', 'life'),
].join('\n')}\n`
const TASK_CALENDAR = `${JSON.stringify({
    type: 'base',
    view: 'calendar',
    mode: 'tasks',
    source: { kind: 'tasks', where: 'file.inFolder("tasks")' },
    taskFile: '[[inbox]]',
})}\n`

/** The vault's files, fresh for each story: a tick changes them. */
export const sliceFiles = (): Record<string, string> => ({
    'Calendar.base.jsonl': CALENDAR,
    'Task Calendar.base.jsonl': TASK_CALENDAR,
    'tasks/school/linear algebra.md': `- [ ] problem set 6 [scheduled ${day(0)}]\n- [x] read chapter 4 [scheduled ${day(0)}]\n- [ ] make a formula sheet for the midterm [scheduled ${day(2)}]\n`,
    'tasks/school/typography.md': `- [ ] sketch three posters [due ${day(-2)}]\n- [ ] print the specimen [scheduled ${day(1)}]\n`,
    'tasks/studio/website.md': `- [ ] send the new prices to Leo [scheduled ${day(0)}]\n- [ ] photos for the shop page [scheduled ${day(1)}]\n`,
})

const taskRows = (files: Record<string, string>) =>
    Object.entries(files)
        .filter(([p]) => p.startsWith('tasks/'))
        .flatMap(([p, text]) => extractTasks(text, p).map(taskToRow))
const eventRows = (files: Record<string, string>) =>
    parseBaseFile(files['Calendar.base.jsonl'], { name: 'Calendar', path: 'Calendar.base.jsonl' }).rows

/** A server over `files`, whose ticks land in the note the task is in. */
export function sliceTransport(files: Record<string, string>): Transport {
    const fake = fakeTransport({
        files,
        versioned: true,
        rows: (spec: SourceSpec) =>
            spec.kind !== 'base' ? [] : spec.ref?.includes('Task') ? taskRows(files) : eventRows(files),
    })
    const tick = (path: string, body: unknown) => {
        if (path !== '/tasks/toggle') return
        const t = body as { path: string; line: number; status?: string }
        files[t.path] = files[t.path]
            .split('\n')
            .map((l, i) => (i === t.line ? l.replace(/\[(.)\]/, (_, c) => `[${t.status ?? (c === 'x' ? ' ' : 'x')}]`) : l))
            .join('\n')
    }
    return {
        ...fake,
        post: (path, body) => (tick(path, body), fake.post(path, body)),
        postJson: (path, body) => (tick(path, body), fake.postJson(path, body)),
    }
}

/** The two calendars as a slice takes them. */
export function sliceCalendars(): SliceCalendar[] {
    const files = sliceFiles()
    return [
        {
            path: 'Calendar.base.jsonl',
            tasks: false,
            view: { type: 'calendar' },
            rows: eventRows(files),
            categories: CATEGORIES,
        },
        { path: 'Task Calendar.base.jsonl', tasks: true, view: { type: 'calendar', mode: 'tasks' }, rows: taskRows(files) },
    ]
}

export const daysOf = (n: number, only?: string[]): SliceDay[] =>
    sliceDays(sliceCalendars(), sliceDates(todayISO(), n), only)

export const noActions: SliceActions = {
    openDay: () => {},
    toggle: () => {},
    setStatus: () => {},
    changed: () => {},
}
