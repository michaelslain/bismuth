// A daemon run, start to finish, on one real vault: the recorder is driven through the daemon's own
// session hooks (daemon/src/daemon/runHooks.ts) while the person saves from the app through the real
// HTTP server; the run is read over GET /daemon/run, put back and brought back over HTTP, and every
// file on disk is compared byte for byte after each step. Two runs (a cron with a shell call, an
// approved page with file tools) are open at the same time.
//
// This lives in core/test because the server under test is core's; tests, unlike core/src, may import
// the daemon (daemon.test.ts does the same).
import { test, expect, beforeAll, afterAll } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { createServer } from '../src/server'
import { tempDir } from './helpers'
import { commitVault } from '../src/backup'
import { toPosix } from '../src/posixPath'
import { moveEntry } from '../src/files'
import { moveEntrySynced } from '../src/gcal/moveSynced'
import { manifestKey, readManifest, writeManifest } from '../src/gcal/manifest'
import { beginRun, recorderHooks } from '../../daemon/src/daemon/runHooks'
import { vaultPaths } from '../../daemon/src/lib/config'
import type { RunView, UndoResult } from '../src/daemonRuns/types'

const TOKEN = 'daemon-e2e-token'
const saved: Record<string, string | undefined> = {}
beforeAll(() => {
    for (const [k, v] of [
        ['BISMUTH_OWNER_TOKEN', TOKEN],
        ['BISMUTH_GCAL_DIR', tempDir('bismuth-e2e-gcal-')],
        ['BISMUTH_DAEMON_DIR', tempDir('bismuth-e2e-daemon-')],
    ] as const) {
        saved[k] = process.env[k]
        process.env[k] = v
    }
})
afterAll(() => {
    for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
    }
})

// ── the vault ───────────────────────────────────────────────────────────────

const PNG = (tag: number) => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe, tag, 0x00])
const PLAN = 'alpha\nbeta\ngamma\ndelta\nepsilon\n'
const CAFE = 'notes/café.md' // composed; the run names it decomposed
const CAFE_NFD = 'notes/café.md'

const put = (root: string, rel: string, data: string | Uint8Array) => {
    mkdirSync(join(root, rel, '..'), { recursive: true })
    writeFileSync(join(root, rel), data)
}

/** Every file under the vault, memory included, as path -> hex. What the machine itself keeps (git
 *  dirs, logs, state, the trash) is not the person's files. */
function tree(vault: string): Record<string, string> {
    const out: Record<string, string> = {}
    const skip = (rel: string) =>
        rel === '.trash' ||
        rel === '.daemon/logs' ||
        rel === '.daemon/state' ||
        rel === '.daemon/pages/.state' ||
        rel === '.settings' ||
        rel.startsWith('.bismuth-watch-probe') ||
        rel.split('/').pop() === '.git'
    const walk = (dir: string) => {
        for (const e of readdirSync(dir, { withFileTypes: true })) {
            const abs = join(dir, e.name)
            const rel = toPosix(relative(vault, abs)).normalize('NFC')
            if (skip(rel)) continue
            if (e.isDirectory()) walk(abs)
            else out[rel] = readFileSync(abs).toString('hex')
        }
    }
    walk(vault)
    return out
}
const hex = (data: string | Uint8Array) => Buffer.from(data).toString('hex')
/** `base` with `changes` applied; a null value deletes the path. */
const with_ = (base: Record<string, string>, changes: Record<string, string | Uint8Array | null>) => {
    const out = { ...base }
    for (const [p, v] of Object.entries(changes)) {
        if (v === null) delete out[p.normalize('NFC')]
        else out[p.normalize('NFC')] = hex(v)
    }
    return out
}
const sorted = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)))
const same = (actual: Record<string, string>, expected: Record<string, string>) =>
    expect(sorted(actual)).toEqual(sorted(expected))

