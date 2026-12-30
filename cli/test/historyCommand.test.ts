import { describe, test, expect, beforeEach, afterEach, spyOn } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registry } from '../src/registry'
import { encodeProjectDir } from '../../memory/src'
import { commandTier, decideCliGate } from '../../core/src/visibilityCliGate'

// `history` runs IN-PROCESS against a temp CLAUDE_CONFIG_DIR holding hand-written session logs.

let root: string
let vault: string
let sessions: string
const saved: Record<string, string | undefined> = {}
const ENV = [
    'CLAUDE_CONFIG_DIR',
    'CLAUDE_CODE_SESSION_ID',
    'BISMUTH_VAULT',
    'BISMUTH_AGENT_CHANNEL',
    'BISMUTH_MCP_CHANNEL',
    'SANDBOX_RUNTIME',
]

const entry = (role: 'user' | 'assistant', text: string, timestamp: string) =>
    JSON.stringify({
        type: role,
        timestamp,
        message: { role, content: role === 'user' ? text : [{ type: 'text', text }] },
    })

function writeSession(id: string, lines: string[], mtime: Date) {
    const file = join(sessions, `${id}.jsonl`)
    writeFileSync(file, lines.join('\n') + '\n')
    utimesSync(file, mtime, mtime)
}

beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'history-')))
    vault = join(root, 'my vault')
    mkdirSync(vault)
    sessions = join(root, 'config', 'projects', encodeProjectDir(vault))
    mkdirSync(sessions, { recursive: true })
    for (const k of ENV) {
        saved[k] = process.env[k]
        delete process.env[k]
    }
    process.env.CLAUDE_CONFIG_DIR = join(root, 'config')
    writeSession(
        'party',
        [
            entry('user', 'should i go to the bside event tonight', '2026-10-09T18:00:00'),
            entry('assistant', 'Go for an hour.', '2026-10-09T18:00:05'),
            entry('user', 'ok', '2026-10-09T18:10:00'),
            entry('assistant', 'Good.', '2026-10-09T18:10:02'),
        ],
        new Date('2026-10-09T18:10:02'),
    )
    writeSession(
        'homework',
        [
            entry('user', 'help with data science homework', '2026-10-08T10:00:00'),
            entry('assistant', 'Sure.', '2026-10-08T10:00:03'),
        ],
        new Date('2026-10-08T10:00:03'),
    )
})

afterEach(() => {
    for (const k of ENV) {
        if (saved[k] === undefined) delete process.env[k]
        else process.env[k] = saved[k]
    }
    rmSync(root, { recursive: true, force: true })
})

async function run(phrase: string, args: string[]) {
    const lines: string[] = []
    const log = spyOn(console, 'log').mockImplementation((...a: unknown[]) => void lines.push(a.join(' ')))
    const err = spyOn(console, 'error').mockImplementation(() => {})
    const exit = spyOn(process, 'exit').mockImplementation(((code?: number) => {
        throw new Error(`exit:${code}`)
    }) as never)
    try {
        await registry[phrase].run(args)
    } finally {
        log.mockRestore()
        err.mockRestore()
        exit.mockRestore()
    }
    return JSON.parse(lines.join('\n'))
}

test('history --on returns that day’s sessions with their turns', async () => {
    const r = await run('history', ['--on', '2026-10-09', '--vault', vault])
    expect(r.count).toBe(1)
    expect(r.sessions[0].id).toBe('party')
    expect(r.sessions[0].turnCount).toBe(2)
    expect(r.sessions[0].turns[0].you).toBe('should i go to the bside event tonight')
})

test('history with words returns only the matching turns, across the --all range', async () => {
    const r = await run('history', ['bside', '--all', '--vault', vault])
    expect(r.count).toBe(1)
    expect(r.sessions[0].turns.map((t: { claude: string }) => t.claude)).toEqual(['Go for an hour.'])
    const none = await run('history', ['essay', '--all', '--vault', vault])
    expect(none.count).toBe(0)
})

test('history skips the session that is asking', async () => {
    process.env.CLAUDE_CODE_SESSION_ID = 'party'
    const r = await run('history', ['--all', '--vault', vault])
    expect(r.sessions.map((s: { id: string }) => s.id)).toEqual(['homework'])
})

