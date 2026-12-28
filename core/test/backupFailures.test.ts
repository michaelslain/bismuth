import { tempDir } from './helpers'
import { describe, test, expect } from 'bun:test'
import { existsSync, mkdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { $ } from 'bun'
import { backupSettled, commitVault, ensureRepo, gitEnv, scheduleBackup } from '../src/backup'
import { readAppErrors } from '../src/appErrors'
import { STALE_LOCK_MS } from '../src/staleGitLock'

const logged = (vault: string) => readAppErrors({ vault: resolve(vault) })

const tracked = async (vault: string) =>
    (await $`git -C ${vault} ls-files`.env(gitEnv()).text()).split('\n').filter(Boolean).sort()

async function leaveLock(vault: string, ageMs: number, name = 'index.lock'): Promise<string> {
    await ensureRepo(vault)
    const lock = join(vault, '.git', name)
    writeFileSync(lock, '')
    const then = new Date(Date.now() - ageMs)
    utimesSync(lock, then, then)
    return lock
}

async function autosave(vault: string): Promise<boolean | null> {
    const prev = process.env.BISMUTH_BACKUP_DEBOUNCE_MS
    process.env.BISMUTH_BACKUP_DEBOUNCE_MS = '10'
    try {
        scheduleBackup(vault, () => 'snap')
        return await backupSettled(vault)
    } finally {
        if (prev === undefined) delete process.env.BISMUTH_BACKUP_DEBOUNCE_MS
        else process.env.BISMUTH_BACKUP_DEBOUNCE_MS = prev
    }
}

test('commits of one vault that start together take turns', async () => {
    const vault = tempDir('bismuth-bk-turns-')
    await ensureRepo(vault)
    for (let i = 0; i < 1500; i++) writeFileSync(join(vault, `n${i}.md`), `note ${i}\n`)
    const made = await Promise.all([1, 2, 3].map(i => commitVault(vault, `snap ${i}`)))
    expect(made).toEqual([true, false, false])
}, 30_000)

test('a folder with a repo and no commit is left out, the rest is snapshotted', async () => {
    const vault = tempDir('bismuth-bk-nested-')
    await $`git init -q ${join(vault, 'nested')}`.env(gitEnv()).quiet()
    writeFileSync(join(vault, 'nested', 'inside.md'), 'x\n')
    writeFileSync(join(vault, 'a.md'), 'one\n')
    expect(await commitVault(vault, 'snap 1')).toBe(true)
    expect(await tracked(vault)).toEqual(['a.md'])
    // nothing new: no commit, and no throw over the folder that stays untracked
    expect(await commitVault(vault, 'snap 2')).toBe(false)
    writeFileSync(join(vault, 'b.md'), 'two\n')
    expect(await commitVault(vault, 'snap 3')).toBe(true)
    expect(await tracked(vault)).toEqual(['a.md', 'b.md'])
    const entries = logged(vault)
    expect(entries.length).toBe(1)
    expect(entries[0]!.message).toContain('nested')
})

test('an old index.lock nothing holds is removed', async () => {
    const vault = tempDir('bismuth-bk-stale-')
    const lock = await leaveLock(vault, STALE_LOCK_MS + 60_000)
    writeFileSync(join(vault, 'a.md'), 'one\n')
    expect(await autosave(vault)).toBe(true)
    expect(existsSync(lock)).toBe(false)
    expect(logged(vault)).toEqual([])
})

test('an old HEAD.lock or branch lock nothing holds is removed', async () => {
    const vault = tempDir('bismuth-bk-refs-')
    await ensureRepo(vault)
    const branch = (await $`git -C ${vault} symbolic-ref HEAD`.env(gitEnv()).text()).trim()
    for (const name of ['HEAD.lock', `${branch}.lock`]) {
        // a fresh one may be another git's: it stays, and the commit is refused
        const lock = await leaveLock(vault, 0, name)
        writeFileSync(join(vault, 'a.md'), name)
        await expect(commitVault(vault, 'snap')).rejects.toThrow('.lock')
        expect(existsSync(lock)).toBe(true)
        await leaveLock(vault, STALE_LOCK_MS + 60_000, name)
        expect(await commitVault(vault, 'snap')).toBe(true)
        expect(existsSync(lock)).toBe(false)
    }
})

test('a fresh index.lock stays, and the failing autosave is recorded once', async () => {
    const vault = tempDir('bismuth-bk-fresh-')
    const lock = await leaveLock(vault, 0)
    writeFileSync(join(vault, 'a.md'), 'one\n')
    expect(await autosave(vault)).toBe(null)
    expect(await autosave(vault)).toBe(null)
    expect(existsSync(lock)).toBe(true)
    const entries = logged(vault)
    expect(entries.length).toBe(1)
    expect(entries[0]!.where).toBe('vault snapshot')
    expect(entries[0]!.message).toContain('index.lock')
})

test('an old index.lock stays while a git process works in the vault', async () => {
    const vault = tempDir('bismuth-bk-held-')
    const lock = await leaveLock(vault, STALE_LOCK_MS + 60_000)
    // waits on stdin until it is closed
    const holder = Bun.spawn(['git', '-C', vault, 'hash-object', '--stdin'], {
        env: gitEnv() as Record<string, string>,
        stdin: 'pipe',
        stdout: 'ignore',
    })
    try {
        await Bun.sleep(300)
        writeFileSync(join(vault, 'a.md'), 'one\n')
        await expect(commitVault(vault, 'snap')).rejects.toThrow('index.lock')
        expect(existsSync(lock)).toBe(true)
    } finally {
        holder.kill()
        await holder.exited
    }
})

describe.skipIf(process.platform === 'win32')('a named pipe in the place of a file git reads', () => {
    test('stops the snapshot with its name, in any folder of the vault', async () => {
        for (const rel of ['.gitignore', 'in/deep/.gitattributes', '.git/info/exclude']) {
            const vault = tempDir('bismuth-bk-pipe-')
            await ensureRepo(vault)
            mkdirSync(join(vault, 'in/deep'), { recursive: true })
            rmSync(join(vault, rel), { force: true })
            expect(Bun.spawnSync(['mkfifo', join(vault, rel)]).exitCode).toBe(0)
            await expect(commitVault(vault, 'snap')).rejects.toThrow(`${rel}" is a named pipe`)
        }
    })

    test('stops nothing where git does not look, nor does a link to an empty device', async () => {
        const vault = tempDir('bismuth-bk-pipe-')
        mkdirSync(join(vault, 'node_modules/p'), { recursive: true })
        writeFileSync(join(vault, '.gitignore'), 'node_modules\n')
        symlinkSync('/dev/null', join(vault, '.gitattributes'))
        expect(Bun.spawnSync(['mkfifo', join(vault, 'node_modules/p/.gitignore'), join(vault, 'pipe.md')]).exitCode).toBe(0)
        expect(await commitVault(vault, 'snap')).toBe(true)
        expect(await tracked(vault)).toEqual(['.gitattributes', '.gitignore'])
    })
})
