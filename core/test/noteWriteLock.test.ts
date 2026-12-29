import { expect, test } from 'bun:test'
import { mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readNote, withFileLock, writeNote } from '../src/files'
import { editNote } from '../src/noteEdits'
import { HOLD_LOST, holdNote, lockFileName, NOTE_LOCK_DIR, noteLockName } from '../src/noteWriteLock'
import { tempDir } from './helpers'

test('a second holder of a note starts only once the first is done, even when the first fails', async () => {
    const order: string[] = []
    let release!: () => void
    const first = holdNote('/v', 'Inbox.md', async () => {
        order.push('save starts')
        await new Promise<void>(r => (release = r))
        order.push('save ends')
        throw new Error('save failed')
    })
    const second = holdNote(
        '/v',
        'Inbox.md',
        async () => void order.push('jot'),
    )
    const other = holdNote(
        '/v',
        'Other.md',
        async () => void order.push('other note'),
    )
    await other
    expect(order).toEqual(['save starts', 'other note'])
    release()
    await expect(first).rejects.toThrow('save failed')
    await second
    expect(order).toEqual(['save starts', 'other note', 'save ends', 'jot'])
})

test('every spelling of one note path shares one hold', async () => {
    const order: string[] = []
    let release!: () => void
    const first = holdNote('/v', 'notes/a.md', async () => {
        order.push('first starts')
        await new Promise<void>(r => (release = r))
        order.push('first ends')
    })
    const spellings = ['./notes/a.md', 'notes//a.md', '/notes/a.md', 'notes\\a.md', 'notes/x/../a.md']
    const rest = spellings.map((rel, i) => holdNote('/v/', rel, async () => void order.push(`spelling ${i}`)))
    await Bun.sleep(50)
    expect(order).toEqual(['first starts'])
    release()
    await Promise.all([first, ...rest])
    expect(order).toEqual(['first starts', 'first ends', 'spelling 0', 'spelling 1', 'spelling 2', 'spelling 3', 'spelling 4'])
})

test('a different note in the same folder is not held', async () => {
    let release!: () => void
    const first = holdNote('/v', 'notes/a.md', () => new Promise<void>(r => (release = r)))
    await holdNote('/v', 'notes/b.md', async () => {})
    release()
    await first
})

test('a note named in another Unicode form shares its hold', async () => {
    const root = tempDir('note-lock-fold-')
    const order: string[] = []
    let release!: () => void
    const first = holdNote(root, 'café.md', async () => {
        order.push('first starts')
        await new Promise<void>(r => (release = r))
        order.push('first ends')
    })
    const second = holdNote(root, 'café.md', async () => void order.push('second'))
    await new Promise(r => setTimeout(r, 10))
    expect(order).toEqual(['first starts'])
    release()
    await Promise.all([first, second])
    expect(order).toEqual(['first starts', 'first ends', 'second'])
})

test('a write is refused, not made without its lock, when a file or a link to nothing is where the locks go', async () => {
    for (const block of [(at: string) => writeFileSync(at, 'x'), (at: string) => symlinkSync(`${at}-gone`, at)]) {
        const vault = tempDir('note-lock-')
        mkdirSync(join(vault, '.daemon'))
        writeFileSync(join(vault, 'n.md'), 'one')
        block(join(vault, '.daemon', 'locks'))
        await expect(holdNote(vault, 'n.md', async () => writeFileSync(join(vault, 'n.md'), 'two'))).rejects.toMatchObject({ code: 'EEXIST' })
        expect(readFileSync(join(vault, 'n.md'), 'utf8')).toBe('one')
    }
})

test('a write is made without its lock when the locks folder is a link to a place under a file', async () => {
    const vault = tempDir('note-lock-')
    mkdirSync(join(vault, '.daemon'))
    writeFileSync(join(vault, 'n.md'), 'one')
    symlinkSync(join(vault, 'n.md', 'sub'), join(vault, '.daemon', 'locks'))
    await holdNote(vault, 'n.md', async () => writeFileSync(join(vault, 'n.md'), 'two'))
    expect(readFileSync(join(vault, 'n.md'), 'utf8')).toBe('two')
})