test('history show prints one session', async () => {
    const r = await run('history show', ['homework', '--vault', vault])
    expect(r.id).toBe('homework')
    expect(r.turns[0].claude).toBe('Sure.')
})

test('a vault with no session logs returns an empty list', async () => {
    rmSync(sessions, { recursive: true })
    const r = await run('history', ['--all', '--vault', vault])
    expect(r.count).toBe(0)
})

const ids = (r: { sessions: { id: string }[] }) => r.sessions.map(s => s.id).sort()

test('history drops the chats hidden from the asking agent, and shows the owner every chat', async () => {
    writeFileSync(
        join(vault, '.settings'),
        'chatVisibility:\n  party: chat-only\n  homework: hidden\n',
    )
    expect(ids(await run('history', ['--all', '--vault', vault]))).toEqual(['homework', 'party'])
    process.env.BISMUTH_AGENT_CHANNEL = 'chat'
    expect(ids(await run('history', ['--all', '--vault', vault]))).toEqual(['party'])
    process.env.BISMUTH_AGENT_CHANNEL = 'daemon'
    expect(ids(await run('history', ['--all', '--vault', vault]))).toEqual([])
})

test('a hidden default hides every chat without its own level from an agent', async () => {
    writeFileSync(join(vault, '.settings'), 'chatVisibility:\n  default: hidden\n  party: all\n')
    process.env.BISMUTH_AGENT_CHANNEL = 'chat'
    expect(ids(await run('history', ['--all', '--vault', vault]))).toEqual(['party'])
})

test('history show refuses a chat hidden from the agent', async () => {
    writeFileSync(join(vault, '.settings'), 'chatVisibility:\n  homework: hidden\n')
    process.env.BISMUTH_AGENT_CHANNEL = 'chat'
    await expect(run('history show', ['homework', '--vault', vault])).rejects.toThrow('exit:1')
})

test('the gate leaves history to its own filter in a vault that hides notes', () => {
    const chat = { rel: '/c/x.jsonl', abs: '/c/x.jsonl', kind: 'chat' as const }
    const note = { rel: 'secret.md', abs: '/v/secret.md' }
    const opts = { vaultRoot: '/v' }
    expect(commandTier(['history', 'bside'])).toBe('filtered')
    expect(commandTier(['history', 'show', 'x'])).toBe('filtered')
    expect(decideCliGate(['history', '--all'], [chat, note], opts).allowed).toBe(true)
    // The words are looked for, not opened.
    expect(decideCliGate(['history', 'secret'], [note], opts).allowed).toBe(true)
    // A command that nobody classified is refused for a hidden chat as for a hidden note.
    expect(decideCliGate(['newfangled'], [chat], opts).allowed).toBe(false)
    expect(decideCliGate(['history', 'show', 'x.jsonl'], [chat], opts).allowed).toBe(true)
})

