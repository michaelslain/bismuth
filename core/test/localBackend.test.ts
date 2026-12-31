// core/test/localBackend.test.ts
// Proves the in-process backend (the iPad "server") works end-to-end against a
// purely in-memory FileAccess — no HTTP, no Bun, no disk. This is the mobile path.
import { test, expect, describe, afterEach } from 'bun:test'
import { createLocalBackend } from '../src/localBackend'
import { setFileAccess, type FileAccess } from '../src/fileAccess'
import type { GraphData } from '../src/graph'
import type { Task } from '../src/tasks'
import { sampleEpub, EPUB_IMAGE } from './epubFixture'

// An in-memory vault standing in for tauri-plugin-fs. writeNote mutates the map so
// reads reflect writes (the real device behavior).
function memVault(initial: Record<string, string>): {
    fa: FileAccess
    files: Record<string, string>
} {
    const files = { ...initial }
    const fa: FileAccess = {
        listBases: async () => [],
        listFiles: async () => [],
        listMarkdown: async () =>
            Object.keys(files).filter(p => p.endsWith('.md')),
        listTree: async () =>
            Object.keys(files).map(path => ({ path, kind: 'file' as const })),
        readNote: async (_root, rel) => {
            if (!(rel in files)) throw new Error(`ENOENT ${rel}`)
            return files[rel]
        },
        writeNote: async (_root, rel, contents) => {
            files[rel] = contents
        },
        readBinary: async () => new Uint8Array(),
        removeFile: async () => {},
        writeBinary: async () => {},
        statNote: async (_root, rel) =>
            rel in files
                ? {
                      size: files[rel].length,
                      mtimeMs: 0,
                      ctimeMs: 0,
                      birthtimeMs: 0,
                  }
                : null,
        listDir: async (_root, rel) => {
            const prefix = rel ? `${rel}/` : ''
            return [
                ...new Set(
                    Object.keys(files)
                        .filter(p => p.startsWith(prefix))
                        .map(p => p.slice(prefix.length).split('/')[0]),
                ),
            ]
        },
        realPath: async p => p,
    }
    return { fa, files }
}

afterEach(() => setFileAccess(undefined as unknown as FileAccess))

