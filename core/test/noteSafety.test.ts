// Notes and attachments through a real core: a rename made outside the app while its save is under way, a note
// that cannot be read, two attachments of one name, and the properties of a file that is not a note.
import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from '../src/server'
import { registerWindow, resolveReply, unregisterWindow } from '../src/uiControl'
import { makeVault } from './helpers'
import { agentFetch, ownerFetch } from './support/ownerFetch'

let vault: string
let server: ReturnType<typeof createServer>
beforeAll(() => {
    vault = makeVault({ 'keep.md': 'keep\n' })
    server = createServer({ vault, port: 0 })
})
afterAll(() => void server.stop(true))
beforeEach(() => {
    for (const n of readdirSync(vault)) if (!n.startsWith('.')) rmSync(join(vault, n), { recursive: true, force: true })
})

const url = (path: string) => `http://localhost:${server.port}${path}`
const write = (rel: string, text: string | Uint8Array) => writeFileSync(join(vault, rel), text)
const read = (rel: string) => readFileSync(join(vault, rel), 'utf8')
const names = () => readdirSync(vault).filter(n => !n.startsWith('.')).sort()
const open = (rel: string) => ownerFetch(url(`/file?path=${encodeURIComponent(rel)}`)).then(r => r.text())
const send = (method: string, path: string, body: unknown) =>
    ownerFetch(url(path), { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const save = (path: string, contents: string, baseText: string, window = 'one') =>
    send('PUT', '/file', { path, contents, baseText, window })
/** A view of `window` opens on a name. */
const start = (rel: string, window = 'one') =>
    ownerFetch(url(`/file?path=${encodeURIComponent(rel)}&fresh=${window}`)).then(r => r.text())

test('a save of a note renamed outside the app is refused with its new name', async () => {
    write('a.md', 'one\n')
    await open('a.md')
    mkdirSync(join(vault, 'sub'))
    renameSync(join(vault, 'a.md'), join(vault, 'sub/b.md'))
    // the save read the old name after the rename, or before it
    for (const base of ['', 'one\n']) {
        const r = await save('a.md', 'one\ntyped\n', base)
        expect(r.status).toBe(409)
        expect(await r.json()).toEqual({ current: '', movedTo: 'sub/b.md' })
    }
    expect(names()).toEqual(['sub'])
    expect(read('sub/b.md')).toBe('one\n')
})

test('the rename is still followed after the app has saved the note', async () => {
    write('a.md', 'one\n')
    await open('a.md')
    expect((await save('a.md', 'two\n', 'one\n')).status).toBe(200)
    renameSync(join(vault, 'a.md'), join(vault, 'b.md'))
    expect(await (await save('a.md', 'three\n', 'two\n')).json()).toMatchObject({ movedTo: 'b.md' })
})

test('a rename landing anywhere inside the write never leaves two notes', async () => {
    for (let i = 0; i < 80; i++) {
        write('a.md', 'old')
        await open('a.md')
        const saving = save('a.md', 'new', 'old')
        const until = performance.now() + (i % 40) * 0.1
        while (performance.now() < until) await new Promise(r => setImmediate(r))
        renameSync(join(vault, 'a.md'), join(vault, 'b.md'))
        const r = await saving
        expect(names()).toEqual(['b.md'])
        // saved before the rename, or refused with the new name
        if (r.status === 200) expect(read('b.md')).toBe('new')
        else expect(await r.json()).toEqual({ current: '', movedTo: 'b.md' })
        rmSync(join(vault, 'b.md'))
    }
})

test('a note deleted outside the app is saved where it was, never into another note', async () => {
    write('a.md', 'one\n')
    await open('a.md')
    rmSync(join(vault, 'a.md'))
    write('new.md', 'another note\n') // may be given the inode the deleted one had
    expect((await save('a.md', 'typed\n', '')).status).toBe(200)
    expect(read('a.md')).toBe('typed\n')
    expect(read('new.md')).toBe('another note\n')
})

test('an agent is not told where a note it may not read went', async () => {
    write('a.md', '---\nvisibility: hidden\n---\nx\n')
    await open('a.md')
    renameSync(join(vault, 'a.md'), join(vault, 'b.md'))
    const r = await agentFetch(
        url('/file'),
        { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: 'a.md', contents: 'y', baseText: 'x' }) },
        'chat',
    )
    expect(await r.text()).not.toContain('b.md')
})

