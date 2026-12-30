// The Claude driver across a visibility respawn, a `/mcp` mid-turn and a session that ends: query() is
// a fake that records what each spawn was given and what it read, and a stand-in `claude` sits on
// PATH, so no real one runs.
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from 'bun:test'
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import * as sdk from '@anthropic-ai/claude-agent-sdk'
import * as claude from '../../src/chat'
import { sessions } from '../../src/chat/registry'
import * as router from '../../src/chatProviders'
import type { ChatFrame } from '../../src/chat'
import { trashName } from '../../src/files'
import { isDeniedPath } from '../../src/visibility'
import { useTempHome } from '../support/tempHome'
import { tempDir } from '../tempDirs'
import { useOwnTemp } from '../support/ownTemp'

type Spawn = {
    options: {
        permissionMode?: string
        resume?: string
        canUseTool: (
            name: string,
            input: Record<string, unknown>,
            opts: { toolUseID: string },
        ) => Promise<{ behavior: string }>
    }
    /** The text of every user message this query read from its prompt. */
    read: string[]
    closed: boolean
    /** Every model set on it. */
    models: string[]
    /** Put an SDK message on this query's output. */
    say: (msg: Record<string, unknown>) => void
    /** End this query's output, as a child that exits does. */
    exit: () => void
}

const spawns: Spawn[] = []
const originalExports = { ...sdk }
const chats: string[] = []
let vault = ''
let savedPath: string | undefined

function fakeQuery(args: {
    prompt: AsyncIterable<{ message: { content: unknown } }>
    options: Spawn['options']
}) {
    const out: Record<string, unknown>[] = []
    let wake: (() => void) | null = null
    let done = false
    const spawn: Spawn = {
        options: args.options,
        read: [],
        closed: false,
        models: [],
        say: msg => {
            out.push(msg)
            wake?.()
        },
        exit: () => {
            done = true
            wake?.()
        },
    }
    spawns.push(spawn)
    // Like the SDK, the prompt is read as fast as it arrives.
    void (async () => {
        for await (const m of args.prompt) spawn.read.push(String(m.message.content))
    })()
    async function* messages() {
        for (;;) {
            while (out.length) yield out.shift()!
            if (done) return
            await new Promise<void>(r => (wake = r))
        }
    }
    return Object.assign(messages(), {
        supportedModels: async () => [],
        initializationResult: async () => ({ commands: [] }),
        mcpServerStatus: async () => [],
        setModel: (model: string) => {
            spawn.models.push(model)
            return Promise.resolve()
        },
        setPermissionMode: () => Promise.resolve(),
        getContextUsage: async () => ({ percentage: 0, totalTokens: 0, maxTokens: 0 }),
        interrupt: () => Promise.resolve(),
        close: () => {
            spawn.closed = true
            spawn.exit()
        },
    })
}

async function until(check: () => boolean): Promise<void> {
    const deadline = Date.now() + 5_000
    while (!check()) {
        if (Date.now() > deadline) throw new Error('timed out')
        await Bun.sleep(5)
    }
}

async function open() {
    const id = claude.newChatId()
    chats.push(id)
    const frames: ChatFrame[] = []
    const sink = (f: ChatFrame) => void frames.push(f)
    spawns.length = 0
    await claude.openSession(id, vault, sink)
    return { id, frames, sink }
}

/** A turn the fake is still running: its `init` has named the session and no result follows. */
async function startTurn(c: Awaited<ReturnType<typeof open>>, text: string) {
    await claude.sendMessage(c.id, text, vault, c.sink)
    spawns.at(-1)!.say({
        type: 'system',
        subtype: 'init',
        session_id: 'sess-1',
        permissionMode: 'default',
    })
    await until(() => claude.liveSessionId(c.id) === 'sess-1')
}

useOwnTemp()

