import { test, expect, afterAll, afterEach } from 'bun:test'
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createAsyncCache } from '../src/asyncCache'
import { buildVaultRows } from '../src/basesData'
import { buildTaskRows } from '../src/bases/tasksData'
import { searchVault, invalidateSearchIndex } from '../src/search'
import { createSemanticChannel } from '../src/memoryEmbed'
import { configureVaultEmbed, isSemanticUnavailable, vaultSemanticSearch } from '../src/vaultEmbed'
import { createInvalidation, type InvalidationDeps } from '../src/server/invalidation'
import { tempDir, sweepTempDirs } from './tempDirs'

afterAll(sweepTempDirs)
afterEach(() => {
    invalidateSearchIndex()
    configureVaultEmbed()
})

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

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
    const nothing = { invalidate() {} }
    const { invalidate } = createInvalidation({
        cfg: { vault },
        sse: { publish() {} },
        graphCache: nothing,
        treeCache: nothing,
        rowsCache,
        tasksCache,
        startedMs: Date.now(),
        getAppConfig: () => ({}),
        setAppConfig() {},
        effectiveMemoryDir: () => undefined,
        bumpVersion: () => 1,
    } as unknown as InvalidationDeps)
    await sleep(100) // the boot listing
    const found = async () => (await searchVault(vault, 'zebra', { caseSensitive: false, wholeWord: false, regex: false })).map(r => r.path)
    const rows = async () => (await rowsCache.get()).map(r => r.file.path)
    const tasks = async () => (await tasksCache.get()).map(r => r.file.path)
    const meaning = async () => {
        const r = await vaultSemanticSearch(vault, 'zebra', { waitMs: 2000, build: true })
        return isSemanticUnavailable(r) ? r : r.map(h => h.path)
    }
    const all = async () => [await found(), await rows(), await tasks(), await meaning()]
    return { vault, put, invalidate, all }
}

const everywhere = (paths: string[]) => [paths, paths, paths, paths]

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
