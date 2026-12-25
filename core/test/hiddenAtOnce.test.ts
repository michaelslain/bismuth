// A note is hidden from agents by the time any feed holds it, however close the request.
import { expect, spyOn, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import { linkProblemId } from '../src/linkFix/problems'
import * as liveWatch from '../src/liveWatch'
import { readRunRecords } from '../src/runRegistry'
import { createServer } from '../src/server'
import { createDenyEntries, underDenyList } from '../src/server/denyMemo'
import * as visibility from '../src/visibility'
import { buildDenyPaths, fileRestrictedNow, isDeniedPath, type DenyEntry } from '../src/visibility'
import { sampleEpub } from './epubFixture'
import { tempDir } from './helpers'
import { agentFetch, ownerFetch } from './support/ownerFetch'

process.env.BISMUTH_RUN_DIR = tempDir('hidden-at-once-run-')

const entry = (path: string) => ({ path }) as unknown as DenyEntry

test('an answer made while a note was hidden is made again under the new list', async () => {
    let list = [entry('a.md')]
    const under: DenyEntry[][] = []
    const made = await underDenyList(
        async () => list,
        async denied => {
            under.push(denied)
            if (under.length === 1) list = [entry('a.md'), entry('b.md')]
            return denied.length
        },
    )
    expect(made).toBe(2)
    expect(under.length).toBe(2)
})

test('a write that hides nothing more does not start the answer again', async () => {
    let made = 0
    await underDenyList(
        async () => [entry('a.md')],
        async () => made++,
    )
    expect(made).toBe(1)
})

test('a hidden note that is deleted or opened up stays on the list until the feeds have taken it in', async () => {
    const vault = tempDir('vault-')
    for (const n of ['gone', 'opened']) writeFileSync(join(vault, `${n}.md`), '---\nvisibility: hidden\n---\nsecret')
    let version = 0
    const lists = createDenyEntries({ vault, requestChannel: () => 'chat', version: () => version, forget: () => void version++ })
    const listed = async () => (await lists.denyEntriesAfterRead(new Request('http://x'))).map(e => e.rel).sort()
    expect(await listed()).toEqual(['gone.md', 'opened.md'])
    rmSync(join(vault, 'gone.md'))
    writeFileSync(join(vault, 'opened.md'), 'nothing to hide')
    expect(await listed()).toEqual(['gone.md', 'opened.md'])
    lists.feedsFollowed(['other.md', 'opened.md'])
    expect(await listed()).toEqual(['gone.md'])
    lists.feedsFollowed(['gone.md'])
    expect(await listed()).toEqual([])
})

test('a hidden note deleted before an agent first asks is in no answer', async () => {
    const vault = tempDir('vault-')
    writeFileSync(join(vault, 'open.md'), 'open')
    writeFileSync(join(vault, 'secret.md'), '---\nvisibility: hidden\n---\n- [ ] a task')
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    const headers = { 'Content-Type': 'application/json', 'X-Bismuth-Token': readRunRecords().find(r => r.vault === vault)!.token! }
    const tasks = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ spec: { kind: 'tasks' } }) }
    try {
        expect(await (await ownerFetch(`${base}/vault-data`, { headers })).text()).toContain('secret.md')
        expect(await (await ownerFetch(`${base}/rows`, { ...tasks, headers })).text()).toContain('secret.md')
        rmSync(join(vault, 'secret.md'))
        const notes = await (await agentFetch(`${base}/vault-data`)).text()
        expect(notes).toContain('open.md')
        expect(notes).not.toContain('secret.md')
        expect(await (await agentFetch(`${base}/rows`, tasks)).text()).not.toContain('secret.md')
    } finally {
        server.stop(true)
    }
})

