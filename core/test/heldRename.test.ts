// heldRename.ts and heldFolder.ts: moves and new folders land in the folders that were checked, whatever a script leads
// the paths to meanwhile. linkedMoves.test.ts has the way that systems without the call take.
import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import * as fs from 'node:fs'
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { deleteEntry, moveEntry, writeNote } from '../src/files'
import type { BeforeRename } from '../src/guardedRename'
import { newRunId, writeRun } from '../src/daemonRuns/store'
import { makeHeld } from '../src/heldFolder'
import { canHoldBoth, renameHeld, withoutNewNames } from '../src/heldRename'
import { standIn } from '../src/standIn'
import { isSamePlace } from '../src/samePlace'
import { makeVault, tempDir } from './helpers'
import { sweepTempDirs } from './tempDirs'

afterAll(sweepTempDirs)

const isWindows = process.platform === 'win32'
const PROCESS = '---\nname: mail\ncommand: echo\nenabled: true\n---\n'
const vaultWith = (files: Record<string, string> = {}): string =>
    realpathSync(makeVault({ '.settings': 'a: 1\n', '.daemon/processes/mail.md': PROCESS, 'Open/n.md': 'note', 'Else/x.md': 'x', '.trash/0-x.md': 'x', ...files }))
const read = (...at: string[]) => readFileSync(join(...at), 'utf8')

/** Puts a link to `to` in place of the folder `at`, which stays beside it. */
function lead(vault: string, at: string, to: string): void {
    renameSync(join(vault, at), join(vault, `${at}-aside`))
    symlinkSync(to, join(vault, at))
}
/** The same at the first rename alone. */
const leadOnce = (vault: string, at: string, to: string): BeforeRename => () => {
    if (!lstatSync(join(vault, at)).isSymbolicLink()) lead(vault, at, to)
}

const priorDaemon = process.env.BISMUTH_DAEMON_DIR
beforeEach(() => {
    process.env.BISMUTH_DAEMON_DIR = tempDir('held-machine-')
})
afterEach(() => {
    if (priorDaemon === undefined) delete process.env.BISMUTH_DAEMON_DIR
    else process.env.BISMUTH_DAEMON_DIR = priorDaemon
})

test('the systems with links that any program may make hold both folders', () => {
    expect(canHoldBoth()).toBe(process.platform === 'darwin' || process.platform === 'linux')
})