async function makeVault(): Promise<string> {
    const vault = tempDir('bismuth-e2e-vault-')
    put(vault, 'notes/plan.md', PLAN)
    put(vault, 'notes/gone.md', 'bye\n')
    put(vault, CAFE, 'un café\n')
    put(vault, 'notes/mine.md', 'my words\n')
    put(vault, 'img/photo.png', PNG(1))
    put(vault, 'img/photo.png.md', '---\ntags: [x]\n---\nabout the photo\n')
    put(vault, 'img/photo.png.draw', '{"v":1}\n{"ink":[1,2,3]}\n')
    put(vault, 'img/other.png', PNG(2))
    put(vault, 'img/Case.pdf', '%PDF-1.4\n%case\n')
    put(vault, 'img/Case.pdf.md', 'my notes on the pdf\n')
    put(vault, 'img/Case.pdf.draw', '{"v":1}\n{"ink":[9]}\n')
    put(vault, 'cal.base.jsonl', '{"view":"calendar"}\n{"id":"row-1","title":"x"}\n')
    put(vault, '.daemon/pages/review.md', '---\ntitle: review\n---\nshall i tidy?\n')
    await commitVault(vault, 'init')
    const memory = join(vault, '.daemon', 'memory')
    put(memory, 'people.md', 'ada likes tea\n')
    await commitVault(memory, 'init')
    return vault
}

// ── the person at the app, over HTTP ────────────────────────────────────────

type Api = {
    call: (method: string, path: string, body?: unknown) => Promise<Response>
    save: (path: string, contents: string) => Promise<void>
    paste: (path: string, bytes: Uint8Array) => Promise<void>
    json: <T>(method: string, path: string, body?: unknown) => Promise<T>
}
const api = (port: number): Api => {
    const call: Api['call'] = (method, path, body) =>
        fetch(`http://localhost:${port}${path}`, {
            method,
            headers: { 'Content-Type': 'application/json', 'X-Bismuth-Token': TOKEN },
            body: body === undefined ? undefined : JSON.stringify(body),
        })
    return {
        call,
        save: async (path, contents) => {
            const r = await call('PUT', '/file', { path, contents })
            expect(r.status).toBe(200)
        },
        paste: async (path, bytes) => {
            const r = await fetch(`http://localhost:${port}/asset?path=${encodeURIComponent(path)}`, {
                method: 'POST',
                headers: { 'X-Bismuth-Token': TOKEN },
                body: new Blob([new Uint8Array(bytes)]),
            })
            expect(r.status).toBe(200)
            expect(((await r.json()) as { path: string }).path).toBe(path)
        },
        json: async (method, path, body) => {
            const r = await call(method, path, body)
            expect([path, r.status]).toEqual([path, 200])
            const text = await r.text()
            try {
                return JSON.parse(text) as never
            } catch {
                return undefined as never // `ok`, the plain answer of a mutation
            }
        },
    }
}

// ── the sessions, through the daemon's hooks ────────────────────────────────

type Hooks = Record<string, { hooks: ((i: object) => Promise<unknown>)[] }[]>
/** One tool call of a session: Pre hook, the work, Post hook. */
async function tool(hooks: Hooks, id: string, name: string, input: object, work: () => Promise<void> | void) {
    const base = { tool_name: name, tool_input: input, tool_use_id: id }
    await hooks.PreToolUse![0]!.hooks[0]!({ hook_event_name: 'PreToolUse', ...base })
    await work()
    await hooks.PostToolUse![0]!.hooks[0]!({ hook_event_name: 'PostToolUse', ...base })
}
const hooksOf = (r: NonNullable<Awaited<ReturnType<typeof beginRun>>['recorder']>) => recorderHooks(r) as unknown as Hooks

const pathsOf = (files: { area: string; path: string }[]) => files.map(f => f.path).sort()

