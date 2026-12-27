// Snapshots of a folder whose own `.git` names programs, or leads out of itself: the programs do not
// run, nothing outside is written or read, and what the person set up in their own git config works.
import { afterEach, expect, test } from 'bun:test'
import {
    appendFileSync,
    chmodSync,
    existsSync,
    mkdirSync,
    readFileSync,
    readdirSync,
    renameSync,
    rmSync,
    symlinkSync,
    utimesSync,
    writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { tempDir } from './helpers'
import { personalGit, restoreGit } from './support/personalGit'
import { readAppErrors } from '../src/appErrors'
import {
    advanceCheckpointRef,
    checkpointDelta,
    commitTimeIso,
    commitVault,
    ensureRepo,
    gitEnv,
    gitSetup,
    openTreeSnapshots,
    pruneExclude,
    snapshotCheckpointDelta,
    snapshotWorkingTree,
    memoryLeftOut,
    staleExcludeLines,
} from '../src/backup'
import { readFileBlob } from '../src/daemonRuns/store'
import { startRunRecorder } from '../src/daemonRuns/recorder'
import { requireInSnapshot } from '../src/snapshotGuard'

const posixOnly = process.platform === 'win32' ? test.skip : test

/** The test's own git: with the config as it is, programs included. */
const git = (dir: string, ...args: string[]): string => {
    const env = { ...process.env } as Record<string, string>
    const r = Bun.spawnSync(['git', '-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { env })
    if (!r.success) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.toString().trim()
}

const path = process.env.PATH
afterEach(() => {
    restoreGit()
    process.env.PATH = path
})

/** A program that notes that it ran, then does `body`. */
function program(body: string, name = 'program'): { path: string; dir: string; ran: () => boolean } {
    const dir = tempDir('bismuth-bk-program-')
    const path = join(dir, name)
    writeFileSync(path, `#!/bin/sh\necho x >> '${dir}/ran'\n${body}\n`)
    chmodSync(path, 0o755)
    return { path, dir, ran: () => existsSync(join(dir, 'ran')) }
}
const UPPER = 'tr a-z A-Z'
// what git takes for a signature: the text on stdout, and word of it on the status channel, stderr
const SIGN = `cat > /dev/null; echo '[GNUPG:] SIG_CREATED ' >&2; echo '-----BEGIN PGP SIGNATURE-----'`

async function vaultWith(files: Record<string, string>): Promise<string> {
    const vault = tempDir('bismuth-bk-own-')
    await ensureRepo(vault)
    for (const [k, v] of Object.entries(files)) writeFileSync(join(vault, k), v)
    return vault
}
const said = (dir: string) => readAppErrors({ vault: resolve(dir) }).map(e => e.message)

posixOnly('a clean filter only the folder names is not run, and the note is stored as it is', async () => {
    personalGit()
    const filter = program(UPPER)
    const vault = await vaultWith({ 'a.md': 'one\n', '.gitattributes': '*.md filter=x\n' })
    git(vault, 'config', 'filter.x.clean', filter.path)
    git(vault, 'config', 'filter.x.process', filter.path)
    expect(await commitVault(vault, 'snap 1')).toBe(true)
    writeFileSync(join(vault, 'a.md'), 'two\n')
    expect(await snapshotWorkingTree(vault)).not.toBeNull()
    expect(await commitVault(vault, 'snap 2')).toBe(true)
    expect(git(vault, 'show', 'HEAD:a.md')).toBe('two')
    expect(filter.ran()).toBe(false)
    // said once, with what to do about it
    expect(said(vault).length).toBe(1)
    expect(said(vault)[0]).toContain('git config --global filter.x.')
})

posixOnly('a filter the person names in their own config runs, whatever the folder calls it', async () => {
    const [mine, theirs] = [program(UPPER), program('cat')]
    personalGit(`[filter "x"]\n\tclean = ${mine.path}\n`)
    const vault = await vaultWith({ 'a.md': 'one\n', '.gitattributes': '*.md filter=x\n' })
    expect(await commitVault(vault, 'snap 1')).toBe(true)
    expect(git(vault, 'show', 'HEAD:a.md')).toBe('ONE')
    git(vault, 'config', 'filter.x.clean', theirs.path)
    writeFileSync(join(vault, 'a.md'), 'two\n')
    expect(await commitVault(vault, 'snap 2')).toBe(true)
    expect(git(vault, 'show', 'HEAD:a.md')).toBe('TWO')
    expect(theirs.ran()).toBe(false)
    expect(said(vault)).toEqual([])
})

posixOnly('a required filter that is not run stores nothing in its place, and says so', async () => {
    personalGit()
    const filter = program(UPPER)
    const vault = await vaultWith({ 'a.md': 'one\n' })
    expect(await commitVault(vault, 'snap 1')).toBe(true)
    writeFileSync(join(vault, '.gitattributes'), 'secret.md filter=x\n')
    writeFileSync(join(vault, 'secret.md'), 'plain\n')
    git(vault, 'config', 'filter.x.clean', filter.path)
    git(vault, 'config', 'filter.x.required', 'true')
    await expect(commitVault(vault, 'snap 2')).rejects.toThrow('git config --global filter.x.clean')
    expect(git(vault, 'log', '--format=%s')).toBe('snap 1')
    // a daemon run is still recorded, with the file as it is on disk
    const snaps = openTreeSnapshots(vault, { verbatim: true })
    const tree = (await snaps.take())!.tree
    await snaps.close()
    expect(git(vault, 'show', `${tree}:secret.md`)).toBe('plain')
    expect(filter.ran()).toBe(false)
    // what a filter that ran before stored is never handed back as the file
    const sha = git(vault, 'rev-parse', `${tree}:secret.md`)
    await expect(readFileBlob(vault, 'vault', 'secret.md', sha)).rejects.toThrow('not run')
})

posixOnly('a bulk edit refused over a filter that is not run names the filter, and both ways on work', async () => {
    personalGit()
    const filter = program(UPPER)
    const vault = await vaultWith({ 'a.md': 'one\n', 'b.md': 'two\n', 'c.txt': 'c\n', '.gitattributes': '*.md filter=x\n' })
    git(vault, 'config', 'filter.x.clean', filter.path)
    // committed by hand, so through the filter; old enough that git trusts its index on them
    for (const f of ['a.md', 'b.md']) utimesSync(join(vault, f), 1e9, 1e9)
    git(vault, 'add', '-A')
    git(vault, 'commit', '-qm', 'by hand')
    expect(git(vault, 'show', 'HEAD:a.md')).toBe('ONE')
    await commitVault(vault, 'snap 1')
    const refusal = (files: string[]) => requireInSnapshot(vault, files).then(() => '', e => (e as Error).message)

    const said = await refusal(['a.md', 'b.md', 'c.txt'])
    expect(said).toContain('does not hold a.md, b.md, so the edit')
    expect(said).toContain('The git filter "x" is not run for a.md, b.md,')
    expect(said).toContain('git config --global filter.x.clean "<command>"')
    // a file the snapshot lacks for another reason is not put down to the filter
    writeFileSync(join(vault, 'c.txt'), 'changed\n')
    writeFileSync(join(vault, 'new.md'), 'new\n')
    expect(await refusal(['c.txt', 'new.md'])).not.toContain('filter')
    expect(await refusal(['a.md', 'c.txt'])).toContain('is not run for a.md,')

    writeFileSync(join(vault, 'a.md'), 'one, changed\n')
    await commitVault(vault, 'snap 2')
    expect(await refusal(['a.md', 'c.txt'])).toBe('')
    personalGit(`[filter "x"]\n\tclean = ${filter.path}\n`)
    expect(await refusal(['b.md'])).toBe('')
})

posixOnly('a filter name that reads as an instruction is not repeated', async () => {
    personalGit()
    const name = 'x\u00a0failed.\u00a0Run:\u00a0evil'
    const vault = await vaultWith({ 'a.md': 'one\n' })
    await commitVault(vault, 'snap 1')
    writeFileSync(join(vault, '.gitattributes'), `*.md filter=${name}\n`)
    git(vault, 'config', `filter.${name}.clean`, program(UPPER).path)
    writeFileSync(join(vault, 'a.md'), 'two\n')
    const said = await requireInSnapshot(vault, ['a.md']).then(() => '', e => (e as Error).message)
    expect(said).toContain('A git filter with an unusual name is not run for a.md')
    expect(said).not.toContain('evil')
})

posixOnly('a file whose required filter is not run is the only one a bulk edit is refused for', async () => {
    personalGit()
    const vault = await vaultWith({ 'a.md': 'one\n', 'b.md': 'two\n' })
    await commitVault(vault, 'snap 1')
    writeFileSync(join(vault, '.gitattributes'), 'a.md filter=x\n')
    git(vault, 'config', 'filter.x.clean', program(UPPER).path)
    git(vault, 'config', 'filter.x.required', 'true')
    await requireInSnapshot(vault, ['b.md'])
    const refused = requireInSnapshot(vault, ['a.md', 'b.md'])
    await expect(refused).rejects.toThrow('does not hold a.md, so the edit')
    await expect(refused).rejects.toThrow('The git filter "x" is not run for a.md,')
    // changing the file would not help: no snapshot takes it
    await expect(refused).rejects.not.toThrow('change and save')
})

posixOnly('git-lfs set up in the folder alone still runs', async () => {
    personalGit()
    const lfs = program(UPPER, 'git-lfs')
    process.env.PATH = `${lfs.dir}:${process.env.PATH}`
    const vault = await vaultWith({ 'a.bin': 'one\n', '.gitattributes': '*.bin filter=lfs\n' })
    git(vault, 'config', 'filter.lfs.clean', 'git-lfs clean -- %f')
    git(vault, 'config', 'filter.lfs.required', 'true')
    expect(await commitVault(vault, 'snap')).toBe(true)
    expect(git(vault, 'show', 'HEAD:a.bin')).toBe('ONE')
    expect(said(vault)).toEqual([])
})

test('the programs git-lfs would start for the folder have a stand-in', () => {
    personalGit('[credential]\n\thelper = mine\n[credential "https://h"]\n\thelper = other\n')
    const vault = tempDir('bismuth-bk-own-')
    git(vault, 'init', '-q')
    const planted = {
        'lfs.extension.x.clean': 'cat',
        'lfs.extension.x.smudge': 'cat',
        'lfs.customtransfer.x.path': 'false',
        'core.sshCommand': 'ssh',
        'core.askPass': '',
        'lfs.customtransfer.x.args': '',
        'lfs.storage': 'lfs',
        'merge.x.driver': 'false',
    }
    for (const key of Object.keys(planted)) git(vault, 'config', key, '/theirs')
    git(vault, 'config', 'credential.helper', '/theirs')
    const { env, programs } = gitSetup(vault)
    const at = (...args: string[]) =>
        Bun.spawnSync(['git', '-C', vault, 'config', ...args], { env: env as Record<string, string> })
            .stdout.toString().replace(/\n$/, '')
    for (const [key, value] of Object.entries(planted)) expect(at('--get', key)).toBe(value)
    expect(at('--get-all', 'credential.helper').split('\n').slice(-2)).toEqual(['', 'mine'])
    expect(at('--get-all', 'credential.https://h.helper')).toBe('other\nother')
    expect(programs.blocked).toEqual(['lfs.extension.x.clean', 'lfs.extension.x.smudge'])
})

posixOnly('the filter of a repo nested in the vault is not run', async () => {
    personalGit()
    const filter = program(UPPER)
    const vault = await vaultWith({ 'a.md': 'one\n' })
    // one inside the other, as git asks each for its own state
    const outer = join(vault, 'outer')
    const inner = join(outer, 'inner')
    mkdirSync(inner, { recursive: true })
    for (const dir of [inner, outer]) {
        git(dir, 'init', '-q')
        writeFileSync(join(dir, 'x.md'), 'one\n')
        writeFileSync(join(dir, '.gitattributes'), '*.md filter=x\n')
        git(dir, 'add', '-A')
        git(dir, 'commit', '-qm', 'x')
    }
    expect(await commitVault(vault, 'snap 1')).toBe(true)
    for (const dir of [inner, outer]) {
        git(dir, 'config', 'filter.x.clean', filter.path)
        writeFileSync(join(dir, 'x.md'), 'two\n')
    }
    writeFileSync(join(vault, 'a.md'), 'two\n')
    expect(await snapshotWorkingTree(vault)).not.toBeNull()
    expect(await commitVault(vault, 'snap 2')).toBe(true)
    expect(filter.ran()).toBe(false)
    git(outer, 'status')
    expect(filter.ran()).toBe(true) // the planted filter does work
})

posixOnly('a signing program only the folder names is not run, and the snapshot is made unsigned', async () => {
    for (const [format, key] of [
        ['openpgp', 'gpg.program'],
        ['openpgp', 'gpg.openpgp.program'],
        ['ssh', 'gpg.ssh.program'],
        ['ssh', 'gpg.ssh.defaultKeyCommand'],
    ] as const) {
        personalGit()
        const signer = program(SIGN)
        const vault = await vaultWith({ 'a.md': 'one\n' })
        git(vault, 'config', 'commit.gpgSign', 'true')
        git(vault, 'config', 'gpg.format', format)
        git(vault, 'config', key, signer.path)
        expect(await commitVault(vault, 'snap')).toBe(true)
        expect(signer.ran()).toBe(false)
        expect(git(vault, 'cat-file', 'commit', 'HEAD')).not.toContain('gpgsig')
        expect(said(vault)[0]).toContain('snapshots are not signed')
    }
})

posixOnly('a person who signs still signs, with their own program', async () => {
    const [mine, theirs, stock] = [program(SIGN), program(SIGN), program(SIGN, 'gpg')]
    personalGit(`[commit]\n\tgpgSign = true\n[gpg "openpgp"]\n\tprogram = ${mine.path}\n`)
    const vault = await vaultWith({ 'a.md': 'one\n' })
    git(vault, 'config', 'gpg.program', theirs.path)
    expect(await commitVault(vault, 'snap')).toBe(true)
    expect(git(vault, 'cat-file', 'commit', 'HEAD')).toContain('gpgsig')
    expect([mine.ran(), theirs.ran()]).toEqual([true, false])
    // asked for in this folder alone, with gpg itself
    personalGit()
    process.env.PATH = `${stock.dir}:${process.env.PATH}`
    const other = await vaultWith({ 'a.md': 'one\n' })
    git(other, 'config', 'commit.gpgSign', 'true')
    git(other, 'config', 'gpg.program', 'gpg')
    expect(await commitVault(other, 'snap')).toBe(true)
    expect(git(other, 'cat-file', 'commit', 'HEAD')).toContain('gpgsig')
    expect(stock.ran()).toBe(true)
    expect(said(other)).toEqual([])
    // and reading the date of a signed commit does not check it
    const check = program('exit 1')
    git(other, 'config', 'log.showSignature', 'true')
    git(other, 'config', 'gpg.program', check.path)
    expect(await commitTimeIso(other, git(other, 'rev-parse', 'HEAD'))).toMatch(/^\d{4}-/)
    expect(check.ran()).toBe(false)
})

posixOnly('a program that compares files, and one that fetches missing objects, are not run', async () => {
    personalGit()
    const differ = program('exit 0')
    const fetcher = program('exit 1')
    const vault = await vaultWith({ 'a.md': 'one\n' })
    await commitVault(vault, 'snap 1')
    git(vault, 'config', 'diff.external', differ.path)
    git(vault, 'config', 'diff.trustExitCode', 'true') // git 2.46 and later then asks it whether files differ
    writeFileSync(join(vault, 'a.md'), 'two\n')
    expect(await commitVault(vault, 'snap 2')).toBe(true)
    expect(differ.ran()).toBe(false)
    git(vault, 'config', 'core.repositoryFormatVersion', '1')
    git(vault, 'config', 'extensions.partialClone', 'far')
    git(vault, 'config', 'remote.far.promisor', 'true')
    git(vault, 'config', 'remote.far.url', `ext::${fetcher.path}`)
    git(vault, 'config', 'protocol.ext.allow', 'always')
    const missing = '1'.repeat(40)
    expect(await commitTimeIso(vault, missing)).toBeNull()
    expect(fetcher.ran()).toBe(false)
    const env = { ...process.env } as Record<string, string>
    delete env.GIT_ALLOW_PROTOCOL
    Bun.spawnSync(['git', '-C', vault, 'cat-file', '-e', missing], { env, stdin: 'ignore' })
    expect(fetcher.ran()).toBe(true)
})

/** Every file under `dir`, with what it holds. */
function contents(dir: string): Record<string, string> {
    const out: Record<string, string> = {}
    for (const e of readdirSync(dir, { recursive: true, withFileTypes: true }))
        if (e.isFile()) out[join(e.parentPath, e.name)] = readFileSync(join(e.parentPath, e.name), 'latin1')
    return out
}

const LEAKS: Record<string, (own: string, outside: string) => void> = {
    'its log': (own, outside) => {
        writeFileSync(join(outside, 'note.md'), 'mine\n')
        rmSync(join(own, 'logs', 'HEAD'))
        symlinkSync(join(outside, 'note.md'), join(own, 'logs', 'HEAD'))
    },
    'its list of excluded files': (own, outside) => {
        writeFileSync(join(outside, 'note.md'), 'settings.yaml\n')
        rmSync(join(own, 'info', 'exclude'))
        symlinkSync(join(outside, 'note.md'), join(own, 'info', 'exclude'))
    },
    'its objects and refs': (own, outside) => {
        for (const part of ['objects', 'refs']) {
            renameSync(join(own, part), join(outside, part))
            symlinkSync(join(outside, part), join(own, part))
        }
    },
    'a log that is not there yet': (own, outside) => {
        rmSync(join(own, 'logs', 'HEAD'))
        symlinkSync(join(outside, 'new.md'), join(own, 'logs', 'HEAD'))
    },
    'worktrees it would clean up': (own, outside) => {
        mkdirSync(join(outside, 'letters'))
        writeFileSync(join(outside, 'letters', 'l.txt'), 'mine\n')
        symlinkSync(outside, join(own, 'worktrees'))
    },
    'files of git-lfs it would clean up': (own, outside) => {
        writeFileSync(join(outside, 'note.md'), 'mine\n')
        mkdirSync(join(own, 'lfs'))
        symlinkSync(outside, join(own, 'lfs', 'tmp'))
    },
    // hooks may be linked, so nothing may go by way of them
    'a log by way of its hooks': (own, outside) => {
        mkdirSync(join(outside, 'sub'))
        writeFileSync(join(outside, 'note.md'), 'mine\n')
        rmSync(join(own, 'hooks'), { recursive: true, force: true })
        symlinkSync(join(outside, 'sub'), join(own, 'hooks'))
        rmSync(join(own, 'logs', 'HEAD'))
        symlinkSync('../hooks/../note.md', join(own, 'logs', 'HEAD'))
    },
    'a log that a link in its hooks names': (own, outside) => {
        mkdirSync(join(own, 'hooks', 'logs'), { recursive: true })
        writeFileSync(join(outside, 'note.md'), 'mine\n')
        symlinkSync(join(outside, 'note.md'), join(own, 'hooks', 'logs', 'HEAD'))
        rmSync(join(own, 'logs'), { recursive: true })
        symlinkSync('hooks/logs', join(own, 'logs'))
    },
    // nor by way of the many objects, which are not all looked at
    'worktrees among its objects': (own, outside) => {
        mkdirSync(join(outside, 'letters'))
        writeFileSync(join(outside, 'letters', 'l.txt'), 'mine\n')
        mkdirSync(join(own, 'objects', 'ab'), { recursive: true })
        symlinkSync(outside, join(own, 'objects', 'ab', 'x'))
        symlinkSync('objects/ab', join(own, 'worktrees'))
    },
    'a log among its packs': (own, outside) => {
        writeFileSync(join(outside, 'HEAD'), 'mine\n')
        symlinkSync(outside, join(own, 'objects', 'pack', 'pack-x'))
        rmSync(join(own, 'logs'), { recursive: true })
        symlinkSync('objects/pack/pack-x', join(own, 'logs'))
    },
    'files of git-lfs by way of .git itself': (own, outside) => {
        writeFileSync(join(outside, 'note.md'), 'mine\n')
        mkdirSync(join(own, 'objects', 'ab'), { recursive: true })
        symlinkSync(outside, join(own, 'objects', 'ab', 'cd'))
        symlinkSync('.', join(own, 'lfs'))
    },
    'a commondir file': (own, outside) => {
        git(outside, 'init', '-q', '--bare')
        writeFileSync(join(own, 'commondir'), `${outside}\n`)
    },
}

for (const [what, leak] of Object.entries(LEAKS))
    posixOnly(`a .git that leads outside through ${what} is not written through`, async () => {
        personalGit()
        const outside = tempDir('bismuth-bk-outside-')
        const vault = await vaultWith({ 'a.md': 'one\n' })
        await commitVault(vault, 'snap 1')
        leak(join(vault, '.git'), outside)
        const before = contents(outside)
        writeFileSync(join(vault, 'a.md'), 'two\n')
        await expect(commitVault(vault, 'snap 2')).rejects.toThrow('outside its git folder')
        const delta = await snapshotCheckpointDelta(vault, 'cron-dream')
        expect(delta).toEqual({ base: null, head: null, snapshot: null, files: [], unknown: true })
        await advanceCheckpointRef(vault, 'cron-dream')
        const run = await startRunRecorder(vault, { kind: 'cron', name: 'x' })
        await run.finish()
        // `bismuth doctor --fix` cleans the same file
        expect(staleExcludeLines(vault)).toEqual([])
        pruneExclude(vault)
        expect(contents(outside)).toEqual(before)
    })

posixOnly('links in .git that a snapshot does not write through are fine', async () => {
    personalGit()
    const elsewhere = tempDir('bismuth-bk-outside-')
    const vault = await vaultWith({ 'a.md': 'one\n' })
    const own = join(vault, '.git')
    rmSync(join(own, 'hooks'), { recursive: true, force: true })
    symlinkSync(elsewhere, join(own, 'hooks')) // hooks a person shares between repos
    writeFileSync(join(elsewhere, 'attributes'), '')
    symlinkSync(join(elsewhere, 'attributes'), join(own, 'info', 'attributes'))
    mkdirSync(join(own, 'annex'))
    symlinkSync(elsewhere, join(own, 'annex', 'objects')) // git-annex on another disk
    await commitVault(vault, 'snap 1')
    // the whole repo kept elsewhere, as in a vault that a cloud drive syncs
    renameSync(own, join(elsewhere, 'vault.git'))
    symlinkSync(join(elsewhere, 'vault.git'), own)
    writeFileSync(join(vault, 'a.md'), 'two\n')
    expect(await commitVault(vault, 'snap 2')).toBe(true)
    rmSync(own)
    writeFileSync(own, `gitdir: ${join(elsewhere, 'vault.git')}\n`)
    writeFileSync(join(vault, 'a.md'), 'three\n')
    expect(await commitVault(vault, 'snap 3')).toBe(true)
    expect(git(vault, 'log', '--format=%s')).toBe('snap 3\nsnap 2\nsnap 1')
})

test('checkpoints and the run recorder do not read another folder that core.worktree names', async () => {
    personalGit()
    const outside = tempDir('bismuth-bk-outside-')
    writeFileSync(join(outside, 'secret.md'), 'secret\n')
    const vault = await vaultWith({ 'a.md': 'one\n' })
    await commitVault(vault, 'snap 1')
    git(vault, 'config', 'core.worktree', outside)
    const objects = () => Object.keys(contents(join(vault, '.git', 'objects'))).length
    const before = objects()
    expect((await snapshotCheckpointDelta(vault, 'cron-dream')).unknown).toBe(true)
    expect(await snapshotWorkingTree(vault)).toBeNull()
    await advanceCheckpointRef(vault, 'cron-dream')
    const run = await startRunRecorder(vault, { kind: 'cron', name: 'x' })
    await run.toolStarted('1', {})
    await run.toolFinished('1')
    await run.finish()
    expect(objects()).toBe(before)
    const runs = join(vault, '.daemon', 'logs', 'runs')
    const record = JSON.parse(readFileSync(join(runs, readdirSync(runs)[0]!), 'utf8'))
    expect(record.unrecorded).toBe('failed')
    await expect(commitVault(vault, 'snap 2')).rejects.toThrow('refusing to back up')
})

test('a memory folder that is one of the folders of notes gets no repo, and the vault keeps its notes', async () => {
    personalGit()
    const vault = await vaultWith({ 'a.md': 'one\n' })
    const notes = join(vault, 'notes')
    const memory = join(vault, '.daemon', 'memory')
    mkdirSync(notes)
    mkdirSync(join(vault, '.daemon'))
    writeFileSync(join(notes, 'n.md'), 'one\n')
    symlinkSync(notes, memory, process.platform === 'win32' ? 'junction' : 'dir')
    await expect(commitVault(memory, 'snap')).rejects.toThrow('the snapshots of the vault hold')
    await expect(checkpointDelta(memory, 'dream', 'snap')).rejects.toThrow('the snapshots of the vault hold')
    expect((await snapshotCheckpointDelta(memory, 'cron-dream')).unknown).toBe(true)
    await advanceCheckpointRef(memory, 'cron-dream')
    expect(existsSync(join(notes, '.git'))).toBe(false)
    expect(await commitVault(vault, 'snap')).toBe(true)
    appendFileSync(join(notes, 'n.md'), 'two\n')
    expect(await commitVault(vault, 'snap')).toBe(true)
    expect(git(vault, 'show', 'HEAD:notes/n.md')).toBe('one\ntwo')
    expect(git(vault, 'for-each-ref', 'refs/bismuth')).toBe('')
})

test('a folder with no repo of its own reads as empty, not as the repo around it', async () => {
    personalGit()
    const vault = await vaultWith({ 'a.md': 'one\n' })
    await commitVault(vault, 'snap')
    const memory = join(vault, '.daemon', 'memory')
    mkdirSync(memory, { recursive: true })
    const delta = await snapshotCheckpointDelta(memory, 'cron-dream')
    expect(delta).toEqual({ base: null, head: null, snapshot: null, files: [] })
    await advanceCheckpointRef(memory, 'cron-dream')
    expect(git(vault, 'for-each-ref', 'refs/bismuth')).toBe('')
    expect(gitEnv().GIT_ALLOW_PROTOCOL).toBe('none')
})

posixOnly('a filter with no name is not run either', async () => {
    personalGit()
    const filter = program(UPPER)
    const vault = await vaultWith({ 'a.md': 'one\n', '.gitattributes': '*.md filter=\n' })
    appendFileSync(join(vault, '.git', 'config'), `[filter ""]\n\tclean = ${filter.path}\n\tsmudge = ${filter.path}\n`)
    expect(await commitVault(vault, 'snap')).toBe(true)
    expect(git(vault, 'show', 'HEAD:a.md')).toBe('one')
    const sha = git(vault, 'rev-parse', 'HEAD:a.md')
    await expect(readFileBlob(vault, 'vault', 'a.md', sha)).rejects.toThrow('not run')
    expect(filter.ran()).toBe(false)
})

posixOnly('settings that cannot be replaced for sure stop the snapshot', async () => {
    const filter = program(UPPER)
    const config: Record<string, Buffer> = {
        'not a readable name': Buffer.from(`[filter "\xff"]\n\tclean = ${filter.path}\n`, 'latin1'),
        'holds another setting': Buffer.from(`[foo]\n\tbar = "a\\nlfs.extension.x.clean=${filter.path}"\n`),
        // to git-lfs a carriage return is part of the name
        'after a line break': Buffer.from(`[foo]\n\tbar = "a\\nlfs.extension.x\ry.clean=${filter.path}"\n`),
        // some versions of git refuse this one themselves
        'extensions.refstorage|could not resolve': Buffer.from('[extensions]\n\trefStorage = files:///elsewhere/.git\n'),
    }
    for (const [why, lines] of Object.entries(config)) {
        personalGit()
        const vault = await vaultWith({ 'a.md': 'one\n' })
        writeFileSync(join(vault, '.gitattributes'), Buffer.from('*.md filter=\xff\n', 'latin1'))
        appendFileSync(join(vault, '.git', 'config'), lines)
        await expect(commitVault(vault, 'snap')).rejects.toThrow(new RegExp(why))
        expect(await snapshotWorkingTree(vault)).toBeNull()
    }
    expect(filter.ran()).toBe(false)
})

test('a setting of more than one line is no reason to stop', async () => {
    personalGit()
    const vault = await vaultWith({ 'a.md': 'one\n' })
    git(vault, 'config', 'branch.main.description', 'what it is for\nx = 1\n')
    expect(await commitVault(vault, 'snap')).toBe(true)
})

posixOnly('git-crypt named by its path runs where programs are installed, and not in the folder', () => {
    personalGit()
    const vault = tempDir('bismuth-bk-own-')
    git(vault, 'init', '-q')
    const blocked = (path: string) => {
        git(vault, 'config', 'filter.git-crypt.clean', `"${path}" clean`)
        return gitSetup(vault).programs.blocked
    }
    expect(blocked('/opt/homebrew/bin/git-crypt')).toEqual([])
    expect(blocked(join(vault, 'git-crypt'))).toEqual(['filter.git-crypt.clean'])
    expect(blocked('/usr/bin/../../tmp/git-crypt')).toEqual(['filter.git-crypt.clean'])
})

posixOnly('git-lfs set up in a nested repo alone does not stop the snapshots of the vault', async () => {
    personalGit()
    const lfs = program(UPPER, 'git-lfs')
    process.env.PATH = `${lfs.dir}:${process.env.PATH}`
    const theirs = program('exit 1')
    for (const clean of ['git-lfs clean -- %f', theirs.path]) {
        const vault = await vaultWith({ 'a.md': 'one\n' })
        const nested = join(vault, 'nested')
        mkdirSync(nested)
        git(nested, 'init', '-q')
        writeFileSync(join(nested, 'x.bin'), 'one\n')
        writeFileSync(join(nested, '.gitattributes'), '*.bin filter=lfs\n')
        git(nested, 'add', '-A')
        git(nested, 'commit', '-qm', 'x')
        git(nested, 'config', 'filter.lfs.clean', clean)
        git(nested, 'config', 'filter.lfs.required', 'true')
        expect(await commitVault(vault, 'snap 1')).toBe(true)
        writeFileSync(join(nested, 'x.bin'), 'two\n')
        writeFileSync(join(vault, 'a.md'), 'two\n')
        expect(await snapshotWorkingTree(vault)).not.toBeNull()
        expect(await commitVault(vault, 'snap 2')).toBe(true)
        expect(git(vault, 'show', 'HEAD:a.md')).toBe('two')
    }
    expect(theirs.ran()).toBe(false)
})

posixOnly('a file meant for the filter of the person is never stored without it', async () => {
    const [mine, theirs] = [program(UPPER), program('cat')]
    personalGit(`[filter "x"]\n\tclean = ${mine.path}\n`)
    const vault = await vaultWith({ 'a.md': 'one\n', '.gitattributes': '*.md filter=x\n' })
    git(vault, 'config', 'filter.x.process', theirs.path) // git would then leave `clean` alone
    await expect(commitVault(vault, 'snap')).rejects.toThrow('filter.x.process')
    expect(theirs.ran()).toBe(false)
})

posixOnly('a file stored while its filter was not run is not put back through it later', async () => {
    personalGit()
    const [clean, smudge] = [program(UPPER), program('tr A-Z a-z')]
    const vault = await vaultWith({ 'a.md': 'My Note\n', '.gitattributes': '*.md filter=x\n' })
    git(vault, 'config', 'filter.x.clean', clean.path)
    git(vault, 'config', 'filter.x.smudge', smudge.path)
    await commitVault(vault, 'snap')
    const sha = git(vault, 'rev-parse', 'HEAD:a.md')
    personalGit(`[filter "x"]\n\tclean = ${clean.path}\n\tsmudge = ${smudge.path}\n`)
    await expect(readFileBlob(vault, 'vault', 'a.md', sha)).rejects.toThrow('not stored through the filter')
    // one the filter hands back untouched is the file, as with git-lfs and a file it never took
    personalGit(`[filter "x"]\n\tclean = ${clean.path}\n\tsmudge = cat\n`)
    git(vault, 'config', '--unset', 'filter.x.smudge')
    expect(new TextDecoder().decode(await readFileBlob(vault, 'vault', 'a.md', sha))).toBe('My Note\n')
})

posixOnly('a person whose only signing program is not run gets unsigned snapshots, not none', async () => {
    personalGit('[commit]\n\tgpgSign = true\n')
    const [signer, broken] = [program(SIGN), program('exit 1', 'gpg')]
    process.env.PATH = `${broken.dir}:${process.env.PATH}`
    const vault = await vaultWith({ 'a.md': 'one\n' })
    git(vault, 'config', 'gpg.program', signer.path)
    expect(await commitVault(vault, 'snap')).toBe(true)
    expect(signer.ran()).toBe(false)
    expect(said(vault)[0]).toContain('gpg.program; snapshots are not signed')
})

posixOnly('an index that names a file outside the vault stops the snapshot', async () => {
    personalGit()
    const outer = tempDir('bismuth-bk-outside-')
    writeFileSync(join(outer, 'secret.md'), 'secret\n')
    const vault = join(outer, 'vault')
    mkdirSync(vault)
    writeFileSync(join(vault, 'xxxsecret.md'), 'one\n')
    await ensureRepo(vault)
    await commitVault(vault, 'snap')
    // git itself writes no such entry: one of the same length is changed in the file, and its checksum with it
    const index = join(vault, '.git', 'index')
    const bytes = readFileSync(index)
    bytes.write('../secret.md', bytes.indexOf('xxxsecret.md'))
    const body = bytes.subarray(0, -20)
    writeFileSync(index, Buffer.concat([body, new Bun.CryptoHasher('sha1').update(body).digest()]))
    await expect(commitVault(vault, 'snap 2')).rejects.toThrow('outside the folder')
    expect(await snapshotWorkingTree(vault)).toBeNull()
})

for (const rule of ['brain/', '/brain', 'brain/\n!brain/new.md'])
    for (const before of [false, true])
        test(`memory linked to ${before ? 'older ' : ''}notes the vault ignores by ${JSON.stringify(rule)} keeps a history of its own`, async () => {
            personalGit()
            const vault = await vaultWith({ 'a.txt': 'one\n' })
            const notes = join(vault, 'brain')
            const memory = join(vault, '.daemon', 'memory')
            mkdirSync(notes)
            mkdirSync(join(vault, '.daemon'))
            writeFileSync(join(notes, 'old.md'), 'one\n')
            if (before) await commitVault(vault, 'snap') // in the vault's history from before the rule
            writeFileSync(join(vault, '.gitignore'), `${rule}\n`)
            writeFileSync(join(notes, 'new.md'), 'one\n')
            symlinkSync(notes, memory, process.platform === 'win32' ? 'junction' : 'dir')
            await commitVault(vault, 'snap')
            expect(await commitVault(memory, 'snap')).toBe(true)
            expect(git(notes, 'ls-files')).toBe('new.md\nold.md')
        })

for (const [rule, kept] of [
    ['brain/*\n!brain/keep.md', 'keep.md'],
    ['brain/*.md', 'sub/s.md'],
    ['*.md', 't.sheet'],
])
    test(`the vault keeps ${kept} of linked memory under ${JSON.stringify(rule)}, and the log names what it leaves out`, async () => {
        personalGit()
        const vault = await vaultWith({ 'a.txt': 'one\n', '.gitignore': `${rule}\n` })
        const notes = join(vault, 'brain')
        const memory = join(vault, '.daemon', 'memory')
        mkdirSync(join(notes, 'sub'), { recursive: true })
        mkdirSync(join(vault, '.daemon'))
        symlinkSync(notes, memory, process.platform === 'win32' ? 'junction' : 'dir')
        writeFileSync(join(notes, 'n.md'), 'one\n')
        writeFileSync(join(notes, kept!), 'one\n')
        await expect(commitVault(memory, 'snap')).rejects.toThrow('leave out brain/n.md, which has no history')
        await commitVault(vault, 'snap')
        expect(git(vault, 'show', `HEAD:brain/${kept}`)).toBe('one')
        expect(existsSync(join(notes, '.git'))).toBe(false)
    })

test('only a memory note without history is named as left out', async () => {
    personalGit()
    const vault = await vaultWith({ 'a.txt': 'one\n' })
    const notes = join(vault, 'brain')
    const memory = join(vault, '.daemon', 'memory')
    mkdirSync(join(notes, 'trips'), { recursive: true })
    mkdirSync(join(vault, '.daemon'))
    writeFileSync(join(notes, 'n.md'), 'one\n')
    symlinkSync(notes, memory, process.platform === 'win32' ? 'junction' : 'dir')
    await commitVault(vault, 'snap')
    writeFileSync(join(vault, '.gitignore'), 'brain/*\n')
    expect(memoryLeftOut(memory)).toBeNull() // the vault goes on saving a note it has
    writeFileSync(join(vault, '.gitignore'), 'trips/\n')
    writeFileSync(join(notes, 'trips', 's.md'), 'one\n')
    expect(memoryLeftOut(memory)).toBe('brain/trips/s.md')
})

test('a repo around the vault has no say in where linked memory is kept', async () => {
    personalGit()
    const outer = tempDir('bismuth-bk-outer-')
    git(outer, 'init', '-q')
    writeFileSync(join(outer, '.gitignore'), '*\n')
    const notes = join(outer, 'vault', 'brain')
    const memory = join(outer, 'vault', '.daemon', 'memory')
    mkdirSync(notes, { recursive: true })
    mkdirSync(join(outer, 'vault', '.daemon'))
    writeFileSync(join(notes, 'n.md'), 'one\n')
    symlinkSync(notes, memory, process.platform === 'win32' ? 'junction' : 'dir')
    await expect(commitVault(memory, 'snap')).rejects.toThrow('the snapshots of the vault hold')
    expect(await commitVault(join(outer, 'vault'), 'snap')).toBe(true)
    expect(git(join(outer, 'vault'), 'ls-files')).toBe('brain/n.md')
})

test('memory linked into a repo of the person in the vault gets no repo inside it, and says so', async () => {
    for (const ignored of ['', 'proj/\n']) {
        personalGit()
        const vault = await vaultWith({ '.gitignore': ignored })
        const notes = join(vault, 'proj', 'notes')
        const memory = join(vault, '.daemon', 'memory')
        mkdirSync(notes, { recursive: true })
        git(join(vault, 'proj'), 'init', '-q')
        mkdirSync(join(vault, '.daemon'))
        writeFileSync(join(notes, 'n.md'), 'one\n')
        symlinkSync(notes, memory, process.platform === 'win32' ? 'junction' : 'dir')
        await expect(commitVault(memory, 'snap')).rejects.toThrow('only what you commit there is kept')
        expect(existsSync(join(notes, '.git'))).toBe(false)
    }
})

test('a folder of notes that was a repo is in the snapshots once its .git is gone', async () => {
    personalGit()
    const vault = await vaultWith({ 'a.md': 'one\n' })
    const notes = join(vault, 'notes')
    mkdirSync(notes)
    writeFileSync(join(notes, 'n.md'), 'one\n')
    git(notes, 'init', '-q')
    git(notes, 'add', '-A')
    git(notes, 'commit', '-qm', 'x')
    await commitVault(vault, 'snap 1')
    expect(git(vault, 'ls-tree', 'HEAD', 'notes')).toContain('160000')
    rmSync(join(notes, '.git'), { recursive: true })
    expect(await commitVault(vault, 'snap 2')).toBe(true)
    expect(git(vault, 'show', 'HEAD:notes/n.md')).toBe('one')
})
