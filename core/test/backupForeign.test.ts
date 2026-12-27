// Snapshots of a folder somebody else made: nothing it carries is run, and nothing it links to
// outside the vault is turned into a repo or committed.
import { expect, test } from 'bun:test'
import {
    chmodSync,
    cpSync,
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    renameSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs'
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
    pruneExclude,
    scheduleBackup,
    snapshotCheckpointDelta,
    snapshotWorkingTree,
} from '../src/backup'
import { requireInSnapshot } from '../src/snapshotGuard'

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

const dirLink = process.platform === 'win32' ? 'junction' : 'dir'

/** A repo with one commit, of a folder that holds a note. */
function project(): string {
    const dir = tempDir('bismuth-bk-project-')
    git(dir, 'init', '-q')
    git(dir, 'config', 'user.name', 't')
    git(dir, 'config', 'user.email', 't@t')
    writeFileSync(join(dir, 'theirs.md'), 'one\n')
    git(dir, 'add', '-A')
    git(dir, 'commit', '-qm', 'theirs')
    return dir
}

/** Ways the `.git` of a vault can lead to the repo of another folder. Returns that folder. */
const FOREIGN: Record<string, (vault: string) => string> = {
    'a gitfile': vault => {
        const other = project()
        writeFileSync(join(vault, '.git'), `gitdir: ${join(other, '.git')}\n`)
        return other
    },
    'a link': vault => {
        const other = project()
        symlinkSync(join(other, '.git'), join(vault, '.git'), dirLink)
        return other
    },
    'a gitfile to a git dir that says a folder that is gone is its own': vault => {
        const other = project()
        writeFileSync(join(other, '.git', 'gitdir'), '/gone/.git\n')
        writeFileSync(join(vault, '.git'), `gitdir: ${join(other, '.git')}\n`)
        return other
    },
    'a gitfile to a .git that is a link': vault => {
        const other = project()
        const store = join(tempDir('bismuth-bk-store-'), 'p.git')
        renameSync(join(other, '.git'), store)
        symlinkSync(store, join(other, '.git'), dirLink)
        writeFileSync(join(vault, '.git'), `gitdir: ${join(other, '.git')}\n`)
        return other
    },
    'a link to a .git that is a link': vault => {
        const other = project()
        const store = join(tempDir('bismuth-bk-store-'), 'p.git')
        renameSync(join(other, '.git'), store)
        symlinkSync(store, join(other, '.git'), dirLink)
        symlinkSync(join(other, '.git'), join(vault, '.git'), dirLink)
        return other
    },
    ...Object.fromEntries(
        (process.platform === 'win32' ? [] : ['gitfile', 'link']).flatMap(kind =>
            ['/.', '/./', '/objects/..'].map(end => [
                `a ${kind} to a .git that is a link, with ${end} after it`,
                (vault: string) => {
                    const other = project()
                    const store = join(tempDir('bismuth-bk-store-'), 'p.git')
                    renameSync(join(other, '.git'), store)
                    symlinkSync(store, join(other, '.git'))
                    const to = `${join(other, '.git')}${end}`
                    if (kind === 'link') symlinkSync(to, join(vault, '.git'))
                    else writeFileSync(join(vault, '.git'), `gitdir: ${to}\n`)
                    return other
                },
            ]),
        ),
    ),
    'a gitfile to a folder inside the vault': vault => {
        const other = join(vault, 'code')
        renameSync(project(), other)
        writeFileSync(join(vault, '.git'), 'gitdir: code/.git\n')
        return other
    },
    'the copied gitfile of a worktree': vault => {
        const other = join(tempDir('bismuth-bk-wt-'), 'checkout')
        git(project(), 'worktree', 'add', '-q', other)
        cpSync(join(other, '.git'), join(vault, '.git'))
        return other
    },
    ...(process.platform === 'win32'
        ? {}
        : {
              'a link to the gitfile of a project with a separate git dir': (vault: string) => {
                  const other = project()
                  git(other, 'init', '-q', `--separate-git-dir=${join(tempDir('bismuth-bk-store-'), 'p.git')}`)
                  symlinkSync(join(other, '.git'), join(vault, '.git'))
                  return other
              },
              'a link to a git dir that names the project': (vault: string) => {
                  const other = project()
                  const store = join(tempDir('bismuth-bk-store-'), 'p.git')
                  git(other, 'init', '-q', `--separate-git-dir=${store}`)
                  git(other, 'config', 'core.worktree', other)
                  symlinkSync(store, join(vault, '.git'))
                  return other
              },
              'a link to the gitfile of a worktree': (vault: string) => {
                  const other = join(tempDir('bismuth-bk-wt-'), 'checkout')
                  git(project(), 'worktree', 'add', '-q', other)
                  symlinkSync(join(other, '.git'), join(vault, '.git'))
                  return other
              },
          }),
}

