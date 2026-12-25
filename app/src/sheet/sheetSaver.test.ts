import { expect, test } from 'bun:test'
import { createSheetSaver } from './sheetSaver'

const soon = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms))

function setup(delay = 10_000) {
    const s = { book: 'a', disk: 'a', writes: 0, failed: 0, broken: false, hold: undefined as Promise<void> | undefined }
    const saver = createSheetSaver({
        text: () => s.book,
        write: async text => {
            s.writes++
            await s.hold
            if (s.broken) throw new Error('disk full')
            s.disk = text
        },
        saved: () => {},
        failed: () => void s.failed++,
        delay,
    })
    saver.baseline('a')
    const edit = (text: string) => {
        s.book = text
        saver.changed()
    }
    return { s, saver, edit }
}

test('an edit is saved after the delay, a command that changes nothing is not', async () => {
    const { s, saver, edit } = setup(5)
    edit('a')
    await soon(20)
    expect(s.writes).toBe(0)
    expect(saver.unsaved()).toBe(false)
    edit('b')
    await soon(20)
    expect(s.disk).toBe('b')
})

test('a flush saves at once, with what is changed while it writes', async () => {
    const { s, saver, edit } = setup()
    let release!: () => void
    s.hold = new Promise(resolve => (release = resolve))
    edit('b')
    const first = saver.flush()
    edit('c')
    const second = saver.flush()
    release()
    await Promise.all([first, second])
    expect(s.disk).toBe('c')
    expect(saver.unsaved()).toBe(false)
})

test('a write that fails leaves the edit unsaved, says so, and is sent again', async () => {
    const { s, saver, edit } = setup(5)
    s.broken = true
    edit('b')
    await soon(20)
    expect(s.failed).toBe(1)
    expect(saver.unsaved()).toBe(true)
    await expect(saver.flush()).rejects.toThrow('disk full')
    s.broken = false
    await saver.flush()
    expect(s.disk).toBe('b')
})

test('a flush asked for while one is failing tries again itself', async () => {
    const { s, saver, edit } = setup()
    s.broken = true
    edit('b')
    const both = await Promise.allSettled([saver.flush(), saver.flush()])
    expect(both.map(r => r.status)).toEqual(['rejected', 'rejected'])
    expect(s.writes).toBe(2)
})

test('an undo after a write whose answer was lost is written', async () => {
    let disk = 'a'
    let book = 'b'
    let lost = true
    const saver = createSheetSaver({
        text: () => book,
        write: async text => {
            disk = text
            if (lost) throw new Error('connection dropped')
        },
        saved: () => {},
        failed: () => {},
        delay: 10_000,
    })
    saver.baseline('a')
    saver.changed()
    await expect(saver.flush()).rejects.toThrow('connection dropped')
    lost = false
    book = 'a'
    saver.changed()
    await saver.flush()
    expect(disk).toBe('a')
})
