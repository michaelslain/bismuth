// The copy an agent works in where it asks for a git worktree of a vault that hides something: every note but the
// hidden ones, by any road to them.
import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { guardWrites } from '../src/agentWriteGuard'
import { writeReach } from '../src/agentWriteReach'
import { bismuthHome } from '../src/bismuthHome'
import { asideFolder, copiesFolder, copiesOf, copiesRoot, copiesShutTo, copiesWithin, COPY_NOTE, copySeams, dropFromCopies, dropFromSessionCopies, isInCopy, makeHiddenFreeCopy, readyCopiesFolders, removeHiddenFreeCopy } from '../src/hiddenFreeCopy'
import { buildDenyPaths, machineDenyPaths } from '../src/visibility'
import { listFiles, listMarkdown, listTree, walkDir } from '../src/files'
import { makeVault } from './helpers'
import { sweepTempDirs, tempDir } from './tempDirs'
import { useOwnTemp } from './support/ownTemp'

useOwnTemp()

const copies: string[] = []
afterAll(() => {
    for (const copy of copies) removeHiddenFreeCopy(copy)
    sweepTempDirs()
})

const SECRET = 'THE-SECRET-TEXT'
const HIDDEN = `---\nvisibility: hidden\n---\n${SECRET}\n`

function vaultWith() {
    const vault = realpathSync(makeVault({
        '.settings': 'folderVisibility:\n  Private: hidden\n  Empty: hidden\n  Chats: chat-only\n',
        'open.md': 'see ![[secret]]', 'sub/b.md': 'b', 'secret.md': HIDDEN, 'Private/a.md': SECRET, 'Mixed/one.md': HIDDEN, 'Chats/c.md': 'for chats',
        '.git/HEAD': 'x', '.daemon/memory/m.md': 'x', '.trash/t.md': 'x', '.claude/worktrees/w/open.md': 'x', '.claude/notes.md': 'kept', 'pic.png': 'x', 'pic.png.md': HIDDEN,
    }))
    const away = realpathSync(makeVault({ 'o.md': 'away' }))
    symlinkSync('secret.md', join(vault, 'to-secret.md'))
    symlinkSync(join(vault, 'Private'), join(vault, 'to-private'))
    symlinkSync('.', join(vault, 'to-all'))
    symlinkSync('.git', join(vault, 'to-git'))
    symlinkSync('nowhere', join(vault, 'dangling'))
    symlinkSync(join(vault, 'sub'), join(vault, 'to-sub'))
    symlinkSync(away, join(vault, 'away'))
    return { vault, away }
}

function filesOf(top: string, at = top): string[] {
    return readdirSync(at, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? filesOf(top, join(at, e.name)) : [relative(top, join(at, e.name))])).sort()
}

async function copyOf(vault: string, channel: 'chat' | 'daemon', more?: Parameters<typeof makeHiddenFreeCopy>[3]) {
    const copy = await makeHiddenFreeCopy(vault, await buildDenyPaths(vault, channel), channel, more)
    copies.push(copy)
    return copy
}

const recordOf = (channel: 'chat' | 'daemon', copy: string) => join(bismuthHome('copies'), channel, basename(copy))

const listOf = (folder: string) => (existsSync(folder) ? readdirSync(folder).sort() : [])

/** Every file of `vault` with its text, a link with where it leads. */
const contentsOf = (vault: string) =>
    filesOf(vault).map(rel => {
        const path = join(vault, rel)
        return [rel, lstatSync(path).isSymbolicLink() ? readlinkSync(path) : readFileSync(path, 'utf8')]
    })

