// Which rows of a base are tasks of its own, and how they are read (core/src/bases/storedTasks.ts).
import { expect, test } from 'bun:test'
import { mayKeepEvents, mayKeepTasks, storedTasks } from '../../src/bases/storedTasks'

const jsonl = (config: object, ...rows: object[]) => [{ type: 'base', mode: 'tasks', ...config }, ...rows].map(r => JSON.stringify(r)).join('\n')

test('a row reads as the app draws it, in both formats', () => {
    const row = { description: ' Paint\n the  door ', due: '2030-01-08', priority: 'high', recurrence: 'every week' }
    const [a] = storedTasks(jsonl({ view: 'kanban' }, row), 'x/T.base.jsonl')
    expect(a).toMatchObject({ path: 'x/T.base.jsonl', description: 'Paint the door', due: '2030-01-08', priority: 'high', status: 'todo', recurrence: 'every week' })
    const md = '---\ntype: base\nview: list\nmode: tasks\n---\n\n- description: Paint\n  due: 2030-01-08\n  priority: high\n  recurrence: every week\n'
    expect(storedTasks(md, 'T.md')).toMatchObject([{ path: 'T.md', description: 'Paint', due: '2030-01-08', priority: 'high' }])
})

test('values that are no date, priority or text are read as absent', () => {
    const odd = { description: { a: 1 }, due: '2030-02-31', start: 5, priority: 'urgent', recurrence: { every: 1 }, status: 'review' }
    expect(storedTasks(jsonl({}, odd, {}, { description: 7, due: 'soon' }), 'T.base.jsonl')).toMatchObject([
        { description: '', due: undefined, start: undefined, priority: 'none', recurrence: undefined, status: 'review' },
        { description: '', status: 'todo' },
        { description: '7', due: undefined },
    ])
})

test('no tasks of its own: a base over notes, one in normal mode, a plain note', () => {
    const row = { description: 'A', due: '2030-01-08' }
    expect(storedTasks(jsonl({ source: 'tasks' }, row), 'a')).toEqual([])
    expect(storedTasks(jsonl({ mode: 'normal' }, row), 'a')).toEqual([])
    expect(storedTasks('about tasks\n\n- [ ] A [due 2030-01-08]', 'a.md')).toEqual([])
})

test('a base with damaged settings may keep tasks, and a note that shows one does not', () => {
    const base = '---\ntype: base\nview: list\nmode: tasks\n---\n\n- description: Paint\n'
    const damaged = [`\n${base}`, `\r\n \r\n${base}`, `Jobs\n${base}`, `a${base}`, base.slice(4), base.replace('---\n', '---'), base.replace('type:', 'type'), base.replace('---', '--- '), base.replace('\n---\n', '\n--\n'), base.replace('---\n', '---\ntags:\n- home\n')]
    for (const text of damaged) expect(mayKeepTasks(text), text).toBe(true)
    const query = '```query\nmode: tasks\n```\n'
    const notes = [`--\n\n${query}`, `---\n\n${query}\n---\n`, `# How\n\n\`\`\`yaml\n${base}\`\`\`\n`, 'the type: base key and mode: tasks\n']
    for (const text of notes) expect(mayKeepTasks(text), text).toBe(false)
})

test('a calendar with damaged settings may keep events, and a note that shows one, or a calendar of tasks, does not', () => {
    const base = '---\ntype: base\nview: calendar\n---\n\n- id: a\n  title: Gym\n'
    const old = '---\ntype: base\nviews:\n  - type: calendar\n    dateField: when\n---\n'
    const damaged = [`\n${base}`, `a${base}`, base.slice(4), base.replace('---', '--- '), base.replace('---\n', '---'), base.replace('\n---\n', '\n--\n'), base.replace('\n---\n', '\n'), old.slice(4), '---view: calendar\ntype: base\n---\n']
    for (const text of damaged) {
        expect(mayKeepEvents(text), text).toBe(true)
        expect(mayKeepEvents(text.replaceAll('\n', '\r\n')), text).toBe(true)
    }
    const cut = base.replace('\n---\n', '\n--\n')
    expect(mayKeepEvents(`${cut}  description: |\n    mode: tasks\n- id: b\n  title: 'mode: tasks'\n`)).toBe(true)
    expect(mayKeepEvents(old.replace(/views:[^]*when/, 'views: [{ name: a, type: calendar }]').replace('\n---\n', '\n--\n'))).toBe(true)
    for (const head of ['type: base\ncategories:\n- name: Work\nview: calendar', 'type: base\nviews:\n- name: Month\n  type: calendar', 'type: base\nviews:\n- {name: Cal, type: calendar}'])
        for (const text of [`---\n${head}\n--\n\n- id: a\n`, `--\n${head}\n---\n\n- id: a\n`]) expect(mayKeepEvents(text), text).toBe(true)
    const prose = ['# Make one\n\nPut in:\n\n- type: base\n- view: calendar\n', 'type: base\nview: calendar\n', '---\n\ntype base units first\n- view calendar of the week\n']
    for (const text of prose) expect(mayKeepEvents(text), text).toBe(false)
    const others = [`# How\n\n\`\`\`yaml\n${base}\`\`\`\n`, 'the type: base key and view: calendar\n', base.slice(4).replace('calendar', 'list'), base.slice(4).replace('view', 'mode: tasks\nview'), '- [ ] calendar\n']
    for (const text of others) expect(mayKeepEvents(text), text).toBe(false)
})
