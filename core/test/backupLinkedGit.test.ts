// The rules that keep the daemon's runtime files out of snapshots, in a vault whose `.git` is a file
// (a git worktree, a submodule, a separate git dir): they go where git reads them, and what a person
// wrote in that file stays.
import { afterEach, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tempDir } from './helpers'
import { commitVault, ensureRepo, gitEnv, pruneExclude, staleExcludeLines } from '../src/backup'
import { personalGit, restoreGit } from './support/personalGit'

const posixOnly = process.platform === 'win32' ? test.skip : test
afterEach(restoreGit)

const git = (dir: string, ...args: string[]): string => {
    const env = { ...gitEnv(), GIT_ALLOW_PROTOCOL: 'file' } as Record<string, string>
    const r = Bun.spawnSync(['git', '-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { env })
    if (!r.success) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.toString().trim()
}

const put = (dir: string, files: string[]) => {
    for (const f of files) {
        mkdirSync(join(dir, f, '..'), { recursive: true })
        writeFileSync(join(dir, f), `${f}\n`)
    }
}
const KEPT = ['.daemon/crons/dream.md', '.daemon/identity.md', '.settings', 'note.md']
const RUNTIME = ['.daemon/daemon.pid', '.daemon/session-id', '.daemon/logs/a.jsonl', '.daemon/crons/.running.json']

/** A repo with one commit. */
function source(): string {
    const dir = tempDir('bismuth-linked-src-')
    git(dir, 'init', '-q')
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'first')
    return dir
}

const KINDS: Record<string, () => string> = {
    'a git worktree': () => {
        const vault = join(tempDir('bismuth-linked-wt-'), 'my vault é')
        git(source(), 'worktree', 'add', '-q', '-b', 'vault', vault)
        return vault
    },
    'a submodule': () => {
        const outer = tempDir('bismuth-linked-outer-')
        git(outer, 'init', '-q')
        git(outer, 'submodule', '--quiet', 'add', source(), 'vault')
        return join(outer, 'vault')
    },
    'a separate git dir': () => {
        const vault = tempDir('bismuth-linked-sep-')
        git(vault, 'init', '-q', '--separate-git-dir', join(tempDir('bismuth-linked-gitdir-'), 'repo.git'))
        return vault
    },
}
const excludeOf = (vault: string) => resolve(vault, git(vault, 'rev-parse', '--git-path', 'info/exclude'))

for (const [kind, make] of Object.entries(KINDS))
    test(`a vault that is ${kind}: runtime files stay out of its snapshots`, async () => {
        personalGit()
        const vault = make()
        expect(statSync(join(vault, '.git')).isFile()).toBe(true)
        put(vault, [...KEPT, ...RUNTIME])
        const exclude = excludeOf(vault)
        mkdirSync(join(exclude, '..'), { recursive: true })
        writeFileSync(exclude, '# mine\nscratch/\n')
        put(vault, ['scratch/x.md'])
        expect(await commitVault(vault, 'snap')).toBe(true)
        expect(git(vault, 'ls-files').split('\n').sort()).toEqual(KEPT)
        const rules = readFileSync(exclude, 'utf8')
        expect(rules).toMatch(/^# Bismuth: .*\n\.daemon\/\*\n[^]*\n# end of .*\n# mine\nscratch\/\n$/)
        await ensureRepo(vault)
        expect(readFileSync(exclude, 'utf8')).toBe(rules)
    })

for (const [kind, make] of Object.entries(KINDS))
    test(`the person's own rules win in ${kind}, and none are dropped or added without a .daemon`, async () => {
        personalGit()
        const vault = make()
        const exclude = excludeOf(vault)
        const mine = '.settings\n.daemon/*\nsettings.yaml\n'
        mkdirSync(join(exclude, '..'), { recursive: true })
        writeFileSync(exclude, mine)
        put(vault, ['note.md', '.settings'])
        await commitVault(vault, 'snap 1')
        expect(readFileSync(exclude, 'utf8')).toBe(mine)
        put(vault, [...KEPT, ...RUNTIME])
        await commitVault(vault, 'snap 2')
        expect(readFileSync(exclude, 'utf8')).toEndWith(`\n${mine}`)
        expect(git(vault, 'ls-files')).toBe('note.md')
        expect(staleExcludeLines(vault)).toEqual([])
        pruneExclude(vault)
        expect(readFileSync(exclude, 'utf8')).toEndWith(`\n${mine}`)
    })

test('an older block is replaced, not doubled', async () => {
    personalGit()
    const vault = KINDS['a separate git dir']!()
    put(vault, RUNTIME)
    await ensureRepo(vault)
    const exclude = excludeOf(vault)
    const full = readFileSync(exclude, 'utf8')
    writeFileSync(exclude, `above/\n${full.replace('!.daemon/PAGES.md\n', '').replaceAll('\n', '\r\n')}`)
    await ensureRepo(vault)
    const now = readFileSync(exclude, 'utf8')
    expect(now.split('# Bismuth: ').length).toBe(2)
    expect(now).toContain('\n!.daemon/PAGES.md\n')
    expect(now).toContain('\nabove/\n')
    writeFileSync(exclude, now.replace('# end of', 'private/\n# end of'))
    await ensureRepo(vault)
    const moved = readFileSync(exclude, 'utf8')
    expect(moved.indexOf('private/')).toBeGreaterThan(moved.indexOf('# end of'))
})

test('a byte order mark stays first, so the first rule still holds', async () => {
    personalGit()
    const vault = KINDS['a separate git dir']!()
    writeFileSync(excludeOf(vault), '\ufeffprivate/\n')
    put(vault, ['note.md', 'private/x.md', ...RUNTIME])
    await commitVault(vault, 'snap 1')
    expect(git(vault, 'ls-files')).toBe('note.md')
    const once = readFileSync(excludeOf(vault), 'utf8')
    await ensureRepo(vault)
    expect(readFileSync(excludeOf(vault), 'utf8')).toBe(once)
})

posixOnly('a git folder whose name ends in a space is the one written to', async () => {
    personalGit()
    const outside = tempDir('bismuth-linked-outside-')
    const vault = tempDir('bismuth-linked-space-')
    git(vault, 'init', '-q')
    renameSync(join(vault, '.git'), join(vault, 'repo '))
    writeFileSync(join(vault, '.git'), 'gitdir: repo \n')
    symlinkSync(outside, join(vault, 'repo'))
    put(vault, RUNTIME)
    await ensureRepo(vault)
    expect(readdirSync(outside)).toEqual([])
    expect(readFileSync(join(vault, 'repo ', 'info', 'exclude'), 'utf8')).toContain('.daemon/*')
})

test('an ordinary vault reads the rule behind a byte order mark, and keeps the mark', async () => {
    personalGit()
    const vault = tempDir('bismuth-linked-plain-')
    put(vault, [...KEPT, ...RUNTIME])
    await ensureRepo(vault)
    const exclude = join(vault, '.git', 'info', 'exclude')
    const rules = readFileSync(exclude, 'utf8').slice(readFileSync(exclude, 'utf8').indexOf('.daemon/*'))
    writeFileSync(exclude, `\ufeff${rules}`)
    await commitVault(vault, 'snap')
    expect(readFileSync(exclude, 'utf8')).toBe(`\ufeff${rules}`)
    expect(git(vault, 'ls-files').split('\n').sort()).toEqual(KEPT)
    writeFileSync(exclude, '\ufeffsettings.yaml\nmine\n')
    expect(staleExcludeLines(vault)).toEqual(['settings.yaml'])
    pruneExclude(vault)
    expect(readFileSync(exclude, 'utf8')).toBe('\ufeffmine\n')
})

test('a folder that is no repo, or whose .git file leads nowhere, never reaches the repo around it', () => {
    const outer = source()
    const exclude = join(outer, '.git', 'info', 'exclude')
    writeFileSync(exclude, 'settings.yaml\n')
    const vault = join(outer, 'vault')
    mkdirSync(join(vault, '.daemon'), { recursive: true })
    const untouched = () => {
        expect(staleExcludeLines(vault)).toEqual([])
        pruneExclude(vault)
        expect(readFileSync(exclude, 'utf8')).toBe('settings.yaml\n')
    }
    untouched()
    writeFileSync(join(vault, '.git'), 'gitdir: /nowhere/at/all\n')
    untouched()
    rmSync(join(vault, '.git'))
    mkdirSync(join(vault, '.git')) // a broken repo, which git would pass by
    untouched()
    if (process.platform === 'win32') return
    rmSync(join(vault, '.git'), { recursive: true })
    mkdirSync(join(vault, 'x'))
    writeFileSync(join(vault, 'x', 'commondir'), '../..\n')
    symlinkSync('x', join(vault, '.git')) // and so is this one
    untouched()
})

posixOnly("a .git that links to a worktree's git folder gets its rules where git reads them", async () => {
    personalGit()
    const main = source()
    const vault = join(tempDir('bismuth-linked-wt-'), 'vault')
    git(main, 'worktree', 'add', '-q', '-b', 'vault', vault)
    const own = git(vault, 'rev-parse', '--absolute-git-dir')
    rmSync(join(vault, '.git'))
    symlinkSync(own, join(vault, '.git'))
    put(vault, [...KEPT, ...RUNTIME])
    await commitVault(vault, 'snap')
    expect(git(vault, 'ls-files').split('\n').sort()).toEqual(KEPT)
    expect(existsSync(join(own, 'info', 'exclude'))).toBe(false)
})

for (const mode of [0o600, 0o664]) posixOnly(`rules that are not UTF-8 or linked inside the git folder keep their bytes, link and mode ${mode.toString(8)}`, async () => {
    personalGit()
    const vault = KINDS['a separate git dir']!()
    const exclude = excludeOf(vault)
    const real = join(exclude, '..', 'mine')
    rmSync(exclude, { force: true })
    writeFileSync(real, Buffer.from('caf\xe9/\n', 'latin1'))
    chmodSync(real, mode)
    symlinkSync('mine', exclude)
    put(vault, RUNTIME)
    await ensureRepo(vault)
    expect(readFileSync(real, 'latin1')).toEndWith('\ncaf\xe9/\n')
    expect(readFileSync(real, 'latin1')).toContain('.daemon/*')
    expect(statSync(real).mode & 0o777).toBe(mode)
    expect(readFileSync(exclude, 'latin1')).toBe(readFileSync(real, 'latin1'))
})

posixOnly('an exclude file that cannot be read is left as it is', async () => {
    personalGit()
    const vault = KINDS['a separate git dir']!()
    const exclude = excludeOf(vault)
    rmSync(exclude, { force: true })
    mkdirSync(exclude) // reading it fails for root too
    put(vault, RUNTIME)
    pruneExclude(vault)
    await ensureRepo(vault)
    expect(statSync(exclude).isDirectory()).toBe(true)
})