describe('a copy without the hidden notes', () => {
    test('holds everything else, and no road to a hidden note', async () => {
        const { vault, away } = vaultWith()
        const copy = await copyOf(vault, 'daemon')
        expect(filesOf(copy)).toEqual(['.claude/notes.md', 'away', 'open.md', 'sub/b.md', 'to-sub'])
        // no folder that only held hidden notes, whose name would tell of them
        for (const gone of ['Private', 'Mixed', 'Chats', 'Empty', '.git', '.daemon', '.trash', '.settings']) expect(existsSync(join(copy, gone)), gone).toBe(false)
        expect(readFileSync(join(copy, 'open.md'), 'utf8')).toBe('see ![[secret]]')
        // a link into the vault leads to the same place in the copy, one out of it where it did
        expect([readlinkSync(join(copy, 'to-sub')), readlinkSync(join(copy, 'away'))]).toEqual(['sub', away])
    })

    test('has the chat-only notes for a chat', async () => {
        expect(filesOf(await copyOf(vaultWith().vault, 'chat'))).toContain('Chats/c.md')
    })

    test('leaves out a note hidden since the session started, and one hidden while it was copied', async () => {
        const { vault } = vaultWith()
        const atStart = await buildDenyPaths(vault, 'daemon')
        writeFileSync(join(vault, 'new.md'), HIDDEN)
        writeFileSync(join(vault, 'late.md'), 'open yet')
        const copy = await makeHiddenFreeCopy(vault, atStart, 'daemon', { copied: () => writeFileSync(join(vault, 'late.md'), HIDDEN) })
        copies.push(copy)
        expect([existsSync(join(copy, 'open.md')), existsSync(join(copy, 'new.md')), existsSync(join(copy, 'late.md'))]).toEqual([true, false, false])
    })

    test('loses a note that is hidden later, and nothing of the vault through a link', async () => {
        const { vault } = vaultWith()
        const copy = await copyOf(vault, 'daemon')
        writeFileSync(join(vault, 'sub/b.md'), HIDDEN)
        writeFileSync(join(vault, 'open.md'), HIDDEN)
        rmSync(join(copy, 'open.md'))
        symlinkSync(join(vault, 'open.md'), join(copy, 'open.md'))
        dropFromCopies(vault, await buildDenyPaths(vault, 'daemon'), 'daemon')
        expect(existsSync(join(copy, 'sub/b.md'))).toBe(false)
        expect(readFileSync(join(vault, 'open.md'), 'utf8')).toBe(HIDDEN)
    })

    test('is cleared for each kind of session in every copy that one may read, or closed to it whole', async () => {
        const { vault } = vaultWith()
        const [chats, daemons] = [await copyOf(vault, 'chat'), await copyOf(vault, 'daemon')]
        const has = () => [chats, daemons].map(copy => existsSync(join(copy, 'sub/b.md')))
        writeFileSync(join(vault, 'sub/b.md'), HIDDEN)
        expect(dropFromSessionCopies(vault, await buildDenyPaths(vault, 'daemon'), 'daemon')).toEqual([])
        expect(has()).toEqual([true, false])
        expect(dropFromSessionCopies(vault, await buildDenyPaths(vault, 'chat'), 'chat')).toEqual([])
        expect(has()).toEqual([false, false])

        const kept = await copyOf(vault, 'daemon')
        writeFileSync(join(vault, 'open.md'), HIDDEN)
        rmSync(recordOf('daemon', kept))
        mkdirSync(recordOf('daemon', kept))
        expect(dropFromSessionCopies(vault, await buildDenyPaths(vault, 'chat'), 'chat')).toEqual([copiesFolder('daemon', vault)])
        rmSync(recordOf('daemon', kept), { recursive: true })
    })

    test('is removed only where this process made it, and a link in it keeps what it leads to', async () => {
        const { vault, away } = vaultWith()
        const copy = await copyOf(vault, 'daemon')
        expect(copy.startsWith(copiesFolder('daemon', vault))).toBe(true)
        for (const other of [vault, away, copiesFolder('daemon', vault), join(copy, 'sub'), tempDir('not-a-copy-')]) expect(removeHiddenFreeCopy(other), other).toBe(false)
        expect(removeHiddenFreeCopy(copy)).toBe(true)
        expect([existsSync(copy), existsSync(recordOf('daemon', copy)), existsSync(join(away, 'o.md'))]).toEqual([false, false, true])
        expect(isInCopy(copy)).toBe(false)
    })

    test('is what Claude Code gets for a worktree, and the agent in it is told what it is', async () => {
        const { vault } = vaultWith()
        const hooks = guardWrites(writeReach(vault, await buildDenyPaths(vault, 'daemon'), { sources: [] }))
        const run = async (event: keyof typeof hooks, input: object) =>
            (await hooks[event]!.at(-1)!.hooks[0]!(input as never, undefined, { signal: new AbortController().signal })) as {
                hookSpecificOutput?: { worktreePath?: string; additionalContext?: string }
            }
        const copy = (await run('WorktreeCreate', { name: 'agent-1' })).hookSpecificOutput!.worktreePath!
        copies.push(copy)
        expect(lstatSync(copy).isDirectory()).toBe(true)
        expect(existsSync(join(copy, 'secret.md'))).toBe(false)
        expect((await run('SubagentStart', { cwd: copy })).hookSpecificOutput?.additionalContext).toBe(COPY_NOTE)
        expect((await run('SubagentStart', { cwd: vault })).hookSpecificOutput).toBeUndefined()
        expect((await run('PostToolUse', { cwd: vault, tool_response: { worktreePath: copy } })).hookSpecificOutput?.additionalContext).toBe(COPY_NOTE)
    })
})

