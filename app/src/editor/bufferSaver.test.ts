// app/src/editor/bufferSaver.test.ts
//
// The save path of one note buffer, against an in-memory vault that behaves like core's PUT /file
// (an optional `baseText` makes the write conditional). The cases are the ways typing met a file
// another writer had changed: a save that outlives its note, two saves in a row, a writer racing
// the write, a note deleted under the editor.

import { describe, expect, test } from 'bun:test'
import { createBufferSaver, type CheckedWrite, type SaveIO } from './bufferSaver'

function vault(files: Record<string, string>) {
    const log: string[] = []
    const io: SaveIO = {
        read: async path => {
            await Promise.resolve()
            return files[path] ?? ''
        },
        write: async (path, contents) => {
            log.push(`write ${path}`)
            files[path] = contents
        },
        writeChecked: async (path, contents, baseText): Promise<CheckedWrite> => {
            await Promise.resolve()
            if ((files[path] ?? '') !== baseText) return { conflict: true, current: files[path] ?? '' }
            log.push(`write ${path}`)
            files[path] = contents
            return { conflict: false }
        },
    }
    return { files, log, io }
}

const A0 = '# A\n\nfirst\nsecond\n'
const B0 = '# B\n\nbeta\n'

describe('a save started for a note the editor then leaves', () => {
    // The note switch: the pending edit is flushed for the old note, and only then does the editor
    // reset for the new one. The old note's save is still reading the file when the reset happens.
    test('writes the old note, keeps the line an agent added since the last save, leaves the new note alone', async () => {
        const v = vault({ 'a.md': A0, 'b.md': B0 })
        const saver = createBufferSaver(v.io)
        saver.switchBuffer()
        saver.setBase(A0)
        v.files['a.md'] = `${A0}agent line\n` // lands after the editor loaded the note
        const typed = '# A\n\nfirst typed\nsecond\n'

        const flush = saver.save('a.md', typed) // the note-switch flush
        saver.switchBuffer() // the editor moves on to b.md before the save has read the file
        saver.setBase(B0)
        const out = await flush

        expect(v.files['a.md']).toBe('# A\n\nfirst typed\nsecond\nagent line\n')
        expect(v.files['b.md']).toBe(B0)
        expect(v.log).toEqual(['write a.md'])
        expect(out.live).toBe(false)
        // the new note's merge anchor and the write it will do next are its own
        expect(saver.base()).toBe(B0)
    })

    test('does not hand the new note the old note as its merge anchor', async () => {
        const v = vault({ 'a.md': A0, 'b.md': B0 })
        const saver = createBufferSaver(v.io)
        saver.switchBuffer()
        saver.setBase(A0)
        const flush = saver.save('a.md', `${A0}more\n`)
        saver.switchBuffer()
        saver.setBase(B0)
        await flush
        const next = await saver.save('b.md', `${B0}typed\n`)
        expect(v.files['b.md']).toBe(`${B0}typed\n`)
        expect(next.conflicted).toBe(false)
    })

    test('the nextBase and onMerged hooks of a left note are never called', async () => {
        const v = vault({ 'a.md': A0 })
        const saver = createBufferSaver(v.io)
        saver.switchBuffer()
        saver.setBase(A0)
        const calls: string[] = []
        const flush = saver.save('a.md', `${A0}x\n`, {
            onMerged: () => calls.push('merged'),
            nextBase: () => {
                calls.push('base')
                return 'x'
            },
        })
        saver.switchBuffer()
        await flush
        expect(calls).toEqual([])
    })
})

