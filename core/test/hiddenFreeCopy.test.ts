// The copy an agent works in where it asks for a git worktree of a vault that hides something: every note but the
// hidden ones, by any road to them.
import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, join, relative } from 'node:path'
import { guardWrites } from '../src/agentWriteGuard'
import { writeReach } from '../src/agentWriteReach'
import { bismuthHome } from '../src/bismuthHome'
import { asideFolder, copiesFolder, COPY_NOTE, dropFromCopies, isInCopy, makeHiddenFreeCopy, readyCopiesFolders, removeHiddenFreeCopy } from '../src/hiddenFreeCopy'
import { buildDenyPaths, machineDenyPaths } from '../src/visibility'
import { makeVault } from './helpers'
import { sweepTempDirs, tempDir } from './tempDirs'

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

    test('is removed only where this process made it, and a link in it keeps what it leads to', async () => {
        const { vault, away } = vaultWith()
        const copy = await copyOf(vault, 'daemon')
        expect(copy.startsWith(copiesFolder('daemon'))).toBe(true)
        for (const other of [vault, away, copiesFolder('daemon'), join(copy, 'sub'), tempDir('not-a-copy-')]) expect(removeHiddenFreeCopy(other), other).toBe(false)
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
            readyCopiesFolders(channel)
            const forged = join(copiesFolder(channel), `forged-${channel}`)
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
            expect([listOf(copiesFolder(channel)).includes(basename(copy)), existsSync(recordOf(channel, copy))]).toEqual([false, false])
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
        expect(listOf(copiesFolder('daemon'))).not.toContain(basename(copy))
    })

    test('nothing is removed where the copies folder is a link', async () => {
        const { vault } = vaultWith()
        const copy = await copyOf(vault, 'daemon')
        writeFileSync(join(vault, 'sub/b.md'), HIDDEN)
        const base = copiesFolder('daemon')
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

describe('a copy that is being made', () => {
    test('leaves out a file that goes away meanwhile', async () => {
        const { vault } = vaultWith()
        const copy = await copyOf(vault, 'daemon', { listed: () => rmSync(join(vault, 'sub/b.md')) })
        expect([existsSync(join(copy, 'sub/b.md')), existsSync(join(copy, 'open.md'))]).toEqual([false, true])
    })

    test('is where no session reads or writes until it is whole', async () => {
        const { vault } = vaultWith()
        const had = listOf(copiesFolder('daemon'))
        let rooms = 0
        const copy = await copyOf(vault, 'daemon', { copied: () => {
            expect(listOf(copiesFolder('daemon'))).toEqual(had)
            rooms = listOf(asideFolder()).length
        } })
        expect(rooms).toBeGreaterThan(0)
        expect(listOf(asideFolder()).length).toBe(rooms - 1)
        expect(machineDenyPaths()).toContain(asideFolder())
        expect(filesOf(copy)).toContain('open.md')
    })

    test('is removed with its record where something fails', async () => {
        const { vault } = vaultWith()
        const had = () => [listOf(copiesFolder('daemon')), listOf(join(bismuthHome('copies'), 'daemon'))]
        const before = had()
        await expect(copyOf(vault, 'daemon', { copied: () => { throw new Error('half-way') } })).rejects.toThrow('half-way')
        expect(had()).toEqual(before)
    })
})