describe('which folder is a copy, and of which vault', () => {
    test('is recorded where no agent reads or writes, not beside the copy', async () => {
        const { vault } = vaultWith()
        const copy = await copyOf(vault, 'daemon')
        expect(existsSync(`${copy}.from`)).toBe(false)
        expect(statSync(recordOf('daemon', copy)).mode & 0o777).toBe(0o600)
        expect(statSync(join(bismuthHome('copies'), 'daemon')).mode & 0o777).toBe(0o700)
        expect(machineDenyPaths()).toContain(bismuthHome('copies'))
    })

    for (const channel of ['chat', 'daemon'] as const) {
        test(`is not said by a link and a file in the copies folder (${channel})`, async () => {
            const { vault } = vaultWith()
            readyCopiesFolders(channel, vault)
            const forged = join(copiesFolder(channel, vault), `forged-${channel}`)
            symlinkSync(vault, forged)
            writeFileSync(`${forged}.from`, vault)
            const before = contentsOf(vault)
            dropFromCopies(vault, await buildDenyPaths(vault, channel), channel)
            expect(removeHiddenFreeCopy(forged)).toBe(false)
            expect(contentsOf(vault)).toEqual(before)
            unlinkSync(forged)
            rmSync(`${forged}.from`)
        })

        test(`takes nothing from the vault where the copy is a link to it (${channel})`, async () => {
            const { vault } = vaultWith()
            const copy = await copyOf(vault, channel)
            rmSync(copy, { recursive: true })
            symlinkSync(vault, copy)
            const before = contentsOf(vault)
            dropFromCopies(vault, await buildDenyPaths(vault, channel), channel)
            expect(contentsOf(vault)).toEqual(before)
            expect([listOf(copiesFolder(channel, vault)).includes(basename(copy)), existsSync(recordOf(channel, copy))]).toEqual([false, false])
        })
    }

    test('removing a copy that is a link removes the link alone', async () => {
        const { vault } = vaultWith()
        const copy = await copyOf(vault, 'daemon')
        rmSync(copy, { recursive: true })
        symlinkSync(vault, copy)
        const before = contentsOf(vault)
        expect(removeHiddenFreeCopy(copy)).toBe(true)
        expect(contentsOf(vault)).toEqual(before)
        expect(listOf(copiesFolder('daemon', vault))).not.toContain(basename(copy))
    })

    test('nothing is removed where the copies folder is a link', async () => {
        const { vault } = vaultWith()
        const copy = await copyOf(vault, 'daemon')
        writeFileSync(join(vault, 'sub/b.md'), HIDDEN)
        const base = copiesFolder('daemon', vault)
        const elsewhere = realpathSync(makeVault({ [`${basename(copy)}/sub/b.md`]: 'not of a copy' }))
        renameSync(base, `${base}.aside`)
        symlinkSync(elsewhere, base)
        try {
            dropFromCopies(vault, await buildDenyPaths(vault, 'daemon'), 'daemon')
            expect(removeHiddenFreeCopy(copy)).toBe(false)
            expect(filesOf(elsewhere)).toEqual([`${basename(copy)}/sub/b.md`])
        } finally {
            unlinkSync(base)
            renameSync(`${base}.aside`, base)
            rmSync(copy, { recursive: true, force: true })
        }
    })

    test.skipIf(process.platform === 'win32')('the vault stays whole where a script keeps putting a link to it in the place of the copy', async () => {
        const { vault } = vaultWith()
        const copy = await copyOf(vault, 'daemon')
        const names = Array.from({ length: 200 }, (_, i) => `h${i}.md`)
        for (const name of names) writeFileSync(join(vault, name), HIDDEN)
        const entries = await buildDenyPaths(vault, 'daemon')
        const record = readFileSync(recordOf('daemon', copy))
        const loop = Bun.spawn(['sh', '-c', 'while :; do mkdir "$1"; mv -T "$1" "$1.x" || mv "$1" "$1.x"; ln -s "$2" "$1"; rm -rf "$1" "$1.x"; done', 'sh', copy, vault], { stdout: 'ignore', stderr: 'ignore' })
        try {
            for (const end = Date.now() + 3000; Date.now() < end; ) {
                if (!existsSync(recordOf('daemon', copy))) writeFileSync(recordOf('daemon', copy), record)
                dropFromCopies(vault, entries, 'daemon')
            }
        } finally {
            loop.kill()
            await loop.exited
            rmSync(copy, { recursive: true, force: true })
            rmSync(`${copy}.x`, { recursive: true, force: true })
        }
        expect(names.filter(name => !existsSync(join(vault, name)))).toEqual([])
    }, 20_000)

    test.skipIf(process.platform === 'win32')('the vault stays whole where a script that works in the copy keeps swapping a folder of it for a link', async () => {
        const { vault } = vaultWith()
        const names = Array.from({ length: 200 }, (_, i) => `h${i}.md`)
        for (const name of names) for (const folder of ['sub', 'other']) {
            mkdirSync(join(vault, folder), { recursive: true })
            writeFileSync(join(vault, folder, name), 'x')
        }
        const copy = await copyOf(vault, 'daemon')
        for (const name of names) writeFileSync(join(vault, 'sub', name), HIDDEN)
        const entries = await buildDenyPaths(vault, 'daemon')
        symlinkSync(join(vault, 'other'), join(copy, 'lnk'))
        // relative names, which follow the copy where it is moved
        const loop = Bun.spawn(['sh', '-c', 'while :; do mv sub s; mv lnk sub; mv sub lnk; mv s sub; done'], { cwd: copy, stdout: 'ignore', stderr: 'ignore' })
        try {
            for (let i = 0; i < 40 && existsSync(copy); i++) dropFromCopies(vault, entries, 'daemon')
        } finally {
            loop.kill()
            await loop.exited
        }
        for (const folder of ['sub', 'other']) expect(names.filter(name => !existsSync(join(vault, folder, name))), folder).toEqual([])
    }, 20_000)

    test('two processes that clear the copies at once lose none, and no record', async () => {
        const { vault } = vaultWith()
        const mine: string[] = []
        for (let i = 0; i < 25; i++) mine.push(await copyOf(vault, 'daemon'))
        writeFileSync(join(vault, 'sub/b.md'), HIDDEN)
        // one that ended while it worked on a copy left its claim behind
        renameSync(recordOf('daemon', mine[0]!), join(bismuthHome('copies'), 'daemon', `.busy-999999999-${basename(mine[0]!)}`))
        const script = join(tempDir('clear-copies-'), 'clear.ts')
        writeFileSync(script, `
            import { dropFromCopies } from ${JSON.stringify(join(import.meta.dir, '../src/hiddenFreeCopy.ts'))}
            import { buildDenyPaths } from ${JSON.stringify(join(import.meta.dir, '../src/visibility.ts'))}
            const vault = process.argv[2]
            const entries = await buildDenyPaths(vault, 'daemon')
            while (Date.now() < Number(process.argv[3])) {}
            dropFromCopies(vault, entries, 'daemon')`)
        const at = String(Date.now() + 1500)
        const codes = await Promise.all([0, 1, 2].map(() => Bun.spawn([process.execPath, script, vault, at], { env: process.env, stdout: 'ignore', stderr: 'inherit' }).exited))
        expect(codes).toEqual([0, 0, 0])
        for (const copy of mine) expect([existsSync(join(copy, 'open.md')), existsSync(join(copy, 'sub/b.md')), existsSync(recordOf('daemon', copy))]).toEqual([true, false, true])
    }, 30_000)

    test('a link out of the vault goes once what it leads to is hidden', async () => {
        const { vault, away } = vaultWith()
        const copy = await copyOf(vault, 'daemon')
        const entries = [...await buildDenyPaths(vault, 'daemon'), { rel: 'away/o.md', abs: join(vault, 'away/o.md') }]
        dropFromCopies(vault, entries, 'daemon')
        expect([existsSync(join(copy, 'away/o.md')), existsSync(join(copy, 'open.md')), existsSync(join(away, 'o.md'))]).toEqual([false, true, true])
    })

    test('a copy that another process works on is waited for only by a session of its own vault', async () => {
        const [{ vault }, { vault: second }] = [vaultWith(), vaultWith()]
        const copy = await copyOf(vault, 'daemon')
        const [entries, theirs] = [await buildDenyPaths(vault, 'daemon'), await buildDenyPaths(second, 'daemon')]
        // the process that runs this one lives as long as it does
        const held = join(bismuthHome('copies'), 'daemon', `.busy-${process.ppid}-${basename(copy)}`)
        renameSync(recordOf('daemon', copy), held)
        try {
            const started = Date.now()
            dropFromCopies(second, theirs, 'daemon')
            expect(Date.now() - started).toBeLessThan(2000)
            expect(() => dropFromCopies(vault, entries, 'daemon')).toThrow('too long')
        } finally {
            renameSync(held, recordOf('daemon', copy))
        }
    }, 20_000)

    test('a record that cannot be read lets no session start beside a copy with a hidden note', async () => {
        const { vault } = vaultWith()
        const copy = await copyOf(vault, 'daemon')
        writeFileSync(join(vault, 'sub/b.md'), HIDDEN)
        const entries = await buildDenyPaths(vault, 'daemon')
        const [record, text] = [recordOf('daemon', copy), readFileSync(recordOf('daemon', copy))]
        rmSync(record)
        mkdirSync(record)
        expect(() => dropFromCopies(vault, entries, 'daemon')).toThrow()
        rmSync(record, { recursive: true })
        writeFileSync(record, text)
        dropFromCopies(vault, entries, 'daemon')
        expect(existsSync(join(copy, 'sub/b.md'))).toBe(false)
    })

    test('a session does not start where a copy keeps a hidden note', async () => {
        const { vault } = vaultWith()
        const copy = await copyOf(vault, 'daemon')
        writeFileSync(join(vault, 'sub/b.md'), HIDDEN)
        const entries = await buildDenyPaths(vault, 'daemon')
        rmSync(asideFolder(), { recursive: true, force: true })
        writeFileSync(asideFolder(), 'in the way')
        expect(() => dropFromCopies(vault, entries, 'daemon')).toThrow()
        rmSync(asideFolder())
        dropFromCopies(vault, entries, 'daemon')
        expect([existsSync(join(copy, 'sub/b.md')), existsSync(join(copy, 'open.md'))]).toEqual([false, true])
    })

    test('a folder of the copy that is a link to the vault keeps the vault whole', async () => {
        const { vault } = vaultWith()
        const copy = await copyOf(vault, 'daemon')
        writeFileSync(join(vault, 'sub/b.md'), HIDDEN)
        rmSync(join(copy, 'sub'), { recursive: true })
        symlinkSync(join(vault, 'sub'), join(copy, 'sub'))
        const before = contentsOf(vault)
        dropFromCopies(vault, await buildDenyPaths(vault, 'daemon'), 'daemon')
        expect(contentsOf(vault)).toEqual(before)
        expect(existsSync(join(copy, 'open.md'))).toBe(true)
    })

    describe('where a program works in the copy, so that it cannot be moved', () => {
        // as Windows answers
        const inUse = async (code: string, work: () => void | Promise<void>) => {
            const was = { ...copySeams }
            copySeams.platform = 'win32'
            copySeams.moveAside = () => { throw Object.assign(new Error('in use'), { code }) }
            try {
                await work()
            } finally {
                Object.assign(copySeams, was)
            }
        }

        test('the hidden notes go and the rest stays, with what the agent wrote', async () => {
            const { vault } = vaultWith()
            for (const rel of ['Later/a.md', 'Later/deep/b.md', 'Later/deep/c/d.md']) {
                mkdirSync(dirname(join(vault, rel)), { recursive: true })
                writeFileSync(join(vault, rel), 'open')
            }
            const copy = await copyOf(vault, 'daemon')
            writeFileSync(join(copy, 'sub/work.md'), 'written by the agent')
            // a note in the folder that is hidden whole, and a link in it to one of the person's own folders
            symlinkSync(join(vault, 'sub'), join(copy, 'Later/deep/way-out'))
            writeFileSync(join(vault, 'sub/b.md'), HIDDEN)
            writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Private: hidden\n  Later: hidden\n')
            const before = contentsOf(vault)
            for (const code of ['EPERM', 'EACCES', 'EBUSY']) await inUse(code, async () => dropFromCopies(vault, await buildDenyPaths(vault, 'daemon'), 'daemon'))
            expect(contentsOf(vault)).toEqual(before)
            for (const rel of ['sub/b.md', 'Later/a.md', 'Later/deep/b.md', 'Later/deep/c/d.md']) expect(existsSync(join(copy, rel)), rel).toBe(false)
            expect(readFileSync(join(copy, 'sub/work.md'), 'utf8')).toBe('written by the agent')
            expect([existsSync(join(copy, 'open.md')), existsSync(recordOf('daemon', copy))]).toEqual([true, true])
        })

        test('a link in it is not followed into the vault', async () => {
            const { vault } = vaultWith()
            const copy = await copyOf(vault, 'daemon')
            writeFileSync(join(vault, 'sub/b.md'), HIDDEN)
            rmSync(join(copy, 'sub'), { recursive: true })
            symlinkSync(join(vault, 'sub'), join(copy, 'sub'))
            const before = contentsOf(vault)
            await inUse('EPERM', async () => dropFromCopies(vault, await buildDenyPaths(vault, 'daemon'), 'daemon'))
            expect(contentsOf(vault)).toEqual(before)
            // it leads to what is hidden by now
            expect([existsSync(join(copy, 'sub')), existsSync(join(copy, 'open.md'))]).toEqual([false, true])
        })

        test('one that another failure keeps in place, or another system, is not cleared there', async () => {
            for (const [code, platform] of [['EIO', 'win32'], ['EACCES', 'linux']] as const) {
                const { vault } = vaultWith()
                const copy = await copyOf(vault, 'daemon')
                writeFileSync(join(vault, 'sub/b.md'), HIDDEN)
                await inUse(code, async () => {
                    copySeams.platform = platform
                    dropFromCopies(vault, await buildDenyPaths(vault, 'daemon'), 'daemon')
                })
                expect(existsSync(copy)).toBe(false)
            }
        })

        /** A copy where an agent put a folder in the place of a note that is hidden now, with a folder `aa` in it. */
        const withFolderAtNote = async () => {
            const { vault } = vaultWith()
            const copy = await copyOf(vault, 'daemon')
            const at = join(copy, 'sub/b.md')
            rmSync(at)
            mkdirSync(join(at, 'aa/deep'), { recursive: true })
            for (const rel of ['aa/x.md', 'aa/deep/y.md', 'open.md', '.settings']) writeFileSync(join(at, rel), 'x')
            writeFileSync(join(vault, 'sub/b.md'), HIDDEN)
            // what a wrong turn would need to go on in the vault
            mkdirSync(join(vault, 'aa/deep'), { recursive: true })
            return { vault, copy, at }
        }

        test('a folder in the place of a hidden note goes with all it holds', async () => {
            const { vault, copy, at } = await withFolderAtNote()
            await inUse('EBUSY', async () => dropFromCopies(vault, await buildDenyPaths(vault, 'daemon'), 'daemon'))
            expect([existsSync(at), existsSync(join(copy, 'open.md')), existsSync(join(vault, 'aa/deep'))]).toEqual([false, true, true])
        })

        test('nothing of the vault goes where a script swaps a folder for a link to it at any moment', async () => {
            for (const swapped of ['sub/b.md/aa', 'sub/b.md', 'sub', '']) {
                const { vault, copy } = await withFolderAtNote()
                const before = contentsOf(vault)
                let isSwapped = false
                await inUse('EBUSY', async () => {
                    copySeams.emptied = () => {
                        if (isSwapped) return
                        isSwapped = true
                        renameSync(join(copy, swapped), `${copy}-moved`)
                        symlinkSync(vault, join(copy, swapped))
                    }
                    const entries = await buildDenyPaths(vault, 'daemon')
                    try {
                        dropFromCopies(vault, entries, 'daemon')
                    } catch {
                        // no session starts beside it
                    }
                })
                expect(isSwapped).toBe(true)
                expect(contentsOf(vault), swapped).toEqual(before)
                expect(existsSync(join(vault, 'aa/deep')), swapped).toBe(true)
                rmSync(`${copy}-moved`, { recursive: true, force: true })
            }
        })

        test('a folder that is a link by the time it is entered is not gone into', async () => {
            const { vault, copy, at } = await withFolderAtNote()
            const before = contentsOf(vault)
            await inUse('EBUSY', async () => {
                const enter = process.chdir
                process.chdir = dir => {
                    if (dir === 'sub') {
                        process.chdir = enter
                        rmSync(join(copy, 'sub'), { recursive: true })
                        symlinkSync(join(vault, 'sub'), join(copy, 'sub'))
                    }
                    enter.call(process, dir)
                }
                try {
                    dropFromCopies(vault, await buildDenyPaths(vault, 'daemon'), 'daemon')
                } finally {
                    process.chdir = enter
                }
            })
            expect(contentsOf(vault)).toEqual(before)
            expect(existsSync(at)).toBe(false)
        })
    })

    test('a link round in a circle in the copy costs nothing', async () => {
        const { vault } = vaultWith()
        const copy = await copyOf(vault, 'daemon')
        writeFileSync(join(vault, 'sub/b.md'), HIDDEN)
        rmSync(join(copy, 'sub'), { recursive: true })
        symlinkSync('sub', join(copy, 'sub'))
        const before = contentsOf(vault)
        dropFromCopies(vault, await buildDenyPaths(vault, 'daemon'), 'daemon')
        expect(contentsOf(vault)).toEqual(before)
        expect([existsSync(join(copy, 'open.md')), existsSync(recordOf('daemon', copy))]).toEqual([true, true])
    })
})