test('a note hidden outside the app is in no answer read from the disk', async () => {
    const vault = tempDir('vault-')
    const open = '- [ ] secret task\n\nQ::A #flashcards\n'
    writeFileSync(join(vault, 'all.md'), '---\ntype: base\nsource: { kind: notes }\nview: table\n---\n')
    writeFileSync(join(vault, 'secret.md'), open)
    const server = createServer({ vault, port: 0 })
    const base = `http://localhost:${server.port}`
    const json = { 'Content-Type': 'application/json' }
    const spec = { kind: 'tasks', from: '[[all]]' }
    const asks = [
        () => agentFetch(`${base}/tasks`),
        () => agentFetch(`${base}/cards/all`),
        () => agentFetch(`${base}/rows`, { method: 'POST', headers: json, body: JSON.stringify({ spec }) }),
    ]
    try {
        const holding = async () => (await Promise.all(asks.map(async ask => (await ask()).text()))).map(t => t.includes('secret.md'))
        expect(await holding()).toEqual([true, true, true])
        writeFileSync(join(vault, 'secret.md'), `---\nvisibility: hidden\n---\n${open}`)
        // before the file watcher can have told
        expect(await holding()).toEqual([false, false, false])
    } finally {
        server.stop(true)
    }
})

// One file each: what an agent asks, for a file its companion or its own frontmatter hides.
const oneFile: { what: string; path?: string; ask: (path: string) => [string, object?] }[] = [
    { what: 'GET /file', ask: p => [`/file?path=${p}`] },
    { what: 'GET /meta', ask: p => [`/meta?path=${p}`] },
    { what: 'GET /base', ask: p => [`/base?file=${p}`] },
    { what: 'GET /cards/note', ask: p => [`/cards/note?path=${p}`] },
    { what: 'GET /asset', path: 'secret.png', ask: p => [`/asset?path=${p}`] },
    { what: 'GET /transcript', path: 'secret.png', ask: p => [`/transcript?file=${p}`] },
    { what: 'GET /pdf/highlights', path: 'secret.pdf', ask: p => [`/pdf/highlights?path=${p}`] },
    { what: 'GET /epub/info', path: 'secret.epub', ask: p => [`/epub/info?path=${p}`] },
    { what: 'GET /epub/resource', path: 'secret.epub', ask: p => [`/epub/resource?path=${p}&entry=OEBPS/images/x.png`] },
]

async function fileBytes(path: string): Promise<Uint8Array> {
    if (path.endsWith('.epub')) return sampleEpub()
    if (!path.endsWith('.pdf')) return new Uint8Array([137, 80, 78, 71])
    const doc = await PDFDocument.create()
    doc.addPage()
    return doc.save()
}

/** A server that hears of no change on the disk, as before the file watcher has told. */
async function agentOn(vault: string, run: (ask: (path: string, body?: object, method?: string) => Promise<Response>) => Promise<void>) {
    const deaf = spyOn(liveWatch, 'watchLive').mockImplementation(() => ({ close() {} }) as liveWatch.LiveWatcher)
    const server = createServer({ vault, port: 0 })
    deaf.mockRestore()
    try {
        // a feed built later, or a write of the boot's own, would have the list of hidden notes made again
        await agentFetch(`http://localhost:${server.port}/vault-data`)
        await Bun.sleep(150)
        await run((path, body, method = body ? 'POST' : 'GET') =>
            agentFetch(`http://localhost:${server.port}${path}`, {
                method,
                ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
            }),
        )
    } finally {
        server.stop(true)
    }
}

for (const { what, path = 'secret.md', ask: request } of oneFile)
    test(`${what} refuses a file hidden outside the app a moment ago`, async () => {
        const vault = tempDir('vault-')
        const note = path.endsWith('.md') ? path : `${path}.md`
        if (note !== path) writeFileSync(join(vault, path), await fileBytes(path))
        writeFileSync(join(vault, note), 'Q::secret answer #flashcards\n')
        await agentOn(vault, async ask => {
            expect((await ask(...request(path))).status).toBe(200)
            writeFileSync(join(vault, note), '---\nvisibility: hidden\n---\nQ::secret answer #flashcards\n')
            const refused = await ask(...request(path))
            expect(refused.status).toBe(403)
            expect(await refused.text()).not.toContain('secret answer')
        })
    })

