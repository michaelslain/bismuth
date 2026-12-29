// Which rows of a base are tasks of its own, and how they are read (core/src/bases/storedTasks.ts).
import { expect, test } from 'bun:test'
import { mayKeepTasks, storedTasks } from '../../src/bases/storedTasks'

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
