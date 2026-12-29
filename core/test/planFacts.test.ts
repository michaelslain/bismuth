// What a `reactTo` cron counts as a change (core/src/planFacts.ts).
import { expect, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { applyPlan, planTasks, type PlanState } from '../src/calendarPlan'
import { parseCalendarFile, serializeCalendarFile } from '../src/calendar'
import { agendaOf } from '../src/planFactsText'
import { factsDiffer, planFacts } from '../src/planFacts'
import { PLAN_STATE_FILE } from '../src/planStateFile'
import { extractTasks } from '../src/taskParse'
import { makeVault } from './helpers'

const KINDS = ['tasks', 'events'] as const
const none: PlanState = { v: 1, blocks: {} }
const file = (...rows: object[]) => [{ type: 'base', view: 'calendar' }, ...rows].map(r => JSON.stringify(r)).join('\n') + '\n'
const LUNCH = { id: 'l', title: 'Lunch', date: '2030-01-08', startTime: '12:00', endTime: '13:00' }

test('a note: its dated open tasks count, its other words do not', () => {
    const of = (text: string) => agendaOf('a.md', text, KINDS, none)
    const one = of('- [ ] A [due 2030-01-08]')
    expect(one).toBeDefined()
    expect(of('# T\n\nprose\n\n- [ ] no date\n- [ ] A [due 2030-01-08]\n- [x] B [due 2030-01-08]')).toBe(one)
    expect(of('- [ ] A [due 2030-01-09]')).not.toBe(one)
    expect(of('- [ ] A2 [due 2030-01-08]')).not.toBe(one)
    expect(of('- [x] A [due 2030-01-08]')).toBeUndefined()
    expect(agendaOf('a.md', '- [ ] A [due 2030-01-08]', ['events'], none)).toBeUndefined()
})

test('a base that keeps tasks: its dated open rows count, what else a row holds does not', () => {
    const of = (row: object, config: object = {}) =>
        agendaOf('t.base.jsonl', [{ type: 'base', view: 'table', mode: 'tasks', ...config }, row].map(r => JSON.stringify(r)).join('\n'), KINDS, none)
    const row = { description: 'A', due: '2030-01-08' }
    expect(of(row)).toBe(agendaOf('a.md', '- [ ] A [due 2030-01-08]', KINDS, none)!)
    expect(of({ ...row, client: 'x', status: 'in-progress' })).toBe(of(row))
    expect(of({ ...row, due: '2030-01-09' })).not.toBe(of(row))
    expect(of({ ...row, status: 'done' })).toBeUndefined()
    expect(of({ description: 'A' })).toBeUndefined()
    expect(of(row, { view: 'calendar' })).toBe(of(row))
    expect(of(row, { mode: 'normal' })).toBeUndefined()
    expect(of(row, { source: 'tasks' })).toBeUndefined()
})

test('a calendar: when time is taken counts, what an event looks like does not', () => {
    const of = (row: object) => agendaOf('c.base.jsonl', file(row), KINDS, none)
    const lunch = of(LUNCH)
    expect(of({ ...LUNCH, description: 'x', category: 'y', localUpdated: 'z' })).toBe(lunch)
    expect(of({ ...LUNCH, endTime: '13:30' })).not.toBe(lunch)
    expect(agendaOf('t.base.jsonl', '{"type":"base","view":"calendar","mode":"tasks"}\n', KINDS, none)).toBeUndefined()
    expect(agendaOf('c.base.jsonl', file(LUNCH) + '{"half', KINDS, none)).not.toBe(lunch)
})

test('planned blocks are no change where they were put; moving or deleting one is', () => {
    const text = file(LUNCH)
    const parsed = parseCalendarFile(text)
    const tasks = planTasks(extractTasks('- [ ] A [due 2030-01-08]', 'a.md'))
    const r = applyPlan(
        {
            window: { today: '2030-01-07', minute: 0, days: 7, hours: [{ start: '09:00', end: '18:00' }], weekdays: [1, 2] },
            tasks,
            calendar: 'c.base.jsonl',
            events: parsed.events,
            others: [],
            otherCalendars: [],
            notes: { seen: ['a.md'], someHidden: false },
            state: none,
        },
        parsed.frontmatter,
        [{ task: tasks[0]!.task, date: '2030-01-08', start: '09:00', end: '10:00' }],
    )
    const after = serializeCalendarFile(r.frontmatter, r.events, 'jsonl', text)
    const of = (t: string, state: PlanState) => agendaOf('c.base.jsonl', t, KINDS, state)
    const plain = of(text, none)
    expect(of(after, r.before)).toBe(plain)
    expect(of(after, r.after)).toBe(plain)
    expect(of(text, r.before)).toBe(plain) // between the two writes
    expect(of(after.replace('"09:00"', '"09:15"'), r.after)).not.toBe(plain)
    expect(of(text, r.after)).not.toBe(plain)
})

test('a vault: one print a file, a hidden one is not read, a rename is no difference', async () => {
    const vault = await makeVault({
        'a.md': '- [ ] A [due 2030-01-08]',
        'plain.md': 'words',
        'c.base.jsonl': file(LUNCH),
        '.daemon/pages/p.md': '- [ ] P [due 2030-01-08]',
        [PLAN_STATE_FILE]: 'broken',
    })
    try {
        const all = await planFacts(vault, KINDS, [])
        expect(Object.keys(all).sort()).toEqual(['a.md', 'c.base.jsonl'])
        expect(await planFacts(vault, KINDS, [], ['a.md', 'gone.md', '.daemon/pages/p.md'])).toEqual({ 'a.md': all['a.md']! })
        const deny = [{ rel: 'a.md', abs: `${vault}/a.md` }]
        expect(Object.keys(await planFacts(vault, KINDS, deny))).toEqual(['c.base.jsonl'])
        expect(factsDiffer(all, { 'b.md': all['a.md']!, 'c.base.jsonl': all['c.base.jsonl']! })).toBe(false)
        expect(factsDiffer(all, { 'c.base.jsonl': all['c.base.jsonl']! })).toBe(true)
    } finally {
        rmSync(vault, { recursive: true, force: true })
    }
})

test('a block the state let go of after a long time is no change', () => {
    const old = { ...LUNCH, id: 'o', date: '2020-01-08', plannedFor: 'k' }
    const of = (...rows: object[]) => agendaOf('c.base.jsonl', file(...rows), KINDS, none)
    expect(of(LUNCH, old)).toBe(of(LUNCH))
    expect(of(LUNCH, { ...old, date: '2030-01-09' })).not.toBe(of(LUNCH))
})
