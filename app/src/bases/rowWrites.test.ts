import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import type { Row } from '../../../core/src/bases/types'
import { placeholderFile } from '../../../core/src/bases/types'
import { apiBase, httpTransport, setTransport, type Transport } from '../api'
import { toasts } from '../ui/toastStore'
import {
    commitDelete,
    commitMeta,
    commitRename,
    createRow,
    createRowWriter,
    safeFilename,
} from './rowWrites'

const originalBase = apiBase()
afterEach(() => setTransport(httpTransport(originalBase)))

type Call = { verb: string; path: string; body: unknown }

/** A Transport that records every write and answers `/delete` with a trash path. */
let baseText = ''
/** What `api.read` answers; null = the file is missing (read rejects), undefined = baseText. */
let readText: string | null | undefined

// a rename tells the open tabs and the tree
const realWindow = globalThis.window
beforeAll(() => void (globalThis.window = new EventTarget() as unknown as Window & typeof globalThis))
afterAll(() => void (globalThis.window = realWindow))

function install(calls: Call[]): void {
    const ok = () => Promise.resolve(new Response('{}'))
    const stub: Transport = {
        getJson: () => Promise.reject(new Error('not stubbed')),
        getText: () =>
            readText === null ? Promise.reject(new Error('404')) : Promise.resolve(readText ?? baseText),
        post: (path, body) => {
            calls.push({ verb: 'post', path, body })
            return ok()
        },
        put: (path, body) => {
            calls.push({ verb: 'put', path, body })
            return ok()
        },
        postJson: <T>(path: string, body: unknown) => {
            calls.push({ verb: 'postJson', path, body })
            return Promise.resolve({ trashPath: '.trash/a.md' } as T)
        },
        writeFileChecked: () => Promise.reject(new Error('not stubbed')),
        uploadAsset: () => Promise.reject(new Error('not stubbed')),
        fetchAsset: () => Promise.reject(new Error('not stubbed')),
        convertHeic: () => Promise.reject(new Error('not stubbed')),
        stageTmpFile: () => Promise.reject(new Error('not stubbed')),
        assetUrl: (t: string) => t,
        eventsUrl: () => '',
        base: () => originalBase,
    }
    setTransport(stub)
}

const noteRow: Row = {
    file: placeholderFile('a', 'notes/a.md'),
    note: { title: 'a' },
    formula: {},
}

test('safeFilename replaces reserved characters and never returns empty', () => {
    expect(safeFilename('a/b:c*d?e"f<g>h|i#j[k]l')).toBe('a-b-c-d-e-f-g-h-i-j-k-l')
    expect(safeFilename('  two   spaces ')).toBe('two spaces')
    expect(safeFilename('...hidden')).toBe('hidden')
    expect(safeFilename('///')).toBe('---')
    expect(safeFilename('...')).toBe('Untitled')
    expect(safeFilename('x'.repeat(300))).toHaveLength(120)
})

test('commitDelete of a note row trashes it and returns an undo that restores it', async () => {
    const calls: Call[] = []
    install(calls)
    let changed = 0
    const undo = await commitDelete(noteRow, () => void changed++)
    expect(calls).toEqual([{ verb: 'postJson', path: '/delete', body: { path: 'notes/a.md' } }])
    expect(changed).toBe(1)
    expect(toasts().at(-1)!.message).toBe('deleted a')
    await undo()
    expect(calls[1]).toEqual({
        verb: 'post',
        path: '/restore',
        body: { trashPath: '.trash/a.md', to: 'notes/a.md' },
    })
    expect(changed).toBe(2)
})

test("a note's task has no name or properties of its own, and is never the note it is in", async () => {
    const calls: Call[] = []
    install(calls)
    const task: Row = { ...noteRow, note: { description: 'buy paint', line: 3, raw: '- [ ] buy paint' } }
    expect(await commitMeta(task, 'description', '![[wall.png]]')).toBe(false)
    expect(await commitRename(task, { type: 'kanban' }, 'other')).toBe('notes/a.md')
    await (await commitDelete(task))()
    expect(calls).toEqual([])
})

