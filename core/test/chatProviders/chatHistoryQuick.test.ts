// A quick history listing answers from files alone: a backend whose own server may have to start
// first is not asked, so it cannot hold up the rest.
import { afterEach, expect, test } from 'bun:test'
import {
    CHAT_HISTORY_SOURCES,
    listAllChats,
    type ChatHistoryRow,
} from '../../src/chatProviders/chatHistorySources'

const { claude, opencode, codex } = CHAT_HISTORY_SOURCES
const real = [claude, opencode, codex].map(s => ({ s: s!, list: s!.list }))
afterEach(() => {
    for (const { s, list } of real) s.list = list
})

const row = (sessionId: string, lastModified: number, provider: ChatHistoryRow['provider']) =>
    ({ sessionId, summary: sessionId, lastModified, origin: 'user', provider }) as ChatHistoryRow

test('quick leaves out the backend that lists through its server', async () => {
    let asked = 0
    claude!.list = async () => [row('a', 1, 'claude')]
    codex!.list = async () => [row('c', 3, 'codex')]
    opencode!.list = async () => {
        asked++
        return [row('o', 2, 'opencode')]
    }
    const quick = await listAllChats('/v', 'user', 50, true)
    expect(quick.map(r => r.sessionId)).toEqual(['c', 'a'])
    expect(asked).toBe(0)
    const all = await listAllChats('/v', 'user')
    expect(all.map(r => r.sessionId)).toEqual(['c', 'o', 'a'])
    expect(asked).toBe(1)
})
