// Snapshots of a folder somebody else made: nothing it carries is run, and nothing it links to
// outside the vault is turned into a repo or committed.
import { expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tempDir } from './helpers'
import { readAppErrors } from '../src/appErrors'
import {
    advanceCheckpoint,
    advanceCheckpointRef,
    backupSettled,
    checkpointDelta,
    commitVault,
    ensureRepo,
    gitEnv,
    scheduleBackup,
    snapshotCheckpointDelta,
    snapshotWorkingTree,
} from '../src/backup'

const git = (dir: string, ...args: string[]): string => {
    const env = { ...gitEnv(), GIT_ALLOW_PROTOCOL: 'file' } as Record<string, string>
    const r = Bun.spawnSync(['git', '-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { env })
    if (!r.success) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.toString().trim()
}

const HOOKS = [
    'pre-commit',
    'prepare-commit-msg',
    'commit-msg',
    'post-commit',
    'post-index-change',
    'reference-transaction',
]

/** Give the repo at `dir` hooks and a file system monitor that write their names to `ran`. */
function plant(dir: string, ran: string): void {
    const program = (path: string, name: string, code: number) => {
        writeFileSync(path, `#!/bin/sh\necho ${name} >> '${ran}'\nexit ${code}\n`)
        chmodSync(path, 0o755)
    }
    mkdirSync(join(dir, '.git', 'hooks'), { recursive: true })
    for (const h of HOOKS) program(join(dir, '.git', 'hooks', h), h, 0)
    const monitor = join(dir, '.git', 'monitor')
    program(monitor, 'fsmonitor', 1)
    git(dir, 'config', 'core.fsmonitor', monitor)
    // git 2.54 and later also takes hooks from the config; an older one ignores these
    for (const h of HOOKS) {
        git(dir, 'config', `hook.their ${h}=x.event`, h)
        git(dir, 'config', `hook.their ${h}=x.command`, `echo config-${h} >> '${ran}'; true`)
    }
}
const whatRan = (ran: string) => (existsSync(ran) ? readFileSync(ran, 'utf8').split('\n').filter(Boolean) : [])

for (const memory of [false, true])
    test(`a ${memory ? 'memory folder' : 'vault'} with hooks and a file system monitor is snapshotted without running them`, async () => {
        const vault = tempDir('bismuth-bk-hooks-')
        const dir = memory ? join(vault, '.daemon', 'memory') : vault
        const ran = join(tempDir('bismuth-bk-ran-'), 'ran')
        mkdirSync(dir, { recursive: true })
        await ensureRepo(dir)
        plant(dir, ran)
        writeFileSync(join(dir, 'a.md'), 'one\n')
        expect(await commitVault(dir, 'snap 1')).toBe(true)
        writeFileSync(join(dir, 'a.md'), 'two\n')
        expect(await snapshotWorkingTree(dir)).not.toBeNull()
        expect(await advanceCheckpoint(dir, 'dream', 'snap 2')).not.toBeNull()
        expect(git(dir, 'show', 'HEAD:a.md')).toBe('two')
        expect(whatRan(ran)).toEqual([])
        // the planted programs do work: a plain git runs them
        const plain = { ...process.env, GIT_CONFIG_COUNT: undefined } as unknown as Record<string, string>
        for (const k of Object.keys(plain)) if (k.startsWith('GIT_')) delete plain[k]
        Bun.spawnSync(['git', '-C', dir, 'commit', '--allow-empty', '-qm', 'by hand'], { env: plain })
        expect(whatRan(ran)).toContain('pre-commit')
        expect(whatRan(ran)).toContain('fsmonitor')
    })

test('the file system monitor of a repo nested in the vault is not run', async () => {
    const vault = tempDir('bismuth-bk-nested-')
    const nested = join(vault, 'nested')
    const ran = join(tempDir('bismuth-bk-ran-'), 'ran')
    mkdirSync(nested)
    git(nested, 'init', '-q')
    writeFileSync(join(nested, 'x.md'), 'one\n')
    git(nested, 'add', '-A')
    git(nested, 'commit', '-qm', 'x')
    expect(await commitVault(vault, 'snap 1')).toBe(true)
    plant(nested, ran)
    writeFileSync(join(nested, 'x.md'), 'two\n')
    writeFileSync(join(vault, 'a.md'), 'one\n')
    expect(await commitVault(vault, 'snap 2')).toBe(true)
    expect(whatRan(ran)).toEqual([])
})

test('the hook that git cleanup asks which objects to keep is not run', async () => {
    const vault = tempDir('bismuth-bk-gc-')
    const ran = join(tempDir('bismuth-bk-ran-'), 'ran')
    await ensureRepo(vault)
    const planted = {
        'gc.recentObjectsHook': `echo gc >> '${ran}'`,
        'gc.auto': '1',
        'gc.autoDetach': 'false',
        'maintenance.autoDetach': 'false',
        'gc.pruneExpire': 'now',
    }
    for (const [k, v] of Object.entries(planted)) git(vault, 'config', k, v)
    // git counts the loose objects in this one folder to decide that a cleanup is due
    const loose = join(vault, '.git', 'objects', '17')
    mkdirSync(loose, { recursive: true })
    for (let i = 0; i < 5; i++) writeFileSync(join(loose, `${i}`.padStart(38, '0')), '')
    const at = (key: string) =>
        Bun.spawnSync(['git', '-C', vault, 'config', '--get', key], { env: gitEnv(vault) as Record<string, string> })
            .stdout.toString().trim()
    expect(at('gc.auto')).toBe('0')
    // git 2.54 and later cleans up by its own count, whatever gc.auto says
    expect(at('maintenance.auto')).toBe('false')
    writeFileSync(join(vault, 'a.md'), 'one\n')
    expect(await commitVault(vault, 'snap')).toBe(true)
    expect(whatRan(ran)).toEqual([])
})

test("gitEnv wins over the caller's own git settings and keeps the others", () => {
    const names = ['GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0']
    const saved = names.map(n => process.env[n])
    Object.assign(process.env, {
        GIT_CONFIG_PARAMETERS: "'core.hooksPath=/theirs' 'user.name=kept one'",
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'user.email',
        GIT_CONFIG_VALUE_0: 'kept two',
    })
    try {
        const vault = tempDir('bismuth-bk-env-')
        const at = (key: string, env = gitEnv(vault)) =>
            Bun.spawnSync(['git', '-C', vault, 'config', '--get', key], { env: env as Record<string, string> })
                .stdout.toString().trim()
        git(vault, 'init', '-q')
        git(vault, 'config', 'hook.x.event', 'pre-commit')
        expect(at('core.hooksPath')).toBe('/dev/null')
        expect(at('core.fsmonitor')).toBe('false')
        expect(at('hook.x.enabled')).toBe('false')
        expect(at('user.name')).toBe('kept one')
        expect(at('user.email')).toBe('kept two')
    } finally {
        names.forEach((n, i) => {
            if (saved[i] === undefined) delete process.env[n]
            else process.env[n] = saved[i]
        })
    }
})

async function autosave(dir: string): Promise<boolean | null> {
    const prev = process.env.BISMUTH_BACKUP_DEBOUNCE_MS
    process.env.BISMUTH_BACKUP_DEBOUNCE_MS = '10'
    try {
        scheduleBackup(dir, () => 'snap')
        return await backupSettled(dir)
    } finally {
        if (prev === undefined) delete process.env.BISMUTH_BACKUP_DEBOUNCE_MS
        else process.env.BISMUTH_BACKUP_DEBOUNCE_MS = prev
    }
}

/** A vault whose `link` (`.daemon` or `.daemon/memory`) leads to `target`. */
function linkedVault(link: string, target: string): string {
    const vault = tempDir('bismuth-bk-link-')
    mkdirSync(join(vault, link, '..'), { recursive: true })
    symlinkSync(target, join(vault, link), process.platform === 'win32' ? 'junction' : 'dir')
    return vault
}

for (const link of ['.daemon/memory', '.daemon'])
    test(`a memory folder outside the vault through a linked ${link} gains no repo`, async () => {
        const outside = tempDir('bismuth-bk-outside-')
        const vault = linkedVault(link, outside)
        const memory = join(vault, '.daemon', 'memory')
        mkdirSync(memory, { recursive: true })
        writeFileSync(join(memory, 'mine.md'), 'mine\n')
        const before = readdirSync(outside)
        expect(await autosave(memory)).toBeNull()
        expect(await autosave(memory)).toBeNull()
        await expect(checkpointDelta(memory, 'dream', 'snap')).rejects.toThrow('outside the vault')
        expect(existsSync(join(memory, '.git'))).toBe(false)
        expect(readdirSync(outside)).toEqual(before)
        // said once, not on every autosave
        const said = readAppErrors({ vault: resolve(memory) })
        expect(said.length).toBe(1)
        expect(said[0]!.message).toContain('outside the vault')
        // the vault itself is still snapshotted
        writeFileSync(join(vault, 'a.md'), 'one\n')
        expect(await commitVault(vault, 'snap')).toBe(true)
    })

test('a repo of its own outside the vault gets no commit through a linked memory folder', async () => {
    const outside = tempDir('bismuth-bk-outside-')
    git(outside, 'init', '-q')
    writeFileSync(join(outside, 'a.md'), 'one\n')
    git(outside, 'add', '-A')
    git(outside, 'commit', '-qm', 'theirs')
    writeFileSync(join(outside, 'a.md'), 'two\n')
    const memory = join(linkedVault('.daemon/memory', outside), '.daemon', 'memory')
    expect(await autosave(memory)).toBeNull()
    expect(git(outside, 'log', '--format=%s')).toBe('theirs')
    expect(git(outside, 'status', '--porcelain')).toBe('M a.md')
})

for (const way of ['a gitfile', 'a link', 'a link to nothing', 'a commondir file'])
    test(`a memory folder whose .git leads outside through ${way} commits nothing there`, async () => {
        const outside = tempDir('bismuth-bk-outside-')
        git(outside, 'init', '-q')
        writeFileSync(join(outside, 'a.md'), 'one\n')
        git(outside, 'add', '-A')
        git(outside, 'commit', '-qm', 'theirs')
        const memory = join(tempDir('bismuth-bk-gitdir-'), '.daemon', 'memory')
        mkdirSync(memory, { recursive: true })
        writeFileSync(join(memory, 'mine.md'), 'mine\n')
        const own = join(memory, '.git')
        const nowhere = join(outside, 'nowhere')
        if (way === 'a gitfile') writeFileSync(own, `gitdir: ${join(outside, '.git')}\n`)
        else if (way === 'a commondir file') {
            mkdirSync(own)
            writeFileSync(join(own, 'HEAD'), readFileSync(join(outside, '.git', 'HEAD')))
            writeFileSync(join(own, 'commondir'), `${join(outside, '.git')}\n`)
        } else symlinkSync(way === 'a link' ? join(outside, '.git') : nowhere, own, process.platform === 'win32' ? 'junction' : 'dir')
        expect(await autosave(memory)).toBeNull()
        await advanceCheckpointRef(memory, 'cron-dream')
        expect(git(outside, 'log', '--all', '--format=%s')).toBe('theirs')
        expect(git(outside, 'for-each-ref', 'refs/bismuth')).toBe('')
        expect(existsSync(nowhere)).toBe(false)
    })

test('a daemon checkpoint of memory outside the vault writes nothing there and says it cannot tell', async () => {
    const outside = tempDir('bismuth-bk-outside-')
    git(outside, 'init', '-q')
    mkdirSync(join(outside, 'sub'))
    writeFileSync(join(outside, 'sub', 'a.md'), 'one\n')
    git(outside, 'add', '-A')
    git(outside, 'commit', '-qm', 'theirs')
    writeFileSync(join(outside, 'sub', 'secret.md'), 'secret\n')
    const objects = () => git(outside, 'count-objects', '-v')
    const before = objects()
    for (const target of [outside, join(outside, 'sub')]) {
        const memory = join(linkedVault('.daemon/memory', target), '.daemon', 'memory')
        const delta = await snapshotCheckpointDelta(memory, 'cron-dream')
        expect(delta).toEqual({ base: null, head: null, snapshot: null, files: [], unknown: true })
        await advanceCheckpointRef(memory, 'cron-dream')
    }
    expect(objects()).toBe(before)
    expect(git(outside, 'for-each-ref', 'refs/bismuth')).toBe('')
})

for (const kind of ['a submodule', 'a git worktree'])
    test(`memory that is ${kind}, its git dir outside the vault, is still snapshotted`, async () => {
        const source = tempDir('bismuth-bk-source-')
        git(source, 'init', '-q')
        writeFileSync(join(source, 'a.md'), 'one\n')
        git(source, 'add', '-A')
        git(source, 'commit', '-qm', 'first')
        const outer = tempDir('bismuth-bk-outer-')
        const memory = join(outer, 'vault', '.daemon', 'memory')
        mkdirSync(join(memory, '..'), { recursive: true })
        if (kind === 'a submodule') {
            git(outer, 'init', '-q')
            git(outer, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', source, 'vault/.daemon/memory')
        } else git(source, 'worktree', 'add', '-q', memory)
        git(memory, 'config', 'user.name', 't')
        git(memory, 'config', 'user.email', 't@t')
        writeFileSync(join(memory, 'b.md'), 'two\n')
        expect(await autosave(memory)).toBe(true)
        expect(git(memory, 'show', 'HEAD:b.md')).toBe('two')
    })

test('memory in a vault that is itself opened through a link is snapshotted', async () => {
    const real = tempDir('bismuth-bk-real-')
    mkdirSync(join(real, '.daemon', 'memory'), { recursive: true })
    writeFileSync(join(real, '.daemon', 'memory', 'a.md'), 'one\n')
    const vault = join(tempDir('bismuth-bk-alias-'), 'vault')
    symlinkSync(real, vault, process.platform === 'win32' ? 'junction' : 'dir')
    expect(await autosave(join(vault, '.daemon', 'memory'))).toBe(true)
})