describe('localBackend dispatch (no HTTP / no Bun)', () => {
    test('book routes: transcribe answers 503, transcript reads the stored block', async () => {
        const { fa } = memVault({ 'p.png': 'x' })
        setFileAccess(fa)
        const be = createLocalBackend({ vault: '/v' })
        await expect(
            be.dispatch('POST', '/transcribe', { file: 'p.png' }),
        ).rejects.toMatchObject({ code: 'VISION_UNAVAILABLE', statusCode: 503 })
        await expect(
            be.dispatch('POST', '/transcribe', { file: 'p.png', engine: 'ai' }),
        ).rejects.toMatchObject({ code: 'AI_UNAVAILABLE', statusCode: 503 })
        await expect(
            be.dispatch('POST', '/transcribe', { file: 'p.png', engine: 'marker' }),
        ).rejects.toMatchObject({ code: 'MARKER_UNAVAILABLE', statusCode: 503 })
        const t = (await be.dispatch('GET', '/transcript?file=p.png')) as { pages: unknown[] }
        expect(t.pages).toEqual([])
    })

    test('epub routes: info, image-only resource, and transcribe write the companion in process', async () => {
        const { fa, files } = memVault({ 'book.epub': 'x', 'book.epub.md': '' })
        const bytes = sampleEpub()
        fa.readBinary = async () => bytes
        setFileAccess(fa)
        const be = createLocalBackend({ vault: '/v' })
        expect(await be.dispatch('GET', '/epub/info?path=book.epub')).toEqual({
            title: 'The Book',
            chapters: [
                { index: 1, title: 'First' },
                { index: 2, title: 'Second' },
            ],
        })
        const img = (await be.dispatch(
            'GET',
            `/epub/resource?path=book.epub&entry=${encodeURIComponent('OEBPS/images/x.png')}`,
        )) as { bytes: Uint8Array; mime: string }
        expect(img.mime).toBe('image/png')
        expect(img.bytes).toEqual(EPUB_IMAGE)
        await expect(
            be.dispatch('GET', `/epub/resource?path=book.epub&entry=${encodeURIComponent('OEBPS/text/a.xhtml')}`),
        ).rejects.toMatchObject({ statusCode: 404 })
        const r = (await be.dispatch('POST', '/transcribe', { file: 'book.epub' })) as { engine: string }
        expect(r.engine).toBe('epub')
        expect(files['book.epub.md']).toContain('Alpha beta gamma delta.')
        const job = (await be.dispatch('POST', '/transcribe/job', { file: 'book.epub' })) as {
            state: string
            pages: { page: number; status: string }[]
        }
        expect(job.state).toBe('done')
        expect(job.pages.map(p => p.page)).toEqual([1, 2])
    })

    test('book routes: mark rewrites the companion, lines answers 503', async () => {
        const companion =
            '---\ntranscribed: on-device\n---\n<!-- bismuth:transcript:start -->\nbuy milk\n<!-- bismuth:transcript:end -->\n'
        const { fa, files } = memVault({ 'p.png': 'x', 'p.png.md': companion })
        setFileAccess(fa)
        const be = createLocalBackend({ vault: '/v' })
        let atEmit = ''
        be.subscribe(() => {
            atEmit = files['p.png.md']
        })
        const r = (await be.dispatch('POST', '/transcript/mark', { file: 'p.png', add: ['milk'] })) as { marks: string[] }
        expect(r.marks).toEqual(['milk'])
        expect(atEmit).toContain('==milk==')
        await expect(be.dispatch('POST', '/transcript/lines', { file: 'p.png' })).rejects.toMatchObject({
            code: 'VISION_UNAVAILABLE',
            statusCode: 503,
        })
    })

    test('builds the graph from an in-memory vault', async () => {
        const { fa } = memVault({ 'a.md': 'see [[b]]', 'b.md': 'leaf' })
        setFileAccess(fa)
        const be = createLocalBackend({ vault: '/v' })
        const g = (await be.dispatch('GET', '/graph')) as GraphData
        expect(g.nodes.map(n => n.id).sort()).toEqual(['a', 'b'])
        // a → b wikilink edge resolved
        expect(g.edges.some(e => e.from === 'a' && e.to === 'b')).toBe(true)
    })

    test('reads file + frontmatter meta', async () => {
        const { fa } = memVault({ 'n.md': '---\ntitle: Hi\n---\nbody' })
        setFileAccess(fa)
        const be = createLocalBackend({ vault: '/v' })
        expect(await be.dispatch('GET', '/file?path=n.md')).toBe(
            '---\ntitle: Hi\n---\nbody',
        )
        expect(await be.dispatch('GET', '/meta?path=n.md')).toEqual({
            title: 'Hi',
        })
    })

    test('GET /file rejects when the file exists but cannot be read', async () => {
        const { fa } = memVault({})
        setFileAccess({
            ...fa,
            readNote: async () => {
                throw new Error('EIO unreadable')
            },
            statNote: async () => ({
                size: 10,
                mtimeMs: 0,
                ctimeMs: 0,
                birthtimeMs: 0,
            }),
        })
        const be = createLocalBackend({ vault: '/v' })
        await expect(be.dispatch('GET', '/file?path=a.draw')).rejects.toThrow(
            'EIO unreadable',
        )
    })

    test('GET /file answers an empty body when the file is absent', async () => {
        const { fa } = memVault({})
        setFileAccess(fa)
        const be = createLocalBackend({ vault: '/v' })
        expect(await be.dispatch('GET', '/file?path=missing.draw')).toBe('')
    })

    test('PUT /file writes through + bumps version + notifies subscribers', async () => {
        const { fa, files } = memVault({ 'n.md': 'old' })
        setFileAccess(fa)
        const be = createLocalBackend({ vault: '/v' })
        const events: Array<{ version: number; paths: string[] }> = []
        be.subscribe(e => events.push(e))

        expect(be.getVersion()).toBe(0)
        await be.dispatch('PUT', '/file', { path: 'n.md', contents: 'new' })
        expect(files['n.md']).toBe('new') // wrote through to the (in-memory) vault
        expect(be.getVersion()).toBe(1)
        expect(events).toEqual([{ version: 1, paths: ['n.md'] }])
    })

    test('set-property edits frontmatter; refuses a nonexistent note', async () => {
        const { fa, files } = memVault({ 'n.md': '---\na: 1\n---\nx' })
        setFileAccess(fa)
        const be = createLocalBackend({ vault: '/v' })
        await be.dispatch('POST', '/set-property', {
            path: 'n.md',
            key: 'b',
            value: 2,
        })
        expect(files['n.md']).toContain('b: 2')
        // missing note → 404, not a silent create
        await expect(
            be.dispatch('POST', '/set-property', {
                path: 'missing.md',
                key: 'b',
                value: 2,
            }),
        ).rejects.toThrow()
    })

    test('set-property / set-properties / delete-property on a jsonl base touch only line 1', async () => {
        const rows = '{"title":"a","n":1}\n{"title":"b",  "n":2}\n'
        const { fa, files } = memVault({
            'Cal.base.jsonl': `{"type":"base","view":"table"}\n${rows}`,
        })
        setFileAccess(fa)
        const be = createLocalBackend({ vault: '/v' })
        const path = 'Cal.base.jsonl'
        await be.dispatch('POST', '/set-property', {
            path,
            key: 'icon',
            value: 'y',
        })
        expect(files[path]).toBe(
            `{"type":"base","view":"table","icon":"y"}\n${rows}`,
        )
        await be.dispatch('POST', '/set-properties', {
            writes: [
                { path, key: 'a', value: 1 },
                { path, key: 'view', value: 'cards' },
            ],
        })
        expect(files[path]).toBe(
            `{"type":"base","view":"cards","icon":"y","a":1}\n${rows}`,
        )
        await be.dispatch('POST', '/delete-property', { path, key: 'icon' })
        expect(files[path]).toBe(
            `{"type":"base","view":"cards","a":1}\n${rows}`,
        )
    })

    test('collects tasks from the vault', async () => {
        const { fa } = memVault({ 'todo.md': '- [ ] one\n- [x] two' })
        setFileAccess(fa)
        const be = createLocalBackend({ vault: '/v' })
        const tasks = (await be.dispatch('GET', '/tasks')) as Task[]
        expect(tasks.length).toBe(2)
        expect(tasks.map(t => t.statusChar).sort()).toEqual([' ', 'x'])
    })

    test('search returns ranked hits', async () => {
        const { fa } = memVault({
            'a.md': 'the quick brown fox',
            'b.md': 'nothing here',
        })
        setFileAccess(fa)
        const be = createLocalBackend({ vault: '/v' })
        const hits = (await be.dispatch('POST', '/search', {
            query: 'fox',
            opts: { caseSensitive: false, wholeWord: false, regex: false },
        })) as Array<{ path: string }>
        expect(hits.some(h => h.path === 'a.md')).toBe(true)
    })

    // The same missing-index data loss the HTTP routes carried, on the transport that is
    // the ONLY write path on iPad. `JSON.stringify` is not involved here — the caller passes
    // an object — but an object built from a row with no `Row.index` has the same shape: the
    // key is simply absent. Update then computed `index ?? null` and APPENDED a duplicate of
    // the row being edited; delete fell through `index < 0 || index >= rows.length` (every
    // comparison with NaN is false) into `splice(undefined, 1)` → `splice(0, 1)` and removed
    // the FIRST row whichever one the user meant.
    const BASE_ONE_ROW =
        '---\ntype: base\nview: table\n---\n\n| id | title |\n| --- | --- |\n| 1 | A |'
    const BASE_TWO_ROWS = `${BASE_ONE_ROW}\n| 2 | B |`

    test('row/update with a missing index is refused, not turned into an append', async () => {
        const { fa, files } = memVault({ 'Cal.md': BASE_ONE_ROW })
        setFileAccess(fa)
        const be = createLocalBackend({ vault: '/v' })
        await expect(
            be.dispatch('POST', '/row/update', {
                file: 'Cal.md',
                note: { id: 1, title: 'Z' },
            }),
        ).rejects.toThrow(/index/i)
        // nothing written: the file is byte-identical and still holds exactly one row
        expect(files['Cal.md']).toBe(BASE_ONE_ROW)
    })

    test('row/update with an explicit null index still appends', async () => {
        const { fa, files } = memVault({ 'Cal.md': BASE_ONE_ROW })
        setFileAccess(fa)
        const be = createLocalBackend({ vault: '/v' })
        await be.dispatch('POST', '/row/update', {
            file: 'Cal.md',
            index: null,
            note: { id: 2, title: 'B' },
        })
        expect(files['Cal.md']).toContain('title: B')
    })

    test('row/delete with a missing index is refused, not applied to row 0', async () => {
        const { fa, files } = memVault({ 'Cal.md': BASE_TWO_ROWS })
        setFileAccess(fa)
        const be = createLocalBackend({ vault: '/v' })
        await expect(
            be.dispatch('POST', '/row/delete', { file: 'Cal.md' }),
        ).rejects.toThrow(/index/i)
        expect(files['Cal.md']).toBe(BASE_TWO_ROWS)
    })

    test('row/update rejects a non-integer NUMBER, not just a missing key', async () => {
        // `typeof index !== 'number'` alone catches an omitted key and a string by accident,
        // so dropping the Number.isInteger half left every test green. The message is what
        // pins WHICH layer refused: upsertRow's own range check would also reject 2.5, but it
        // says "out of range" — and 2.5 is not out of range, it is not an index at all.
        const { fa, files } = memVault({ 'Cal.md': BASE_ONE_ROW })
        setFileAccess(fa)
        const be = createLocalBackend({ vault: '/v' })
        await expect(
            be.dispatch('POST', '/row/update', {
                file: 'Cal.md',
                index: 2.5,
                note: { id: 1, title: 'Z' },
            }),
        ).rejects.toThrow(/must be an integer/)
        expect(files['Cal.md']).toBe(BASE_ONE_ROW)
    })

    test('row/delete removes the row the caller named, and only that one', async () => {
        const three = `${BASE_TWO_ROWS}\n| 3 | C |`
        const { fa, files } = memVault({ 'Cal.md': three })
        setFileAccess(fa)
        const be = createLocalBackend({ vault: '/v' })
        await be.dispatch('POST', '/row/delete', { file: 'Cal.md', index: 1 })
        // the MIDDLE row went — a splice(0, 1) bug would have passed a "row was deleted" test
        expect(files['Cal.md']).toContain('id: 1')
        expect(files['Cal.md']).not.toContain('id: 2')
        expect(files['Cal.md']).toContain('id: 3')
    })

    test('a row write that says what it read follows that row, or is refused', async () => {
        const { fa, files } = memVault({ 'Cal.md': `${BASE_TWO_ROWS}\n| 3 | C |` })
        setFileAccess(fa)
        const be = createLocalBackend({ vault: '/v' })
        const c = { id: 3, title: 'C' }
        await be.dispatch('POST', '/row/reorder', { file: 'Cal.md', from: 9, to: 0, was: c })
        await be.dispatch('POST', '/row/update', { file: 'Cal.md', index: 2, note: { id: 3, title: 'C2' }, was: c })
        const before = files['Cal.md']
        expect(before.match(/title: .*/g)).toEqual(['title: C2', 'title: A', 'title: B'])
        for (const [path, body] of [
            ['/row/update', { index: 0, note: { id: 7 }, was: c }],
            ['/rows/update', { updates: [{ index: 0, note: { id: 7 }, was: c }] }],
            ['/row/delete', { index: 0, was: c }],
            ['/row/reorder', { from: 0, to: 1, was: c }],
            ['/cards/review', { index: 0, response: 'good', was: c }],
        ] as const)
            await expect(be.dispatch('POST', path, { file: 'Cal.md', ...body })).rejects.toThrow(/changed since/)
        expect(files['Cal.md']).toBe(before)
    })

    test('row/delete rejects a non-integer NUMBER, not just a missing key', async () => {
        // NaN survives this transport (no JSON round trip), and every comparison with it is
        // false — so the range check alone would let it through to splice(0, 1)
        const { fa, files } = memVault({ 'Cal.md': BASE_TWO_ROWS })
        setFileAccess(fa)
        const be = createLocalBackend({ vault: '/v' })
        await expect(
            be.dispatch('POST', '/row/delete', { file: 'Cal.md', index: NaN }),
        ).rejects.toThrow(/index/i)
        expect(files['Cal.md']).toBe(BASE_TWO_ROWS)
    })

    test('row/reorder rejects a missing index instead of moving row 0', async () => {
        const { fa, files } = memVault({ 'Cal.md': BASE_TWO_ROWS })
        setFileAccess(fa)
        const be = createLocalBackend({ vault: '/v' })
        await expect(
            be.dispatch('POST', '/row/reorder', { file: 'Cal.md', to: 1 }),
        ).rejects.toThrow(/out of range/)
        expect(files['Cal.md']).toBe(BASE_TWO_ROWS)
    })

    test('rows/update applies a batch and rejects a MIXED batch whole, without writing', async () => {
        const { fa, files } = memVault({ 'Cal.md': BASE_TWO_ROWS })
        setFileAccess(fa)
        const be = createLocalBackend({ vault: '/v' })
        await be.dispatch('POST', '/rows/update', {
            file: 'Cal.md',
            updates: [
                { index: 0, note: { id: 1, title: 'a2' } },
                { index: null, note: { id: 3, title: 'c' } },
            ],
        })
        expect(files['Cal.md']).toContain('a2')
        expect(files['Cal.md']).toContain('c')
        const afterFirstBatch = files['Cal.md']
        // A batch mixing one VALID write with one bad index — a wholly-bad batch alone
        // cannot prove atomicity, because it would also throw under a partial-apply bug.
        // This one would NOT throw under that bug: `rows[99] = row` on this 2-row array
        // grows it to length 100 via JS's sparse-array assignment, so a range check
        // performed AFTER that mutation sees the already-widened length and lets it
        // through — and the valid write alongside it would have already landed on disk.
        await expect(
            be.dispatch('POST', '/rows/update', {
                file: 'Cal.md',
                updates: [
                    { index: 0, note: { id: 1, title: 'should not land' } },
                    { index: 99, note: {} },
                ],
            }),
        ).rejects.toThrow()
        expect(files['Cal.md']).toBe(afterFirstBatch)
    })

    test('set-properties batches per note and skips a vanished note', async () => {
        const { fa, files } = memVault({
            'a.md': '---\nstatus: todo\n---\nx',
            'b.md': '---\nstatus: todo\n---\ny',
        })
        setFileAccess(fa)
        const be = createLocalBackend({ vault: '/v' })
        const seen: string[][] = []
        be.subscribe(e => seen.push(e.paths))
        const res = await be.dispatch('POST', '/set-properties', {
            writes: [
                { path: 'a.md', key: 'status', value: 'done' },
                { path: 'a.md', key: 'order', value: 2 },
                { path: 'b.md', key: 'order', value: 1 },
                { path: 'gone.md', key: 'order', value: 9 },
            ],
        })
        expect(files['a.md']).toContain('status: done')
        expect(files['a.md']).toContain('order: 2')
        expect(files['b.md']).toContain('order: 1')
        expect(files['gone.md']).toBeUndefined()
        expect(res).toEqual({ skipped: ['gone.md'] })
        expect(seen).toEqual([['a.md', 'b.md']])
    })

    test('set-property on a legacy views: base flattens it, then writes top level', async () => {
        const { fa, files } = memVault({
            'board.md':
                '---\ntype: base\nviews:\n  - type: kanban\n    name: Board\n---\n',
        })
        setFileAccess(fa)
        const be = createLocalBackend({ vault: '/v' })
        await be.dispatch('POST', '/set-property', {
            path: 'board.md',
            key: 'columns',
            value: ['todo', 'done'],
        })
        expect(files['board.md']).not.toContain('views:')
        expect(files['board.md']).toMatch(/^view: kanban$/m)
        expect(files['board.md']).toMatch(/^columns:/m)
    })

    test('delete-property on a legacy views: base flattens it, then deletes top level', async () => {
        const { fa, files } = memVault({
            'board.md':
                '---\ntype: base\nviews:\n  - type: kanban\n    groupBy: status\n    groupColors:\n      todo: rose\n---\n',
        })
        setFileAccess(fa)
        const be = createLocalBackend({ vault: '/v' })
        await be.dispatch('POST', '/delete-property', {
            path: 'board.md',
            key: 'groupColors',
        })
        expect(files['board.md']).not.toContain('todo: rose')
        expect(files['board.md']).toMatch(/^groupBy: status$/m)
        expect(files['board.md']).not.toContain('views:')
    })

    test('a write to a base declaring several views is refused, file untouched', async () => {
        const text =
            '---\ntype: base\nviews:\n  - type: table\n  - type: kanban\n---\n'
        const { fa, files } = memVault({ 'board.md': text })
        setFileAccess(fa)
        const be = createLocalBackend({ vault: '/v' })
        await expect(
            be.dispatch('POST', '/set-property', {
                path: 'board.md',
                key: 'columns',
                value: ['a'],
            }),
        ).rejects.toThrow(/2 views/)
        expect(files['board.md']).toBe(text)
    })

    test('structural ops report NOT_SUPPORTED (documented follow-up)', async () => {
        setFileAccess(memVault({}).fa)
        const be = createLocalBackend({ vault: '/v' })
        await expect(
            be.dispatch('POST', '/create', { path: 'x.md', kind: 'file' }),
        ).rejects.toThrow(/not supported/i)
    })

    // The HTTP server owner-gates every /daemon/* write (CORS is `*`); this transport has no
    // notion of an owner channel at all, so it refuses them the same way it refuses the
    // structural ops above rather than running them unauthenticated.
    test('daemon cron/process writes report NOT_SUPPORTED (owner-gated on HTTP, no channel here)', async () => {
        setFileAccess(memVault({}).fa)
        const be = createLocalBackend({ vault: '/v' })
        await expect(
            be.dispatch('POST', '/daemon/cron/toggle', {
                name: 'x',
                enabled: true,
            }),
        ).rejects.toThrow(/not supported/i)
    })
    test('POST /tasks/toggle with status sets that exact char and keeps CRLF', async () => {
        const { fa, files } = memVault({ 't.md': '- [ ] a\r\n- [ ] b\r\n' })
        setFileAccess(fa)
        const be = createLocalBackend({ vault: '/v' })
        await be.dispatch('POST', '/tasks/toggle', {
            path: 't.md',
            line: 0,
            status: '/',
        })
        expect(files['t.md']).toBe('- [/] a\r\n- [ ] b\r\n')
    })

    test('POST /tasks/toggle on a non-task line is a 400', async () => {
        const { fa } = memVault({ 't.md': 'just prose\n- [ ] a' })
        setFileAccess(fa)
        const be = createLocalBackend({ vault: '/v' })
        await expect(
            be.dispatch('POST', '/tasks/toggle', { path: 't.md', line: 0 }),
        ).rejects.toMatchObject({ statusCode: 400 })
    })

    test('a task toggle and a save to one note at once lose neither', async () => {
        const { fa, files } = memVault({ 't.md': '- [ ] a\n- [ ] b\n' })
        // A slow device: every read yields, so two unheld writers would read the same text.
        const read = fa.readNote
        fa.readNote = async (root, rel) => {
            const text = await read(root, rel)
            await new Promise(r => setTimeout(r, 5))
            return text
        }
        setFileAccess(fa)
        const be = createLocalBackend({ vault: '/v' })
        await Promise.all([
            be.dispatch('POST', '/tasks/toggle', { path: 't.md', line: 0, status: '/' }),
            be.dispatch('POST', '/tasks/toggle', { path: 't.md', line: 1, status: '/' }),
        ])
        expect(files['t.md']).toBe('- [/] a\n- [/] b\n')
        const base = files['t.md']
        const [saved] = await Promise.all([
            be.dispatch('PUT', '/file', { path: 't.md', contents: base + 'typed\n', baseText: base }),
            be.dispatch('POST', '/tasks/toggle', { path: 't.md', line: 0, status: ' ' }),
        ])
        // the toggle always lands; the save either lands on top or comes back as a conflict
        expect(files['t.md'].startsWith('- [ ] a\n')).toBe(true)
        if (files['t.md'].includes('typed')) expect(saved).toBe('ok')
        else expect(saved).toMatchObject({ conflict: true })
    })
})

