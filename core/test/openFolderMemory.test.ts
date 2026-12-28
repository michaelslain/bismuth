// "Open folder…" gives the chosen folder a backend of its own, on the folder's OWN memory. Real
// servers: vault A opens B (which has memories) and C (which has none yet), memories are written,
// and each must be committed in its own vault's memory repo. Waits on real watch events (WATCHER_TESTS).
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeVault } from './helpers'
import { WATCH_TEST_TIMEOUT_MS } from './support/vaultEvents'
import { backupSettled } from '../src/backup'
import { createServer } from '../src/server'
import { readRunRecords } from '../src/runRegistry'

const memoryOf = (vault: string) => join(vault, '.daemon', 'memory')
const SETTINGS = { '.settings': 'daemon:\n  enabled: true\n' }
const vaultWithMemory = (name: string) =>
    makeVault({ ...SETTINGS, [`.daemon/memory/${name}.md`]: `---\ntype: fact\n---\n\n${name}\n` })

const git = (dir: string, ...args: string[]): string => {
    if (!existsSync(join(dir, '.git'))) return ''
    const r = Bun.spawnSync(['git', '-C', dir, ...args])
    return r.success ? r.stdout.toString().trim() : ''
}
const head = (dir: string) => git(dir, 'rev-parse', 'HEAD')
/** Waits until `file` is in the last commit of the memory folder's own repo. */
const committed = async (dir: string, file: string): Promise<boolean> => {
    const until = Date.now() + WATCH_TEST_TIMEOUT_MS / 2
    while (Date.now() < until) {
        if (git(dir, 'ls-tree', '--name-only', 'HEAD').split('\n').includes(file)) return true
        await Bun.sleep(100)
    }
    return false
}

const saved = process.env.BISMUTH_BACKUP_DEBOUNCE_MS
const A = vaultWithMemory('from-a')
const B = vaultWithMemory('from-b')
const C = makeVault({ ...SETTINGS, 'c.md': '# c\n' })
let opener: ReturnType<typeof createServer> | undefined
let token = ''
const urls: Record<string, string> = {}

const stopOpener = async () => {
    await opener?.stop(true)
    opener = undefined
}
const headers = () => ({ 'content-type': 'application/json', 'x-bismuth-token': token })
const fromChild = async (vault: string, path: string) =>
    (await fetch(`${urls[vault]}${path}`, { headers: headers() })).json()

beforeAll(async () => {
    process.env.BISMUTH_BACKUP_DEBOUNCE_MS = '200' // the children inherit it
    opener = createServer({ vault: A, memory: memoryOf(A), port: 0 })
    token = readRunRecords().find(r => r.vault === A)!.token!
    for (const folder of [B, C]) {
        const res = await fetch(`http://127.0.0.1:${opener.port}/open-folder`, {
            method: 'POST',
            headers: headers(),
            body: JSON.stringify({ folder }),
        })
        expect(res.status).toBe(200)
        urls[folder] = (await res.json()).url
    }
}, WATCH_TEST_TIMEOUT_MS)

afterAll(async () => {
    for (const r of readRunRecords())
        if ((r.vault === B || r.vault === C) && r.pid !== process.pid) process.kill(r.pid)
    await stopOpener()
    if (saved === undefined) delete process.env.BISMUTH_BACKUP_DEBOUNCE_MS
    else process.env.BISMUTH_BACKUP_DEBOUNCE_MS = saved
})

test("the opened folder's backend serves the folder's own memory", async () => {
    expect(await fromChild(B, '/config')).toEqual({ vault: B, memory: memoryOf(B) })
    const graph = (await fromChild(B, '/graph')) as { nodes: { id: string }[] }
    const memories = graph.nodes.map(n => n.id).filter(id => id.startsWith('mem:'))
    expect(memories).toEqual(['mem:from-b'])
}, WATCH_TEST_TIMEOUT_MS)

test("a memory saved in the opened folder is committed there, and the opener's memory is left alone", async () => {
    // With the opener stopped and its last autosave done, a commit in A could only come from B or C.
    // Changes its watcher reported just before the stop are still saved, a short timer later.
    await stopOpener()
    await Bun.sleep(1000)
    await backupSettled(memoryOf(A))
    const before = head(memoryOf(A))
    writeFileSync(join(memoryOf(A), 'later-a.md'), 'later a\n')
    writeFileSync(join(memoryOf(B), 'later-b.md'), 'later b\n')
    expect(await committed(memoryOf(B), 'later-b.md')).toBe(true)
    expect(head(memoryOf(A))).toBe(before)
}, WATCH_TEST_TIMEOUT_MS)

test('a folder opened without a memory folder has its first memories committed, and later ones', async () => {
    expect(existsSync(memoryOf(C))).toBe(false) // opening a folder creates no memory by itself
    mkdirSync(memoryOf(C), { recursive: true })
    writeFileSync(join(memoryOf(C), 'first.md'), 'first\n')
    expect(await committed(memoryOf(C), 'first.md')).toBe(true)
    writeFileSync(join(memoryOf(C), 'second.md'), 'second\n')
    expect(await committed(memoryOf(C), 'second.md')).toBe(true)
}, WATCH_TEST_TIMEOUT_MS)
