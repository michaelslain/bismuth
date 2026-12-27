// Searching past chats against the real session store (CLAUDE_CONFIG_DIR moves it): a repeated search
// reads only what changed and still finds exactly what is there now.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import {
    appendFileSync,
    mkdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    statSync,
    utimesSync,
    writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { listChatSessions, searchChatSessions, warmChatSearch } from '../src/chat'
import { tempDir } from './helpers'

const prior = process.env.CLAUDE_CONFIG_DIR
const config = tempDir('bismuth-chat-search-')
const vault = realpathSync(tempDir('bismuth-chat-search-vault-'))
const dir = join(config, 'projects', vault.replace(/[^a-zA-Z0-9]/g, '-'))

beforeAll(() => {
    process.env.CLAUDE_CONFIG_DIR = config
    mkdirSync(dir, { recursive: true })
})
afterAll(() => {
    if (prior === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = prior
})

const uuid = (chat: number, line: number) =>
    `${String(chat).padStart(8, '0')}-0000-4000-8000-${String(line).padStart(12, '0')}`
const file = (chat: number) => join(dir, `${uuid(chat, 0)}.jsonl`)
const line = (chat: number, n: number, type: 'user' | 'assistant', content: unknown) =>
    JSON.stringify({
        type,
        uuid: uuid(chat, n),
        parentUuid: n > 1 ? uuid(chat, n - 1) : null,
        sessionId: uuid(chat, 0),
        cwd: vault,
        timestamp: new Date(1.75e12 + n * 1000).toISOString(),
        message: { role: type, content },
    }) + '\n'

function write(chat: number, prompt: string, reply: string) {
    writeFileSync(
        file(chat),
        line(chat, 1, 'user', prompt) +
            line(chat, 2, 'assistant', [{ type: 'text', text: reply }]) +
            line(chat, 3, 'user', [
                { type: 'tool_result', tool_use_id: 't', content: 'toolonly output' },
            ]),
    )
    const at = 1.75e9 - chat * 60
    utimesSync(file(chat), at, at)
}

const find = async (query: string) =>
    (await searchChatSessions(vault, query)).map(h => Number(h.sessionId.slice(0, 8)))

test('repeated searches follow the store', async () => {
    write(1, 'plan the garden', 'plant Tomatoes first')
    write(2, 'fix the garden gate', 'the hinge is loose')
    write(3, 'write a poem', 'about hinge and gate')

    await warmChatSearch(vault)
    expect(await find('garden')).toEqual([1, 2])
    expect(await find('tomatoes PLANT')).toEqual([1])
    expect(await find('hinge')).toEqual([2, 3])
    expect(await find('toolonly')).toEqual([])
    expect((await searchChatSessions(vault, 'hinge'))[0]!.snippet).toBe('the hinge is loose')

    // Same time and size: the held text answers, so the transcript was not read again.
    const { atime, mtime } = statSync(file(3))
    writeFileSync(file(3), readFileSync(file(3), 'utf8').replace('about hinge', 'about ZZZZZ'))
    utimesSync(file(3), atime, mtime)
    expect(await find('hinge')).toEqual([2, 3])

    // A chat that went on is found by its new words, and moves to the top.
    appendFileSync(file(3), line(3, 4, 'user', 'now a haiku'))
    expect(await find('haiku')).toEqual([3])
    expect(await find('gate')).toEqual([3, 2])

    rmSync(file(1))
    expect(await find('tomatoes')).toEqual([])
    expect(await find('garden')).toEqual([2])
})

test('a read that comes back with no messages is tried again', async () => {
    write(4, 'a chat about fruit', 'try quinces')
    const { atime, mtime, size } = statSync(file(4))
    const whole = readFileSync(file(4))
    // The store lists this file but reads no messages from it, the answer it also gives for a failed
    // read. Same time and size as the whole transcript, so nothing but the empty read tells.
    const bare = JSON.stringify({ type: 'summary', summary: 'untitled', leafUuid: uuid(4, 0) })
    writeFileSync(file(4), bare.padEnd(size - 1) + '\n')
    utimesSync(file(4), atime, mtime)
    expect((await listChatSessions(vault)).map(s => s.sessionId)).toContain(uuid(4, 0))
    expect(await find('quinces')).toEqual([])

    writeFileSync(file(4), whole)
    utimesSync(file(4), atime, mtime)
    expect(await find('quinces')).toEqual([4])
})