describe('what an agent did in its copy is not lost', () => {
    /** The vault with `n` folders, its copy with a file of the agent in each, and a hidden note in each since. */
    const worked = async (n: number) => {
        const { vault } = vaultWith()
        const folders = Array.from({ length: n }, (_, i) => `deep/f${i}`)
        for (const f of folders) {
            mkdirSync(join(vault, f), { recursive: true })
            writeFileSync(join(vault, f, 'h.md'), 'x')
        }
        const copy = await copyOf(vault, 'daemon')
        for (const f of folders) writeFileSync(join(copy, f, 'work.md'), f)
        for (const f of folders) writeFileSync(join(vault, f, 'h.md'), HIDDEN)
        const entries = await buildDenyPaths(vault, 'daemon')
        return { vault, copy, folders, entries }
    }
    const work = (copy: string, folders: string[]) => folders.filter(f => !existsSync(join(copy, f, 'work.md')))
    const child = (text: string, ...args: string[]) => {
        const script = join(tempDir('copy-child-'), 'child.ts')
        writeFileSync(script, `
            import { dropFromCopies } from ${JSON.stringify(join(import.meta.dir, '../src/hiddenFreeCopy.ts'))}
            import { buildDenyPaths } from ${JSON.stringify(join(import.meta.dir, '../src/visibility.ts'))}
            const entries = await buildDenyPaths(process.argv[2], 'daemon')
            ${text}`)
        return Bun.spawn([process.execPath, script, ...args], { env: process.env, stdout: 'pipe', stderr: 'ignore' })
    }

    test('when the app is killed while it takes notes out, the next session goes on with the copy', async () => {
        const { vault, copy, folders, entries } = await worked(300)
        let away = 0
        for (let i = 0; i < 6; i++) {
            const p = child(`console.log('go'); dropFromCopies(process.argv[2], entries, 'daemon')`, vault)
            await p.stdout.getReader().read()
            // killed as soon as the copy is away
            for (const end = Date.now() + 1000; existsSync(copy) && p.exitCode === null && Date.now() < end; ) await Bun.sleep(0)
            await Bun.sleep(i * 3)
            p.kill(9)
            await p.exited
            if (!existsSync(copy)) away++
        }
        expect(away).toBeGreaterThan(0)
        dropFromCopies(vault, entries, 'daemon')
        expect(work(copy, folders)).toEqual([])
        expect(folders.filter(f => existsSync(join(copy, f, 'h.md')))).toEqual([])
        expect(JSON.parse(readFileSync(recordOf('daemon', copy), 'utf8'))).toEqual({ copy, vault })
    }, 60_000)

    test('a removal that stopped between two folders is finished where it stopped', async () => {
        const { vault, copy, entries } = await worked(1)
        const room = join(asideFolder(), 'held-stopped')
        mkdirSync(room, { recursive: true })
        renameSync(copy, join(room, 'copy'))
        renameSync(join(room, 'copy/deep'), join(room, 'part-0'))
        renameSync(join(room, 'part-0/f0'), join(room, 'part-1'))
        writeFileSync(join(room, 'taking'), 'deep/f0/h.md')
        writeFileSync(recordOf('daemon', copy), JSON.stringify({ copy, vault, aside: room }))
        dropFromCopies(vault, entries, 'daemon')
        expect([readFileSync(join(copy, 'deep/f0/work.md'), 'utf8'), existsSync(join(copy, 'deep/f0/h.md')), existsSync(room)]).toEqual(['deep/f0', false, false])
    })

    test.skipIf(process.platform === 'win32')('a held copy stays where its record cannot be written', async () => {
        const { vault, copy, entries } = await worked(1)
        const room = join(asideFolder(), 'held-full')
        mkdirSync(room, { recursive: true })
        renameSync(copy, join(room, 'copy'))
        writeFileSync(recordOf('daemon', copy), JSON.stringify({ copy, vault, aside: room }))
        const script = join(tempDir('copy-full-'), 'full.ts')
        writeFileSync(script, `
            import { dropFromCopies } from ${JSON.stringify(join(import.meta.dir, '../src/hiddenFreeCopy.ts'))}
            dropFromCopies(process.argv[2], [], 'daemon')`)
        // no file may grow, as on a full disk
        await Bun.spawn(['sh', '-c', 'ulimit -f 0; exec "$0" "$@"', process.execPath, script, vault], { env: process.env, stdout: 'ignore', stderr: 'ignore' }).exited
        dropFromCopies(vault, entries, 'daemon')
        expect(readFileSync(join(copy, 'deep/f0/work.md'), 'utf8')).toBe('deep/f0')
    }, 20_000)

    test('what is written while the copy is away is in it afterwards', async () => {
        const { vault, copy, folders, entries } = await worked(300)
        const p = child(`
            const { mkdirSync, writeFileSync } = require('node:fs')
            const copy = process.argv[3]
            console.log('go')
            for (let i = 0; ; i++) {
                mkdirSync(copy + '/new', { recursive: true })
                try { writeFileSync(copy + '/new/w' + i + '.md', 'x'); console.log('w' + i + '.md') } catch {}
                await Bun.sleep(1)
            }`, vault, copy)
        const out: string[] = []
        const reading = (async () => {
            for await (const chunk of p.stdout) out.push(new TextDecoder().decode(chunk))
        })()
        for (const end = Date.now() + 5000; !out.length && Date.now() < end; ) await Bun.sleep(5)
        dropFromCopies(vault, entries, 'daemon')
        p.kill(9)
        await reading
        const written = out.join('').split('\n').filter(l => l.startsWith('w') && l.endsWith('.md'))
        const there = new Set(filesOf(copy).map(f => basename(f)))
        expect(written.length).toBeGreaterThan(0)
        expect(written.filter(w => !there.has(w))).toEqual([])
        expect(work(copy, folders)).toEqual([])
    }, 60_000)
})

