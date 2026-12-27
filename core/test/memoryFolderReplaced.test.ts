// A memory folder deleted and made again while the app runs is another folder: its notes must be
// watched and committed like the first one's. Waits on real watch events (WATCHER_TESTS).
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { existsSync, mkdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeVault } from './helpers'
import { WATCH_TIMEOUT_MS } from './support/vaultEvents'
import { backupSettled, gitEnv } from '../src/backup'
import { createServer } from '../src/server'

const saved = process.env.BISMUTH_BACKUP_DEBOUNCE_MS
beforeAll(() => void (process.env.BISMUTH_BACKUP_DEBOUNCE_MS = '200'))
afterAll(() => {
    if (saved === undefined) delete process.env.BISMUTH_BACKUP_DEBOUNCE_MS
    else process.env.BISMUTH_BACKUP_DEBOUNCE_MS = saved
})

/** Waits until `file` is in the last commit of the repo at `dir`. */
const committed = async (dir: string, file: string): Promise<boolean> => {
    const until = Date.now() + WATCH_TIMEOUT_MS
    while (Date.now() < until) {
        if (existsSync(join(dir, '.git'))) {
            const env = gitEnv() as Record<string, string>
            const r = Bun.spawnSync(['git', '-C', dir, 'ls-tree', '-r', '--name-only', 'HEAD'], { env })
            if (r.stdout.toString().split('\n').includes(file)) return true
        }
        await Bun.sleep(50)
    }
    return false
}

const ways: Record<string, (vault: string, memory: string) => Promise<void> | void> = {
    'deleted, then made again': async (_, memory) => {
        rmSync(memory, { recursive: true })
        await Bun.sleep(600) // past the server's debounce, so the deletion is seen on its own
        mkdirSync(memory)
    },
    'deleted and made again at once': (_, memory) => {
        rmSync(memory, { recursive: true })
        mkdirSync(memory)
    },
    'deleted with all of .daemon': (vault, memory) => {
        rmSync(join(vault, '.daemon'), { recursive: true })
        mkdirSync(memory, { recursive: true })
    },
    'swapped for another folder': (vault, memory) => {
        renameSync(memory, join(vault, '.daemon', 'memory-old'))
        mkdirSync(memory)
    },
    'linked to elsewhere in the vault, deleted there': (_, memory) => {
        const real = realpathSync(memory)
        rmSync(real, { recursive: true })
        mkdirSync(real)
    },
}

for (const [way, replace] of Object.entries(ways))
    test(`a memory folder ${way} is watched and committed again`, async () => {
        const linked = way.startsWith('linked')
        const vault = makeVault({
            '.settings': 'daemon:\n  enabled: true\n',
            [`${linked ? 'brain' : '.daemon/memory'}/old.md`]: 'old\n',
        })
        const memory = join(vault, '.daemon', 'memory')
        if (linked) {
            mkdirSync(join(vault, '.daemon'))
            symlinkSync(join(vault, 'brain'), memory, process.platform === 'win32' ? 'junction' : 'dir')
        }
        // a memory folder that is one of the vault's folders of notes is in the vault's own history
        const [repo, at] = linked ? [vault, 'brain/'] : [memory, '']
        const server = createServer({ vault, memory, port: 0 })
        try {
            writeFileSync(join(memory, 'before.md'), 'before\n')
            expect(await committed(repo, `${at}before.md`)).toBe(true)
            await backupSettled(repo)
            await replace(vault, memory)
            writeFileSync(join(memory, 'first.md'), 'first\n')
            expect(await committed(repo, `${at}first.md`)).toBe(true)
            await backupSettled(repo)
            // written long after the folder came back, so only a live watch on it can tell
            writeFileSync(join(memory, 'second.md'), 'second\n')
            expect(await committed(repo, `${at}second.md`)).toBe(true)
            if (linked) expect(existsSync(join(memory, '.git'))).toBe(false)
        } finally {
            await server.stop(true)
            await backupSettled(repo)
        }
    }, 4 * WATCH_TIMEOUT_MS) // longer than its three waits, so a failed one says which