test('a note held by another process is waited for, and no lock file is left behind', async () => {
    const root = tempDir('note-lock-')
    const { mkdirSync, writeFileSync, readFileSync, readdirSync } = await import('node:fs')
    const { join } = await import('node:path')
    writeFileSync(join(root, 'a.md'), 'start\n')
    mkdirSync(join(root, '.daemon'), { recursive: true })
    // Another process (a `bismuth` command) reads the note, holds it a while, then writes it back.
    const lockModule = join(import.meta.dir, '../src/noteWriteLock.ts')
    const child = Bun.spawn(
        [
            process.execPath,
            '-e',
            `const { holdNote } = await import(${JSON.stringify(lockModule)})
             const fs = await import('node:fs')
             const p = ${JSON.stringify(join(root, 'a.md'))}
             await holdNote(${JSON.stringify(root)}, 'a.md', async () => {
                 const text = fs.readFileSync(p, 'utf8')
                 console.log('held')
                 await Bun.sleep(700)
                 fs.writeFileSync(p, text + 'other process\\n')
             })`,
        ],
        { stdout: 'pipe', stderr: 'inherit' },
    )
    const reader = child.stdout.getReader()
    const { value } = await reader.read()
    expect(new TextDecoder().decode(value)).toContain('held')
    // This process's read-modify-write of the same note waits for the other's to land.
    await holdNote(root, 'a.md', async () => {
        const text = readFileSync(join(root, 'a.md'), 'utf8')
        writeFileSync(join(root, 'a.md'), text + 'this process\n')
    })
    expect(await child.exited).toBe(0)
    expect(readFileSync(join(root, 'a.md'), 'utf8')).toBe('start\nother process\nthis process\n')
    expect(readdirSync(join(root, '.daemon/locks'))).toEqual([])
})