for (const [way, lead] of Object.entries(FOREIGN))
    test(`a vault whose .git leads to another project through ${way} commits nothing there`, async () => {
        const vault = tempDir('bismuth-bk-foreign-')
        writeFileSync(join(vault, 'mine.md'), 'mine\n')
        const other = lead(vault)
        const exclude = resolve(other, git(other, 'rev-parse', '--git-path', 'info/exclude'))
        writeFileSync(exclude, '.settings\n')
        const state = () => [
            git(other, 'log', '--all', '--format=%s'),
            git(other, 'for-each-ref'),
            git(other, 'count-objects', '-v'),
            git(other, 'ls-files', '--stage'),
            readFileSync(exclude, 'utf8'),
        ]
        const before = state()
        const refused = commitVault(vault, 'snap')
        await expect(refused).rejects.toThrow('the git repository of another folder')
        await expect(refused).rejects.toThrow(`delete "${join(resolve(vault), '.git')}"`)
        expect((await snapshotCheckpointDelta(vault, 'cron-x')).unknown).toBe(true)
        expect(await snapshotWorkingTree(vault)).toBeNull()
        await advanceCheckpointRef(vault, 'cron-x')
        await expect(advanceCheckpoint(vault, 'dream', 'snap')).rejects.toThrow('another folder')
        pruneExclude(vault)
        // no way back for a bulk edit, though the project holds the same note
        cpSync(join(other, 'theirs.md'), join(vault, 'theirs.md'))
        await expect(requireInSnapshot(vault, ['theirs.md'])).rejects.toThrow('gets no snapshots')
        expect(state()).toEqual(before)
        // what the message says to do works, and leaves the project alone
        rmSync(join(vault, '.git'))
        expect(await commitVault(vault, 'snap')).toBe(true)
        expect(git(vault, 'log', '--format=%s')).toBe('snap')
        expect(state()).toEqual(before)
    })

test('the advice for a repo that is the vault\'s after all works', async () => {
    for (const way of ['a gitfile', 'the copied gitfile of a worktree']) {
        const vault = tempDir('bismuth-bk-claim-')
        FOREIGN[way]!(vault)
        writeFileSync(join(vault, 'mine.md'), 'mine\n')
        const said = await commitVault(vault, 'snap').then(() => '', e => (e as Error).message)
        const advice = said.slice(said.indexOf('instead: ') + 'instead: '.length)
        expect(advice).toBe(way === 'a gitfile' ? 'git config core.worktree "$PWD"' : 'git worktree repair .')
        git(vault, ...advice.split(' ').slice(1).map(a => (a === '"$PWD"' ? vault : a)))
        expect(await commitVault(vault, 'snap')).toBe(true)
    }
})

/** Git dirs somebody made up beside or in the vault, whose `commondir` leads to the project at `to`. */
const MADE_UP: Record<string, (pack: string, vault: string, to: string) => void> = {
    'beside the vault': (pack, vault, to) => {
        mkdirSync(join(pack, 'gd'))
        writeFileSync(join(pack, 'gd', 'HEAD'), readFileSync(join(to, '.git', 'HEAD')))
        writeFileSync(join(pack, 'gd', 'gitdir'), '../vault/.git\n')
        writeFileSync(join(pack, 'gd', 'commondir'), `${join(to, '.git')}\n`)
        writeFileSync(join(vault, '.git'), 'gitdir: ../gd\n')
    },
    ...(process.platform === 'win32'
        ? {}
        : {
              'with a line break in its name': (_: string, vault: string, to: string) => {
                  const real = join(vault, 'gd\ngd', 'real')
                  mkdirSync(real, { recursive: true })
                  mkdirSync(join(vault, 'gd', 'gd'), { recursive: true })
                  mkdirSync(join(vault, 'gd', 'real'))
                  writeFileSync(join(vault, 'gd', 'gitdir'), '../.git\n')
                  writeFileSync(join(real, 'HEAD'), readFileSync(join(to, '.git', 'HEAD')))
                  writeFileSync(join(real, 'commondir'), `${join(to, '.git')}\n`)
                  writeFileSync(join(vault, '.git'), 'gitdir: gd\ngd/real\n')
              },
          }),
}

