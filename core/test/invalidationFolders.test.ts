import { test, expect, afterAll, afterEach } from 'bun:test'
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createAsyncCache } from '../src/asyncCache'
import { buildVaultRows } from '../src/basesData'
import { buildTaskRows } from '../src/bases/tasksData'
import { searchVault, invalidateSearchIndex } from '../src/search'
import { createSemanticChannel } from '../src/memoryEmbed'
import { configureVaultEmbed, isSemanticUnavailable, vaultSemanticSearch } from '../src/vaultEmbed'
import { sessions, type ChatSession } from '../src/chat/registry'
import { createInvalidation, type InvalidationDeps } from '../src/server/invalidation'
import { tempDir, sweepTempDirs } from './tempDirs'

afterAll(sweepTempDirs)
afterEach(() => {
    invalidateSearchIndex()
    configureVaultEmbed()
})

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

type Sent = { paths: string[]; dirty: { graph: boolean; tree: boolean } }

async function fixture() {
    const vault = tempDir('vault-')
    const put = (rel: string, body: string) => {
        mkdirSync(dirname(join(vault, rel)), { recursive: true })
        writeFileSync(join(vault, rel), body)
    }
    put('.settings', 'embeddings:\n  enabled: true\n')
    put('old/a.md', '- [ ] zebra task')
    const channel = createSemanticChannel({
        makeEmbedder: () => ({
            loaded: () => true,
            dispose() {},
            embed: async texts => texts.map(() => Float32Array.from([1, 0, 0])),
        }),
        vectorsDir: tempDir('rc-'),
    })
    configureVaultEmbed({ channel, vectorsDir: tempDir('vv-'), syncDebounceMs: 10, storeDebounceMs: 10 })
    const rowsCache = createAsyncCache(() => buildVaultRows(vault))
    const tasksCache = createAsyncCache(() => buildTaskRows(vault))
    const sent: Sent[] = []
    const configs = { n: 0 }
    const nothing = { invalidate() {} }
    const { invalidate, scheduleVault } = createInvalidation({
        cfg: { vault },
        sse: { publish: (e: Sent) => void sent.push(e) },
        graphCache: nothing,
        treeCache: nothing,
        rowsCache,
        tasksCache,
        startedMs: Date.now(),
        getAppConfig: () => ({ server: { fileWatchDebounceMs: 20 } }),
        setAppConfig: () => void configs.n++,
        effectiveMemoryDir: () => undefined,
        bumpVersion: () => 1,
        forgetDenied() {},
        feedsFollowed() {},
    } as unknown as InvalidationDeps)
    await sleep(100) // the boot listing
    const found = async () => (await searchVault(vault, 'zebra', { caseSensitive: false, wholeWord: false, regex: false })).map(r => r.path)
    const rows = async () => (await rowsCache.get()).map(r => r.file.path)
    const tasks = async () => (await tasksCache.get()).map(r => r.file.path)
    const meaning = async () => {
        const r = await vaultSemanticSearch(vault, 'zebra', { waitMs: 2000, build: true })
        return isSemanticUnavailable(r) ? r : r.map(h => h.path)
    }
    // no index promises an order
    const all = async () =>
        [await found(), await rows(), await tasks(), await meaning()].map(r => (Array.isArray(r) ? r.toSorted() : r))
    return { vault, put, invalidate, scheduleVault, all, sent, configs }
}

const everywhere = (paths: string[]) => Array(4).fill(paths.toSorted())

/** The embedding sync is debounced, so the meaning index follows a moment later. */
async function settles(all: () => Promise<unknown>, want: unknown) {
    for (let i = 0; i < 50 && !Bun.deepEquals(await all(), want); i++) await sleep(20)
    expect(await all()).toEqual(want)
}

test('a renamed folder moves in search, rows, tasks and the meaning index', async () => {
    const f = await fixture()
    expect(await f.all()).toEqual(everywhere(['old/a.md']))
    renameSync(join(f.vault, 'old'), join(f.vault, 'new'))
    await f.invalidate('old', 'new')
    await settles(f.all, everywhere(['new/a.md']))
})

test('a deleted folder leaves every index', async () => {
    const f = await fixture()
    expect(await f.all()).toEqual(everywhere(['old/a.md']))
    rmSync(join(f.vault, 'old'), { recursive: true })
    await f.invalidate('old')
    await settles(f.all, everywhere([]))
})

