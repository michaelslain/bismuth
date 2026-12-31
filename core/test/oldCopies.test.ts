// Old copies of hidden notes across the three places, who is asked about them, and the shell of another vault.
import { beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { $ } from 'bun'
import { linkSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeVault, tempDir } from './helpers'
import { appErrorsPath, clearAppErrors, readAppErrors, recordAppError } from '../src/appErrors'
import { commitVault, gitEnv } from '../src/backup'
import { bismuthHome } from '../src/bismuthHome'
import { closedShell } from '../src/closedShell'
import { gitBackup, restoreCommand } from '../src/doctor/gitBackup'
import { defaultExec } from '../src/serviceUnit'
import { closeAsk, deleteOldCopies, findOldCopies, followOldCopies, keepAsked, openAsks } from '../src/oldCopies'
import { closeInOthers } from '../src/oldCopies/follow'
import { looseIn } from '../src/oldCopies/gitObjects'
import { hiddenErrorsPath, NOW_STORE, OLD_STORE } from '../src/oldCopies/places'
import { buildDenyPaths, buildSandboxDenyPaths, shutPlacesOfOthers, withOtherVaults } from '../src/visibility'

setDefaultTimeout(30_000)
const git = async (dir: string, ...args: string[]) => (await $`git -C ${dir} ${args}`.env(gitEnv()).quiet()).stdout.toString().trim()
const everything = async (dir: string) => (await $`git -C ${dir} cat-file --batch-all-objects --batch`.env(gitEnv()).quiet()).stdout.toString()
const hide = (text: string) => `---\nvisibility: hidden\n---\n${text}`
const long = (word: string) => Array.from({ length: 12 }, (_, i) => `the ${word} was seen at the lake on day ${i}`).join('\n')

let n = 0
const at = (dir: string, rel: string, text: string) => {
    mkdirSync(join(dir, rel, '..'), { recursive: true })
    writeFileSync(join(dir, rel), text)
}
beforeEach(() => {
    process.env.BISMUTH_DAEMON_DIR = tempDir('old-copies-daemon-')
    clearAppErrors()
    rmSync(bismuthHome('doctor-backups'), { recursive: true, force: true })
})

/** A vault with two versions of each note, a repair backup of two notes and an error that quotes one. */
async function vaultWithCopies() {
    const vault = realpathSync(makeVault({ '.settings': '', 'letter.md': `${long('zebra')}\n1`, 'open.md': `${long('heron')}\n1`, 'journal/a.md': `${long('otter')}\n1`, 'journal/b.md': `${long('lynx')}\n1` }))
    await commitVault(vault, `s${++n}`)
    const saved = await gitBackup({ exec: defaultExec, bismuthHome: bismuthHome() }, `t${++n}`, 'a repair', [join(vault, 'letter.md'), join(vault, 'open.md')])
    for (const [rel, word] of [['letter.md', 'zebra'], ['open.md', 'heron'], ['journal/a.md', 'otter'], ['journal/b.md', 'lynx']] as const) at(vault, rel, `${long(word)}\n2`)
    await commitVault(vault, `s${++n}`)
    recordAppError({ kind: 'caught', message: `cannot draw: the zebra was seen at the lake on day 3`, vault }, new Date(Date.now() - 1000))
    recordAppError({ kind: 'caught', message: 'nothing to see in this one', vault })
    await followOldCopies(vault)
    return { vault, saved: saved! }
}

test('a note that is hidden is asked about once, with what there is of it', async () => {
    const { vault } = await vaultWithCopies()
    expect(await openAsks(vault)).toEqual([])
    at(vault, 'letter.md', hide(`${long('zebra')}\n2`))
    await followOldCopies(vault)
    const [ask, ...more] = await openAsks(vault)
    expect(more).toEqual([])
    expect(ask).toMatchObject({ paths: ['letter.md'], folder: false, total: 4 })
    expect(ask!.places.map(p => [p.place, p.copies, p.stays])).toEqual([['history', 2, undefined], ['repairs', 1, undefined], ['errors', 1, undefined]])
    await followOldCopies(vault)
    expect((await openAsks(vault)).map(a => a.id)).toEqual([ask!.id])
    closeAsk(vault, ask!.id)
    await followOldCopies(vault)
    expect(await openAsks(vault)).toEqual([])
    // a new name is no new note
    renameSync(join(vault, 'letter.md'), join(vault, 'letter to anna.md'))
    await followOldCopies(vault)
    expect(await openAsks(vault)).toEqual([])
})

test('a folder is asked about once, and a note that is shown again no more', async () => {
    const { vault } = await vaultWithCopies()
    at(vault, '.settings', 'folderVisibility:\n  journal: hidden\n')
    await followOldCopies(vault)
    expect(await openAsks(vault)).toMatchObject([{ paths: ['journal'], folder: true, total: 2, places: [{ place: 'history', copies: 2, notes: 2 }] }])
    at(vault, '.settings', '')
    await followOldCopies(vault)
    expect(await openAsks(vault)).toEqual([])
})

test('notes hidden at once are one question, and a note only the daemon may not read is none', async () => {
    const { vault } = await vaultWithCopies()
    at(vault, 'letter.md', hide(long('zebra')))
    at(vault, 'journal/a.md', hide(long('otter')))
    at(vault, 'open.md', `---\nvisibility: chat-only\n---\n${long('heron')}`)
    await followOldCopies(vault)
    expect((await openAsks(vault)).map(a => a.paths)).toEqual([['journal/a.md', 'letter.md']])
})

test('deleting takes the old copies of that note in every place and nothing of another', async () => {
    const { vault, saved } = await vaultWithCopies()
    const text = hide(`${long('zebra')}\n2`)
    at(vault, 'letter.md', text)
    await followOldCopies(vault)
    const { deleted, left } = await deleteOldCopies(vault, ['letter.md'])
    expect(deleted).toBe(4)
    expect(left.places).toEqual([])
    expect(readFileSync(join(vault, 'letter.md'), 'utf8')).toBe(text)
    const now = await everything(vault)
    expect(now).not.toContain('day 11\n1zebra')
    expect(now.split('the zebra was seen at the lake on day 0').length - 1).toBe(1)
    for (const word of ['heron', 'otter', 'lynx']) expect(now.split(`the ${word} was seen at the lake on day 0`).length - 1).toBe(2)
    await git(vault, 'fsck', '--strict')

    const repo = bismuthHome('doctor-backups')
    await git(repo, 'fsck', '--strict')
    const commit = (await git(repo, 'log', '--all', '--format=%H', '--diff-filter=A', '--', saved.file)).split('\n')[0]!
    const out = tempDir('restored-')
    await $`sh -c ${restoreCommand({ ...saved, commit }).replace(/-C \/$/, `-C ${out}`)}`.quiet()
    expect(readFileSync(join(out, vault, 'open.md'), 'utf8')).toBe(`${long('heron')}\n1`)
    expect(await Bun.file(join(out, vault, 'letter.md')).exists()).toBe(false)

    expect(readAppErrors().map(e => e.message)).toEqual(['nothing to see in this one'])
    expect(await openAsks(vault)).toEqual([])
}, 30_000)

test('an error that quotes a hidden note is not in the open log, and the reader has both', async () => {
    const { vault } = await vaultWithCopies()
    at(vault, 'letter.md', hide(`${long('zebra')}\n2`))
    await followOldCopies(vault)
    expect(readFileSync(appErrorsPath(), 'utf8')).not.toContain('zebra')
    expect(readFileSync(hiddenErrorsPath(), 'utf8')).toContain('zebra')
    expect(readAppErrors({ vault }).map(e => e.message)).toEqual(['cannot draw: the zebra was seen at the lake on day 3', 'nothing to see in this one'])
    // a new one waits in the closed log until it was judged
    recordAppError({ kind: 'caught', message: 'a third one', vault })
    expect(readFileSync(appErrorsPath(), 'utf8')).not.toContain('a third one')
    await followOldCopies(vault)
    expect(readFileSync(appErrorsPath(), 'utf8')).toContain('a third one')
    at(vault, 'letter.md', long('zebra'))
    await followOldCopies(vault)
    expect(readFileSync(hiddenErrorsPath(), 'utf8')).toBe('')
})

test('in a repository of the person the history stays and says so', async () => {
    const { vault } = await vaultWithCopies()
    await git(vault, 'remote', 'add', 'origin', '/nowhere')
    const head = await git(vault, 'rev-parse', 'HEAD')
    at(vault, 'letter.md', hide(long('zebra')))
    await followOldCopies(vault)
    const found = await findOldCopies(vault, ['letter.md'])
    expect(found.total).toBe(2)
    expect(found.places[0]).toMatchObject({ place: 'history', copies: 2 })
    expect(found.places[0]!.stays).toBeTruthy()
    expect((await deleteOldCopies(vault, ['letter.md'])).deleted).toBe(2)
    expect(await git(vault, 'rev-parse', 'HEAD')).toBe(head)
    expect(await git(vault, 'show', 'HEAD~1:letter.md')).toContain('zebra')
})

test('a note that is not hidden has nothing to ask about or delete', async () => {
    const { vault } = await vaultWithCopies()
    expect(await deleteOldCopies(vault, ['open.md'])).toMatchObject({ deleted: 0, left: { paths: [], total: 0 } })
    expect(await git(vault, 'show', 'HEAD~1:open.md')).toContain('heron')
    keepAsked(vault)
})

const canRun = process.platform === 'linux' && Bun.spawnSync(['sh', '-c', 'bwrap --dev-bind / / --tmpfs /mnt --remount-ro /mnt true']).exitCode === 0
describe.skipIf(!canRun)('the shell of a session in another vault', () => {
    for (const more of [0, 230])
        test(`reads no old copy, and the rest of the history (${more} more hidden notes)`, async () => {
            const { vault, saved } = await vaultWithCopies()
            for (let i = 0; i < more; i++) at(vault, `deep/n${i}.md`, hide(`the crane ${i}`))
            const open = realpathSync(makeVault({ '.settings': '', 'o.md': 'OPEN' }))
            writeFileSync(join(process.env.BISMUTH_DAEMON_DIR!, 'vaults.json'), JSON.stringify([open, vault]))
            at(vault, 'letter.md', hide(`${long('zebra')}\n2`))
            await followOldCopies(vault)
            await commitVault(vault, `s${++n}`)
            await followOldCopies(vault)
            const env = { PATH: process.env.PATH, HOME: process.env.HOME, SHELL: '/bin/bash' }
            const { CLAUDE_CODE_SHELL: shell } = closedShell(await withOtherVaults(await buildDenyPaths(open, 'chat'), open, 'chat'), open, { env })!.env
            const run = (command: string) => {
                const p = Bun.spawnSync([shell!, '-c', command], { cwd: open, env: { ...env, TMPDIR: process.env.TMPDIR } })
                return { code: p.exitCode, all: p.stdout.toString() + p.stderr.toString(), out: p.stdout.toString() }
            }
            // one that was made after the session began
            at(vault, 'letter.md', hide(`${long('zebra')}\n3`))
            await commitVault(vault, `s${++n}`)
            await followOldCopies(vault)
            for (const command of [
                ...['HEAD', 'HEAD~1', 'HEAD~2', 'HEAD~3'].map(c => `git -C ${vault} show ${c}:letter.md`),
                `git -C ${vault} log -p -- letter.md`, `git -C ${vault} cat-file --batch-all-objects --batch`,
                `cd ${vault}/.git && for f in bismuth-now/*/* bismuth-old/*/*; do python3 -c 'import sys,zlib;sys.stdout.buffer.write(zlib.decompress(open(sys.argv[1],"rb").read()))' $f; done`,
                `mv ${vault}/.git/bismuth-now ${open}/x; cat ${open}/x/*/*`,
                `cat ${appErrorsPath()} ${hiddenErrorsPath()}`, `grep -r letter ${bismuthHome('old-copies')}`,
                restoreCommand(saved).replace(/tar -xzf.*$/, 'tar -xzOf -'),
            ])
                expect(run(command).out, command).not.toMatch(/zebra|crane|letter\.md"/)
            // what one command changes, the next one may not use
            const store = `${vault}/.git/bismuth-now`
            for (const first of [`mv ${store} ${store}2; mkdir ${store}; echo ../bismuth-now2 >> ${vault}/.git/objects/info/alternates`, `mv ${vault}/.git ${vault}/.git2; cp -r ${vault}/.git2 ${vault}/.git`, `chmod 311 ${store} ${store}/*; rm -rf ${store}`]) {
                run(first)
                for (const read of ['git show HEAD:letter.md', `cat .git*/bismuth-now*/*/* | strings`]) expect(run(`cd ${vault}; ${read}`).out, first).not.toContain('zebra')
                expect(await git(vault, 'show', 'HEAD:letter.md')).toContain('zebra')
            }
            // one that is still running when the next snapshot is made
            const reader = Bun.spawn([shell!, '-c', `cd ${vault}; for i in $(seq 60); do git show HEAD:letter.md; git show :letter.md; sleep 0.05; done`], { cwd: open, env: { ...env, TMPDIR: process.env.TMPDIR }, stdout: 'pipe', stderr: 'ignore' })
            await Bun.sleep(700)
            at(vault, 'letter.md', hide(`${long('zebra')}\n4`))
            await commitVault(vault, `s${++n}`)
            expect(await new Response(reader.stdout).text()).not.toContain('zebra')
            expect(run(`git -C ${vault} show HEAD~4:open.md`).out).toContain('heron')
            expect(run(`cat ${appErrorsPath()}`).out).toContain('nothing to see')
            // it still works on the vault with git
            const made = run(`cd ${vault} && echo hi > new.md && git add new.md && git -c user.email=a@b -c user.name=a commit -qm mine new.md; git log -1 --format=%s`)
            expect(made.out, made.all).toBe('mine\n')
            expect(await git(vault, 'show', 'HEAD:letter.md')).toContain('zebra')
        }, 60_000)
})

test('a look that fails asks all the same once one succeeds', async () => {
    const { vault } = await vaultWithCopies()
    at(vault, 'letter.md', hide(`${long('zebra')}\n2`))
    // Bismuth writes in no git folder that leads out of it
    symlinkSync(tmpdir(), join(vault, '.git', 'away'))
    await expect(followOldCopies(vault)).rejects.toThrow('left as it is')
    rmSync(join(vault, '.git', 'away'))
    await followOldCopies(vault)
    expect((await openAsks(vault)).map(a => a.paths)).toEqual([['letter.md']])
}, 30_000)

test('a visible note in a hidden folder, and one that was moved out of it, keep their versions', async () => {
    const { vault } = await vaultWithCopies()
    renameSync(join(vault, 'journal/b.md'), join(vault, 'b.md'))
    at(vault, 'journal/open.md', '---\nvisibility: all\n---\nthe crane 1')
    await commitVault(vault, `s${++n}`)
    at(vault, 'journal/open.md', '---\nvisibility: all\n---\nthe crane 2')
    await commitVault(vault, `s${++n}`)
    at(vault, '.settings', 'folderVisibility:\n  journal: hidden\n')
    await followOldCopies(vault)
    const [ask] = await openAsks(vault)
    expect(ask).toMatchObject({ paths: ['journal'], total: 1, places: [{ place: 'history', notes: 1 }] })
    expect((await deleteOldCopies(vault, ['journal'])).deleted).toBe(1)
    const left = await everything(vault)
    for (const text of ['the crane 1', 'the crane 2', `${long('lynx')}\n1`, `${long('lynx')}\n2`]) expect(left).toContain(text)
    expect(left).not.toContain(`${long('otter')}\n1`)
}, 30_000)

test('a question goes with its note to a new name, and is asked once the old copies are found under it', async () => {
    const { vault } = await vaultWithCopies()
    at(vault, 'letter.md', hide(`${long('zebra')}\n2`))
    await followOldCopies(vault)
    renameSync(join(vault, 'letter.md'), join(vault, 'moved.md'))
    await followOldCopies(vault)
    await commitVault(vault, `s${++n}`)
    await followOldCopies(vault)
    const asks = await openAsks(vault)
    expect(asks.map(a => a.paths)).toEqual([['moved.md']])
    expect(asks[0]!.places.find(p => p.place === 'history')?.copies).toBe(2)
}, 30_000)

test('once a hidden note is gone its copies and the lines of the log stay closed, to its own vault too', async () => {
    const { vault } = await vaultWithCopies()
    at(vault, 'letter.md', hide(`${long('zebra')}\n2`))
    await followOldCopies(vault)
    rmSync(join(vault, 'letter.md'))
    await followOldCopies(vault)
    await commitVault(vault, `s${++n}`)
    await followOldCopies(vault)
    expect(readFileSync(appErrorsPath(), 'utf8')).not.toContain('zebra')
    expect(readFileSync(hiddenErrorsPath(), 'utf8')).toContain('zebra')
    const other = realpathSync(makeVault({ '.settings': '', 'mine.md': hide('the ibex') }))
    for (const from of [vault, other]) {
        const entries = await withOtherVaults(await buildDenyPaths(from, 'chat'), from, 'chat')
        const shut = from === vault ? shutPlacesOfOthers(entries) : buildSandboxDenyPaths(entries, from)
        expect(shut, from === vault ? 'own' : 'other').toContain(join(vault, '.git', OLD_STORE))
    }
}, 30_000)

test('a snapshot by a process with no window closes what it holds', async () => {
    const { vault } = await vaultWithCopies()
    at(vault, 'letter.md', hide(`${long('zebra')}\n2`))
    await followOldCopies(vault)
    at(vault, 'letter.md', hide(`${long('zebra')}\n3`))
    await commitVault(vault, `s${++n}`)
    const blob = await git(vault, 'rev-parse', 'HEAD:letter.md')
    expect(looseIn(join(vault, '.git', NOW_STORE))).toEqual([blob])
}, 30_000)

test('another vault is looked at again when a snapshot is made there or a note is hidden', async () => {
    const { vault } = await vaultWithCopies()
    const home = realpathSync(makeVault({ '.settings': '' }))
    writeFileSync(join(process.env.BISMUTH_DAEMON_DIR!, 'vaults.json'), JSON.stringify([home, vault]))
    const seen = new Map<string, string>()
    await closeInOthers(home, seen, true)
    at(vault, 'letter.md', hide(`${long('zebra')}\n2`))
    await closeInOthers(home, seen, false)
    expect(looseIn(join(vault, '.git', OLD_STORE))).toEqual([])
    await closeInOthers(home, seen, true)
    expect(looseIn(join(vault, '.git', OLD_STORE)).length).toBeGreaterThan(0)
}, 30_000)

test('a saved archive with a link to the note stays closed, and the rest of a delete is done', async () => {
    const vault = realpathSync(makeVault({ '.settings': '', 'letter.md': `${long('zebra')}\n1` }))
    linkSync(join(vault, 'letter.md'), join(vault, 'twin.md'))
    await commitVault(vault, `s${++n}`)
    await gitBackup({ exec: defaultExec, bismuthHome: bismuthHome() }, `t${++n}`, 'a repair', [join(vault, 'letter.md'), join(vault, 'twin.md')])
    await followOldCopies(vault)
    rmSync(join(vault, 'letter.md'))
    at(vault, 'letter.md', hide('zebra 2'))
    at(vault, 'twin.md', 'other now')
    await followOldCopies(vault)
    const { places } = await findOldCopies(vault, ['letter.md'])
    expect(places.map(p => p.place)).not.toContain('repairs')
    await deleteOldCopies(vault, ['letter.md'])
})

test('a saved file that no snapshot has is not taken for the note at its name', async () => {
    const vault = makeVault({ '.settings': '' })
    await commitVault(vault, 's1')
    writeFileSync(join(vault, 'plan.md'), 'the first plan')
    const saved = (await gitBackup({ exec: defaultExec, bismuthHome: bismuthHome() }, 'r', 'x', [join(vault, 'plan.md')]))!
    renameSync(join(vault, 'plan.md'), join(vault, 'old plan.md'))
    writeFileSync(join(vault, 'old plan.md'), 'later')
    writeFileSync(join(vault, 'plan.md'), 'zebra')
    await commitVault(vault, 's2')
    await followOldCopies(vault)
    writeFileSync(join(vault, 'plan.md'), hide('zebra'))
    await followOldCopies(vault)
    await deleteOldCopies(vault, ['plan.md'])
    const names = Bun.spawnSync(['sh', '-c', restoreCommand(saved).replace('-xzf - -C /', '-tzf -')]).stdout.toString()
    expect(names).toContain('plan.md')
})