test('commitDelete of a stored row deletes by index and its undo re-creates the row at its old position', async () => {
    const calls: Call[] = []
    install(calls)
    baseText = '---\ntype: base\n---\n\n| title |\n| --- |\n| a |\n| b |\n| c |\n'
    const stored: Row = {
        file: placeholderFile('', 'tasks.md'),
        note: { title: 'x' },
        formula: {},
        index: 1,
    }
    const undo = await commitDelete(stored)
    expect(calls[0]).toEqual({ verb: 'post', path: '/row/delete', body: { file: 'tasks.md', index: 1, was: { title: 'x' } } })
    expect(toasts().at(-1)!.message).toBe('deleted row')
    await undo()
    expect(calls[1]).toEqual({
        verb: 'post',
        path: '/row/update',
        body: { file: 'tasks.md', index: null, note: { title: 'x' } },
    })
    expect(calls[2]).toEqual({
        verb: 'post',
        path: '/row/reorder',
        body: { file: 'tasks.md', from: 3, to: 1, was: { title: 'x' } },
    })
})

test('commitDelete of a stored row names it in the toast when given a title', async () => {
    install([])
    baseText = '---\ntype: base\n---\n\n| title |\n| --- |\n| a |\n| b |\n| c |\n'
    const stored: Row = {
        file: placeholderFile('', 'tasks.md'),
        note: { title: 'x' },
        formula: {},
        index: 1,
    }
    await commitDelete(stored, undefined, 'x')
    expect(toasts().at(-1)!.message).toBe('deleted x')
})

test('createRow of a sourced base at the root targets a folder named after it, for .md and .base.jsonl', async () => {
    for (const basePath of ['Board.md', 'Board.base.jsonl']) {
        const writes: string[] = []
        install([])
        const t = (await import('../api')).api
        const orig = t.writeChecked
        t.writeChecked = async (p: string) => {
            writes.push(p)
            return { conflict: false }
        }
        try {
            await createRow({ config: { view: { type: 'table' } }, basePath, ownsRows: false })
        } finally {
            t.writeChecked = orig
        }
        expect(writes).toEqual(['Board/Untitled.md'])
    }
})

test('createRow of a nested sourced base lands in its own directory, for both forms', async () => {
    for (const basePath of ['boards/Board.md', 'boards/Board.base.jsonl']) {
        const writes: string[] = []
        install([])
        const t = (await import('../api')).api
        const orig = t.writeChecked
        t.writeChecked = async (p: string) => {
            writes.push(p)
            return { conflict: false }
        }
        try {
            await createRow({ config: { view: { type: 'table' } }, basePath, ownsRows: false })
        } finally {
            t.writeChecked = orig
        }
        expect(writes).toEqual(['boards/Untitled.md'])
    }
})

const fileRow = (path: string, note: Record<string, unknown> = {}): Row => ({
    file: { ...placeholderFile(path.split('/').pop()!, path), name: path.split('/').pop()! },
    note,
    formula: {},
})

test("a PDF row's property goes to its companion note, made on the first write", async () => {
    const calls: Call[] = []
    install(calls)
    readText = null
    await commitMeta(fileRow('papers/a.pdf'), 'author', 'Ada')
    readText = undefined
    expect(calls).toEqual([
        { verb: 'put', path: '/file', body: { path: 'papers/a.pdf.md', contents: '---\nauthor: Ada\n---\n' } },
    ])
})

test("an image row with a companion sets the key on the companion, never on the image", async () => {
    const calls: Call[] = []
    install(calls)
    readText = '---\ntags: [x]\n---\ntranscript'
    await commitMeta(fileRow('img/p.png', { tags: ['x'] }), 'rating', 4)
    await commitMeta(fileRow('img/p.png', { tags: ['x'], rating: 4 }), 'rating', null)
    readText = undefined
    expect(calls).toEqual([
        { verb: 'post', path: '/set-property', body: { path: 'img/p.png.md', key: 'rating', value: 4 } },
        { verb: 'post', path: '/delete-property', body: { path: 'img/p.png.md', key: 'rating' } },
    ])
})

test('a drawing row takes no property write', async () => {
    const calls: Call[] = []
    install(calls)
    await commitMeta(fileRow('s.draw'), 'x', 1)
    expect(calls).toEqual([])
})