describe('localBackend settings + themes (iPad parity with the desktop server)', () => {
    const vaultFor = (settings: string | null, extra: Record<string, string> = {}) =>
        memVault({ 'a.md': 'x', ...(settings === null ? {} : { '.settings': settings }), ...extra })

    test('no .settings serves the schema defaults, empty themes', async () => {
        setFileAccess(vaultFor(null).fa)
        const be = createLocalBackend({ vault: '/v' })
        const s = (await be.dispatch('GET', '/settings')) as any
        expect(s.appearance.theme).toBe('ink')
        expect(s.appearance.tokens).toEqual({})
        expect(await be.dispatch('GET', '/themes')).toEqual({ themes: [], invalid: [] })
    })

    test('appearance.theme, a custom theme and an appearance.tokens override come through', async () => {
        const yaml = 'label: Dusk\nextends: cathode\n'
        setFileAccess(
            vaultFor(
                'appearance:\n  theme: dusk\n  tokens:\n    accent: "#ff0000"\n',
                { '.themes/dusk.yaml': yaml, '.themes/readme.txt': 'ignored' },
            ).fa,
        )
        const be = createLocalBackend({ vault: '/v' })
        const feed = (await be.dispatch('GET', '/themes')) as any
        expect(feed.themes.map((t: any) => [t.name, t.label, t.extends])).toEqual([
            ['dusk', 'Dusk', 'cathode'],
        ])
        const s = (await be.dispatch('GET', '/settings')) as any
        // a custom theme name survives the enum clamp only because the feed widened the schema
        expect(s.appearance.theme).toBe('dusk')
        expect(s.appearance.tokens.accent).toBe('#ff0000')
    })

    test('an unknown theme name and a corrupt .settings degrade to defaults', async () => {
        setFileAccess(vaultFor('appearance:\n  theme: nope\n').fa)
        let be = createLocalBackend({ vault: '/v' })
        expect(((await be.dispatch('GET', '/settings')) as any).appearance.theme).toBe('ink')
        setFileAccess(vaultFor('appearance:\n  theme: : : broken\n').fa)
        be = createLocalBackend({ vault: '/v' })
        expect(((await be.dispatch('GET', '/settings')) as any).appearance.theme).toBe('ink')
    })
})

