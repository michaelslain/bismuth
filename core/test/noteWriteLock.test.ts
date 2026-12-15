import { expect, test } from 'bun:test'
import { holdNote } from '../src/noteWriteLock'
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