test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a base that cannot be read is not written over', async () => {
    write('rows.base.jsonl', '{"view":"table"}\n{"title":"kept"}\n')
    chmodSync(join(vault, 'rows.base.jsonl'), 0o200)
    const r = await send('POST', '/row/update', { file: 'rows.base.jsonl', index: null, note: { title: 'new' } })
    expect(r.status).toBeGreaterThanOrEqual(400)
    chmodSync(join(vault, 'rows.base.jsonl'), 0o600)
    expect(read('rows.base.jsonl')).toContain('kept')
})

test('two attachments of one name dropped at once are both kept', async () => {
    const bodies = Array.from({ length: 6 }, (_, i) => new Uint8Array(200_000).fill(i + 1))
    const paths = await Promise.all(
        bodies.map(async b => {
            const r = await ownerFetch(url('/asset?path=new-folder/shot.png'), { method: 'POST', body: b })
            return ((await r.json()) as { path: string }).path
        }),
    )
    expect(new Set(paths).size).toBe(6)
    paths.forEach((p, i) => expect(new Uint8Array(readFileSync(join(vault, p)))).toEqual(bodies[i]!))
})

test("an image's property goes to its companion note, and a drawing's is refused", async () => {
    const png = new Uint8Array([137, 80, 78, 71, 0, 255])
    write('p.png', png)
    write('d.draw', '{"v":1}\n')
    expect((await send('POST', '/set-property', { path: 'p.png', key: 'lat', value: 3 })).status).toBe(200)
    const many = await send('POST', '/set-properties', {
        writes: [{ path: 'p.png', key: 'lng', value: 4 }, { path: 'd.draw', key: 'lat', value: 1 }, { path: 'gone.png', key: 'lat', value: 1 }],
    })
    expect(await many.json()).toEqual({ skipped: ['d.draw', 'gone.png'] })
    expect((await send('POST', '/delete-property', { path: 'p.png', key: 'lat' })).status).toBe(200)
    expect((await send('POST', '/set-property', { path: 'd.draw', key: 'lat', value: 1 })).status).toBe(400)
    expect(new Uint8Array(readFileSync(join(vault, 'p.png')))).toEqual(png)
    expect(read('d.draw')).toBe('{"v":1}\n')
    expect(read('p.png.md')).toContain('lng: 4')
    expect(read('p.png.md')).not.toContain('lat')
    expect(existsSync(join(vault, 'gone.png.md'))).toBe(false)
})

test('one note that refuses a property does not stop the others of the batch', async () => {
    write('bad.md', '---\ntitle: [oops\n---\nbody\n')
    write('good.md', 'body\n')
    const r = await send('POST', '/set-properties', {
        writes: [{ path: 'bad.md', key: 'status', value: 'done' }, { path: 'good.md', key: 'status', value: 'done' }],
    })
    expect(r.status).toBeGreaterThanOrEqual(400)
    expect(read('bad.md')).toBe('---\ntitle: [oops\n---\nbody\n')
    expect(read('good.md')).toContain('status: done')
})

// What was remembered of a name must not send a new file's text to the file that had the name before.

const rename = (from: string, to: string) => renameSync(join(vault, from), join(vault, to))
const move = async (from: string, to: string) => expect((await send('POST', '/move', { from, to })).status).toBe(200)
/** A save of a new file at `path` lands there. */
/** A view opens on the free name and saves its blank page there. */
const savesInPlace = async (path: string, contents: string) => {
    await start(path)
    const r = await save(path, contents, '')
    expect(r.status).toBe(200)
    expect(read(path)).toBe(contents)
}

test('ink drawn on a new PDF that took an old name stays with the new PDF', async () => {
    write('paper.pdf', '%PDF old')
    write('paper.pdf.draw', 'old ink')
    await open('paper.pdf.draw')
    await move('paper.pdf', 'old.pdf')
    write('paper.pdf', '%PDF new')
    expect(await open('paper.pdf.draw')).toBe('')
    await savesInPlace('paper.pdf.draw', 'new ink')
    expect(read('old.pdf.draw')).toBe('old ink')
})

