// What a chat tab is called right after the app opens: chatTitles.ts reads the saved titles once,
// as it loads, so the storage is filled before the import, and the query gives this file its own
// copy: another test file in the same run may have loaded the module already.
import { expect, test } from 'bun:test'
import type * as ChatTitles from './chatTitles'

const map = new Map<string, string>([
    [
        'bismuth-chat-sessions-v1',
        JSON.stringify([
            { chatId: 'named', sessionId: 's1', title: 'Weekly review' },
            { chatId: 'unnamed', sessionId: 's2' },
        ]),
    ],
])
;(globalThis as any).localStorage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
}

const { chatTitle, publishChatTitle } = (await import(
    `./chatTitles?${'restore'}`
)) as typeof ChatTitles

test('a saved title names its tab before any backend answers', () => {
    expect(chatTitle('named')).toBe('Weekly review')
    expect(chatTitle('unnamed')).toBeUndefined()
})

test('clearing a title clears a restored one too', () => {
    publishChatTitle('named', '')
    expect(chatTitle('named')).toBeUndefined()
})