describe('an agent in a vault that hides a note', () => {
    const SECRET = 'the landlord owes me four hundred dollars since march'

    beforeEach(() => {
        mkdirSync(join(vault, 'Private'))
        writeFileSync(join(vault, 'Private', 'Rent Dispute.md'), `---\nvisibility: hidden\n---\n${SECRET}\n`)
        writeFileSync(join(vault, 'open.md'), 'groceries for the week\n')
        // It answered from the note without quoting it; only the tool call names the file.
        writeSession(
            'read-it',
            [
                entry('user', 'what is my rent situation', '2026-10-09T09:00:00'),
                JSON.stringify({
                    type: 'assistant',
                    timestamp: '2026-10-09T09:00:01',
                    message: {
                        role: 'assistant',
                        content: [{ type: 'tool_use', name: 'Read', input: { file_path: `${vault}/Private/Rent Dispute.md` } }],
                    },
                }),
                entry('assistant', 'You are waiting on money.', '2026-10-09T09:00:02'),
            ],
            new Date('2026-10-09T09:00:02'),
        )
        writeSession(
            'pasted',
            [
                entry('user', `rewrite this: ${SECRET.toUpperCase()}`, '2026-10-09T08:00:00'),
                entry('assistant', 'Done.', '2026-10-09T08:00:02'),
            ],
            new Date('2026-10-09T08:00:02'),
        )
        process.env.BISMUTH_AGENT_CHANNEL = 'chat'
    })

    test('gets the clean chats and a count of the ones left out', async () => {
        const r = await run('history', ['--all', '--vault', vault])
        expect(ids(r)).toEqual(['homework', 'party'])
        expect(r.leftOut).toBe(2)
        expect(r.note).toContain('hidden from AI sessions')
    })

    test('the count does not move with the words searched, so it cannot be used to guess', async () => {
        const hit = await run('history', ['landlord', '--all', '--vault', vault])
        const miss = await run('history', ['zeppelin', '--all', '--vault', vault])
        expect([hit.count, miss.count]).toEqual([0, 0])
        expect(hit.leftOut).toBe(miss.leftOut)
        expect(JSON.stringify(hit)).toBe(JSON.stringify(miss))
    })

    test('the count covers only the dates asked for', async () => {
        const r = await run('history', ['--on', '2026-10-08', '--vault', vault])
        expect(ids(r)).toEqual(['homework'])
        expect(r.leftOut).toBeUndefined()
    })

    test('history show refuses a withheld chat and prints a clean one', async () => {
        await expect(run('history show', ['read-it', '--vault', vault])).rejects.toThrow('exit:1')
        expect((await run('history show', ['party', '--vault', vault])).id).toBe('party')
    })

    test('a sandboxed shell, which cannot open the note, is refused rather than shown everything', async () => {
        process.env.SANDBOX_RUNTIME = '1'
        await expect(run('history', ['--all', '--vault', vault])).rejects.toThrow('exit:1')
        await expect(run('history show', ['party', '--vault', vault])).rejects.toThrow('exit:1')
    })

    test('naming another folder does not drop the rules of the vault the session is in', async () => {
        const other = join(root, 'other')
        mkdirSync(other)
        const theirs = join(root, 'config', 'projects', encodeProjectDir(other))
        mkdirSync(theirs)
        writeFileSync(join(theirs, 'leak.jsonl'), entry('user', SECRET, '2026-10-09T08:00:00') + '\n')
        expect((await run('history', ['--all', '--vault', other])).count).toBe(1)
        process.env.BISMUTH_VAULT = vault
        const r = await run('history', ['--all', '--vault', other])
        expect([r.count, r.leftOut]).toEqual([0, 1])
        await expect(run('history show', ['leak', '--vault', other])).rejects.toThrow('exit:1')
    })

    test("a subagent's log beside the chats counts for the chat it belongs to", async () => {
        writeFileSync(
            join(sessions, 'agent-1a.jsonl'),
            JSON.stringify({ sessionId: 'party', isSidechain: true, type: 'user', message: { role: 'user', content: SECRET } }) + '\n',
        )
        expect(ids(await run('history', ['--all', '--vault', vault]))).toEqual(['homework'])
    })

    test("a subagent's log that does not say whose it is counts for every chat", async () => {
        const line = (o: object) => JSON.stringify(o) + '\n'
        const said = { type: 'user', message: { role: 'user', content: SECRET } }
        writeFileSync(join(sessions, 'agent-1a.jsonl'), '\n{"broken\n' + line({ ...said, sessionId: 'party' }))
        expect(ids(await run('history', ['--all', '--vault', vault]))).toEqual(['homework'])
        writeFileSync(join(sessions, 'agent-1a.jsonl'), line(said))
        expect(ids(await run('history', ['--all', '--vault', vault]))).toEqual([])
    })

    test('one unreadable log does not cost the others', async () => {
        mkdirSync(join(sessions, 'broken.jsonl'))
        expect(ids(await run('history', ['--all', '--vault', vault]))).toEqual(['homework', 'party'])
    })

    test('the owner sees every chat and no count', async () => {
        delete process.env.BISMUTH_AGENT_CHANNEL
        const r = await run('history', ['--all', '--vault', vault])
        expect(ids(r)).toEqual(['homework', 'party', 'pasted', 'read-it'])
        expect(r.leftOut).toBeUndefined()
    })
})
