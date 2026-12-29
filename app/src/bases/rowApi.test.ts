import { afterEach, expect, test } from 'bun:test'
import { parseBaseFile } from '../../../core/src/bases/parse'
import { insertRow, takeRow, upsertRow, upsertRows, type RowPlace } from '../../../core/src/bases/rowOps'
import { placeholderFile, type Row } from '../../../core/src/bases/types'
import { todayISO } from '../../../core/src/dates'
import { api, apiBase, httpTransport, setTransport } from '../api'
import { createTaskWrites, type TaskWriteDeps } from './baseTaskWrites'
import { commitMeta, commitRename, createRowWriter } from './rowWrites'
import { recordMove } from '../editor/moveTrail'
import { writesLanded } from '../writesUnderWay'

// The app's own row writes against the row operations core runs, on a file another writer also changes.
type Note = Record<string, unknown>
const original = apiBase()
afterEach(() => setTransport(httpTransport(original)))

let n = 0
/** A fresh base holding `rows`; `disk()` reads it and `set` is another writer. */
function base(...rows: Note[]) {
    const path = `api${n++}.base.jsonl`
    const meta = { name: path, path }
    const textOf = (of: Note[]) => ['{"type":"base"}', ...of.map(r => JSON.stringify(r)), ''].join('\n')
    let text = textOf(rows)
    let left = Infinity
    setTransport({
        ...httpTransport(original),
        post: async (route, body) => {
            if (left-- === 0) throw new Error('offline')
            const b = JSON.parse(JSON.stringify(body))
            if (b.at) text = insertRow(text, meta, b.note, b.at)
            else if (route === '/row/update') text = upsertRow(text, meta, b.index, b.note, b.was)
            else if (route === '/rows/update') text = upsertRows(text, meta, b.updates)
            else if (route === '/row/delete') {
                const gone = takeRow(text, meta, b.index, b.was)
                text = gone.text
                return Response.json({ place: gone.place })
            }
            else throw new Error(route)
            return new Response('ok')
        },
    })
    /** The post after the next `n` never arrives. */
    const failAfter = (n: number) => void (left = n)
    return { path, failAfter, disk: () => parseBaseFile(text, meta).rows.map(r => r.note), set: (...r: Note[]) => void (text = textOf(r)) }
}

test('after a refused edit, a delete never takes the row that reads as the edit would have', async () => {
    const { path, disk, set } = base({ f: 'cat' }, { f: 'dog' })
    set({ f: 'cat!' }, { f: 'dog' })
    await expect(api.rowUpdate(path, 0, { f: 'dog' }, { f: 'cat' })).rejects.toThrow(/changed since/)
    await expect(api.rowDelete(path, 0, { f: 'cat' })).rejects.toThrow(/changed since/)
    expect(disk()).toEqual([{ f: 'cat!' }, { f: 'dog' }])
    await expect(api.rowUpdateMany(path, [{ index: 0, note: { f: 'dog' }, was: { f: 'cat' } }])).rejects.toThrow()
    await expect(api.rowDelete(path, 0, { f: 'cat' })).rejects.toThrow(/changed since/)
    expect(disk()).toEqual([{ f: 'cat!' }, { f: 'dog' }])
})

test('a row this window renamed is never confused with one that reads as it did before', async () => {
    const { path, disk, set } = base({ f: 'new' })
    await api.rowUpdate(path, 0, { f: 'milk' }, { f: 'new' })
    set({ f: 'new' }, { f: 'milk' })
    await api.rowDelete(path, 0, { f: 'milk' })
    expect(disk()).toEqual([{ f: 'new' }])
    await expect(api.rowDelete(path, 0, { f: 'milk' })).rejects.toThrow(/changed since/)
    expect(disk()).toEqual([{ f: 'new' }])
})