describe('a save of the note that is still open', () => {
    test('keeps lines that landed since the last save, whole', async () => {
        const v = vault({ 'a.md': A0 })
        const saver = createBufferSaver(v.io)
        saver.switchBuffer()
        saver.setBase(A0)
        v.files['a.md'] = `${A0}dictated line\n`
        const out = await saver.save('a.md', '# A\n\nfirst typed\nsecond\n')
        expect(v.files['a.md']).toBe('# A\n\nfirst typed\nsecond\ndictated line\n')
        expect(out.live).toBe(true)
        expect(out.conflicted).toBe(false)
        expect(saver.base()).toBe(v.files['a.md']!)
    })

    test('an overlapping change keeps the typed text and says so', async () => {
        const v = vault({ 'a.md': A0 })
        const saver = createBufferSaver(v.io)
        saver.switchBuffer()
        saver.setBase(A0)
        v.files['a.md'] = '# A\n\n1st\nsecond\n'
        const out = await saver.save('a.md', '# A\n\nFIRST\nsecond\n')
        expect(v.files['a.md']).toBe('# A\n\nFIRST\nsecond\n')
        expect(out.conflicted).toBe(true)
    })

    test('a writer racing the write is merged on the retry, not written over', async () => {
        const v = vault({ 'a.md': A0 })
        const saver = createBufferSaver({
            ...v.io,
            writeChecked: async (path, contents, baseText) => {
                if (!v.files['raced']) {
                    v.files['raced'] = 'yes'
                    v.files[path] = `${A0}raced line\n` // lands between the read and the write
                }
                return v.io.writeChecked(path, contents, baseText)
            },
        })
        saver.switchBuffer()
        saver.setBase(A0)
        await saver.save('a.md', '# A\n\nfirst typed\nsecond\n')
        expect(v.files['a.md']).toBe('# A\n\nfirst typed\nsecond\nraced line\n')
    })

    test('two saves in a row run one after the other, the second against what the first wrote', async () => {
        const v = vault({ 'a.md': A0 })
        const saver = createBufferSaver(v.io)
        saver.switchBuffer()
        saver.setBase(A0)
        const t1 = '# A\n\nfirst typed\nsecond\n'
        const t2 = '# A\n\nfirst typed twice\nsecond\n'
        const p1 = saver.save('a.md', t1)
        const p2 = saver.save('a.md', t2)
        const [o1, o2] = await Promise.all([p1, p2])
        expect(v.files['a.md']).toBe(t2)
        expect(o1.conflicted).toBe(false)
        expect(o2.conflicted).toBe(false)
    })

    test('a failed save does not stop the saves queued behind it', async () => {
        const v = vault({ 'a.md': A0 })
        let fail = true
        const saver = createBufferSaver({
            ...v.io,
            writeChecked: async (path, contents, baseText) => {
                if (fail) {
                    fail = false
                    throw new Error('offline')
                }
                return v.io.writeChecked(path, contents, baseText)
            },
        })
        saver.switchBuffer()
        saver.setBase(A0)
        const first = saver.save('a.md', `${A0}one\n`)
        const second = saver.save('a.md', `${A0}two\n`)
        await expect(first).rejects.toThrow('offline')
        await second
        expect(v.files['a.md']).toBe(`${A0}two\n`)
    })

    test('a file that cannot be read is written against the buffer text, not skipped', async () => {
        const v = vault({ 'a.md': A0 })
        const saver = createBufferSaver({
            ...v.io,
            read: async () => {
                throw new Error('gone')
            },
        })
        saver.switchBuffer()
        saver.setBase(A0)
        await saver.save('a.md', `${A0}typed\n`)
        expect(v.files['a.md']).toBe(`${A0}typed\n`)
    })
})