test('a folder made after boot is known when it goes', async () => {
    const f = await fixture()
    await f.all()
    f.put('late/b.md', '- [ ] zebra later')
    await f.invalidate('late/b.md')
    rmSync(join(f.vault, 'late'), { recursive: true })
    await f.invalidate('late')
    await settles(f.all, everywhere(['old/a.md']))
})

test('a folder swapped for another of the same name in one batch is noticed', async () => {
    const f = await fixture()
    f.put('next/b.md', '- [ ] zebra other')
    await f.invalidate('next', 'next/b.md')
    await settles(f.all, everywhere(['old/a.md', 'next/b.md']))
    for (const [away, came, want] of [
        ['gone', 'next', ['gone/a.md', 'old/b.md']],
        ['back', 'gone', ['back/b.md', 'old/a.md']],
    ] as const) {
        f.sent.length = 0
        renameSync(join(f.vault, 'old'), join(f.vault, away))
        renameSync(join(f.vault, came), join(f.vault, 'old'))
        // the watcher names the folders, never the files in them
        for (const p of ['old', away, came]) f.scheduleVault(p)
        await settles(f.all, everywhere([...want]))
        // the names, then that any other file may have changed too
        const dirty = { graph: true, tree: true }
        expect(f.sent).toEqual([
            expect.objectContaining({ paths: ['old', away, came], dirty }),
            expect.objectContaining({ paths: [], dirty }),
        ])
    }
    // the folder that stayed is not taken for another
    f.sent.length = 0
    await f.invalidate('old')
    expect(f.sent[0]!.dirty).toEqual({ graph: false, tree: false })
})

test('a swap alone, with the old folder deleted, is noticed', async () => {
    const f = await fixture()
    await f.all()
    rmSync(join(f.vault, 'old'), { recursive: true })
    f.put('old/c.md', '- [ ] zebra third')
    f.scheduleVault('old')
    await settles(f.all, everywhere(['old/c.md']))
})

test('what else changed in the batch of a swap is still taken in', async () => {
    const f = await fixture()
    f.put('next/b.md', '- [ ] zebra other')
    await f.invalidate('next', 'next/b.md')
    renameSync(join(f.vault, 'old'), join(f.vault, 'old-1'))
    renameSync(join(f.vault, 'next'), join(f.vault, 'old'))
    f.put('.settings', 'embeddings:\n  enabled: true\n')
    for (const p of ['old', 'old-1', 'next', '.settings']) f.scheduleVault(p)
    await settles(f.all, everywhere(['old-1/a.md', 'old/b.md']))
    await settles(async () => f.configs.n, 1)
    // the folder that was set aside is known, so its removal is noticed
    rmSync(join(f.vault, 'old-1'), { recursive: true })
    f.scheduleVault('old-1')
    await settles(f.all, everywhere(['old/b.md']))
})

test('a settings change in the same batch as an unknown extent is still named and loaded', async () => {
    const f = await fixture()
    f.sent.length = 0
    f.configs.n = 0
    f.scheduleVault('.settings')
    f.scheduleVault()
    const deadline = Date.now() + 4000
    while ((f.configs.n === 0 || f.sent.length < 3) && Date.now() < deadline) await sleep(10)
    expect(f.configs.n).toBe(1)
    expect(f.sent.filter(e => e.paths.includes('.settings'))).toHaveLength(1)
    // The unknown extent is still told as one.
    expect(f.sent.some(e => e.paths.length === 0)).toBe(true)
})

test('a hidden note that is deleted has the open chats make their list again, by a route or by the watcher', async () => {
    for (const isRoute of [true, false]) {
        const f = await fixture()
        for (const rel of ['old/b.md', 'old/c.md']) f.put(rel, 'x')
        const abs = (rel: string) => join(f.vault, rel)
        const session = { id: 'c', deniedEntries: [{ rel: 'old/a.md', abs: abs('old/a.md') }], visibilityDirty: false }
        sessions.set('c', session as unknown as ChatSession)
        try {
            const remove = async (rel: string) => {
                rmSync(abs(rel))
                if (isRoute) await f.invalidate(rel)
                else f.scheduleVault(rel)
                for (let i = 0; i < 50 && !f.sent.some(s => s.paths.includes(rel)); i++) await sleep(20)
                return session.visibilityDirty
            }
            expect(await remove('old/b.md')).toBe(false)
            expect(await remove('old/a.md')).toBe(true)
        } finally {
            sessions.delete('c')
        }
    }
})