describe.skipIf(isWindows)('a move between two folders', () => {
    // `other` is a vault this machine does not know
    for (const [whose, places] of [
        ['this vault', (v: string) => v],
        ['a vault it does not know', () => vaultWith()],
    ] as const)
        test(`lands in the folder that was checked, not in the definitions of ${whose}`, () => {
            for (const act of ['move', 'delete'] as const) {
                const vault = vaultWith()
                const definitions = join(places(vault), '.daemon/processes')
                const at = act === 'move' ? 'Else' : '.trash'
                const swap = leadOnce(vault, at, definitions)
                if (act === 'move') moveEntry(vault, 'Open/n.md', 'Else/n.md', swap)
                else deleteEntry(vault, 'Open/n.md', undefined, swap)
                expect(readdirSync(definitions), act).toEqual(['mail.md'])
                expect(readdirSync(join(vault, `${at}-aside`)).filter(n => n.endsWith('n.md')), act).toHaveLength(1)
                expect(existsSync(join(vault, 'Open/n.md')), act).toBe(false)
            }
        })

    test('takes the entry of the folder that was checked, not the one its path leads to by then', () => {
        const vault = vaultWith({ 'Open/mail.md': 'a note' })
        moveEntry(vault, 'Open/mail.md', 'Else/mail.md', leadOnce(vault, 'Open', join(vault, '.daemon/processes')))
        expect(read(vault, '.daemon/processes/mail.md')).toBe(PROCESS)
        expect(read(vault, 'Else/mail.md')).toBe('a note')
    })

    test('takes no whole folder of another vault away, nor puts one there', () => {
        const [vault, other] = [vaultWith({ 'Open/Sub/a.md': 'mine' }), vaultWith({ 'Sub/a.md': 'theirs' })]
        moveEntry(vault, 'Open/Sub', 'Else/Sub', name => {
            if (name !== 'Else/Sub') return
            lead(vault, 'Open', other)
            lead(vault, 'Else', join(other, 'Open'))
        })
        expect(read(other, 'Sub/a.md')).toBe('theirs')
        expect(readdirSync(join(other, 'Open'))).toEqual(['n.md'])
        expect(read(vault, 'Else-aside/Sub/a.md')).toBe('mine')
    })

    test('is refused with nothing moved when a folder is another since the check', () => {
        for (const at of ['Open', 'Else']) {
            const [vault, other] = [vaultWith(), vaultWith()]
            const places = new Map(['Open', 'Else'].map(d => [d, join(vault, d)]))
            lead(vault, at, join(other, at))
            expect(() => renameHeld(vault, 'Open/n.md', 'Else/n.md', { places }), at).toThrow(`${at} was replaced while Open/n.md was moved`)
            for (const v of [vault, other]) expect(readdirSync(join(v, 'Else')), at).toEqual(['x.md'])
            expect(read(other, 'Open/n.md'), at).toBe('note')
        }
    })

    test('is refused where a link leads to files that decide what the daemon runs', () => {
        const [vault, other] = [vaultWith(), vaultWith()]
        writeFileSync(join(process.env.BISMUTH_DAEMON_DIR!, 'vaults.json'), JSON.stringify([other]))
        lead(vault, 'Else', join(other, '.daemon/processes'))
        expect(() => renameHeld(vault, 'Open/n.md', 'Else/n.md')).toThrow('decide what the daemon runs')
        expect(() => renameHeld(vault, 'Else/mail.md', 'Open/mail.md')).toThrow('decide what the daemon runs')
        expect(readdirSync(join(other, '.daemon/processes'))).toEqual(['mail.md'])
        // the vault's own, by their own path
        renameHeld(vault, '.daemon/processes/mail.md', '.daemon/processes/post.md')
        expect(readdirSync(join(vault, '.daemon/processes'))).toEqual(['post.md'])
    })

    test('replaces nothing, also what took the name in the last moment', () => {
        const vault = vaultWith()
        expect(() => renameHeld(vault, 'Open/n.md', 'Else/x.md')).toThrow('already exists: Else/x.md')
        expect(() => moveEntry(vault, 'Open/n.md', 'Else/new.md', () => writeFileSync(join(vault, 'Else/new.md'), 'theirs'))).toThrow('already exists: Else/new.md')
        expect([read(vault, 'Else/x.md'), read(vault, 'Else/new.md'), read(vault, 'Open/n.md')]).toEqual(['x', 'theirs', 'note'])
    })

    test('replaces nothing on a disk that cannot tell a new name from a taken one', () => {
        withoutNewNames(true)
        try {
            const vault = vaultWith({ 'Open/Sub/a.md': 'a' })
            const at = join(vault, 'Else/new.md')
            for (const flag of ['w', 'wx'] as const) {
                expect(() => moveEntry(vault, 'Open/n.md', 'Else/new.md', () => writeFileSync(at, 'theirs', { flag })), flag).toThrow(/exist/i)
                expect(read(vault, 'Open/n.md'), flag).toBe('note')
                rmSync(at, { force: true })
            }
            // a move that fails leaves nothing at the new name
            expect(() => moveEntry(vault, 'Open/n.md', 'Else/new.md', () => renameSync(join(vault, 'Open/n.md'), join(vault, 'n.md')))).toThrow('ENOENT')
            expect(readdirSync(join(vault, 'Else'))).toEqual(['x.md'])
            renameSync(join(vault, 'n.md'), join(vault, 'Open/n.md'))
            moveEntry(vault, 'Open/n.md', 'Else/new.md')
            moveEntry(vault, 'Open/Sub', 'Else/Sub')
            const swap = () => {
                renameSync(join(vault, 'Else/Sub'), join(vault, 'Sub'))
                writeFileSync(join(vault, 'Else/Sub'), 'a file by now')
                writeFileSync(join(vault, 'Open/Sub'), 'theirs')
            }
            expect(() => moveEntry(vault, 'Else/Sub', 'Open/Sub', swap)).toThrow('already exists')
            expect(read(vault, 'Open/Sub')).toBe('theirs')
            for (const at of ['Open/Sub', 'Else/Sub']) rmSync(join(vault, at))
            renameSync(join(vault, 'Sub'), join(vault, 'Else/Sub'))
            symlinkSync('x.md', join(vault, 'Else/link.md'))
            moveEntry(vault, 'Else/link.md', 'Open/link.md')
            expect([read(vault, 'Else/new.md'), read(vault, 'Else/Sub/a.md'), readdirSync(join(vault, 'Open'))]).toEqual(['note', 'a', ['link.md']])
        } finally {
            withoutNewNames(false)
        }
    })

    // the superuser reads every folder
    test.skipIf(process.getuid?.() === 0)('goes into a folder that may be written to and not listed', () => {
        const vault = vaultWith()
        chmodSync(join(vault, 'Else'), 0o300)
        try {
            moveEntry(vault, 'Open/n.md', 'Else/n.md')
        } finally {
            chmodSync(join(vault, 'Else'), 0o700)
        }
        expect(read(vault, 'Else/n.md')).toBe('note')
    })

    test('goes into a folder whose real place the system does not give, as macOS for one that is not listed', () => {
        const vault = vaultWith()
        const ask = realpathSync.native
        const asked = spyOn(fs.realpathSync, 'native').mockImplementation(((path: string) => {
            if (path === '.') throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
            return ask(path)
        }) as typeof ask)
        try {
            moveEntry(vault, 'Open/n.md', 'Else/deep/n.md')
            // a link on the way still shows
            symlinkSync(join(vault, 'Else'), join(vault, 'Way'))
            expect(standIn(join(vault, 'Way/deep'), real => real)).toBe(join(vault, 'Else/deep'))
        } finally {
            asked.mockRestore()
        }
        expect(read(vault, 'Else/deep/n.md')).toBe('note')
    })

    test('says which entry is gone', () => {
        const vault = vaultWith()
        expect(() => renameHeld(vault, 'Open/none.md', 'Else/none.md')).toThrow('does not exist: Open/none.md')
        expect(() => moveEntry(vault, 'Open/n.md', 'Else/n.md', () => unlinkSync(join(vault, 'Open/n.md')))).toThrow('ENOENT')
        expect(readdirSync(join(vault, 'Else'))).toEqual(['x.md'])
    })

    test('gives a file another spelling of its own name, and keeps a second name of it', () => {
        const vault = vaultWith()
        moveEntry(vault, 'Open/n.md', 'Open/N.md')
        expect(readdirSync(join(vault, 'Open'))).toEqual(['N.md'])
        linkSync(join(vault, 'Open/N.md'), join(vault, 'Else/second.md'))
        moveEntry(vault, 'Open/N.md', 'Else/first.md')
        expect(readdirSync(join(vault, 'Else')).sort()).toEqual(['first.md', 'second.md', 'x.md'])
    })
})

