// core/test/hiddenListKept.test.ts: a save that only changes the text of a note leaves the list of the hidden notes as it
// was, and every other change has it made anew before it is used again.
import { expect, test } from 'bun:test'
import { linkSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createDenyEntries } from '../src/server/denyMemo'
import { createInvalidation, type InvalidationDeps } from '../src/server/invalidation'
import { makeVault } from './helpers'

const REQ = new Request('http://x')
const HIDDEN = '---\nvisibility: hidden\n---\nsecret'

async function fixture() {
    const vault = makeVault({ '.settings': 'folderVisibility:\n  Secret: hidden\n', 'Secret/s.md': 's', 'own.md': HIDDEN, 'open.md': 'words', 'Open/o.md': 'o' })
    let version = 0
    const lists = createDenyEntries({ vault, requestChannel: () => 'daemon', version: () => version, forget: () => void version++ })
    const cache = { invalidate() {}, patch: async () => {} }
    let hold: Promise<void> | undefined
    const { invalidate, scheduleVault } = createInvalidation({
        cfg: { vault },
        sse: { publish() {} },
        graphCache: cache,
        treeCache: cache,
        rowsCache: { ...cache, invalidate: () => hold },
        tasksCache: cache,
        // the notes above were there before
        startedMs: Date.now() + 60_000,
        getAppConfig: () => ({ server: { fileWatchDebounceMs: 10 } }),
        setAppConfig() {},
        effectiveMemoryDir: () => undefined,
        bumpVersion: () => ++version,
        forgetDenied: () => void version++,
        changing: () => lists.changing(),
        feedsFollowed: (paths: string[] | null) => lists.feedsFollowed(paths),
    } as unknown as InvalidationDeps)
    await Bun.sleep(100) // the boot listing
    // the first change of each note is one of a note not seen before
    await invalidate('open.md')
    await invalidate('own.md')
    const kept = () => lists.denyEntriesKept(REQ)
    const put = (rel: string, text: string) => {
        mkdirSync(dirname(join(vault, rel)), { recursive: true })
        writeFileSync(join(vault, rel), text)
    }
    return { vault, lists, invalidate, scheduleVault, kept, put }
}
const names = (list: { rel: string }[]) => list.map(e => e.rel).sort()

test('saves of the text of a note keep it', async () => {
    const f = await fixture()
    const list = await f.kept()
    expect(names(list)).toContain('own.md')
    for (const text of ['one', 'two', '---\ncolor: red\n---\nthree']) {
        f.put('open.md', text)
        await f.invalidate('open.md')
        expect(await f.kept()).toBe(list)
    }
    f.put('open.md', 'told of by the watcher')
    f.scheduleVault('open.md')
    await Bun.sleep(100)
    expect(await f.kept()).toBe(list)
    // the list for everyone else is made after each change, as ever
    expect(await f.lists.denyEntriesForRequest(REQ)).not.toBe(list)
})

test('a note with a `visibility` that is no level is hidden, and shown again once that is gone', async () => {
    for (const odd of ['---\nvisibility: [hidden]\n---\nx', '---\nvisibility: hidden\nbroken: [\n---\nx', '---\nvisibility: &a [*a]\n---\nx']) {
        const f = await fixture()
        f.put('open.md', odd)
        await f.invalidate('open.md')
        expect(names(await f.kept())).toContain('open.md')
        f.put('open.md', 'words')
        await f.invalidate('open.md')
        expect(names(await f.kept())).not.toContain('open.md')
    }
})

const CHANGES: [string, (f: Awaited<ReturnType<typeof fixture>>) => string[], string[] | null][] = [
    ['a note that is hidden', f => (f.put('open.md', HIDDEN), ['open.md']), ['open.md']],
    ['a new note that is hidden', f => (f.put('new.md', HIDDEN), ['new.md']), ['new.md']],
    ['another name of a hidden note', f => (linkSync(join(f.vault, 'own.md'), join(f.vault, 'second.md')), ['second.md']), ['second.md']],
    ['a rule for a folder', f => (f.put('.settings', 'folderVisibility:\n  Open: hidden\n'), ['.settings']), ['Open/o.md']],
    ['a folder that is moved into a hidden one', f => (renameSync(join(f.vault, 'Open'), join(f.vault, 'Secret/Open')), ['Open', 'Secret/Open']), ['Secret/Open/o.md']],
    ['a change that names no path', f => (f.put('open.md', HIDDEN), []), ['open.md']],
    ['a file that is no note', f => (f.put('pic.png', 'x'), f.put('pic.png.md', HIDDEN), ['pic.png', 'pic.png.md']), ['pic.png']],
    ['a note that is gone', f => (rmSync(join(f.vault, 'open.md')), ['open.md']), null],
]
for (const [what, make, hides] of CHANGES)
    for (const by of ['a route', 'the watcher'] as const) test(`${what} has it made anew, told of by ${by}`, async () => {
        const f = await fixture()
        const list = await f.kept()
        const paths = make(f)
        if (by === 'a route') await f.invalidate(...paths)
        else {
            for (const p of paths.length ? paths : [undefined]) f.scheduleVault(p)
            await Bun.sleep(150)
        }
        const now = await f.kept()
        expect(now).not.toBe(list)
        if (hides) expect(names(now)).toEqual(expect.arrayContaining(hides))
    })

test('while a change is taken in the kept list is not used, and none is kept', async () => {
    const f = await fixture()
    const list = await f.kept()
    const settle = f.lists.changing()
    f.put('open.md', HIDDEN)
    await f.lists.denyEntriesAfterRead(REQ)
    expect(names(await f.kept())).toContain('open.md')
    settle(true)
    expect(await f.kept()).toBe(list)
    f.lists.changing()(false)
    expect(names(await f.kept())).toContain('open.md')
})