test('a folder hidden outside the app is refused at once', async () => {
    const vault = tempDir('vault-')
    mkdirSync(join(vault, 'Private'))
    writeFileSync(join(vault, 'Private/secret.md'), 'secret')
    await agentOn(vault, async ask => {
        expect((await ask('/file?path=Private/secret.md')).status).toBe(200)
        writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Private: hidden\n')
        expect((await ask('/file?path=Private/secret.md')).status).toBe(403)
    })
})

test('a refused save does not answer with a note hidden outside the app a moment ago', async () => {
    const vault = tempDir('vault-')
    writeFileSync(join(vault, 'secret.md'), 'secret')
    await agentOn(vault, async ask => {
        const save = () => ask('/file', { path: 'secret.md', contents: 'mine', baseText: 'older' }, 'PUT')
        expect((await save()).status).toBe(409)
        writeFileSync(join(vault, 'secret.md'), '---\nvisibility: hidden\n---\nsecret')
        expect((await save()).status).toBe(403)
    })
})

test('the searches leave out a note hidden outside the app a moment ago', async () => {
    for (const [path, body] of [
        ['/search', { query: 'marmalade', opts: { caseSensitive: false, wholeWord: false, regex: false } }],
        ['/search/hybrid', { query: 'marmalade' }],
    ] as const) {
        const vault = tempDir('vault-')
        writeFileSync(join(vault, 'secret.md'), 'marmalade')
        await agentOn(vault, async ask => {
            expect(await (await ask(path, body)).text()).toContain('secret.md')
            writeFileSync(join(vault, 'secret.md'), '---\nvisibility: hidden\n---\nmarmalade')
            expect(await (await ask(path, body)).text()).not.toContain('secret.md')
        })
    }
})

const HIDDEN = '---\nvisibility: hidden\n---\n'

test('an agent does not get at a note hidden a moment ago by changing, moving or copying it', async () => {
    const vault = tempDir('vault-')
    const daily = 'dailyNotes:\n  - id: d\n    label: D\n    folder: J\n    fileName: "day"\n    template: tpl.md\n'
    writeFileSync(join(vault, '.settings'), daily)
    for (const name of ['n.md', 'tpl.md']) writeFileSync(join(vault, name), 'SECRET [[Gone]]\n')
    mkdirSync(join(vault, 'P'))
    writeFileSync(join(vault, 'P/m.md'), 'SECRET')
    mkdirSync(join(vault, 'P/sub'))
    writeFileSync(join(vault, 'P/sub/deep.md'), 'SECRET')
    await agentOn(vault, async ask => {
        // the list of hidden notes is made here, so it is an old one for what follows
        expect((await ask('/file?path=n.md')).status).toBe(200)
        for (const name of ['n.md', 'tpl.md']) writeFileSync(join(vault, name), `${HIDDEN}SECRET [[Gone]]\n- [ ] SECRET task\n`)
        writeFileSync(join(vault, '.settings'), `${daily}folderVisibility:\n  P: hidden\n`)
        const asks: [string, object][] = [
            ['/delete-property', { path: 'n.md', key: 'visibility' }],
            ['/links/accept', { id: linkProblemId('n.md', 'Gone'), path: 'n.md', fix: { kind: 'unlink' } }],
            ['/move', { from: 'P/m.md', to: 'm.md' }],
            ['/move', { from: 'P/sub', to: 'out' }],
            ['/daily-note', { id: 'd' }],
            ['/tasks/move', { path: 'n.md', line: 5, to: 'mine' }],
        ]
        for (const [path, body] of asks) {
            const refused = await ask(path, body)
            expect([path, refused.status]).toEqual([path, 403])
            expect(await refused.text()).not.toContain('SECRET')
        }
        for (const made of ['m.md', 'out', 'mine.md']) expect(existsSync(join(vault, made))).toBe(false)
    })
})