test('a new note at a name the app renamed or deleted is saved there', async () => {
    write('a.md', 'one\n')
    await open('a.md')
    await move('a.md', 'b.md')
    await savesInPlace('a.md', 'new\n')

    mkdirSync(join(vault, 'd'))
    write('d/n.md', 'in a folder\n')
    await open('d/n.md')
    await move('d', 'e')
    mkdirSync(join(vault, 'd'))
    await savesInPlace('d/n.md', 'new\n')

    write('t.md', 'trashed\n')
    await open('t.md')
    const del = await send('POST', '/delete', { path: 't.md' })
    const { trashPath } = (await del.json()) as { trashPath: string }
    expect((await send('POST', '/restore', { trashPath, to: 'u.md' })).status).toBe(200)
    await savesInPlace('t.md', 'new\n')

    expect([read('b.md'), read('e/n.md'), read('u.md')]).toEqual(['one\n', 'in a folder\n', 'trashed\n'])
})

test('a window that missed a move made in the app saves its note where it went', async () => {
    mkdirSync(join(vault, 'd'))
    for (const p of ['a.md', 'd/n.md', 'paper.pdf.draw']) write(p, 'old\n')
    write('paper.pdf', '%PDF')
    for (const p of ['a.md', 'd/n.md', 'paper.pdf.draw']) await open(p)
    await move('a.md', 'b.md')
    await move('b.md', 'c.md')
    await move('d', 'e')
    await move('paper.pdf', 'old.pdf')
    // the note saved under its new name has another inode
    expect((await save('c.md', 'newer\n', 'old\n')).status).toBe(200)
    // another window starts notes of its own on the free names
    for (const p of ['a.md', 'd/n.md', 'paper.pdf.draw']) await start(p, 'two')
    for (const [from, to] of [['a.md', 'c.md'], ['d/n.md', 'e/n.md'], ['paper.pdf.draw', 'old.pdf.draw']] as const)
        for (const base of ['old\n', '']) {
            const r = await save(from, 'old\nand typing\n', base)
            expect(r.status).toBe(409)
            expect(await r.json()).toMatchObject({ movedTo: to })
        }
    expect(names()).toEqual(['c.md', 'e', 'old.pdf', 'old.pdf.draw'])
    // the other window's blank page is a new note
    expect((await save('a.md', 'new\n', '', 'two')).status).toBe(200)
    expect([read('a.md'), read('c.md')]).toEqual(['new\n', 'newer\n'])
})

test('a view opening on a freed name leaves another window its note', async () => {
    write('a.md', 'one\n')
    await open('a.md')
    rename('a.md', 'b.md')
    await start('a.md', 'two')
    expect(await (await save('a.md', 'typed\n', '')).json()).toMatchObject({ movedTo: 'b.md' })
    expect(names()).toEqual(['b.md'])
})

test('a note made at a name the app freed goes there', async () => {
    write('Untitled.md', 'one\n')
    await open('Untitled.md')
    await move('Untitled.md', 'b.md')
    const r = await send('PUT', '/file', { path: 'Untitled.md', contents: 'new\n', baseText: '', fresh: true })
    expect(r.status).toBe(200)
    expect(read('Untitled.md')).toBe('new\n')
})

test('a move there and back leads nowhere else', async () => {
    write('a.md', 'one\n')
    await open('a.md')
    await move('a.md', 'b.md')
    await move('b.md', 'a.md')
    expect((await save('a.md', 'two\n', 'one\n')).status).toBe(200)
    expect(await (await save('b.md', 'x\n', 'one\n')).json()).toMatchObject({ movedTo: 'a.md' })
    await move('a.md', 'A.md')
    expect(await (await save('A.md', 'three\n', 'two\n')).status).toBe(200)
})

test('a note the app renamed is still followed when it is renamed again outside the app', async () => {
    write('a.md', 'one\n')
    await open('a.md')
    await move('a.md', 'b.md')
    rename('b.md', 'c.md')
    expect(await (await save('b.md', 'typed\n', 'one\n')).json()).toMatchObject({ movedTo: 'c.md' })
})