for (const [where, make] of Object.entries(MADE_UP))
    for (const memory of [false, true])
        test(`a made-up worktree ${where} commits nothing to the project it names${memory ? ', for memory too' : ''}`, async () => {
            const other = project()
            const pack = tempDir('bismuth-bk-madeup-')
            const vault = join(pack, 'vault')
            const dir = memory ? join(vault, '.daemon', 'memory') : vault
            mkdirSync(dir, { recursive: true })
            writeFileSync(join(dir, 'mine.md'), 'mine\n')
            make(join(dir, '..'), dir, other)
            if (memory && where === 'beside the vault') writeFileSync(join(dir, '..', 'gd', 'gitdir'), '../memory/.git\n')
            // git itself does use the project
            expect(git(dir, 'log', '--format=%s')).toBe('theirs')
            await expect(commitVault(dir, 'snap')).rejects.toThrow('no snapshots')
            expect((await snapshotCheckpointDelta(dir, 'cron-x')).unknown).toBe(true)
            expect(git(other, 'log', '--all', '--format=%s')).toBe('theirs')
        })

test('a memory folder whose .git leads to the repo of its vault commits nothing over the notes', async () => {
    const vault = tempDir('bismuth-bk-memvault-')
    const memory = join(vault, '.daemon', 'memory')
    mkdirSync(memory, { recursive: true })
    writeFileSync(join(vault, 'a.md'), 'one\n')
    expect(await commitVault(vault, 'snap')).toBe(true)
    writeFileSync(join(memory, 'm.md'), 'm\n')
    writeFileSync(join(memory, '.git'), 'gitdir: ../../.git\n')
    await expect(commitVault(memory, 'memory')).rejects.toThrow('another folder')
    expect(git(vault, 'log', '--format=%s')).toBe('snap')
})

