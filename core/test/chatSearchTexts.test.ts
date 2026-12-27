// The text of past chats held between searches: read once per change, let go when a chat leaves.
import { expect, test } from 'bun:test'
import { SearchTexts } from '../src/chat/searchTexts'

const chats = (reads: string[], ...ids: string[]) =>
    ids.map(at => {
        const [id, stamp = '1'] = at.split('@') as [string, string?]
        return {
            id,
            stamp,
            read: async () => {
                reads.push(at)
                return [`text of ${at}`]
            },
        }
    })

async function seen(held: SearchTexts, list: string, rows: ReturnType<typeof chats>) {
    const out: string[] = []
    await held.each(list, rows, (c, texts) => out.push(`${c.id}: ${texts}`))
    return out
}

test('a chat is read again only when its stamp changed, and visited in order', async () => {
    const held = new SearchTexts()
    const reads: string[] = []
    await held.each('l', chats(reads, 'a', 'b'))
    expect(await seen(held, 'l', chats(reads, 'b@2', 'a'))).toEqual([
        'b: text of b@2',
        'a: text of a',
    ])
    expect(reads).toEqual(['a', 'b', 'b@2'])
})

test('two passes at once share the reads', async () => {
    const held = new SearchTexts()
    const reads: string[] = []
    const rows = chats(reads, 'a', 'b', 'c')
    const [, second] = await Promise.all([held.each('l', rows), seen(held, 'l', rows)])
    expect(second).toHaveLength(3)
    expect(reads).toEqual(['a', 'b', 'c'])
})

test('a failed read is visited empty and tried again', async () => {
    const held = new SearchTexts()
    let fail = true
    const row = {
        id: 'a',
        stamp: '1',
        read: async () => {
            if (fail) throw new Error('unreadable')
            return ['back']
        },
    }
    const got: string[][] = []
    await held.each('l', [row], (_, t) => got.push(t))
    fail = false
    await held.each('l', [row], (_, t) => got.push(t))
    expect(got).toEqual([[], ['back']])
})

test('a chat with no stamp is read on every pass and never held', async () => {
    const held = new SearchTexts()
    const reads: string[] = []
    const unstamped = chats(reads, 'a').map(c => ({ ...c, stamp: null }))
    await held.each('l', chats(reads, 'a'))
    await held.each('l', unstamped)
    await held.each('l', unstamped)
    await held.each('l', chats(reads, 'a'))
    expect(reads).toEqual(['a', 'a', 'a', 'a'])
})

test('text goes when its chat leaves every list', async () => {
    const held = new SearchTexts()
    const reads: string[] = []
    await held.each('user', chats(reads, 'a', 'b'))
    await held.each('all', chats(reads, 'a'))
    await held.each('user', chats(reads))
    await held.each('user', chats(reads, 'a', 'b'))
    expect(reads).toEqual(['a', 'b', 'b'])
})

test('an idle list lets its text go while another is still searched', async () => {
    const held = new SearchTexts(500)
    const reads: string[] = []
    await held.each('all', chats(reads, 'a', 'gone'))
    for (let i = 0; i < 7; i++) {
        await held.each('user', chats(reads, 'a'))
        await new Promise(r => setTimeout(r, 100))
    }
    await held.each('user', chats(reads, 'a', 'gone'))
    expect(reads).toEqual(['a', 'gone', 'gone'])
})

test('a pass that outlasts its list leaves nothing held', async () => {
    const held = new SearchTexts(5)
    const reads: string[] = []
    const slow = chats(reads, 'a', 'b').map(c => ({
        ...c,
        read: async () => {
            await new Promise(r => setTimeout(r, 30))
            return c.read()
        },
    }))
    await held.each('l', slow)
    await held.each('l', chats(reads, 'b'))
    expect(reads).toEqual(['a', 'b', 'b'])
})