describe('a save still writing when its note moves', () => {
    const vaultWithMove = (onFirstWrite: (files: Record<string, string>) => void) => {
        const v = vault({ 'a.md': A0 })
        let moved = false
        const io: SaveIO = {
            ...v.io,
            // the move lands between the save's read and its write, as `bismuth move` can
            writeChecked: async (path, contents, baseText) => {
                if (!moved) {
                    moved = true
                    onFirstWrite(v.files)
                }
                return v.io.writeChecked(path, contents, baseText)
            },
        }
        return { ...v, io }
    }
    const moveAtoB = (files: Record<string, string>) => {
        files['b.md'] = files['a.md']
        delete files['a.md']
    }

    test('lands the typing in the moved note and never brings the old path back', async () => {
        const v = vaultWithMove(moveAtoB)
        const saver = createBufferSaver(v.io)
        saver.setBase(A0)
        const typed = `${A0}typed\n`
        const out = await saver.save('a.md', typed, { where: p => (p === 'a.md' ? 'b.md' : p) })
        expect(v.files['b.md']).toBe(typed)
        expect('a.md' in v.files).toBe(false)
        expect(out.path).toBe('b.md')
    })

    test('a note already gone when the save reads it is followed too', async () => {
        const v = vault({ 'b.md': A0 })
        const saver = createBufferSaver(v.io)
        saver.setBase(A0)
        const typed = `${A0}typed\n`
        const out = await saver.save('a.md', typed, { where: p => (p === 'a.md' ? 'b.md' : p) })
        expect(v.files).toEqual({ 'b.md': typed })
        expect(out.path).toBe('b.md')
    })

    test('a note moved twice while the save runs lands at its last path', async () => {
        const v = vault({ 'a.md': A0 })
        const moves: [string, string][] = []
        const move = (from: string, to: string) => {
            v.files[to] = v.files[from]
            delete v.files[from]
            moves.push([from, to])
        }
        let writes = 0
        const io: SaveIO = {
            ...v.io,
            writeChecked: async (path, contents, baseText) => {
                writes++
                if (writes === 1) move('a.md', 'b.md')
                if (writes === 2) move('b.md', 'c.md')
                return v.io.writeChecked(path, contents, baseText)
            },
        }
        const where = (p: string) => moves.reduce((at, [from, to]) => (at === from ? to : at), p)
        const saver = createBufferSaver(io)
        saver.setBase(A0)
        const typed = `${A0}typed\n`
        const out = await saver.save('a.md', typed, { where })
        expect(v.files).toEqual({ 'c.md': typed })
        expect(out.path).toBe('c.md')
    })

    // Finder and `mv` announce nothing: the refused write carries the new path.
    const renamedOutside = (before: 'read' | 'write') => {
        const v = vault(before === 'read' ? { 'b.md': `${A0}agent line\n` } : { 'a.md': A0 })
        const io: SaveIO = {
            ...v.io,
            writeChecked: async (path, contents, baseText) => {
                if (path === 'a.md' && 'a.md' in v.files) {
                    v.files['b.md'] = v.files['a.md']
                    delete v.files['a.md']
                }
                if (path === 'a.md') return { conflict: true, current: '', movedTo: 'b.md' }
                return v.io.writeChecked(path, contents, baseText)
            },
        }
        return { ...v, io }
    }

    test('a note renamed outside the app while the save runs gets the typing, once', async () => {
        const v = renamedOutside('write')
        const saver = createBufferSaver(v.io)
        saver.setBase(A0)
        const told: string[] = []
        const typed = `${A0}typed\n`
        const out = await saver.save('a.md', typed, { onRenamed: (from, to) => told.push(`${from} ${to}`) })
        expect(v.files).toEqual({ 'b.md': typed })
        expect(told).toEqual(['a.md b.md'])
        expect(out).toMatchObject({ path: 'b.md', conflicted: false })
    })

    test('a note renamed outside the app before the save reads it keeps what is in it', async () => {
        const v = renamedOutside('read')
        const saver = createBufferSaver(v.io)
        saver.setBase(A0)
        const out = await saver.save('a.md', A0.replace('first', 'first typed'))
        expect(v.files).toEqual({ 'b.md': `${A0.replace('first', 'first typed')}agent line\n` })
        expect(out).toMatchObject({ path: 'b.md', conflicted: false })
    })

    test('with no move known, an emptied note is written as before', async () => {
        const v = vaultWithMove(files => (files['a.md'] = ''))
        const saver = createBufferSaver(v.io)
        saver.setBase(A0)
        const out = await saver.save('a.md', `${A0}typed\n`, { where: p => p })
        expect(out.path).toBe('a.md')
        expect('a.md' in v.files).toBe(true)
    })
})