test('edits made from one list all stay, whatever fails between them', async () => {
    const shown = { a: 1, b: 1 }
    const { path, disk, failAfter } = base(shown, { c: 1 })
    failAfter(1)
    const one = api.rowUpdate(path, 0, { a: 2, b: 1 }, shown)
    const two = api.rowUpdate(path, 0, { ...shown, lost: 1 }, shown)
    await one
    await expect(two).rejects.toThrow('offline')
    // The failure left it unknown what the row reads, so the next write from the old list is refused, not guessed.
    await expect(api.rowUpdate(path, 0, { a: 1, b: 2 }, shown)).rejects.toThrow(/changed since/)
    await api.rowUpdate(path, 0, { a: 2, b: 2 }, { a: 2, b: 1 })
    await api.rowUpdateMany(path, [
        { index: 0, note: { a: 2, b: 1, order: 0 }, was: { a: 2, b: 1 } },
        { index: null, note: { d: 1 } },
    ])
    expect(disk()).toEqual([{ a: 2, b: 2, order: 0 }, { c: 1 }, { d: 1 }])
})

test('a value changed and changed back at once ends as it was', async () => {
    const { path, disk } = base({ n: 3 }, { status: 'todo' })
    void api.rowUpdate(path, 0, { n: 5 }, { n: 3 })
    await api.rowUpdate(path, 0, { n: 3 }, { n: 3 })
    const drop = (status: string, order: number) =>
        api.rowUpdateMany(path, [{ index: 1, note: { status, order }, was: { status: 'todo' }, sets: ['status'] }])
    void drop('doing', 1)
    await drop('todo', 2)
    expect(disk()).toEqual([{ n: 3 }, { status: 'todo', order: 2 }])
})

test('a double click on a repeating task adds its next occurrence once', async () => {
    const task = { description: 'rent', status: 'todo' }
    const { path, disk } = base(task)
    const tick = () =>
        api.rowUpdateMany(path, [
            { index: 0, note: { ...task, status: 'done' }, was: task },
            { index: null, note: { ...task, due: 'next' }, after: 0 },
        ])
    await Promise.all([tick(), tick()])
    expect(disk()).toEqual([
        { ...task, status: 'done' },
        { ...task, due: 'next' },
    ])
})

test('a deleted row is not remembered for the one that takes its place', async () => {
    const open = { d: 'New task', done: false }
    const done = { d: 'New task', done: true }
    const { path, disk } = base(done, open)
    await api.rowUpdate(path, 1, done, open)
    await api.rowDelete(path, 1, done)
    await api.rowCreate(path, open)
    await api.rowDelete(path, 1, open)
    expect(disk()).toEqual([done])
})

test('leaving a computed field as it is does not make the next edit miss its row', async () => {
    const { path, disk } = base({ description: 'rent' })
    const row: Row = {
        file: placeholderFile('', path),
        note: { description: 'rent', priority: 'none' },
        derived: ['priority'],
        formula: {},
        index: 0,
    }
    const writer = createRowWriter({
        row: () => row,
        titleCol: 'description',
        rename: (r, title) => commitRename(r, { type: 'kanban', order: ['description'] }, title),
        setMeta: (r, id, value) => commitMeta(r, id, value),
    })
    await writer.setMeta('priority', 'none')
    await writer.rename('rent, paid')
    expect(disk()).toEqual([{ description: 'rent, paid' }])
})

test('undo of a deleted row puts it back between its neighbours, whatever another writer added', async () => {
    const [a, b, c, x] = [{ f: 'a' }, { f: 'b' }, { f: 'c' }, { f: 'x' }]
    const { path, disk, set } = base(a, b, c)
    for (const [now, back] of [
        [[a, c], [a, b, c]],
        [[a, c, x], [a, b, c, x]],
        [[x, a, c], [x, a, b, c]],
    ]) {
        set(a, b, c)
        const place = await api.rowDelete(path, 1, b)
        set(...now)
        await api.rowRestore(path, b, place)
        expect(disk()).toEqual(back)
    }
})