test('two runs open at once, the person saving between: view, put back and redo hold every file byte for byte', async () => {
    const vault = await makeVault()
    const server = createServer({ vault, port: 0 })
    expect(server.port).toBeDefined()
    const app = api(server.port!)
    try {
        // a base the calendar syncs: its state moves with it
        const sync = { links: { g1: { bismuthId: 'row-1' } }, syncToken: 'tok', calendarId: 'cal-1' }
        writeManifest({ bases: { [manifestKey(vault, 'cal.base.jsonl')]: sync } })
        const t0 = tree(vault)
        const manifest0 = JSON.stringify(readManifest())

        const cron = await beginRun(vaultPaths(vault), { kind: 'cron', name: 'tidy' })
        const page = await beginRun(vaultPaths(vault), { kind: 'page', name: 'review' })
        expect(cron.recorder && page.recorder).toBeTruthy()
        const ch = hooksOf(cron.recorder!)
        const ph = hooksOf(page.recorder!)

        // the cron's shell call is open; inside it the run changes files and the person saves four
        await tool(ch, 'c1', 'Bash', { command: 'tidy-up.sh' }, async () => {
            put(vault, 'notes/plan.md', 'alpha\nBETA\ngamma\ndelta\nepsilon\n')
            put(vault, 'notes/new.md', 'brand new\n')
            rmSync(join(vault, 'notes/gone.md'))
            moveEntry(vault, 'img/photo.png', 'img/photo2.png') // the ink and the companion follow
            await moveEntrySynced(vault, 'cal.base.jsonl', 'events.base.jsonl')
            put(vault, '.daemon/memory/people.md', 'ada likes tea\nada likes jazz\n')

            await app.save('notes/mine.md', 'my words\nand more\n')
            await app.paste('assets/pasted.png', PNG(3))
            await app.save('img/other.png.md', 'a companion by me\n')
            await app.save('img/other.png.draw', 'ink by me\n')
            // and renames that image: its ink and companion note travel with it
            await app.json('POST', '/move', { from: 'img/other.png', to: 'img/other2.png' })

            // the page run writes through file tools while that shell call is still open
            await tool(ph, 'p1', 'Write', { file_path: join(vault, 'notes/page-out.md') }, () =>
                put(vault, 'notes/page-out.md', 'from the page\n'),
            )
            await tool(ph, 'p2', 'Write', { file_path: join(vault, '.daemon/pages/followup.md') }, () =>
                put(vault, '.daemon/pages/followup.md', '---\ntitle: followup\n---\nall done\n'),
            )
        })
        // an edit named with the decomposed spelling of an accented file
        await tool(ch, 'c2', 'Write', { file_path: join(vault, CAFE_NFD) }, () => put(vault, CAFE, 'un café\ncrème\n'))
        const cronDone = await cron.finish()
        const pageDone = await page.finish()
        expect(cronDone?.files).toBeGreaterThan(0)
        expect(pageDone?.files).toBe(2)

        // after both ended the person edits another line of the plan
        const PLAN_USER = 'alpha\nBETA\ngamma\ndelta\nEPSILON\n'
        await app.save('notes/plan.md', PLAN_USER)

        const userSaves = {
            'notes/mine.md': 'my words\nand more\n',
            'assets/pasted.png': PNG(3),
            'img/other.png': null,
            'img/other2.png': PNG(2),
            'img/other2.png.md': 'a companion by me\n',
            'img/other2.png.draw': 'ink by me\n',
        }
        const pageFiles = {
            'notes/page-out.md': 'from the page\n',
            '.daemon/pages/followup.md': '---\ntitle: followup\n---\nall done\n',
        }
        const cronRan = with_(t0, {
            'notes/plan.md': PLAN_USER,
            'notes/new.md': 'brand new\n',
            'notes/gone.md': null,
            'img/photo.png': null,
            'img/photo.png.md': null,
            'img/photo.png.draw': null,
            'img/photo2.png': PNG(1),
            'img/photo2.png.md': '---\ntags: [x]\n---\nabout the photo\n',
            'img/photo2.png.draw': '{"v":1}\n{"ink":[1,2,3]}\n',
            'cal.base.jsonl': null,
            'events.base.jsonl': '{"view":"calendar"}\n{"id":"row-1","title":"x"}\n',
            '.daemon/memory/people.md': 'ada likes tea\nada likes jazz\n',
            [CAFE]: 'un café\ncrème\n',
            ...userSaves,
            ...pageFiles,
        })
        same(tree(vault), cronRan)
        const manifestRan = JSON.stringify(readManifest())

        // the log shows each run's files, the other run's and the person's apart
        const cronView = await app.json<RunView>('GET', `/daemon/run?id=${cron.id}`)
        const pageView = await app.json<RunView>('GET', `/daemon/run?id=${page.id}`)
        expect(pathsOf(cronView.files)).toEqual(
            [
                'cal.base.jsonl',
                'events.base.jsonl',
                'img/photo.png',
                'img/photo.png.draw',
                'img/photo.png.md',
                'img/photo2.png',
                'img/photo2.png.draw',
                'img/photo2.png.md',
                'notes/gone.md',
                'notes/new.md',
                'notes/plan.md',
                '.daemon/memory/people.md',
                CAFE,
            ].sort(),
        )
        expect(cronView.files.find(f => f.path === '.daemon/memory/people.md')?.area).toBe('memory')
        expect(pathsOf(pageView.files)).toEqual(['.daemon/pages/followup.md', 'notes/page-out.md'])
        // what the person saved, and what the other run wrote through its file tools, is nobody's here
        const mine = ['assets/pasted.png', 'img/other.png', 'img/other2.png', 'img/other2.png.draw', 'img/other2.png.md', 'notes/mine.md']
        expect(pathsOf(cronView.others)).toEqual([...mine, '.daemon/pages/followup.md', 'notes/page-out.md'].sort())
        for (const p of mine) {
            expect(pathsOf(cronView.files)).not.toContain(p)
            expect(pathsOf(pageView.files)).not.toContain(p)
        }
        expect(pathsOf(cronView.files)).not.toContain('notes/page-out.md')
        // the cron's changes are not the page's
        expect(pathsOf(pageView.others)).toEqual(expect.arrayContaining(['notes/plan.md', 'img/photo2.png', 'events.base.jsonl']))
        expect(cronView.files.find(f => f.path === 'notes/plan.md')).toMatchObject({ change: 'edited', added: 1, removed: 1 })

        // ── the cron is put back ────────────────────────────────────────────
        const afterCronUndo = with_(cronRan, {
            'notes/plan.md': 'alpha\nbeta\ngamma\ndelta\nEPSILON\n', // the person's later edit stays
            'notes/new.md': null,
            'notes/gone.md': 'bye\n',
            'img/photo.png': PNG(1),
            'img/photo.png.md': '---\ntags: [x]\n---\nabout the photo\n',
            'img/photo.png.draw': '{"v":1}\n{"ink":[1,2,3]}\n',
            'img/photo2.png': null,
            'img/photo2.png.md': null,
            'img/photo2.png.draw': null,
            'cal.base.jsonl': '{"view":"calendar"}\n{"id":"row-1","title":"x"}\n',
            'events.base.jsonl': null,
            '.daemon/memory/people.md': 'ada likes tea\n',
            [CAFE]: 'un caf\u00e9\n',
        })
        const undo1 = await app.json<UndoResult>('POST', '/daemon/run/undo', { id: cron.id })
        expect(undo1.left).toEqual([])
        expect(undo1.changed.sort()).toEqual(
            expect.arrayContaining(['notes/new.md', 'notes/gone.md', 'notes/plan.md', 'img/photo.png', 'img/photo2.png', 'cal.base.jsonl']),
        )
        same(tree(vault), afterCronUndo)
        expect(readdirSync(join(vault, 'notes')).sort()).toEqual([CAFE, 'notes/gone.md', 'notes/mine.md', 'notes/page-out.md', 'notes/plan.md'].map(p => p.replace('notes/', '')).sort())
        expect(JSON.stringify(readManifest())).toBe(manifest0) // the sync state went back with the base
        // the file the run made is in the trash, whole
        const trashed = readdirSync(join(vault, '.trash'))
        expect(trashed.filter(n => n.endsWith('-new.md')).map(n => readFileSync(join(vault, '.trash', n), 'utf-8'))).toEqual(['brand new\n'])
        expect((await app.json<RunView>('GET', `/daemon/run?id=${cron.id}`)).undoneAt).toBeTruthy()
        expect((await app.call('POST', '/daemon/run/undo', { id: cron.id })).status).toBe(409) // nothing left to put back

        // ── and brought back ────────────────────────────────────────────────
        const redo1 = await app.json<UndoResult>('POST', '/daemon/run/redo', { id: cron.id })
        expect(redo1.left).toEqual([])
        same(tree(vault), cronRan)
        expect(JSON.stringify(readManifest())).toBe(manifestRan)
        expect((await app.json<RunView>('GET', `/daemon/run?id=${cron.id}`)).undoneAt).toBeUndefined()
        expect(readdirSync(join(vault, 'notes')).sort()).toEqual(['caf\u00e9.md', 'mine.md', 'new.md', 'page-out.md', 'plan.md'].sort())

        // ── the page run is put back on its own, then brought back ──────────
        const withoutPage = with_(cronRan, { 'notes/page-out.md': null, '.daemon/pages/followup.md': null })
        const undo2 = await app.json<UndoResult>('POST', '/daemon/run/undo', { id: page.id })
        expect(undo2.left).toEqual([])
        same(tree(vault), withoutPage)
        await app.json<UndoResult>('POST', '/daemon/run/redo', { id: page.id })
        same(tree(vault), cronRan)

        // ── both put back, the later run first: only the person's files are left ──
        await app.json<UndoResult>('POST', '/daemon/run/undo', { id: page.id })
        const undo3 = await app.json<UndoResult>('POST', '/daemon/run/undo', { id: cron.id })
        expect(undo3.left).toEqual([])
        same(tree(vault), with_(afterCronUndo, { 'notes/page-out.md': null, '.daemon/pages/followup.md': null }))
        // and forward again: both runs, every file
        await app.json<UndoResult>('POST', '/daemon/run/redo', { id: cron.id })
        await app.json<UndoResult>('POST', '/daemon/run/redo', { id: page.id })
        same(tree(vault), cronRan)
        expect(JSON.stringify(readManifest())).toBe(manifestRan)
    } finally {
        server.stop(true)
    }
}, 60_000)