describe('the folders of the copies', () => {
    test('each vault has its own for each channel, by whatever road it is named', () => {
        const [{ vault }, other] = [vaultWith(), vaultWith().vault]
        const road = join(tempDir('road-'), 'vault')
        symlinkSync(vault, road)
        expect(new Set([vault, other].flatMap(v => ['chat', 'daemon'].map(c => copiesFolder(c as 'chat', v)))).size).toBe(4)
        expect(copiesFolder('chat', road)).toBe(copiesFolder('chat', vault))
        expect(dirname(copiesFolder('chat', vault))).toBe(copiesRoot())
    })

    test('a daemon session closes those of the chats of its vault, a chat none of its own', () => {
        const { vault } = vaultWith()
        expect(copiesShutTo('chat', vault)).not.toContain(copiesFolder('chat', vault))
        expect(copiesShutTo('daemon', vault)).toContain(copiesFolder('chat', vault))
        expect(copiesShutTo('daemon', vault)).not.toContain(copiesFolder('daemon', vault))
    })

    test('one of a vault that was renamed, or of an earlier build, is closed to every session, one of a known vault is not taken for such', () => {
        const [{ vault }, other] = [vaultWith(), vaultWith().vault]
        const old = join(copiesRoot(), 'chat')
        for (const folder of [old, asideFolder()]) mkdirSync(folder, { recursive: true })
        readyCopiesFolders('chat', other)
        for (const channel of ['chat', 'daemon'] as const) expect(copiesShutTo(channel, vault, [other])).not.toContain(copiesFolder('chat', other))
        const was = copiesFolder('chat', vault)
        mkdirSync(join(was, 'copy'), { recursive: true })
        renameSync(vault, `${vault}-new`)
        for (const channel of ['chat', 'daemon'] as const) {
            const shut = copiesShutTo(channel, `${vault}-new`, [other])
            expect(shut).toEqual(expect.arrayContaining([was, old]))
            expect(shut).not.toContain(asideFolder())
            expect(shut).not.toContain(copiesFolder(channel, `${vault}-new`))
        }
        // one with nothing in it takes no rule
        rmSync(join(was, 'copy'), { recursive: true })
        expect(copiesShutTo('chat', `${vault}-new`, [other])).not.toContain(was)
        rmSync(old, { recursive: true })
    })

    test('a copy in the folder of an earlier build loses what is hidden', async () => {
        const { vault } = vaultWith()
        const copy = await copyOf(vault, 'daemon')
        const old = join(copiesRoot(), 'daemon', basename(copy))
        mkdirSync(dirname(old), { recursive: true })
        renameSync(copy, old)
        writeFileSync(recordOf('daemon', copy), JSON.stringify({ copy: old, vault }))
        writeFileSync(join(vault, 'sub/b.md'), HIDDEN)
        dropFromCopies(vault, await buildDenyPaths(vault, 'daemon'), 'daemon')
        expect([existsSync(join(old, 'sub/b.md')), existsSync(join(old, 'open.md'))]).toEqual([false, true])
        rmSync(dirname(old), { recursive: true })
    })

    test('another vault closes both, and they are there to be closed', () => {
        const { vault } = vaultWith()
        const both = [copiesFolder('chat', vault), copiesFolder('daemon', vault)]
        expect(both.map(p => existsSync(p))).toEqual([false, false])
        expect(copiesOf(vault)).toEqual(expect.arrayContaining(both))
        expect(both.map(p => existsSync(p))).toEqual([true, true])
    })
})