describe.skipIf(isWindows)('a note that another program has right after a move', () => {
    /** Runs `act` once the entry has its new name. */
    const once = (act: () => void): BeforeRename => {
        let isDone = false
        return () => () => {
            if (!isDone) act()
            isDone = true
        }
    }

    test('is not brought back when it was deleted, moved on or replaced', () => {
        for (const [what, act] of [
            ['deleted', (v: string) => unlinkSync(join(v, 'Else/n.md'))],
            ['moved on', (v: string) => renameSync(join(v, 'Else/n.md'), join(v, 'Else/on.md'))],
            ['replaced', (v: string) => { rmSync(join(v, 'Else/n.md')); mkdirSync(join(v, 'Else/n.md')) }],
        ] as const) {
            const vault = vaultWith()
            moveEntry(vault, 'Open/n.md', 'Else/n.md', once(() => act(vault)))
            expect(readdirSync(join(vault, 'Open')), what).toEqual([])
            if (what === 'moved on') expect(read(vault, 'Else/on.md')).toBe('note')
        }
    })

    test('is not brought back when the ink left at its new name cannot go to the trash either', () => {
        const vault = vaultWith({ 'Open/a.png': 'png', 'Open/a.png.md': 'mine', 'Else/a.png.md': 'left' })
        moveEntry(vault, 'Open/a.png', 'Else/a.png', once(() => {
            renameSync(join(vault, 'Else/a.png'), join(vault, 'Else/on.png'))
            rmSync(join(vault, '.trash'), { recursive: true })
            writeFileSync(join(vault, '.trash'), 'in the way')
        }))
        expect(read(vault, 'Else/on.png')).toBe('png')
        expect(existsSync(join(vault, 'Open/a.png'))).toBe(false)
        expect(read(vault, 'Else/a.png.md')).toBe('left')
    })

    test('a delete tells where it put the note, though it left the trash again', () => {
        const vault = vaultWith()
        const { trashPath } = deleteEntry(vault, 'Open/n.md', undefined, once(() => {
            const name = readdirSync(join(vault, '.trash')).find(n => n.endsWith('-n.md'))!
            renameSync(join(vault, '.trash', name), join(vault, 'Else/back.md'))
        }))
        expect(trashPath).toMatch(/^\.trash\/\d+-n\.md$/)
        expect(read(vault, 'Else/back.md')).toBe('note')
        expect(existsSync(join(vault, 'Open/n.md'))).toBe(false)
    })
})

