// Searching opencode chats: a chat's whole text is asked for once, and again when it changes. The
// stand-in server (../support/fakeOpencodeV2.ts) serves the sessions this test writes to its store.
import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { chmodSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as oc from '../../src/chatProviders/opencode/opencode'
import {
    opencodeTextStamp,
    searchOpencodeChats,
    warmOpencodeSearch,
} from '../../src/chatProviders/opencode/opencodeHistory'
import { CHAT_HISTORY_SOURCES } from '../../src/chatProviders/chatHistorySources'
import { useSpawnBudget } from '../spawnBudget'
import { useTempHome } from '../support/tempHome'
import { tempDir } from '../tempDirs'

useSpawnBudget()
useTempHome()

const FAKE = join(import.meta.dir, '../support/fakeOpencodeV2.ts')

type Message = Record<string, unknown> & { id: string }
const user = (id: string, text: string): Message => ({ id, type: 'user', text, time: { created: 1 } })
const reply = (id: string, text: string, done = true): Message => ({
    id,
    type: 'assistant',
    content: [{ type: 'text', text }],
    time: { created: 1, ...(done ? { completed: 2 } : {}) },
})

let store = ''
let vault = ''
let savedPath: string | undefined
let run = 0

/** The server's sessions from now on. As opencode's do, `updated` moves with a prompt and `idle` when a
 *  run ends. */
function put(chats: Record<string, { updated: number; idle?: number; messages: Message[] }>) {
    const all = Object.entries(chats).map(([id, { updated, idle, messages }]) => [
        id,
        { info: { id, title: `chat ${id}`, time: { created: 1, updated, idle } }, messages },
    ])
    writeFileSync(store, JSON.stringify(Object.fromEntries(all)))
}

const found = async (query: string) =>
    (await searchOpencodeChats(vault, query)).map(h => h.sessionId)

/** The chats read whole since the last call, in order. */
let seen = 0
async function wholeReads(): Promise<string[]> {
    const { url } = (await oc.opencodeClient(vault)) as { url: string }
    const log = (await fetch(`${url}/__log`).then(r => r.json())) as { path: string }[]
    const fresh = log.slice(seen)
    seen = log.length
    return fresh.flatMap(e => e.path.match(/^\/api\/session\/([^/]+)\/message\?order=asc$/)?.[1] ?? [])
}

beforeAll(() => {
    const dir = realpathSync(tempDir('bismuth-oc-search-'))
    store = join(dir, 'store.json')
    savedPath = process.env.PATH
    const bin = join(dir, 'opencode')
    writeFileSync(
        bin,
        `#!/bin/bash\nexport FAKE_OPENCODE_STORE=${JSON.stringify(store)}\nexec bun run ${JSON.stringify(FAKE)} "$@"\n`,
    )
    chmodSync(bin, 0o755)
    oc.resetOpencode()
    process.env.PATH = `${dir}:${savedPath ?? ''}`
})

beforeEach(async () => {
    // A vault of its own, so no test finds text another one left held.
    vault = realpathSync(tempDir(`bismuth-oc-search-vault-${++run}-`))
    put({})
    seen = 0
})

afterAll(() => {
    oc.resetOpencode()
    process.env.PATH = savedPath
})

test('a second search reads no chat again, and a new reply is found', async () => {
    const a = [user('msg_1', 'apples'), reply('msg_2', 'pears')]
    const b = { updated: 2, messages: [user('msg_3', 'plums'), reply('msg_4', 'figs')] }
    put({ ses_a1: { updated: 1, messages: a }, ses_b1: b })
    expect(await found('pears')).toEqual(['ses_a1'])
    expect(await wholeReads()).toEqual(['ses_a1', 'ses_b1'])
    expect(await found('figs')).toEqual(['ses_b1'])
    expect(await wholeReads()).toEqual([])

    // A subagent reporting back starts a run with no prompt: only the messages change.
    put({ ses_a1: { updated: 1, messages: [...a, reply('msg_5', 'quinces')] }, ses_b1: b })
    expect(await found('quinces')).toEqual(['ses_a1'])
    expect(await wholeReads()).toEqual(['ses_a1'])
})

test('a reply is found whole once it ends, though no time but its own moves', async () => {
    const at = (text: string, done: boolean) =>
        put({ ses_a2: { updated: 1, messages: [user('msg_1', 'ask'), reply('msg_2', text, done)] } })
    at('half', false)
    expect(await found('half')).toEqual(['ses_a2'])
    at('half and whole', true)
    expect(await found('whole')).toEqual(['ses_a2'])
    await wholeReads()
    expect(await found('whole')).toEqual(['ses_a2'])
    expect(await wholeReads()).toEqual([])
})

test('a reply is found once it ends, though the model was switched while it was written', async () => {
    const switched = { id: 'msg_3', type: 'model-switched', time: { created: 1 } }
    const at = (id: string, text: string, done: boolean, idle?: number) =>
        put({ [id]: { updated: 1, idle, messages: [user('msg_1', 'ask'), reply('msg_2', text, done), switched] } })
    at('ses_a5', '', false, 1)
    expect(await found('whole')).toEqual([])
    at('ses_a5', 'whole', true, 2)
    expect(await found('whole')).toEqual(['ses_a5'])
    // The first run of a chat, or an opencode that records no end of a run.
    at('ses_a6', '', false)
    expect(await found('whole')).toEqual([])
    at('ses_a6', 'whole', true)
    expect(await found('whole')).toEqual(['ses_a6'])
})

test('an answer cut short is not held as the text of a chat', async () => {
    const messages = [user('msg_1', 'ask'), reply('msg_2', 'answer')]
    put({ ses_a7: { updated: 1, messages } })
    const client = (await oc.opencodeClient(vault)) as unknown as { messages: unknown }
    const real = client.messages
    for (const cut of [[], messages.slice(0, 1)]) {
        client.messages = async () => cut
        expect(await found('answer')).toEqual([])
    }
    client.messages = real
    expect(await found('answer')).toEqual(['ses_a7'])
})

test('text taken back from a chat is no longer found', async () => {
    const first = [user('msg_1', 'keep'), reply('msg_2', 'kept')]
    put({ ses_a3: { updated: 1, messages: [...first, user('msg_3', 'regret'), reply('msg_4', 'gone')] } })
    expect(await found('regret')).toEqual(['ses_a3'])
    put({ ses_a3: { updated: 1, messages: first } })
    expect(await found('regret')).toEqual([])
    expect(await found('kept')).toEqual(['ses_a3'])
})

test('the history table reads opencode ahead, but not for the daemon', async () => {
    const { warmSearch } = CHAT_HISTORY_SOURCES.opencode!
    put({ ses_a8: { updated: 1, messages: [user('msg_1', 'x'), reply('msg_2', 'y')] } })
    await warmSearch!(vault, 'daemon')
    expect(await wholeReads()).toEqual([])
    await warmSearch!(vault, 'user')
    expect(await wholeReads()).toEqual(['ses_a8'])
})

test('reading ahead leaves the first search nothing to read', async () => {
    put({ ses_a4: { updated: 1, messages: [user('msg_1', 'early'), reply('msg_2', 'bird')] } })
    await warmOpencodeSearch(vault)
    expect(await wholeReads()).toEqual(['ses_a4'])
    expect(await found('bird')).toEqual(['ses_a4'])
    expect(await wholeReads()).toEqual([])
})

test('a stamp needs a finished newest message', () => {
    const ran = { time: { updated: 5, idle: 6 } }
    const older = { time: { updated: 5 } }
    expect(opencodeTextStamp(older, reply('msg_2', 'x'))).not.toBeNull()
    expect(opencodeTextStamp(ran, user('msg_1', 'x'))).not.toBeNull()
    expect(opencodeTextStamp(older, user('msg_1', 'x'))).toBeNull()
    expect(opencodeTextStamp(ran, reply('msg_2', 'x', false))).toBeNull()
    expect(opencodeTextStamp(ran, null)).toBeNull()
})
