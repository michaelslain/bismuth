import { afterAll, afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tempDir } from '../../core/test/helpers'
import { claudeProjectDirs } from '../../memory/src/chatVisibility'
import { commands } from '../src/commands/chat'

// `chat` as an agent in a vault that hides one note: every past chat but the ones that name or quote it, or
// are hidden themselves. The server is a stand-in that records what it was asked.

const HIDDEN = 'Doctor Amsel moved the scan to Tuesday and wants the old films brought along'
const ENV = ['BISMUTH_VAULT', 'BISMUTH_AGENT_CHANNEL', 'BISMUTH_MCP_CHANNEL', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME'] as const
const saved = Object.fromEntries(ENV.map(k => [k, process.env[k]]))
const cwd = process.cwd()

const PLAIN = '11111111-1111-4111-8111-111111111111'
const QUOTES = '22222222-2222-4222-8222-222222222222'
const NAMES = '33333333-3333-4333-8333-333333333333'
const OWN_LEVEL = '44444444-4444-4444-8444-444444444444'
const NONE = '99999999-9999-4999-8999-999999999999'
const ALL = [PLAIN, QUOTES, NAMES, OWN_LEVEL]

let vault: string
let opencode: { id: string; summary?: string; frames: unknown[] }[] = []
let asked: { path: string; body?: any }[] = []

const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
        const url = new URL(req.url)
        const body = req.method === 'POST' ? await req.json() : undefined
        asked.push({ path: url.pathname + url.search, body })
        if (url.pathname === '/terminal/info') return Response.json({ vault })
        if (url.pathname === '/chat/sessions') return Response.json({ sessions: [...ALL.map(sessionId => ({ sessionId, summary: 's' })), ...opencode.map(c => ({ sessionId: c.id, summary: c.summary ?? 's' }))] })
        if (url.pathname === '/chat/session-messages') return Response.json({ frames: opencode.find(c => c.id === url.searchParams.get('id'))?.frames ?? [{ text: 'replayed' }] })
        if (url.pathname === '/chat/search') return Response.json({ hits: ALL.map(sessionId => ({ sessionId })) })
        if (url.pathname === '/chat/delete') return Response.json({ deleted: body.sessionIds?.length, sessionIds: body.sessionIds })
        if (url.pathname === '/chat/restore') return Response.json({ restored: body.sessionIds.length })
        return Response.json({ ok: true })
    },
})
afterAll(() => server.stop(true))

function put(path: string, text: string) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
}

const chat = (id: string, text: string, folder?: string) =>
    put(
        join(claudeProjectDirs([vault])[0]!, ...(folder ? [folder] : []), `${id}.jsonl`),
        `${JSON.stringify({ type: 'user', cwd: vault, message: { role: 'user', content: text } })}\n`,
    )

beforeEach(() => {
    const root = realpathSync(tempDir('bismuth-chat-agent-'))
    vault = join(root, 'vault')
    for (const k of ENV) delete process.env[k]
    process.env.CLAUDE_CONFIG_DIR = join(root, 'claude')
    process.env.CODEX_HOME = join(root, 'codex')
    process.env.BISMUTH_AGENT_CHANNEL = 'chat'
    process.env.BISMUTH_VAULT = vault
    put(join(vault, 'Diary.md'), `---\nvisibility: hidden\n---\n${HIDDEN}\n`)
    put(join(vault, 'open.md'), 'buy milk\n')
    symlinkSync(join(vault, 'Diary.md'), join(vault, 'shortcut.md'))
    put(join(vault, '.settings'), `chatVisibility:\n  ${OWN_LEVEL}: hidden\n`)
    chat(PLAIN, 'what should i buy')
    chat(QUOTES, `he said: ${HIDDEN}`)
    chat(NAMES, 'cat Diary.md')
    chat(OWN_LEVEL, 'nothing much')
    asked = []
    opencode = []
    process.chdir(root)
})
afterEach(() => {
    process.chdir(cwd)
    for (const k of ENV)
        if (saved[k] === undefined) delete process.env[k]
        else process.env[k] = saved[k]
})