describe('personal mods', () => {
    const MOD = JSON.stringify({
        id: 'hello',
        name: 'Hello',
        description: 'says hi',
        version: '1.0.0',
        entry: 'main.js',
        permissions: [],
        adds: { commands: [{ id: 'hi', label: 'Hi' }] },
    })
    const files = {
        '.mods/hello/mod.json': MOD,
        '.mods/hello/main.js': 'bismuth.command("hi", () => {})',
        '.settings': 'mods:\n  hello: true\n',
    }

    test('GET /mods lists mods, GET /mods/file reads one of their files', async () => {
        setFileAccess(memVault(files).fa)
        const be = createLocalBackend({ vault: '/v' })
        const list = (await be.dispatch('GET', '/mods')) as any[]
        expect(list.map(m => [m.id, m.state, m.adds])).toEqual([['hello', 'on', ['1 command']]])
        expect(await be.dispatch('GET', '/mods/file?id=hello&path=main.js')).toContain('bismuth.command')
        await expect(be.dispatch('GET', '/mods/file?id=hello&path=../hello/main.js')).rejects.toThrow(
            /inside the mod folder/,
        )
    })

    test('GET /mods/note goes by the level of the note, else by the rules of its folders', async () => {
        setFileAccess(
            memVault({
                '.settings': 'folderVisibility:\n  Secret: hidden\n',
                'a.md': 'a',
                'own.md': '---\nvisibility: chat-only\n---\n',
                'Secret/s.md': 's',
                'Secret/in/t.md': 't',
                'Secret/shown.md': '---\nvisibility: all\n---\n',
                'Secrets/u.md': 'u',
            }).fa,
        )
        const be = createLocalBackend({ vault: '/v' })
        const hidden: string[] = []
        for (const p of ['a.md', 'own.md', 'Secret/s.md', 'Secret/in/t.md', 'Secret/shown.md', 'Secrets/u.md'])
            if (((await be.dispatch('GET', `/mods/note?path=${p}`)) as any).hidden) hidden.push(p)
        expect(hidden).toEqual(['own.md', 'Secret/s.md', 'Secret/in/t.md'])
        expect(await be.dispatch('GET', '/mods/note?path=a.md')).toEqual({ hidden: false, text: 'a' })
        expect(await be.dispatch('GET', '/mods/note?path=none.md')).toEqual({ hidden: false, text: null })
        for (const [settings, note] of [['folderVisibility:\n  Secret: hiden\n', 'a'], ['a: [', 'a'], ['', '---\nvisibility: [\n---\n']]) {
            setFileAccess(memVault({ '.settings': settings!, 'a.md': note! }).fa)
            expect(await be.dispatch('GET', '/mods/note?path=a.md')).toEqual({ hidden: true, text: null })
        }
    })

    test('POST /mods/fault records the fault and latches the mod off', async () => {
        const { fa, files: f } = memVault(files)
        setFileAccess(fa)
        const be = createLocalBackend({ vault: '/v' })
        const seen: string[][] = []
        be.subscribe(e => seen.push(e.paths))
        const entry = (await be.dispatch('POST', '/mods/fault', {
            id: 'hello',
            kind: 'threw',
            message: 'boom',
            during: 'load',
        })) as any
        expect(entry.state).toBe('crashed')
        expect(entry.lastFault.message).toBe('boom')
        expect(JSON.parse(f['.mods/.faults.json']).hello.during).toBe('load')
        expect(seen).toEqual([['.mods/.faults.json']])
        expect(((await be.dispatch('GET', '/mods')) as any[])[0].state).toBe('crashed')
    })

    test('POST /mods/switch and /mods/fetch report NOT_SUPPORTED', async () => {
        setFileAccess(memVault(files).fa)
        const be = createLocalBackend({ vault: '/v' })
        await expect(be.dispatch('POST', '/mods/switch', { id: 'hello', on: false })).rejects.toThrow(
            /not supported/i,
        )
        await expect(
            be.dispatch('POST', '/mods/fetch', { id: 'hello', url: 'https://example.com' }),
        ).rejects.toThrow(/not supported/i)
    })
})