test('a task goes to no note hidden a moment ago', async () => {
    const vault = tempDir('vault-')
    writeFileSync(join(vault, 'n.md'), 'x\n')
    await agentOn(vault, async ask => {
        expect((await ask('/file?path=n.md')).status).toBe(200)
        writeFileSync(join(vault, 'n.md'), `${HIDDEN}x\n`)
        expect((await ask('/tasks/create', { file: 'n', body: 'mine' })).status).toBe(403)
        expect(readFileSync(join(vault, 'n.md'), 'utf8')).toBe(`${HIDDEN}x\n`)
    })
})

test('a replace over the vault leaves a note hidden a moment ago as it is', async () => {
    const vault = tempDir('vault-')
    for (const name of ['n.md', 'open.md']) writeFileSync(join(vault, name), 'hidden word\n')
    await agentOn(vault, async ask => {
        expect((await ask('/file?path=n.md')).status).toBe(200)
        writeFileSync(join(vault, 'n.md'), `${HIDDEN}hidden word\n`)
        const opts = { caseSensitive: false, wholeWord: false, regex: false }
        const res = await ask('/replace', { query: 'hidden', replacement: 'all', opts, scope: 'vault' })
        expect([res.status, await res.json()]).toEqual([200, { replaced: 1, files: ['open.md'] }])
        expect(readFileSync(join(vault, 'n.md'), 'utf8')).toBe(`${HIDDEN}hidden word\n`)
    })
})

test('a memory note is no less open for a rule on the daemon folder', async () => {
    const vault = tempDir('vault-')
    mkdirSync(join(vault, '.daemon/memory'), { recursive: true })
    writeFileSync(join(vault, '.daemon/memory/m.md'), 'x')
    writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  .daemon: hidden\n')
    await agentOn(vault, async ask => {
        expect((await ask('/file?path=.daemon/memory/m.md')).status).toBe(200)
        writeFileSync(join(vault, '.daemon/memory/m.md'), `${HIDDEN}x`)
        expect((await ask('/file?path=.daemon/memory/m.md')).status).toBe(403)
    })
})

test('the check of one file says what the walk of the vault says', async () => {
    const vault = tempDir('vault-')
    const files: Record<string, string> = {
        'open.md': 'x',
        'own.md': `${HIDDEN}x`,
        'chat.md': '---\nvisibility: chat-only\n---\nx',
        'typo.md': '---\nvisibility: Hiden\n---\nx',
        'broken.md': '---\nvisibility: [\n---\nx',
        'pic.png': 'x',
        'pic.png.md': HIDDEN,
        'sketch.draw': `${HIDDEN}x`,
        'sketch.draw.png': 'x',
        'sketch.md': '---\nvisibility: all\n---\nx',
        'rows.base.jsonl': '{"type":"base","visibility":"hidden"}\n',
        'bad.base.jsonl': 'not json\n',
        'plain.base.jsonl': '{"type":"base"}\n',
        'Private/in.md': 'x',
        'Private/shown.md': '---\nvisibility: all\n---\nx',
        'Private/Open/deep.md': 'x',
        'Team/in.md': 'x',
        '.settings': 'folderVisibility:\n  Private: hidden\n  Team: chat-only\n',
    }
    for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(vault, path)), { recursive: true })
        writeFileSync(join(vault, path), text)
    }
    // a link to a folder is no namesake of the note beside it
    symlinkSync(join(vault, 'Team'), join(vault, 'open'))
    for (const channel of ['chat', 'daemon'] as const) {
        const denied = await buildDenyPaths(vault, channel)
        for (const [path, text] of Object.entries(files)) {
            const walk = isDeniedPath(denied, path)
            expect([channel, path, await fileRestrictedNow(vault, path, channel)]).toEqual([channel, path, walk])
            expect([channel, path, await fileRestrictedNow(vault, path, channel, text)]).toEqual([channel, path, walk])
        }
    }
    // a hidden note that has gone since it was read still counts, and a name with no file hides nothing
    expect(await fileRestrictedNow(vault, 'gone.md', 'chat', `${HIDDEN}x`)).toBe(true)
    expect(await fileRestrictedNow(vault, 'gone.md', 'chat', true)).toBe(true)
    expect(await fileRestrictedNow(vault, 'pic.txt', 'chat')).toBe(false)
    expect(await fileRestrictedNow(vault, 'new.base.jsonl', 'chat', '')).toBe(false)
})