test('an empty note renamed outside the app during its first save is followed', async () => {
    write('a.md', '')
    await open('a.md')
    rename('a.md', 'b.md')
    expect(await (await save('a.md', 'typed\n', '')).json()).toEqual({ current: '', movedTo: 'b.md' })
    expect(names()).toEqual(['b.md'])
})

test('a note made in the app at a name freed outside it is saved there', async () => {
    write('a.md', 'one\n')
    await open('a.md')
    rename('a.md', 'b.md')
    expect((await send('POST', '/create', { path: 'a.md', kind: 'file' })).status).toBe(200)
    await savesInPlace('a.md', 'new\n')
    expect(read('b.md')).toBe('one\n')
})

test('a view that opens a freed name anew saves there', async () => {
    write('a.md', 'one\n')
    await open('a.md')
    rename('a.md', 'b.md')
    expect(await start('a.md')).toBe('')
    await savesInPlace('a.md', 'new\n')
    expect(read('b.md')).toBe('one\n')
})

test('a fresh open of a file that is there forgets nothing', async () => {
    write('a.md', '')
    await start('a.md')
    rename('a.md', 'b.md')
    expect(await (await save('a.md', 'typed\n', '')).json()).toMatchObject({ movedTo: 'b.md' })
})

test('ink of a PDF moved by another process does not take the ink of the PDF now at its name', async () => {
    write('paper.pdf', '%PDF old')
    write('paper.pdf.draw', 'old ink')
    await open('paper.pdf.draw')
    rename('paper.pdf', 'old.pdf')
    rename('paper.pdf.draw', 'old.pdf.draw')
    write('paper.pdf', '%PDF new')
    // the view still holding the old PDF's ink is sent after it
    expect(await (await save('paper.pdf.draw', 'old ink and a stroke', 'old ink')).json()).toMatchObject({ movedTo: 'old.pdf.draw' })
    // a view that holds nothing is drawing on the new PDF
    await savesInPlace('paper.pdf.draw', 'new ink')
    expect(read('old.pdf.draw')).toBe('old ink')
})

test('a save under way follows its note when another file has already taken the old name', async () => {
    write('a.md', 'one\n')
    await open('a.md')
    rename('a.md', 'b.md')
    write('a.md', 'another note\n')
    const r = await save('a.md', 'one\ntyped\n', 'one\n')
    expect(await r.json()).toEqual({ current: 'another note\n', movedTo: 'b.md' })
    expect(read('a.md')).toBe('another note\n')
})

test('a note rewritten by another program is not taken for renamed', async () => {
    for (const keep of ['gone', 'a.md~']) {
        write('a.md', 'one\n')
        await open('a.md')
        // an atomic save, with the old file dropped or kept as a backup
        if (keep !== 'gone') rename('a.md', keep)
        write('.tmp', 'rewritten\n')
        rename('.tmp', 'a.md')
        expect(await (await save('a.md', 'typed\n', 'one\n')).json()).toEqual({ current: 'rewritten\n' })
        rmSync(join(vault, 'a.md'))
    }
})

test('a move made by another process, announced to the app, leaves the old name to a new note', async () => {
    write('a.md', 'one\n')
    await open('a.md')
    registerWindow('w', frame => resolveReply((frame as { reqId: string }).reqId, { ok: true }))
    try {
        expect((await send('POST', '/ui/command', { action: 'path-moved', args: { from: 'a.md', to: 'b.md' } })).status).toBe(200)
    } finally {
        unregisterWindow('w')
    }
    rename('a.md', 'b.md')
    await savesInPlace('a.md', 'new\n')
})

test('a note with a name as long as a name can be is saved', async () => {
    const name = `${'n'.repeat(252)}.md`
    write(name, 'one\n')
    await open(name)
    expect((await save(name, 'two\n', 'one\n')).status).toBe(200)
    expect(read(name)).toBe('two\n')
})