test('a status chosen again right after another edit keeps that edit', async () => {
    const shown = { description: 'rent', status: 'todo' }
    const { path, disk } = base(shown)
    const row: Row = { file: placeholderFile('', path), note: shown, formula: {}, index: 0 }
    const writes = createTaskWrites({ api, refetchAll: () => {}, today: () => '2026-10-01' } as unknown as TaskWriteDeps)
    await api.rowUpdate(path, 0, { ...shown, due: '2026-11-01' }, shown)
    writes.setTaskChar(row, ' ')
    await writesLanded()
    expect(disk()).toEqual([{ ...shown, due: '2026-11-01' }])
    // and it is a choice: a tick made meanwhile is taken back
    writes.toggleTask(row)
    writes.setTaskChar(row, ' ')
    await writesLanded()
    expect(disk()).toEqual([{ ...shown, due: '2026-11-01' }])
    // a write that is no choice of status leaves a tick made meanwhile alone
    writes.toggleTask(row)
    writes.writeStored({ path, index: 0, was: shown }, { note: { ...shown, due: '2026-12-01' } })
    await writesLanded()
    expect(disk()).toEqual([{ description: 'rent', status: 'done', due: '2026-12-01', done: '2026-10-01' }])
})

test('batches of note properties go one at a time, whether or not one fails', async () => {
    const log: string[] = []
    setTransport({
        ...httpTransport(original),
        postJson: async <T>(_route: string, body: unknown) => {
            const { value } = (body as { writes: { value: unknown }[] }).writes[0]
            log.push(`${value} sent`)
            await new Promise(r => setTimeout(r, 5))
            log.push(`${value} done`)
            if (value === 1) throw new Error('offline')
            return { skipped: [] } as T
        },
    })
    const one = api.setProperties([{ path: 'a.md', key: 'order', value: 1 }])
    const two = api.setProperties([{ path: 'a.md', key: 'order', value: 2 }])
    await expect(one).rejects.toThrow('offline')
    await two
    expect(log).toEqual(['1 sent', '1 done', '2 sent', '2 done'])
})

test('one property written while a batch waits is written after it, and follows a rename', async () => {
    const sent: unknown[] = []
    let free!: () => void
    const first = new Promise<void>(r => (free = r))
    setTransport({
        ...httpTransport(original),
        post: async (_route, body) => {
            sent.push(body)
            return new Response('ok')
        },
        postJson: async <T>(_route: string, body: unknown) => {
            sent.push(body)
            if (sent.length === 1) await first
            return { skipped: [] } as T
        },
    })
    const write = (path: string, value: string) => ({ path, key: 'status', value })
    const all = [
        api.setProperties([write('q-a.md', 'Done')]),
        api.setProperties([write('q-b.md', 'Done')]),
        api.setProperty('q-b.md', 'status', 'Todo'),
    ]
    recordMove('q-b.md', 'q-c.md', true)
    free()
    await Promise.all(all)
    expect(sent).toEqual([{ writes: [write('q-a.md', 'Done')] }, { writes: [write('q-c.md', 'Done')] }, write('q-c.md', 'Todo')])
})

test('the status a row has already, chosen again, keeps a done date typed since', async () => {
    for (const shown of [{ description: 'rent', status: 'done', done: '2026-09-20' }, { description: 'rent', status: 'done' }]) {
        const { path, disk } = base(shown)
        const row: Row = { file: placeholderFile('', path), note: shown, formula: {}, index: 0 }
        const writes = createTaskWrites({ api, refetchAll: () => {}, today: () => '2026-10-01' } as unknown as TaskWriteDeps)
        await api.rowUpdate(path, 0, { ...shown, done: '2026-09-01' }, shown)
        writes.setTaskChar(row, 'x')
        await writesLanded()
        expect(disk()).toEqual([{ ...shown, done: '2026-09-01' }])
    }
})

test('an untick drops a done date the status was changed without', async () => {
    const shown = { description: 'rent', status: 'done', done: '2026-09-20' }
    const { path, disk } = base(shown)
    const row: Row = { file: placeholderFile('', path), note: shown, formula: {}, index: 0 }
    const writes = createTaskWrites({ api, refetchAll: () => {}, today: () => '2026-10-01' } as unknown as TaskWriteDeps)
    await api.rowUpdate(path, 0, { ...shown, status: 'todo' }, shown)
    writes.toggleTask(row)
    await writesLanded()
    expect(disk()).toEqual([{ description: 'rent', status: 'todo' }])
})