// windows has no folder that can be read from but not listed, and root lists every folder
test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a folder that cannot be listed hides, not shows, its files', async () => {
    const vault = tempDir('vault-')
    mkdirSync(join(vault, 'P'))
    writeFileSync(join(vault, 'P/pic.png'), 'x')
    writeFileSync(join(vault, 'P/pic.png.md'), HIDDEN)
    chmodSync(join(vault, 'P'), 0o311)
    try {
        expect(await fileRestrictedNow(vault, 'P/pic.png', 'chat').catch(e => e.name)).toBe('VisibilityUndeterminedError')
    } finally {
        chmodSync(join(vault, 'P'), 0o755)
    }
})

test('one file asked for by an agent does not have the vault walked again', async () => {
    const vault = tempDir('vault-')
    for (const name of ['open.md', 'other.md']) writeFileSync(join(vault, name), 'x')
    await agentOn(vault, async ask => {
        await ask('/file?path=open.md')
        const walk = spyOn(visibility, 'buildDenyPaths')
        try {
            for (const path of ['/file?path=open.md', '/meta?path=other.md', '/cards/note?path=open.md'])
                expect((await ask(path)).status).toBe(200)
            expect(walk).not.toHaveBeenCalled()
            await ask('/search', { query: 'x', opts: { caseSensitive: false, wholeWord: false, regex: false } })
            expect(walk).toHaveBeenCalled()
        } finally {
            walk.mockRestore()
        }
    })
})

type Rows = { file: { path: string } }[]

for (const how of ['made hidden', 'switched to hidden'])
    test(`a note ${how} is in no answer to an agent`, async () => {
        const vault = tempDir('vault-')
        const N = 30
        const hidden = '---\nvisibility: hidden\n---\nsecret'
        for (let i = 0; i < 60; i++) writeFileSync(join(vault, `open ${i}.md`), 'open')
        if (how !== 'made hidden') for (let i = 0; i < N; i++) writeFileSync(join(vault, `secret ${i}.md`), 'nothing yet')
        const server = createServer({ vault, port: 0 })
        const base = `http://localhost:${server.port}`
        const owner = { 'X-Bismuth-Token': readRunRecords().find(r => r.vault === vault)!.token! }
        const json = { 'Content-Type': 'application/json' }
        const asks = [
            () => agentFetch(`${base}/vault-data`),
            () => agentFetch(`${base}/rows`, { method: 'POST', headers: json, body: JSON.stringify({ spec: { kind: 'notes' } }) }),
        ]
        try {
            // notes whose write as hidden was answered before the request was sent
            const done = new Set<string>()
            const seen: string[] = []
            let going = true
            let answers = 0
            const poll = async (ask: () => Promise<Response>) => {
                while (going) {
                    const before = how === 'made hidden' ? null : new Set(done)
                    const rows = (await (await ask()).json()) as Rows
                    answers++
                    for (const { file } of rows)
                        if (file.path.startsWith('secret') && (!before || before.has(file.path))) seen.push(file.path)
                }
            }
            const polls = asks.flatMap(a => [poll(a), poll(a), poll(a)])
            for (let i = 0; i < N; i++) {
                const path = `secret ${i}.md`
                const r = await ownerFetch(`${base}/file`, { method: 'PUT', headers: { ...json, ...owner }, body: JSON.stringify({ path, contents: hidden }) })
                expect(r.ok).toBe(true)
                done.add(path)
                for (const had = answers; answers === had; ) await Bun.sleep(1) // one answer at least between two writes
            }
            going = false
            await Promise.all(polls)
            expect(seen).toEqual([])
        } finally {
            server.stop(true)
        }
    })
