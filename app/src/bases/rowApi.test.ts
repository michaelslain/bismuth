import { afterEach, expect, test } from 'bun:test'
import { parseBaseFile } from '../../../core/src/bases/parse'
import { deleteRow, upsertRow, upsertRows } from '../../../core/src/bases/rowOps'
import { placeholderFile, type Row } from '../../../core/src/bases/types'
import { api, apiBase, httpTransport, setTransport } from '../api'
import { commitMeta, commitRename, createRowWriter } from './rowWrites'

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
            if (route === '/row/update') text = upsertRow(text, meta, b.index, b.note, b.was)
            else if (route === '/rows/update') text = upsertRows(text, meta, b.updates)
            else if (route === '/row/delete') text = deleteRow(text, meta, b.index, b.was)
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