test.skipIf(process.platform === 'win32')('an attachment whose name is a link to nothing is saved beside it', async () => {
    symlinkSync(join(vault, 'gone.png'), join(vault, 'shot.png'))
    const r = await ownerFetch(url('/asset?path=shot.png'), { method: 'POST', body: new Uint8Array([1]) })
    expect(await r.json()).toEqual({ path: 'shot 1.png' })
})

/** Read a note as the app does: its text, and which file it is. */
const openFile = async (rel: string) => {
    const r = await ownerFetch(url(`/file?path=${encodeURIComponent(rel)}`))
    return { text: await r.text(), file: r.headers.get('X-Bismuth-File')! }
}
const saveFrom = (path: string, contents: string, baseText: string, from: string) =>
    send('PUT', '/file', { path, contents, baseText, from, window: 'one' })

test('typing goes to its note when the file that took its name has been read since', async () => {
    write('a.md', 'one\n')
    const mine = await openFile('a.md')
    rename('a.md', 'b.md')
    write('a.md', 'another note\n')
    // the save itself reads the name before it writes
    const other = await openFile('a.md')
    expect(other.file).not.toBe(mine.file)
    const r = await saveFrom('a.md', 'another note\ntyped\n', other.text, mine.file)
    expect(r.status).toBe(409)
    expect(await r.json()).toEqual({ current: 'another note\n', movedTo: 'b.md' })
    // the renamed note takes it, and the other file its own typing
    expect((await saveFrom('b.md', 'one\ntyped\n', 'one\n', mine.file)).status).toBe(200)
    expect((await saveFrom('a.md', 'another note\nmine\n', other.text, other.file)).status).toBe(200)
    expect([read('a.md'), read('b.md')]).toEqual(['another note\nmine\n', 'one\ntyped\n'])
})

test('text read before other saves of the app still names its note', async () => {
    write('a.md', 'one\n')
    const old = await openFile('a.md')
    const first = await saveFrom('a.md', 'two\n', 'one\n', old.file)
    expect(first.headers.get('X-Bismuth-File')).toBe((await openFile('a.md')).file)
    expect((await send('POST', '/set-property', { path: 'a.md', key: 'k', value: 'v' })).status).toBe(200)
    // still there: saved in place
    const now = await openFile('a.md')
    expect((await saveFrom('a.md', 'three\n', now.text, old.file)).status).toBe(200)
    rename('a.md', 'b.md')
    write('a.md', 'another note\n')
    await openFile('a.md')
    expect(await (await saveFrom('a.md', 'x\n', 'another note\n', old.file)).json()).toMatchObject({ movedTo: 'b.md' })
})

test('a note another program rewrote is saved where it lies, whichever file its text came from', async () => {
    write('a.md', 'one\n')
    const old = await openFile('a.md')
    write('.tmp', 'rewritten\n')
    rename('.tmp', 'a.md')
    const now = await openFile('a.md')
    expect((await saveFrom('a.md', 'rewritten\ntyped\n', now.text, old.file)).status).toBe(200)
    expect(names()).toEqual(['a.md'])
    // refused, it says which file the text it answers with is
    const r = await saveFrom('a.md', 'x', 'stale', old.file)
    expect(r.headers.get('X-Bismuth-File')).toBe((await openFile('a.md')).file)
})

test('an agent that names the file is not told where a note it may not read went', async () => {
    write('a.md', '---\nvisibility: hidden\n---\none\n')
    const mine = await openFile('a.md')
    rename('a.md', 'b.md')
    write('a.md', 'another note\n')
    const r = await agentFetch(url('/file'), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: 'a.md', contents: 'x', baseText: 'stale', from: mine.file }),
    })
    expect(await r.json()).toEqual({ current: 'another note\n' })
})

test('a save from a file another program replaced follows the note the app moved since', async () => {
    write('a.md', 'one\n')
    const old = await openFile('a.md')
    write('.tmp', 'rewritten\n')
    rename('.tmp', 'a.md')
    await openFile('a.md')
    expect((await send('POST', '/move', { from: 'a.md', to: 'b.md' })).status).toBe(200)
    for (const from of [old.file, 'garbage'])
        expect(await (await saveFrom('a.md', 'typed\n', '', from)).json()).toMatchObject({ movedTo: 'b.md' })
    expect(names()).toEqual(['b.md'])
})