describe('which file the text came from', () => {
    test('a write names the file its anchor was read from, not the one the save read', async () => {
        const seen: (string | undefined)[] = []
        const files: Record<string, string> = { 'a.md': 'another note\n', 'b.md': 'one\n' }
        const saver = createBufferSaver({
            read: async path => files[path] ?? '',
            write: async () => {},
            writeChecked: async (path, contents, _base, from) => {
                seen.push(from)
                if (path === 'a.md') return { conflict: true, current: files['a.md']!, movedTo: 'b.md', file: 'other' }
                files[path] = contents
                return { conflict: false, file: 'mine-saved' }
            },
        })
        saver.switchBuffer()
        saver.setBase('one\n', 'mine')
        const renamed: string[] = []
        const hooks = { onRenamed: (from: string, to: string) => void renamed.push(`${from} ${to}`) }
        const out = await saver.save('a.md', 'one\ntyped\n', hooks)
        expect(out).toMatchObject({ path: 'b.md', finalText: 'one\ntyped\n', conflicted: false })
        expect(files).toEqual({ 'a.md': 'another note\n', 'b.md': 'one\ntyped\n' })
        expect(renamed).toEqual(['a.md b.md'])
        // the next save names the file as the last one left it
        await saver.save('b.md', 'one\ntyped\nmore\n')
        expect(seen).toEqual(['mine', 'mine', 'mine-saved'])
    })

    test('a note rewritten where it lies is that file from then on', async () => {
        const seen: (string | undefined)[] = []
        let disk = 'one\nagent\n'
        const saver = createBufferSaver({
            read: async () => 'one\n',
            write: async () => {},
            writeChecked: async (_path, contents, base, from) => {
                seen.push(from)
                if (base !== disk) return { conflict: true, current: disk, file: 'rewritten' }
                disk = contents
                return { conflict: false, file: 'saved' }
            },
        })
        saver.switchBuffer()
        saver.setBase('one\n', 'mine')
        await saver.save('a.md', 'typed\none\n')
        expect(seen).toEqual(['mine', 'rewritten'])
        expect(disk).toBe('typed\none\nagent\n')
        expect(saver.baseFile()).toBe('saved')
    })
})

