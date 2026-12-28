// Child process of calendarPanes.test.ts: mounts real calendar bases side by side over a fake
// transport that records writes and tree requests, moves the clock, and prints what each pane showed.
import { setSystemTime } from 'bun:test'
import { settle, host } from '../bases/_solidDom'
import type { Row } from '../../../core/src/bases/types'

const at = (day: number, hour = 12) => new Date(2026, 2, day, hour)
setSystemTime(at(10, 23))

const { createComponent, render } = await import('solid-js/web')
const { setTransport } = await import('../api')
const { fakeTransport } = await import('../ui/_fakeTransport')
// The tree cache asks for the tree as it loads: let that fail at once, so it is empty and idle when
// the settings open.
const booting = fakeTransport()
setTransport({
    ...booting,
    getJson: <T,>(p: string) =>
        p.startsWith('/tree') ? Promise.reject(new Error('no server yet')) : booting.getJson<T>(p),
})
const { BaseView } = await import('../bases/BaseView')
const { calendarNavFor } = await import('./state')

let writes: string[] = []
let trees = 0

function server(seed: Parameters<typeof fakeTransport>[0]) {
    const base = fakeTransport(seed)
    writes = []
    trees = 0
    setTransport({
        ...base,
        getJson: async <T,>(p: string) => {
            if (p.startsWith('/tree')) trees++
            return base.getJson<T>(p)
        },
        put: async (p, b) => (writes.push((b as { path: string }).path), base.put(p, b)),
        writeFileChecked: async (p, c, was) => (writes.push(p), base.writeFileChecked(p, c, was)),
    })
}

function mount(path: string, body: string) {
    const el = host()
    const dispose = render(() => createComponent(BaseView, { path, body }), el)
    return { el, done: () => (dispose(), el.remove()) }
}

const eventsBase = (title: string) =>
    [
        '---',
        'type: base',
        'view: calendar',
        '---',
        '',
        '| id | title | date | startTime | endTime | location | link | description | category | recurrence |',
        '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
        `| ${title} | ${title} | 2026-03-10 | 10:00 | 11:00 |  |  |  |  |  |`,
    ].join('\n')

const all = (sel: string, root: ParentNode = document.body) => [...root.querySelectorAll<HTMLElement>(sel)]
const dialogs = (label: string) => all(`[role="dialog"][aria-label="${label}"]`).length
const button = (label: string, root: ParentNode) => root.querySelector<HTMLElement>(`[aria-label="${label}"]`)!
const byText = (text: string) => all('button').findLast(b => b.textContent?.trim().endsWith(text))!
const titles = (el: Element) => all('[data-testid="event-chip"]', el).map(c => c.getAttribute('aria-label')!.split(',')[0])
const todayCell = (el: Element) => all('[data-testid="month-cell"]', el).find(c => c.querySelector('.today'))!
const markedDay = (el: Element) => all('[data-testid="month-cell"] .today', el).map(d => d.textContent)

const out: Record<string, unknown> = {}

/** Opens what `act` opens, counts the dialogs named `label`, and closes them again. */
async function opened(label: string, act: () => void) {
    act()
    await settle(100)
    const count = dialogs(label)
    button('Close', document.querySelector(`[role="dialog"][aria-label="${label}"]`) ?? document.body)?.click()
    await settle(600)
    return count
}

// ── two events calendars on two bases ──
{
    server({ files: { 'a.md': eventsBase('alpha'), 'b.md': eventsBase('beta') } })
    for (const p of ['a.md', 'b.md']) calendarNavFor(p).view.value = 'month'
    const a = mount('a.md', eventsBase('alpha'))
    const b = mount('b.md', eventsBase('beta'))
    await settle(300)
    const shown = { a: titles(a.el), b: titles(b.el) }

    const gear = await opened('calendar settings', () => button('Settings', a.el).click())
    const categories = await opened('categories', () => button('categories', a.el).click())
    const add = await opened('new event', () => button('New event', a.el).click())

    todayCell(b.el).click()
    await settle(150)
    const day = dialogs('new event')
    const title = document.querySelector<HTMLInputElement>('[data-testid="event-modal-title"]')!
    title.value = 'gamma'
    title.dispatchEvent(new Event('input', { bubbles: true }))
    writes = []
    byText('create event').click()
    await settle(400)
    out.two = { shown, gear, categories, add, day, writes: [...new Set(writes)], after: { a: titles(a.el), b: titles(b.el) } }

    // a drag in one pane, on the day both show
    for (const p of ['a.md', 'b.md']) calendarNavFor(p).view.value = 'week'
    await settle(150)
    const column = all('[data-testid="time-grid-day-col"]', a.el)[0]!
    column.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }))
    await settle()
    out.drag = { a: all('[data-testid="drag-ghost"]', a.el).length, b: all('[data-testid="drag-ghost"]', b.el).length }
    window.dispatchEvent(new MouseEvent('mouseup'))
    await settle(600)
    a.done()
    b.done()
    await settle(600)
}

// ── two panes on one base ──
{
    server({ files: { 'one.md': eventsBase('solo') } })
    calendarNavFor('one.md').view.value = 'month'
    const a = mount('one.md', eventsBase('solo'))
    const b = mount('one.md', eventsBase('solo'))
    await settle(300)
    out.one = {
        day: await opened('new event', () => todayCell(a.el).click()),
        gear: await opened('calendar settings', () => button('Settings', b.el).click()),
    }
    a.done()
    b.done()
    await settle(600)
}

// ── past midnight ──
{
    setSystemTime(at(10, 23))
    const body = '---\ntype: base\nmode: tasks\nview: calendar\nsource:\n  kind: tasks\n---\n'
    const task: Row = {
        file: { name: 'todo.md', basename: 'todo', path: 'todo.md', folder: '', ext: 'md', size: 1, ctime: 0, mtime: 0, tags: [], links: [] },
        note: { line: 1, description: 'water the plants', scheduled: '2026-03-10', status: 'todo', statusChar: ' ', resolved: false },
        formula: {},
    }
    server({ rows: [task], files: { 'tasks.md': body, 'events.md': eventsBase('alpha'), 'week.md': eventsBase('beta'), 'strip.md': body } })
    calendarNavFor('tasks.md').view.value = 'month'
    calendarNavFor('strip.md').view.value = 'week'
    calendarNavFor('events.md').view.value = 'month'
    calendarNavFor('week.md').view.value = 'week'
    const tasks = mount('tasks.md', body)
    const strip = mount('strip.md', body)
    const month = mount('events.md', eventsBase('alpha'))
    const week = mount('week.md', eventsBase('beta'))
    await settle(400)
    const read = () => ({
        month: markedDay(month.el),
        week: all('[data-testid="day-header"] .today', week.el).map(d => d.textContent),
        strip: all('[data-testid="day-header"] .today', strip.el).map(d => d.textContent),
        tasks: markedDay(tasks.el),
        task: all('[data-task-drop]', tasks.el)
            .filter(c => c.textContent?.includes('water the plants'))
            .map(c => `${c.getAttribute('data-task-drop')} ${c.textContent?.includes('1d late') ? 'late' : 'on time'}`),
    })
    const before = read()
    const mountTrees = trees
    setSystemTime(at(11, 1))
    document.dispatchEvent(new Event('visibilitychange'))
    await settle(100)
    out.midnight = { before, after: read() }

    const gear = await opened('task calendar settings', () => button('Settings', tasks.el).click())
    out.tree = { mount: mountTrees, gear, asked: trees > 0 }
}

console.log('RESULT ' + JSON.stringify(out))
process.exit(0)
