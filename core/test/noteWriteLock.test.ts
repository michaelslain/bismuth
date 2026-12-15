import { expect, test } from 'bun:test'
import { holdNote } from '../src/noteWriteLock'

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