describe('a save of a note deleted in the app', () => {
    const typed = `${A0}typed\n`

    test('writes nothing, tells no hook and leaves the anchor alone', async () => {
        const v = vault({})
        const saver = createBufferSaver(v.io)
        saver.switchBuffer()
        saver.setBase(A0, 'mine')
        const calls: string[] = []
        const out = await saver.save('a.md', typed, {
            deleted: () => true,
            where: p => p,
            onMerged: () => calls.push('merged'),
            nextBase: () => {
                calls.push('base')
                return 'x'
            },
        })
        expect(v.files).toEqual({})
        expect(v.log).toEqual([])
        expect(calls).toEqual([])
        expect(out).toEqual({ path: 'a.md', finalText: typed, conflicted: false, live: true, dropped: true })
        expect(saver.base()).toBe(A0)
        expect(saver.baseFile()).toBe('mine')
    })

    test('a delete landing between the read and the write is heard at the refused write', async () => {
        const v = vault({ 'a.md': A0 })
        let gone = false
        const saver = createBufferSaver({
            ...v.io,
            writeChecked: async (path, contents, baseText) => {
                if (!gone) {
                    gone = true
                    delete v.files[path]
                }
                return v.io.writeChecked(path, contents, baseText)
            },
        })
        saver.switchBuffer()
        saver.setBase(A0)
        const out = await saver.save('a.md', typed, { deleted: () => gone })
        expect(v.files).toEqual({})
        expect(v.log).toEqual([])
        expect(out).toMatchObject({ dropped: true, conflicted: false, finalText: typed })
        expect(saver.base()).toBe(A0)
    })

    test('a delete behind a run of refused writes stops the unchecked write', async () => {
        const v = vault({ 'a.md': A0 })
        let writes = 0
        let gone = false
        const saver = createBufferSaver({
            ...v.io,
            writeChecked: async (path, contents, baseText) => {
                // another writer every time, then the delete at the last checked write
                if (++writes < 5) v.files[path] = `${A0}raced ${writes}\n`
                else {
                    gone = true
                    delete v.files[path]
                }
                return v.io.writeChecked(path, contents, baseText)
            },
        })
        saver.switchBuffer()
        saver.setBase(A0)
        const out = await saver.save('a.md', typed, { deleted: () => gone })
        expect(writes).toBe(5)
        expect(v.files).toEqual({})
        expect(v.log).toEqual([])
        expect(out.dropped).toBe(true)
    })

    test('a move still wins over a delete', async () => {
        const v = vault({ 'b.md': A0 })
        const saver = createBufferSaver(v.io)
        saver.setBase(A0)
        const out = await saver.save('a.md', typed, {
            where: p => (p === 'a.md' ? 'b.md' : p),
            deleted: () => true,
        })
        expect(v.files).toEqual({ 'b.md': typed })
        expect(out).toMatchObject({ path: 'b.md', dropped: false })
    })

    test('a note moved and then deleted stays gone from both paths', async () => {
        const v = vault({})
        const saver = createBufferSaver(v.io)
        saver.setBase(A0)
        const out = await saver.save('a.md', typed, {
            where: p => (p === 'a.md' ? 'b.md' : p),
            deleted: () => true,
        })
        expect(v.files).toEqual({})
        expect(out).toMatchObject({ path: 'b.md', dropped: true })
    })

    test('text still at the path, from a delete that failed or was undone, is saved to', async () => {
        const v = vault({ 'a.md': `${A0}agent line\n` })
        const saver = createBufferSaver(v.io)
        saver.setBase(A0)
        const out = await saver.save('a.md', A0.replace('first', 'first typed'), { deleted: () => true })
        expect(v.files['a.md']).toBe(`${A0.replace('first', 'first typed')}agent line\n`)
        expect(out.dropped).toBe(false)
    })

    test('an absent file nobody deleted in the app is written with the typing', async () => {
        const v = vault({})
        const saver = createBufferSaver(v.io)
        saver.setBase(A0)
        const out = await saver.save('a.md', typed, { deleted: () => false })
        expect(v.files).toEqual({ 'a.md': 'typed\n' }) // the letters typed, merged into nothing
        expect(out.dropped).toBe(false)
    })

    test('a note that was empty is not made again', async () => {
        const v = vault({})
        const saver = createBufferSaver(v.io)
        saver.setBase('')
        const out = await saver.save('a.md', 'typed\n', { deleted: () => true })
        expect(v.files).toEqual({})
        expect(v.log).toEqual([])
        expect(out.dropped).toBe(true)
    })

    test('a read that fails is not an absent file', async () => {
        const v = vault({ 'a.md': '' })
        const saver = createBufferSaver({
            ...v.io,
            read: async () => {
                throw new Error('offline')
            },
        })
        saver.setBase('')
        const out = await saver.save('a.md', 'typed\n', { deleted: () => true })
        expect(v.files['a.md']).toBe('typed\n')
        expect(out.dropped).toBe(false)
    })

    test('saves queued behind a dropped one are dropped too, and an undo saves against the same anchor', async () => {
        const v = vault({})
        const saver = createBufferSaver(v.io)
        saver.setBase(A0)
        const hooks = { deleted: () => true }
        const [first, second] = await Promise.all([
            saver.save('a.md', `${A0}one\n`, hooks),
            saver.save('a.md', `${A0}two\n`, hooks),
        ])
        expect([first.dropped, second.dropped]).toEqual([true, true])
        expect(v.files).toEqual({})
        v.files['a.md'] = A0 // Undo brings the note back
        const third = await saver.save('a.md', `${A0}three\n`, hooks)
        expect(v.files['a.md']).toBe(`${A0}three\n`)
        expect(third).toMatchObject({ dropped: false, conflicted: false })
    })
})
