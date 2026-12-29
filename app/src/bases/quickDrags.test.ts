import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { parseBaseFile } from '../../../core/src/bases/parse'
import { upsertRow, upsertRows } from '../../../core/src/bases/rowOps'
import { normalizeStoredTaskRow } from '../../../core/src/bases/taskRow'
import { placeholderFile } from '../../../core/src/bases/types'
import { api, apiBase, httpTransport, setTransport } from '../api'
import { createTaskWrites } from './baseTaskWrites'
import { createKanbanActions } from './kanbanActions'
import { rowId } from './rowIdentity'
import { rowsAsked } from './rowVersions'

// Drags made before the rows of the last one are back, against the row operations core runs: what the board
// shows is what the file ends up holding.
const original = apiBase()
const realWindow = globalThis.window
const realFrame = globalThis.requestAnimationFrame
beforeAll(() => {
    globalThis.window = new EventTarget() as never
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => Number(setTimeout(() => cb(0), 0))) as never
})
afterAll(() => {
    globalThis.window = realWindow
    globalThis.requestAnimationFrame = realFrame
})
afterEach(() => setTransport(httpTransport(original)))

const meta = { name: 'b', path: 'b.base.jsonl' }
let text = ''
const disk = () => parseBaseFile(text, meta).rows.map(r => r.note)
const serve = () =>
    setTransport({
        ...httpTransport(original),
        post: async (route, body) => {
            const b = JSON.parse(JSON.stringify(body))
            text = route === '/rows/update' ? upsertRows(text, meta, b.updates) : upsertRow(text, meta, b.index, b.note, b.was)
            return new Response('ok')
        },
    })

function board(notes: Record<string, unknown>[], tasks = false) {
    rowsAsked()()
    text = ['{"type":"base"}', ...notes.map(n => JSON.stringify(n)), ''].join('\n')
    const rows = notes.map((note, index) => {
        const r = { file: placeholderFile('b', 'b.base.jsonl'), note: { ...note }, formula: {}, index }
        return tasks ? normalizeStoredTaskRow(r) : r
    })
    let pending: any = {}
    const view = { type: 'kanban', groupBy: { property: 'status' } }
    const keys = [...new Set(rows.map((r: any) => r.note.status))]
    const groups = () => keys.map(key => ({ key, rows: rows.filter((r: any) => (pending[rowId(r)]?.key ?? r.note.status) === key)
        .sort((a: any, b: any) => (pending[rowId(a)]?.order ?? a.note.order ?? 0) - (pending[rowId(b)]?.order ?? b.note.order ?? 0)) }))
    const actions = createKanbanActions({
        basePath: () => 'b.base.jsonl', config: () => ({ view, properties: {} }),
        result: () => ({ view, groups: groups(), columns: [], summaries: {} }),
        ownsRows: () => true, tasks: () => tasks, editable: () => true, sortedRows: (g: any) => g.rows,
        onChange: () => {}, groupBy: () => view.groupBy, groupColors: () => ({}), titleCol: () => 'title',
        groupByKey: (k: string) => groups().find(g => g.key === k),
        drag: () => ({ snapshotRects() {}, playFlip() {} }),
        overlay: { pending: () => pending, setPending: (f: any) => (pending = f(pending)), pendingAdds: () => [] },
    } as any)
    const drop = (title: string, to: string, at: number, from: string) =>
        actions.dropCard({ id: rowId(rows.find((r: any) => (r.note.title ?? r.note.description) === title)!), insertAt: at, targetKey: to, from })
    const shown = (k: string) => groups().find(g => g.key === k)!.rows.map((r: any) => r.note.title ?? r.note.description)
    const saved = (k: string) => disk().filter((n: any) => n.status === k).sort((a: any, b: any) => a.order - b.order).map((n: any) => n.title ?? n.description)
    return { drop, shown, saved, rows }
}

test('two quick drags in one column end in the order the board shows', async () => {
    serve()
    const names = ['A', 'B', 'C']
    for (const x of names)
        for (const i of [0, 1, 2])
            for (const y of names)
                for (const j of [0, 1, 2]) {
                    const b = board(names.map((title, order) => ({ title, status: 'Todo', order })))
                    await b.drop(x, 'Todo', i, 'Todo')
                    await b.drop(y, 'Todo', j, 'Todo')
                    expect([x, i, y, j, ...b.saved('Todo')]).toEqual([x, i, y, j, ...b.shown('Todo')])
                }
})

const x = { description: 'x', status: 'todo', order: 0, recurrence: 'every week', due: '2026-12-29' }
const y = { description: 'y', status: 'todo', order: 1 }
const z = { description: 'z', status: 'done', order: 2 }
const DOING = { description: 'd', status: 'in-progress', order: 0 }
const tasks = () => createTaskWrites({ api, refetchAll: () => {}, today: () => '2026-12-29', toast: () => {} } as never)
const xs = () => disk().flatMap(n => (n.description === 'x' ? [[n.status, n.done, n.due]] : []))
const ONCE = [
    ['done', '2026-12-29', '2026-12-29'],
    ['todo', undefined, '2027-01-05'],
]

test('a repeating task ticked and dragged about at once stays ticked, with one next occurrence', async () => {
    serve()
    const near: [string, string, number, string][][] = [
        [['y', 'todo', 0, 'todo']], // a neighbour moved past it
        [['x', 'todo', 1, 'todo']], // itself moved in its column
        [['x', 'done', 1, 'todo']], // itself moved to the column it was ticked into
    ]
    for (const drags of near) {
        const b = board([x, y, z], true)
        tasks().toggleTask(b.rows[0]!)
        for (const d of drags) await b.drop(...d)
        expect({ drags, xs: xs() }).toEqual({ drags, xs: ONCE })
    }
})

test('a task dragged, ticked, then passed by another in that column stays ticked', async () => {
    serve()
    const b = board([x, y, DOING], true)
    await b.drop('x', 'in-progress', 0, 'todo')
    tasks().toggleTask(b.rows[0]!)
    await b.drop('y', 'in-progress', 0, 'todo')
    expect(xs()).toEqual(ONCE)
    expect(disk().find(n => n.description === 'y')).toMatchObject({ status: 'in-progress', order: 0 })
})