describe('localBackend cards/review (in-process)', () => {
    const base = (rows: string) =>
        `{"type":"base","view":"flashcards"}\n${rows}\n`

    test('uses the vault srs settings and the reverse columns', async () => {
        const row = '{"front":"q","back":"a","dueBack":null}'
        const { fa, files } = memVault({
            '.settings': 'srs:\n  desiredRetention: 0.9\n',
            'c.base.jsonl': base(row),
        })
        setFileAccess(fa)
        const be = createLocalBackend({ vault: '/v' })
        await be.dispatch('POST', '/cards/review', {
            file: 'c.base.jsonl',
            index: 0,
            response: 'again',
            dueField: 'dueBack',
            easeField: 'easeBack',
            intervalField: 'intervalBack',
        })
        const line = JSON.parse(files['c.base.jsonl'].split('\n')[1])
        expect(line.dueBackStability).toBe(0.212)
        expect(typeof line.dueBack).toBe('string')
        expect('due' in line).toBe(false) // the forward side stays untouched
    })

    test('a missing or broken .settings falls back to the default retention', async () => {
        const variants: Record<string, string>[] = [{}, { '.settings': 'srs: [unclosed' }]
        for (const settings of variants) {
            const { fa, files } = memVault({
                ...settings,
                'c.base.jsonl': base('{"front":"q","back":"a"}'),
            })
            setFileAccess(fa)
            const be = createLocalBackend({ vault: '/v' })
            await be.dispatch('POST', '/cards/review', {
                file: 'c.base.jsonl',
                index: 0,
                response: 'good',
            })
            const line = JSON.parse(files['c.base.jsonl'].split('\n')[1])
            expect(line.interval).toBe(2)
            expect(line.dueStability).toBe(2.3065)
        }
    })

    test('a .settings still holding the old SM-2 keys reviews with FSRS and keeps desiredRetention', async () => {
        const settings = 'srs:\n  scheduler: sm2\n  baseEase: 260\n  desiredRetention: 0.8\n'
        const run = async (text: string) => {
            const { fa, files } = memVault({
                '.settings': text,
                'c.base.jsonl': base('{"front":"q","back":"a","due":"2026-06-01","interval":10,"ease":250}'),
            })
            setFileAccess(fa)
            const be = createLocalBackend({ vault: '/v' })
            await be.dispatch('POST', '/cards/review', {
                file: 'c.base.jsonl',
                index: 0,
                response: 'good',
            })
            return JSON.parse(files['c.base.jsonl'].split('\n')[1])
        }
        const old = await run(settings)
        expect(typeof old.dueStability).toBe('number')
        // Against the default retention (0.9): a dropped 0.8 would fall back to it and match.
        const plain = await run('')
        expect(old.interval).toBeGreaterThan(plain.interval)
    })

    test('an unknown response answers 400', async () => {
        const { fa } = memVault({ 'c.base.jsonl': base('{"front":"q"}') })
        setFileAccess(fa)
        const be = createLocalBackend({ vault: '/v' })
        await expect(
            be.dispatch('POST', '/cards/review', {
                file: 'c.base.jsonl',
                index: 0,
                response: 'meh',
            }),
        ).rejects.toMatchObject({ statusCode: 400 })
    })
})