test('renaming an attachment row keeps its extension', async () => {
    const calls: Call[] = []
    install(calls)
    const view = { type: 'table' } as const
    expect(await commitRename(fileRow('img/p.png'), view, 'sunset')).toBe('img/sunset.png')
    expect(await commitRename(fileRow('img/p.png'), view, 'beach.png')).toBe('img/beach.png')
    expect(await commitRename(fileRow('b.base.jsonl'), view, 'books')).toBe('books.base.jsonl')
    expect(calls.map(c => (c.body as { to: string }).to)).toEqual([
        'img/sunset.png',
        'img/beach.png',
        'books.base.jsonl',
    ])
})

/** A writer over one server row that never refetches, with the real write helpers. */
const writerFor = (row: Row) =>
    createRowWriter({
        row: () => row,
        titleCol: 'title',
        rename: (r, title) => commitRename(r, { type: 'kanban', order: ['title'] }, title),
        setMeta: (r, id, v) => commitMeta(r, id, v),
    })

const storedRow: Row = {
    file: placeholderFile('b', 'b.md'),
    note: { title: 'old', done: false, priority: 'none' },
    formula: {},
    index: 0,
    derived: ['priority'],
}

test('two quick edits to one stored row both land', async () => {
    const calls: Call[] = []
    install(calls)
    const w = writerFor(storedRow)
    void w.setMeta('done', true)
    void w.setMeta('priority', 'high')
    await w.setMeta('due', '2026-01-02')
    expect(calls.at(-1)!.body).toMatchObject({
        note: { title: 'old', done: true, priority: 'high', due: '2026-01-02' },
    })
})

test('a second commit of one title moves once, and later writes use the new path', async () => {
    const calls: Call[] = []
    install(calls)
    const w = writerFor(noteRow)
    void w.rename('b')
    void w.rename('b')
    await w.setMeta('status', 'done')
    expect(calls.map(c => c.path)).toEqual(['/move', '/set-property'])
    expect(calls[1]!.body).toMatchObject({ path: 'notes/b.md' })
})

test('a fresh server row replaces what the writer remembers', async () => {
    const calls: Call[] = []
    install(calls)
    let server = storedRow
    const w = createRowWriter({
        row: () => server,
        titleCol: 'title',
        rename: async r => r.file.path,
        setMeta: (r, id, v) => commitMeta(r, id, v),
    })
    await w.setMeta('done', true)
    server = { ...storedRow, note: { title: 'edited elsewhere', done: true } }
    await w.setMeta('due', 'x')
    expect(calls.at(-1)!.body).toMatchObject({
        note: { title: 'edited elsewhere', done: true, due: 'x' },
    })
})

test('a failed write says so, leaves the row as it was, and the same value writes again', async () => {
    const calls: Call[] = []
    install(calls)
    let failing = true
    const w = createRowWriter({
        row: () => storedRow,
        titleCol: 'title',
        rename: async r => r.file.path,
        setMeta: async (r, id, v) => {
            if (!failing) return commitMeta(r, id, v)
            failing = false
            setTransport({ ...httpTransport(originalBase), put: () => Promise.reject(new Error('boom')), post: () => Promise.reject(new Error('boom')) })
            const landed = await commitMeta(r, id, v)
            install(calls)
            return landed
        },
    })
    const after = await w.setMeta('done', true)
    expect((after.note as Record<string, unknown>).done).toBe(false)
    await w.setMeta('due', 'x')
    expect(calls.at(-1)!.body).toMatchObject({ note: { done: false, due: 'x' } })
    await w.setMeta('done', true)
    expect(calls.at(-1)!.body).toMatchObject({ note: { done: true, due: 'x' } })
})

test('commitMeta resolves to whether the row holds the value', async () => {
    const calls: Call[] = []
    install(calls)
    expect(await commitMeta(noteRow, 'status', 'done')).toBe(true)
    expect(await commitMeta(noteRow, 'title', 'a')).toBe(true)
    expect(await commitMeta(fileRow('s.draw'), 'x', 1)).toBe(false)
    setTransport({ ...httpTransport(originalBase), put: () => Promise.reject(new Error('boom')), post: () => Promise.reject(new Error('boom')) })
    expect(await commitMeta(noteRow, 'status', 'done')).toBe(false)
})