test('the person deletes and re-cases a pdf while a run is open: neither is undone or lost with the run', async () => {
    const vault = await makeVault()
    const server = createServer({ vault, port: 0 })
    expect(server.port).toBeDefined()
    const app = api(server.port!)
    try {
        const t0 = tree(vault)
        const run = await beginRun(vaultPaths(vault), { kind: 'cron', name: 'tidy' })
        const h = hooksOf(run.recorder!)
        await tool(h, 'c1', 'Bash', { command: 'sh' }, async () => {
            put(vault, 'notes/plan.md', 'alpha\nBETA\ngamma\ndelta\nepsilon\n')
            put(vault, 'notes/new.md', 'brand new\n')
            await app.json('POST', '/delete', { path: 'notes/mine.md' })
            await app.json('POST', '/move', { from: 'img/Case.pdf', to: 'img/case.pdf' }) // ink and notes stay with it
        })
        await run.finish()
        const mineTrash = readdirSync(join(vault, '.trash')).filter(n => n.endsWith('-mine.md'))
        expect(mineTrash.length).toBe(1)

        const view = await app.json<RunView>('GET', `/daemon/run?id=${run.id}`)
        expect(pathsOf(view.files)).toEqual(['notes/new.md', 'notes/plan.md'])
        const afterRun = with_(t0, {
            'notes/plan.md': 'alpha\nBETA\ngamma\ndelta\nepsilon\n',
            'notes/new.md': 'brand new\n',
            'notes/mine.md': null,
            'img/Case.pdf': null,
            'img/Case.pdf.md': null,
            'img/Case.pdf.draw': null,
            'img/case.pdf': '%PDF-1.4\n%case\n',
            'img/case.pdf.md': 'my notes on the pdf\n',
            'img/case.pdf.draw': '{"v":1}\n{"ink":[9]}\n',
        })
        same(tree(vault), afterRun)
        expect(readdirSync(join(vault, 'img')).sort()).toEqual(
            ['case.pdf', 'case.pdf.draw', 'case.pdf.md', 'other.png', 'photo.png', 'photo.png.draw', 'photo.png.md'].sort(),
        )

        const undo = await app.json<UndoResult>('POST', '/daemon/run/undo', { id: run.id })
        expect(undo.left).toEqual([])
        const afterUndo = with_(afterRun, { 'notes/plan.md': PLAN, 'notes/new.md': null })
        same(tree(vault), afterUndo)
        // the person's trashed file is still in the trash, not put back
        expect(readdirSync(join(vault, '.trash')).filter(n => n.endsWith('-mine.md'))).toEqual(mineTrash)
        expect(existsSync(join(vault, 'notes/mine.md'))).toBe(false)

        await app.json<UndoResult>('POST', '/daemon/run/redo', { id: run.id })
        same(tree(vault), afterRun)
    } finally {
        server.stop(true)
    }
}, 60_000)
