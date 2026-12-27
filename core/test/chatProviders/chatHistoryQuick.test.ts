// A quick history listing answers from files alone: a backend whose own server may have to start
// first is not asked, so it cannot hold up the rest.
import { afterEach, expect, test } from 'bun:test'
import {
    CHAT_HISTORY_SOURCES,
    listAllChats,
    warmAllChatSearch,
    type ChatHistoryRow,
} from '../../src/chatProviders/chatHistorySources'

const { claude, opencode, codex } = CHAT_HISTORY_SOURCES
const real = [claude, opencode, codex].map(s => ({
    s: s!,
    list: s!.list,
    warmSearch: s!.warmSearch,
}))
afterEach(() => {
    for (const { s, list, warmSearch } of real) Object.assign(s, { list, warmSearch })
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

test('reading ahead for a search goes on past a source that fails', async () => {
    const asked: string[] = []
    claude!.warmSearch = async (_, scope) => {
        asked.push(`claude ${scope}`)
        throw new Error('no store')
    }
    codex!.warmSearch = async (_, scope) => void asked.push(`codex ${scope}`)
    opencode!.warmSearch = async (_, scope) => void asked.push(`opencode ${scope}`)
    await warmAllChatSearch('/v', 'user')
    expect(asked).toEqual(['claude user', 'opencode user', 'codex user'])
    asked.length = 0
    await warmAllChatSearch('/v', 'user', true)
    expect(asked).toEqual(['claude user', 'codex user'])
})