async function run(name: string, args: string[]): Promise<{ answer?: any; failed?: string }> {
    const printed: string[] = []
    const errored: string[] = []
    const log = spyOn(console, 'log').mockImplementation((...l) => void printed.push(l.join(' ')))
    const err = spyOn(console, 'error').mockImplementation(l => void errored.push(String(l)))
    const exit = spyOn(process, 'exit').mockImplementation((() => {
        throw new Error(errored.join('\n'))
    }) as never)
    try {
        await commands[name]!.run([...args, '--api', `http://127.0.0.1:${server.port}`])
        return { answer: JSON.parse(printed.join('\n')) }
    } catch (e) {
        return { failed: (e as Error).message }
    } finally {
        log.mockRestore()
        err.mockRestore()
        exit.mockRestore()
    }
}

const sent = (path: string) => asked.filter(a => a.path === path).map(a => a.body)

test('list and search show every chat but the hidden ones; only the list counts them', async () => {
    const list = (await run('chat list', [])).answer
    expect(list.sessions.map((s: { sessionId: string }) => s.sessionId)).toEqual([PLAIN])
    expect(list.leftOut).toBe(2)
    expect(JSON.stringify(list)).not.toContain('Diary')
    expect((await run('chat search', ['milk'])).answer).toEqual({ hits: [{ sessionId: PLAIN }] })
})

test('an opencode chat is shown by what it replays: not with nothing to check, nor with a title that quotes a hidden note', async () => {
    const said = [{ text: 'what should i buy' }]
    opencode = [
        { id: 'ses_plain', frames: said },
        { id: 'ses_quotes', frames: [{ text: HIDDEN }] },
        { id: 'ses_empty', frames: [] },
        { id: 'ses_title', summary: HIDDEN, frames: said },
    ]
    const list = (await run('chat list', [])).answer
    expect(list.sessions.map((s: { sessionId: string }) => s.sessionId)).toEqual([PLAIN, 'ses_plain'])
    expect(list.leftOut).toBe(5)
    expect(JSON.stringify(list)).not.toContain('Amsel')
})

test('read: a visible chat replays, a hidden one answers as one that does not exist', async () => {
    expect((await run('chat read', [PLAIN])).answer.frames).toHaveLength(1)
    for (const id of [QUOTES, NAMES, OWN_LEVEL, NONE]) expect((await run('chat read', [id])).answer).toEqual({ frames: [] })
})

test('delete and restore act on the visible chats only, --all too', async () => {
    await run('chat delete', [PLAIN, QUOTES, NAMES, OWN_LEVEL])
    expect(sent('/chat/delete')).toEqual([{ sessionIds: [PLAIN] }])
    const all = (await run('chat delete', ['--all'])).answer
    expect(all).toMatchObject({ deleted: 1, sessionIds: [PLAIN], leftOut: 3 })
    expect(asked.some(a => a.path === '/chat/sessions?scope=user&every=1')).toBe(true)
    chat(PLAIN, 'what should i buy', '.bismuth-trash')
    await run('chat restore', [PLAIN, QUOTES])
    expect(sent('/chat/restore')).toEqual([{ sessionIds: [PLAIN] }])
})

test('visibility: an agent tightens and never loosens', async () => {
    expect((await run('chat visibility', [PLAIN, 'chat-only'])).answer).toEqual({ ok: true })
    for (const id of [QUOTES, OWN_LEVEL, NONE])
        expect((await run('chat visibility', [id, 'all'])).failed).toContain(`no chat ${id}`)
    put(join(vault, '.settings'), `chatVisibility:\n  default: chat-only\n  ${PLAIN}: chat-only\n`)
    for (const args of [[PLAIN, 'all'], [PLAIN, '--clear'], ['--default', 'all']])
        expect((await run('chat visibility', args)).failed).toContain('never loosen')
    expect((await run('chat visibility', ['--default', 'hidden'])).answer).toEqual({ ok: true })
    expect(sent('/chat/visibility')).toEqual([{ sessionId: PLAIN, level: 'chat-only' }, { default: 'hidden' }])
})

test('the owner is never filtered', async () => {
    delete process.env.BISMUTH_AGENT_CHANNEL
    expect((await run('chat list', [])).answer.sessions).toHaveLength(4)
    await run('chat delete', ['--all'])
    expect(sent('/chat/delete')).toEqual([{ scope: 'user' }])
    expect(readFileSync(join(vault, 'Diary.md'), 'utf8')).toContain(HIDDEN)
})