describe('a copy that is being made', () => {
    test('leaves out a file that goes away meanwhile', async () => {
        const { vault } = vaultWith()
        const copy = await copyOf(vault, 'daemon', { listed: () => rmSync(join(vault, 'sub/b.md')) })
        expect([existsSync(join(copy, 'sub/b.md')), existsSync(join(copy, 'open.md'))]).toEqual([false, true])
    })

    test('is where no session reads or writes until it is whole', async () => {
        const { vault } = vaultWith()
        const had = listOf(copiesFolder('daemon', vault))
        let rooms = 0
        const copy = await copyOf(vault, 'daemon', { copied: () => {
            expect(listOf(copiesFolder('daemon', vault))).toEqual(had)
            rooms = listOf(asideFolder()).length
        } })
        expect(rooms).toBeGreaterThan(0)
        expect(listOf(asideFolder()).length).toBe(rooms - 1)
        expect(machineDenyPaths()).toContain(asideFolder())
        expect(filesOf(copy)).toContain('open.md')
    })

    test('is removed with its record where something fails', async () => {
        const { vault } = vaultWith()
        const had = () => [listOf(copiesFolder('daemon', vault)), listOf(join(bismuthHome('copies'), 'daemon'))]
        const before = had()
        await expect(copyOf(vault, 'daemon', { copied: () => { throw new Error('half-way') } })).rejects.toThrow('half-way')
        expect(had()).toEqual(before)
    })
})

test('a vault around the temp folder does not list the copies as notes of its own', async () => {
    const top = realpathSync(tmpdir())
    writeFileSync(join(top, 'mine.md'), 'mine')
    const copy = await copyOf(vaultWith().vault, 'daemon')
    const rel = copiesWithin(top)!
    expect(copy.startsWith(join(top, rel))).toBe(true)
    const lists = [await listMarkdown(top), await listFiles(top), (await walkDir(top, () => true)).map(e => e.rel), (await listTree(top)).map(e => e.path)]
    for (const list of lists) {
        expect(list).toContain('mine.md')
        expect(list.filter(p => p.startsWith(rel))).toEqual([])
    }
    // in the copy, and in a vault beside it, nothing is left out
    expect(await listMarkdown(copy)).toContain('open.md')
    expect(copiesWithin(copy)).toBeUndefined()
    expect(copiesWithin(vaultWith().vault)).toBeUndefined()
    expect(copiesWithin(copiesRoot())).toBeUndefined()
})