test('a note being written is moved only once its write has landed', async () => {
    const root = tempDir('note-lock-move-')
    const { existsSync, readFileSync, writeFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const { moveEntrySynced } = await import('../src/gcal/moveSynced')
    const priorGcal = process.env.BISMUTH_GCAL_DIR
    process.env.BISMUTH_GCAL_DIR = tempDir('note-lock-move-gcal-')
    try {
        writeFileSync(join(root, 'a.md'), 'start\n')
        let release!: () => void
        // A save that read the note and has not written yet.
        const save = holdNote(root, 'a.md', async () => {
            const text = readFileSync(join(root, 'a.md'), 'utf8')
            await new Promise<void>(r => (release = r))
            writeFileSync(join(root, 'a.md'), text + 'typed\n')
        })
        const move = moveEntrySynced(root, 'a.md', 'b.md')
        await Bun.sleep(50)
        expect(existsSync(join(root, 'a.md'))).toBe(true) // the move waits for the save
        release()
        await Promise.all([save, move])
        expect(existsSync(join(root, 'a.md'))).toBe(false)
        expect(readFileSync(join(root, 'b.md'), 'utf8')).toBe('start\ntyped\n')
    } finally {
        if (priorGcal === undefined) delete process.env.BISMUTH_GCAL_DIR
        else process.env.BISMUTH_GCAL_DIR = priorGcal
    }
})

test('an absolute path into the vault and the vault-relative path share one hold', async () => {
    const root = tempDir('note-lock-abs-')
    const order: string[] = []
    let release!: () => void
    const first = holdNote(root, 'notes/a.md', async () => {
        order.push('first starts')
        await new Promise<void>(r => (release = r))
        order.push('first ends')
    })
    const second = holdNote(root, `${root}/notes/a.md`, async () => void order.push('absolute'))
    await Bun.sleep(30)
    expect(order).toEqual(['first starts'])
    release()
    await Promise.all([first, second])
    expect(order).toEqual(['first starts', 'first ends', 'absolute'])
})

test('a process that exits inside a hold leaves no lock behind', async () => {
    const root = tempDir('note-lock-exit-')
    const { mkdirSync, readdirSync } = await import('node:fs')
    const { join } = await import('node:path')
    mkdirSync(join(root, '.daemon'), { recursive: true })
    const lockModule = join(import.meta.dir, '../src/noteWriteLock.ts')
    const child = Bun.spawn([
        process.execPath,
        '-e',
        `const { holdNote } = await import(${JSON.stringify(lockModule)})
         await holdNote(${JSON.stringify(root)}, 'a.md', async () => process.exit(1))`,
    ])
    expect(await child.exited).toBe(1)
    expect(readdirSync(join(root, '.daemon/locks'))).toEqual([])
})

test('a folder is moved only once a write of a note inside it has landed', async () => {
    const root = tempDir('note-lock-folder-')
    const { mkdirSync, existsSync, readFileSync, writeFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const { moveEntrySynced } = await import('../src/gcal/moveSynced')
    const priorGcal = process.env.BISMUTH_GCAL_DIR
    process.env.BISMUTH_GCAL_DIR = tempDir('note-lock-folder-gcal-')
    try {
        mkdirSync(join(root, 'Projects/sub'), { recursive: true })
        writeFileSync(join(root, 'Projects/sub/x.md'), 'start\n')
        let release!: () => void
        const toggle = holdNote(root, 'Projects/sub/x.md', async () => {
            const text = readFileSync(join(root, 'Projects/sub/x.md'), 'utf8')
            await new Promise<void>(r => (release = r))
            writeFileSync(join(root, 'Projects/sub/x.md'), text + 'toggled\n')
        })
        const move = moveEntrySynced(root, 'Projects', 'Archive')
        await Bun.sleep(50)
        expect(existsSync(join(root, 'Projects/sub/x.md'))).toBe(true)
        release()
        await Promise.all([toggle, move])
        expect(existsSync(join(root, 'Projects'))).toBe(false)
        expect(readFileSync(join(root, 'Archive/sub/x.md'), 'utf8')).toBe('start\ntoggled\n')
    } finally {
        if (priorGcal === undefined) delete process.env.BISMUTH_GCAL_DIR
        else process.env.BISMUTH_GCAL_DIR = priorGcal
    }
})

test('a folder given as an absolute path still waits for a write inside it', async () => {
    const root = tempDir('note-lock-absfolder-')
    const { mkdirSync, existsSync, readFileSync, writeFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const { moveEntrySynced } = await import('../src/gcal/moveSynced')
    const priorGcal = process.env.BISMUTH_GCAL_DIR
    process.env.BISMUTH_GCAL_DIR = tempDir('note-lock-absfolder-gcal-')
    try {
        mkdirSync(join(root, 'P/sub'), { recursive: true })
        writeFileSync(join(root, 'P/sub/x.md'), 'start\n')
        let release!: () => void
        const toggle = holdNote(root, 'P/sub/x.md', async () => {
            const text = readFileSync(join(root, 'P/sub/x.md'), 'utf8')
            await new Promise<void>(r => (release = r))
            writeFileSync(join(root, 'P/sub/x.md'), text + 'toggled\n')
        })
        const move = moveEntrySynced(root, join(root, 'P'), 'Q')
        await Bun.sleep(50)
        expect(existsSync(join(root, 'P/sub/x.md'))).toBe(true)
        release()
        await Promise.all([toggle, move])
        expect(readFileSync(join(root, 'Q/sub/x.md'), 'utf8')).toBe('start\ntoggled\n')
    } finally {
        if (priorGcal === undefined) delete process.env.BISMUTH_GCAL_DIR
        else process.env.BISMUTH_GCAL_DIR = priorGcal
    }
})

test('a relative path that starts like a relative vault root is not shortened', async () => {
    const { vaultRelative } = await import('../src/noteWriteLock')
    expect(vaultRelative('notes', 'notes/a.md')).toBe('notes/a.md')
    expect(vaultRelative('/v', '/v/notes/a.md')).toBe('notes/a.md')
    expect(vaultRelative('/Users/M/', '/users/m/Notes/A.md')).toBe('Notes/A.md')
    expect(vaultRelative('C:\\V', 'c:\\v\\Notes\\A.md')).toBe('Notes/A.md')
    expect(vaultRelative('/v', '/v2/a.md')).toBe('/v2/a.md')
})

test.skipIf(process.platform === 'win32')('in a .daemon kept elsewhere as a whole, a lock is made in its folder there and nowhere else', async () => {
    const [vault, kept, other] = ['lock-vault-', 'lock-kept-', 'lock-other-'].map(p => realpathSync(tempDir(p)))
    symlinkSync(kept, join(vault, '.daemon'))
    const locks = join(kept, 'locks')
    expect(await holdNote(vault, 'a.md', async stillHeld => [readdirSync(locks).length, stillHeld()])).toEqual([1, true])
    expect(readdirSync(locks)).toEqual([])

    // one that waits, while the folder is swapped for a link that leads away
    const waits = async () => {
        await withFileLock(vault, '.daemon/locks/n', async () => {
            const waiting = withFileLock(vault, '.daemon/locks/n', async () => 'held').catch(e => String(e))
            await Bun.sleep(60)
            renameSync(locks, join(kept, 'away'))
            symlinkSync(other, locks)
            expect(await waiting).toContain('was led elsewhere meanwhile')
        })
    }
    await waits()
    expect(readdirSync(other)).toEqual([])
})

test.skipIf(process.platform === 'win32')('a .daemon link that leads nowhere gets no folder made there', async () => {
    const [vault, top] = ['lock-vault-', 'lock-top-'].map(p => realpathSync(tempDir(p)))
    symlinkSync(join(top, 'gone'), join(vault, '.daemon'))
    await expect(withFileLock(vault, '.daemon/locks/n', async () => 'held')).rejects.toThrow()
    expect(readdirSync(top)).toEqual([])
})

test.skipIf(process.platform === 'win32')('a process that ends with a lock removes it in the folder it was made in alone', async () => {
    const [vault, kept, other] = ['lock-vault-', 'lock-kept-', 'lock-other-'].map(p => realpathSync(tempDir(p)))
    symlinkSync(kept, join(vault, '.daemon'))
    const ended = Bun.spawnSync([
        process.execPath,
        '-e',
        `const fs = require('fs')
         const { withFileLock } = await import(${JSON.stringify(join(import.meta.dir, '../src/files.ts'))})
         await withFileLock(${JSON.stringify(vault)}, '.daemon/locks/n', async () => {
             const locks = ${JSON.stringify(join(kept, 'locks'))}
             fs.copyFileSync(locks + '/.n.lock', ${JSON.stringify(join(other, '.n.lock'))})
             fs.renameSync(locks, locks + '-away')
             fs.symlinkSync(${JSON.stringify(other)}, locks)
             process.exit(0)
         })`,
    ])
    expect(ended.exitCode).toBe(0)
    expect(readdirSync(other)).toEqual(['.n.lock'])
})

/** Another process takes the hold of `rel` over, as it may once this one stood still for 10 s, saves `text` and is done. */
function takenOver(root: string, rel: string, text: string) {
    const lock = join(root, NOTE_LOCK_DIR, `.${lockFileName(noteLockName(rel))}.lock`)
    unlinkSync(lock)
    writeFileSync(join(root, rel), text)
}

test('a note whose hold was taken over is not written from what was read before', async () => {
    const root = tempDir('note-lock-lost-')
    writeFileSync(join(root, 'a.md'), 'old')
    const late = holdNote(root, 'a.md', async () => {
        const text = await readNote(root, 'a.md')
        takenOver(root, 'a.md', 'theirs')
        await writeNote(root, 'b.md', 'another note is not held')
        await writeNote(root, 'a.md', `${text} + mine`)
    })
    await expect(late).rejects.toMatchObject({ code: HOLD_LOST, statusCode: 503 })
    expect(readFileSync(join(root, 'a.md'), 'utf8')).toBe('theirs')
    await writeNote(root, 'a.md', 'later') // held by nobody now
    expect(readFileSync(join(root, 'a.md'), 'utf8')).toBe('later')
})

test('an edit that lost its hold is made again on what the note reads by then, a few times', async () => {
    const root = tempDir('note-lock-again-')
    writeFileSync(join(root, 'a.md'), 'old')
    let runs = 0
    await editNote(root, 'a.md', text => {
        if (++runs === 1) takenOver(root, 'a.md', 'theirs')
        return `${text} + mine`
    })
    expect([runs, readFileSync(join(root, 'a.md'), 'utf8')]).toEqual([2, 'theirs + mine'])
    const never = editNote(root, 'a.md', text => {
        runs++
        takenOver(root, 'a.md', 'theirs')
        return text
    })
    await expect(never).rejects.toMatchObject({ code: HOLD_LOST })
    expect(runs).toBe(5)
})

test('a drive that lets nobody set a time still takes a held save, until another takes the hold over', async () => {
    const vault = tempDir('bismuth-hold-')
    writeFileSync(join(vault, 'n.md'), 'one')
    // in a process of its own, since a module that is loaded already keeps its functions
    const run = Bun.spawnSync(
        [
            'bun',
            '-e',
            `import { mock } from 'bun:test'
            import * as fs from 'node:fs'
            const real = { ...fs }
            mock.module('node:fs', () => ({ ...real, default: real, utimesSync: () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }) } }))
            const { holdNote } = await import(${JSON.stringify(join(import.meta.dir, '../src/noteWriteLock.ts'))})
            const { writeNote } = await import(${JSON.stringify(join(import.meta.dir, '../src/files.ts'))})
            await holdNote(process.argv[1], 'n.md', async held => { console.log(held()); await writeNote(process.argv[1], 'n.md', 'two') })`,
            vault,
        ],
        { stderr: 'pipe' },
    )
    expect([run.stdout.toString().trim(), run.stderr.toString()]).toEqual(['true', ''])
    expect(readFileSync(join(vault, 'n.md'), 'utf8')).toBe('two')
})