test('a done task reopened and set to done again before the rows reload is done today', async () => {
    const shown = { description: 'rent', status: 'done', done: '2026-09-20' }
    const again = (writes: ReturnType<typeof createTaskWrites>, row: Row) => {
        writes.toggleTask(row)
        writes.setTaskChar(row, 'x')
    }
    const viaCancel = (writes: ReturnType<typeof createTaskWrites>, row: Row) => {
        writes.setTaskChar(row, '-')
        writes.setTaskChar(row, 'x')
    }
    for (const act of [again, viaCancel]) {
        const { path, disk } = base(shown)
        const row: Row = { file: placeholderFile('', path), note: shown, formula: {}, index: 0 }
        act(createTaskWrites({ api, refetchAll: () => {}, today: todayISO } as unknown as TaskWriteDeps), row)
        await writesLanded()
        expect(disk()).toEqual([{ description: 'rent', status: 'done', done: todayISO() }])
    }
})

/** Every order of `items`. */
const orders = <T>(items: T[]): T[][] =>
    items.length < 2 ? [items] : items.flatMap((x, i) => orders(items.toSpliced(i, 1)).map(rest => [x, ...rest]))

test('rows deleted one after the other go back to their places, whichever is undone first', async () => {
    const all = ['a', 'b', 'c', 'd'].map(t => ({ t }))
    for (const gone of [...orders(all.slice(1, 3)), ...orders(all.slice(0, 3)), ...orders(all.slice(1)), ...orders(all)])
        for (const back of orders(gone)) {
            const { path, disk } = base(...all)
            const places = new Map<Note, RowPlace>()
            for (const row of gone) places.set(row, await api.rowDelete(path, disk().findIndex(r => r.t === row.t), row))
            for (const row of back) await api.rowRestore(path, row, places.get(row)!)
            expect([gone, back, disk()]).toEqual([gone, back, all])
        }
})

test('a row deleted, put back and deleted again keeps its side of the others', async () => {
    const [a, b, c, d, x] = ['a', 'b', 'c', 'd', 'x'].map(t => ({ t }))
    const { path, disk, set } = base(a, b, c, d)
    const first = await api.rowDelete(path, 1, b)
    const second = await api.rowDelete(path, 1, c)
    await api.rowRestore(path, b, first)
    const third = await api.rowDelete(path, 1, b)
    set(x, a, d) // another writer
    await api.rowRestore(path, c, second)
    await api.rowRestore(path, b, third)
    expect(disk()).toEqual([x, a, b, c, d])
})

test('undo of a delete that failed to go out can be tried again', async () => {
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(t => ({ t }))
    const { path, disk, failAfter } = base(a, b, c, d)
    const first = await api.rowDelete(path, 1, b)
    const second = await api.rowDelete(path, 1, c)
    failAfter(0)
    await expect(api.rowRestore(path, b, first)).rejects.toThrow('offline')
    await api.rowRestore(path, c, second)
    await api.rowRestore(path, b, first)
    expect(disk()).toEqual([a, b, c, d])
})

test('rows that read the same as another go back to their own places, last deleted first', async () => {
    const [a, b, c, p, s, r] = ['a', 'b', 'c', 'p', 's', 'r'].map(t => ({ t }))
    const twice = base(p, s, p, r)
    const second = await api.rowDelete(twice.path, 2, p)
    const end = await api.rowDelete(twice.path, 2, r)
    await api.rowRestore(twice.path, r, end)
    await api.rowRestore(twice.path, p, second)
    expect(twice.disk()).toEqual([p, s, p, r])
    // typed again elsewhere while the first is still gone
    const typed = base(a, b, c)
    await api.rowDelete(typed.path, 1, b)
    typed.set(b, a, c)
    await api.rowRestore(typed.path, c, await api.rowDelete(typed.path, 2, c))
    expect(typed.disk()).toEqual([b, a, c])
})