describe('the Claude driver', () => {
    useTempHome()

    beforeAll(() => {
        const bin = tempDir('bismuth-claude-respawn-bin-')
        writeFileSync(join(bin, 'claude'), '#!/bin/bash\nexit 0\n')
        chmodSync(join(bin, 'claude'), 0o755)
        savedPath = process.env.PATH
        process.env.PATH = `${bin}:${savedPath ?? ''}`
        vault = tempDir('bismuth-claude-respawn-')
        mock.module('@anthropic-ai/claude-agent-sdk', () => ({
            ...originalExports,
            query: fakeQuery,
        }))
    })

    afterEach(() => {
        for (const id of chats.splice(0)) router.closeChat(id)
    })

    afterAll(() => {
        mock.module('@anthropic-ai/claude-agent-sdk', () => originalExports)
        process.env.PATH = savedPath
    })

    test('a visibility respawn starts the new query in the mode the chat is on', async () => {
        const c = await open()
        expect(spawns[0]!.options.permissionMode).toBeUndefined()
        claude.setPermissionMode(c.id, 'plan')
        claude.invalidateChatVisibility()
        await claude.sendMessage(c.id, 'hello', vault, c.sink)
        expect(spawns).toHaveLength(2)
        expect(spawns[1]!.options.permissionMode).toBe('plan')
    })

    test('a rule another vault sets for what this one links to counts from the next message', async () => {
        const prior = process.env.BISMUTH_DAEMON_DIR
        process.env.BISMUTH_DAEMON_DIR = tempDir('respawn-daemon-')
        const other = tempDir('respawn-other-')
        mkdirSync(join(other, 'Notes'))
        writeFileSync(join(other, 'Notes/x.md'), 'x')
        writeFileSync(join(process.env.BISMUTH_DAEMON_DIR, 'vaults.json'), JSON.stringify([vault, other]))
        symlinkSync(join(other, 'Notes'), join(vault, 'N'))
        try {
            const c = await open()
            await claude.sendMessage(c.id, 'one', vault, c.sink)
            expect(spawns).toHaveLength(1)
            writeFileSync(join(other, '.settings'), 'folderVisibility:\n  Notes: hidden\n')
            await claude.sendMessage(c.id, 'two', vault, c.sink)
            await claude.sendMessage(c.id, 'three', vault, c.sink)
            expect(spawns).toHaveLength(2)
            expect(JSON.stringify(spawns[1]!.options)).toContain('Notes')
        } finally {
            rmSync(join(vault, 'N'))
            if (prior === undefined) delete process.env.BISMUTH_DAEMON_DIR
            else process.env.BISMUTH_DAEMON_DIR = prior
        }
    })

    test('a hidden note that is deleted, or moved, is closed at its new place from the next message, and another one respawns nothing', async () => {
        const put = (rel: string, text = 'x') => {
            mkdirSync(join(vault, dirname(rel)), { recursive: true })
            writeFileSync(join(vault, rel), text)
        }
        const [ruled, own] = ['1700000000000-s.md', '1700000000001-own.md'].map(n => `.trash/${n}`) as [string, string]
        try {
            put('.settings', 'folderVisibility:\n  Private: hidden\n')
            for (const rel of ['Private/s.md', 'Open/o.md']) put(rel)
            mkdirSync(join(vault, '.trash'))
            put('Open/own.md', '---\nvisibility: hidden\n---\nx')
            const c = await open()
            const say = async (text: string) => {
                await claude.sendMessage(c.id, text, vault, c.sink)
                return spawns.length
            }
            const go = (from: string, to: string) => {
                renameSync(join(vault, from), join(vault, to))
                claude.followHiddenNotes(vault, [from])
            }
            expect(await say('one')).toBe(1)
            go('Open/o.md', 'Open/p.md')
            claude.followHiddenNotes(vault, ['Open/p.md', 'Private/s.md'])
            claude.followHiddenNotes(vault, [])
            expect(await say('two')).toBe(1)
            go('Private/s.md', ruled)
            expect(await say('three')).toBe(2)
            expect(isDeniedPath(sessions.get(c.id)!.deniedEntries, ruled)).toBe(true)
            go('Open/own.md', own)
            expect(await say('four')).toBe(3)
            expect(isDeniedPath(sessions.get(c.id)!.deniedEntries, own)).toBe(true)
            // one made since, with its folder
            put('Private/new.md')
            go('Private/new.md', '.trash/1700000000002-new.md')
            expect(await say('five')).toBe(4)
            put('Private/new2.md')
            go('Private', '.trash/1700000000003-Private')
            expect(await say('six')).toBe(5)
            expect(isDeniedPath(sessions.get(c.id)!.deniedEntries, '.trash/1700000000003-Private/new2.md')).toBe(true)
            claude.followHiddenNotes(vault, ['Private', 'Private/new2.md'])
            // the files that an editor makes for a moment, a link to nothing, and settings that are half written
            put('Private/last.md')
            symlinkSync('nothing', join(vault, 'Private/dead.md'))
            claude.invalidateChatVisibility()
            expect(await say('seven')).toBe(6)
            claude.followHiddenNotes(vault, ['Private/4913', 'Private/last.md~'])
            claude.followHiddenNotes(vault, [])
            const settings = readFileSync(join(vault, '.settings'), 'utf8')
            put('.settings', `${settings}x: [`)
            claude.followHiddenNotes(vault, ['Open/none.md'])
            put('.settings', settings)
            expect(await say('eight')).toBe(6)
            // another folder by the same name, and a change of unknown extent
            renameSync(join(vault, 'Private'), join(vault, 'Gone'))
            mkdirSync(join(vault, 'Private'))
            claude.followHiddenNotes(vault, ['Private', 'Gone'])
            expect(await say('nine')).toBe(7)
            put('Private/a.md')
            claude.invalidateChatVisibility()
            expect(await say('ten')).toBe(8)
            rmSync(join(vault, 'Private/a.md'))
            claude.followHiddenNotes(vault, [])
            expect(await say('eleven')).toBe(9)
            // one whose name the trash cuts
            const long = `${'\u3042'.repeat(75)}.md`
            put(`Private/${long}`)
            go(`Private/${long}`, `.trash/1700000000004-${trashName(long)}`)
            expect(await say('long')).toBe(10)
            // a file in the place of a folder on the way
            put('Private/sub/b.md')
            claude.invalidateChatVisibility()
            expect(await say('twelve')).toBe(11)
            rmSync(join(vault, 'Private/sub'), { recursive: true })
            put('Private/sub')
            claude.followHiddenNotes(vault, ['Private'])
            expect(await say('thirteen')).toBe(12)
        } finally {
            for (const rel of ['.settings', 'Private', 'Open', 'Gone', '.trash']) rmSync(join(vault, rel), { recursive: true, force: true })
        }
    })

    test('an approved plan is not undone by the respawn', async () => {
        const c = await open()
        claude.setPermissionMode(c.id, 'plan')
        spawns[0]!.say({
            type: 'system',
            subtype: 'status',
            status: null,
            permissionMode: 'default',
        })
        await until(() => sessions.get(c.id)?.permissionMode === 'default')
        claude.invalidateChatVisibility()
        await claude.sendMessage(c.id, 'go', vault, c.sink)
        expect(spawns[1]!.options.permissionMode).toBe('default')
    })

    test('messages sent during the respawn wait for the new query, in order', async () => {
        const c = await open()
        claude.invalidateChatVisibility()
        const first = claude.sendMessage(c.id, 'one', vault, c.sink)
        const second = claude.sendMessage(c.id, 'two', vault, c.sink)
        await Promise.all([first, second])
        await until(() => spawns.at(-1)!.read.length === 2)
        expect(spawns).toHaveLength(2)
        expect(spawns[0]!.read).toEqual([])
        expect(spawns[1]!.read).toEqual(['one', 'two'])
    })

    test("the respawn settles the old query's cards and ends its turn", async () => {
        const c = await open()
        await startTurn(c, 'one')
        const answer = spawns[0]!.options.canUseTool('Bash', {}, { toolUseID: 't1' })
        expect(claude.transcriptLog(c.id)!.prompts).toHaveLength(1)
        claude.invalidateChatVisibility()
        const from = c.frames.length
        await claude.sendMessage(c.id, 'two', vault, c.sink)
        expect((await answer).behavior).toBe('deny')
        expect(claude.transcriptLog(c.id)!.prompts).toEqual([])
        expect(c.frames.slice(from).map(f => f.type)).toEqual(['result', 'done'])
        expect(claude.transcriptLog(c.id)!.turnActive).toBe(true)
        await until(() => spawns[1]!.read.length === 1)
        expect(spawns[0]!.read).toEqual(['one'])
    })

    test('a chat closed during the respawn spawns nothing', async () => {
        const c = await open()
        claude.invalidateChatVisibility()
        const sent = claude.sendMessage(c.id, 'one', vault, c.sink)
        claude.closeChat(c.id)
        await sent
        expect(spawns).toHaveLength(1)
        expect(spawns[0]!.read).toEqual([])
    })

    /** A chat asked to open, its session still being created. */
    function creating() {
        const id = claude.newChatId()
        chats.push(id)
        const frames: ChatFrame[] = []
        const sink = (f: ChatFrame) => void frames.push(f)
        spawns.length = 0
        const opened = claude.openSession(id, vault, sink)
        return { id, sink, opened }
    }

    test('a visibility change while the session is created respawns it before the first message', async () => {
        const c = creating()
        claude.invalidateChatVisibility()
        await claude.sendMessage(c.id, 'hello', vault, c.sink)
        await until(() => spawns.at(-1)!.read.length === 1)
        expect(spawns).toHaveLength(2)
        expect(spawns[0]!.read).toEqual([])
    })

    test('a resumed chat respawned before its first turn resumes the same conversation', async () => {
        const c = await open()
        await claude.resumeSession(c.id, 'earlier', vault, c.sink)
        claude.invalidateChatVisibility()
        await claude.sendMessage(c.id, 'more', vault, c.sink)
        expect(spawns.at(-1)!.options.resume).toBe('earlier')
        expect(spawns).toHaveLength(3)
    })

    test('a close while the session is created spawns nothing', async () => {
        const c = creating()
        router.closeChat(c.id)
        await c.opened
        expect(spawns).toHaveLength(0)
        expect(claude.hasSession(c.id)).toBe(false)
    })

    test('a model picked while the session is created is set on it', async () => {
        const c = creating()
        claude.setModel(c.id, 'picked-model')
        await c.opened
        expect(spawns[0]!.models).toContain('picked-model')
    })

    test('a session is spawned in the mode asked for, and in none when none is', async () => {
        const c = creating()
        await c.opened
        expect(spawns[0]!.options.permissionMode).toBeUndefined()
        claude.closeChat(c.id)
        await claude.openSession(c.id, vault, c.sink, undefined, 'plan')
        expect(spawns[1]!.options.permissionMode).toBe('plan')
    })

    test('a mode picked while the session is created is the one it is spawned in', async () => {
        const id = claude.newChatId()
        chats.push(id)
        spawns.length = 0
        const opened = claude.openSession(id, vault, () => {}, undefined, 'bypassPermissions')
        claude.setPermissionMode(id, 'plan')
        await opened
        expect(spawns[0]!.options.permissionMode).toBe('plan')
    })

    test('an unknown mode on a frame starts the session asking, and a resume keeps the pick', async () => {
        const id = claude.newChatId()
        chats.push(id)
        spawns.length = 0
        router.openSession(id, vault, () => {}, undefined, 'claude', 'everything')
        await until(() => spawns.length === 1)
        expect(spawns[0]!.options.permissionMode).toBe('default')
        router.setPermissionMode(id, 'plan')
        router.resumeSession(id, 'earlier', vault, () => {}, undefined, 'claude')
        await until(() => spawns.length === 2)
        expect(spawns[1]!.options.permissionMode).toBe('plan')
    })

    test('/mcp during a turn prints the status and leaves the turn running', async () => {
        const c = await open()
        await startTurn(c, 'one')
        const from = c.frames.length
        await claude.sendMessage(c.id, '/mcp', vault, c.sink, undefined, undefined, 'm1')
        expect(c.frames.slice(from).map(f => f.type)).toEqual(['delivered', 'assistant-text'])
        expect(claude.transcriptLog(c.id)!.turnActive).toBe(true)
    })

    test('/mcp between turns ends like a turn', async () => {
        const c = await open()
        const from = c.frames.length
        await claude.sendMessage(c.id, '/mcp', vault, c.sink)
        const types = c.frames.slice(from).map(f => f.type)
        expect(types.filter(t => t !== 'manifest')).toEqual(['assistant-text', 'result', 'done'])
        expect(claude.transcriptLog(c.id)!.turnActive).toBe(false)
    })

    test('a private chat whose session ends starts the next one private', async () => {
        const id = claude.newChatId()
        chats.push(id)
        const frames: ChatFrame[] = []
        const sink = (f: ChatFrame) => void frames.push(f)
        spawns.length = 0
        router.setPrivate(id, true)
        await claude.openSession(id, vault, sink)
        expect(sessions.get(id)?.private).toBe(true)
        spawns[0]!.exit()
        await until(() => !claude.hasSession(id))
        await claude.sendMessage(id, 'again', vault, sink)
        expect(sessions.get(id)?.private).toBe(true)
    })

    test('resuming another conversation in a private chat starts it public', async () => {
        const c = await open()
        router.setPrivate(c.id, true)
        router.resumeSession(c.id, 'other', vault, c.sink, undefined, 'claude')
        await until(() => spawns.length === 2 && claude.hasSession(c.id))
        expect(spawns[1]!.options.resume).toBe('other')
        expect(sessions.get(c.id)?.private).toBe(false)
    })
})