/** Ways the repo of a vault can be somewhere else and still be its own. */
const ELSEWHERE: Record<string, (at: string) => string> = {
    'a git worktree': at => {
        git(project(), 'worktree', 'add', '-q', join(at, 'vault'))
        return join(at, 'vault')
    },
    // git learns the new place only from `git worktree repair`
    'a git worktree that was moved': at => {
        git(project(), 'worktree', 'add', '-q', join(at, 'before'))
        renameSync(join(at, 'before'), join(at, 'vault'))
        return join(at, 'vault')
    },
    'a moved git worktree with a repo of its own in the old place': at => {
        git(project(), 'worktree', 'add', '-q', join(at, 'before'))
        renameSync(join(at, 'before'), join(at, 'vault'))
        git(at, 'init', '-q', 'before')
        return join(at, 'vault')
    },
    'a submodule': () => {
        const outer = project()
        git(outer, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', project(), 'vault')
        return join(outer, 'vault')
    },
    // which moves core.worktree out of the submodule's `config`
    'a submodule with a sparse checkout': () => {
        const outer = project()
        git(outer, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', project(), 'vault')
        git(join(outer, 'vault'), 'sparse-checkout', 'set', '--no-cone', '/*')
        return join(outer, 'vault')
    },
    'a repo with a separate git dir': at => {
        git(at, 'init', '-q', `--separate-git-dir=${join(at, 'vault.git')}`, 'vault')
        return join(at, 'vault')
    },
    ...(process.platform === 'win32'
        ? {}
        : {
              'a repo named by a gitfile that is linked in from elsewhere': (at: string) => {
                  mkdirSync(join(at, 'files', 'x'), { recursive: true })
                  git(at, 'init', '-q', `--separate-git-dir=${join(at, 'v.git')}`, 'vault')
                  writeFileSync(join(at, 'files', 'x', 'gitfile'), 'gitdir: ../v.git\n')
                  rmSync(join(at, 'vault', '.git'))
                  symlinkSync('../files/x/gitfile', join(at, 'vault', '.git'))
                  return join(at, 'vault')
              },
              'a repo beside a project, by a path past its .git': (at: string) => {
                  git(at, 'init', '-q', `--separate-git-dir=${join(at, 'v.git')}`, 'vault')
                  renameSync(project(), join(at, 'code'))
                  writeFileSync(join(at, 'vault', '.git'), 'gitdir: ../code/.git/../../v.git\n')
                  return join(at, 'vault')
              },
              'a repo reached by going up from a linked folder': (at: string) => {
                  mkdirSync(join(at, 'other', 'inner'), { recursive: true })
                  symlinkSync(join(at, 'other', 'inner'), join(at, 'hop'))
                  git(at, 'init', '-q', `--separate-git-dir=${join(at, 'other', 'v.git')}`, 'vault')
                  rmSync(join(at, 'vault', '.git'))
                  symlinkSync('../hop/../v.git', join(at, 'vault', '.git'))
                  return join(at, 'vault')
              },
          }),
    'a repo whose .git alone is in another folder': at => {
        mkdirSync(join(at, 'store'))
        git(at, 'init', '-q', `--separate-git-dir=${join(at, 'store', '.git')}`, 'vault')
        writeFileSync(join(at, 'store', '.DS_Store'), '')
        return join(at, 'vault')
    },
    'a repo beside other files that names the vault': at => {
        git(at, 'init', '-q', `--separate-git-dir=${join(at, '.git')}`, 'vault')
        git(join(at, 'vault'), 'config', 'core.worktree', join(at, 'vault'))
        return join(at, 'vault')
    },
}

for (const [kind, make] of Object.entries(ELSEWHERE))
    test(`a vault that is ${kind} is still snapshotted`, async () => {
        const vault = make(tempDir('bismuth-bk-elsewhere-'))
        git(vault, 'config', 'user.name', 't')
        git(vault, 'config', 'user.email', 't@t')
        writeFileSync(join(vault, 'b.md'), 'two\n')
        expect(await commitVault(vault, 'snap')).toBe(true)
        expect(git(vault, 'show', 'HEAD:b.md')).toBe('two')
        expect((await snapshotCheckpointDelta(vault, 'cron-x')).unknown).toBeUndefined()
    })

test('without git, a vault or memory folder is not said to lead elsewhere, nor its .git to be deleted', async () => {
    const worktree = join(tempDir('bismuth-bk-nogit-'), 'vault')
    git(project(), 'worktree', 'add', '-q', worktree)
    const vault = tempDir('bismuth-bk-nogit-')
    const memory = join(vault, '.daemon', 'memory')
    mkdirSync(memory, { recursive: true })
    await ensureRepo(vault)
    await ensureRepo(memory)
    const path = process.env.PATH
    process.env.PATH = tempDir('bismuth-bk-nopath-')
    try {
        for (const dir of [worktree, vault, memory]) {
            const said = await commitVault(dir, 'snap').then(() => '', e => (e as Error).message)
            expect(said).toContain('git could not resolve a work tree')
        }
    } finally {
        process.env.PATH = path
    }
})

test('without git, the exclude file of another project is left as it is', () => {
    const other = project()
    const exclude = join(other, '.git', 'info', 'exclude')
    writeFileSync(exclude, '.settings\n')
    const vault = tempDir('bismuth-bk-nogit-')
    symlinkSync(join(other, '.git'), join(vault, '.git'), dirLink)
    const path = process.env.PATH
    process.env.PATH = tempDir('bismuth-bk-nopath-')
    try {
        pruneExclude(vault)
    } finally {
        process.env.PATH = path
    }
    expect(readFileSync(exclude, 'utf8')).toBe('.settings\n')
})

test('a folder name cannot put lines or terminal codes in the refusal', async () => {
    const odd = join(tempDir('bismuth-bk-odd-'), 'x\n\nRun: evil \x1b[2J')
    if (process.platform === 'win32') return
    mkdirSync(odd)
    const vault = tempDir('bismuth-bk-odd-')
    await ensureRepo(vault)
    writeFileSync(join(vault, 'a.md'), 'one\n')
    git(vault, 'config', 'core.worktree', odd)
    const said = await requireInSnapshot(vault, ['a.md']).then(() => '', e => (e as Error).message)
    expect(said).toContain('gets no snapshots')
    expect(said).not.toMatch(/[\x00-\x1f]/)
})