describe.skipIf(isWindows)('folders made on the way to a file', () => {
    const moved = () => new Error('led elsewhere')

    test('are made at a place, with those above it, and are taken as they are when there', () => {
        const top = realpathSync(tempDir('held-folder-'))
        makeHeld(join(top, 'a/b/c'), moved)
        makeHeld(join(top, 'a/b/c'), moved)
        expect(statSync(join(top, 'a/b/c')).isDirectory()).toBe(true)
    })

    test('are not made through a link that took the place of one', () => {
        const [top, away] = [realpathSync(tempDir('held-folder-')), realpathSync(tempDir('held-away-'))]
        symlinkSync(away, join(top, 'a'))
        for (const at of ['a', 'a/b', 'a/b/c']) expect(() => makeHeld(join(top, at), moved), at).toThrow('led elsewhere')
        expect(readdirSync(away)).toEqual([])
    })

    test('say that a file is in the way', () => {
        const top = realpathSync(tempDir('held-folder-'))
        writeFileSync(join(top, 'a'), 'x')
        expect(() => makeHeld(join(top, 'a/b'), moved)).toThrow('a folder is needed where the file "a" is.')
        const vault = vaultWith()
        expect(() => moveEntry(vault, 'Open/n.md', 'Else/x.md/y/n.md')).toThrow('a folder is needed where the file "x.md" is.')
        symlinkSync('loop', join(vault, 'loop'))
        expect(() => moveEntry(vault, 'Open/n.md', 'loop/x/n.md')).toThrow('link to something that is not there')
    })

    test('are not made where a link leads to nothing, as to a disk that is not connected', async () => {
        const away = join(realpathSync(tempDir('held-away-')), 'disk')
        const vault = vaultWith()
        rmSync(join(vault, '.trash'), { recursive: true })
        for (const at of ['Drive', '.trash', '.daemon/logs']) symlinkSync(away, join(vault, at))
        const run = (daemonDir: string) => writeRun(daemonDir, { v: 1, id: newRunId(), kind: 'cron', name: 'x', startedAt: new Date().toISOString(), files: [], others: [] })
        expect(() => moveEntry(vault, 'Open/n.md', 'Drive/deep/n.md')).toThrow('link to something that is not there')
        expect(() => deleteEntry(vault, 'Open/n.md')).toThrow('link to something that is not there')
        await expect(run(join(vault, '.daemon'))).rejects.toThrow()
        const other = realpathSync(makeVault({ '.settings': 'a: 1\n' }))
        symlinkSync(away, join(other, '.daemon'))
        await expect(run(join(other, '.daemon'))).rejects.toThrow('link to something that is not there')
        expect([existsSync(away), read(vault, 'Open/n.md')]).toEqual([false, 'note'])
    })

    test('are made for a note in new folders', async () => {
        const vault = vaultWith()
        await writeNote(vault, 'New/deep/er/n.md', 'text')
        expect(read(vault, 'New/deep/er/n.md')).toBe('text')
    })
})

test.skipIf(isWindows)('a script that keeps swapping folders gets nothing in or out of another vault', async () => {
    const [vault, other] = [vaultWith({ 'Open/Sub/a.md': 'mine' }), vaultWith({ 'Open/Sub/a.md': 'theirs' })]
    // two folders each: the one that is the vault's, and a link to the same folder of the other vault
    for (const d of ['Open', 'Else']) symlinkSync(join(other, d), join(vault, `${d}-link`))
    const script = `
        const { renameSync } = require('node:fs')
        const flip = d => { try { renameSync(d, d + '-aside'); renameSync(d + '-link', d) } catch {} }
        const back = d => { try { renameSync(d, d + '-link'); renameSync(d + '-aside', d) } catch {} }
        console.log('go')
        for (;;) for (const d of ['Open', 'Else']) { flip(d); back(d) }`
    const child = Bun.spawn([process.execPath, '-e', script], { cwd: vault, stdout: 'pipe', stderr: 'ignore' })
    let landed = 0
    try {
        await child.stdout.getReader().read()
        const until = Date.now() + 1500
        let [from, to] = ['Open/Sub', 'Else/Sub']
        while (Date.now() < until) {
            try {
                renameHeld(vault, from, to, { places: new Map(['Open', 'Else'].map(d => [d, join(vault, d)])) })
                landed++
                ;[from, to] = [to, from]
            } catch {
                // refused, or the folder is away at this moment
            }
        }
    } finally {
        child.kill()
        await child.exited
    }
    expect(landed).toBeGreaterThan(0)
    expect(read(other, 'Open/Sub/a.md')).toBe('theirs')
    expect(readdirSync(join(other, 'Else'))).toEqual(['x.md'])
    const mine = ['Open', 'Open-aside', 'Else', 'Else-aside'].filter(d => existsSync(join(vault, d)) && !lstatSync(join(vault, d)).isSymbolicLink() && existsSync(join(vault, d, 'Sub/a.md')))
    expect(mine).toHaveLength(1)
    expect(read(vault, mine[0]!, 'Sub/a.md')).toBe('mine')
}, 20_000)

test.skipIf(isWindows)('two names that differ in case are one place only where the disk opens one entry by both', () => {
    const top = realpathSync(tempDir('held-case-'))
    mkdirSync(join(top, 'Notes/Sub'), { recursive: true })
    const isBlind = existsSync(join(top, 'notes'))
    expect(isSamePlace(join(top, 'Notes/Sub'), join(top, 'notes/Sub'))).toBe(isBlind)
    if (isBlind) return
    mkdirSync(join(top, 'notes'))
    expect(isSamePlace(join(top, 'Notes'), join(top, 'notes'))).toBe(false)
    symlinkSync('Notes', join(top, 'NOTES'))
    expect(isSamePlace(join(top, 'Notes'), join(top, 'NOTES'))).toBe(false)
    expect(isSamePlace(join(top, 'caf\u00e9'), join(top, 'cafe\u0301'))).toBe(true)
})
