// The on-disk marks of private chats (privateChatMarks.ts), and the Claude driver keeping them: below
// the SDK with a fake Query, so no real `claude` runs.
import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from 'bun:test'
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
    claudeProjectsDir,
    isPrivateChat,
    markPrivateChat,
    togglePrivateMark,
    unmarkErasedChat,
} from '../src/privateChatMarks'
import { bismuthHome } from '../src/bismuthHome'
import { closeChat, newChatId, openSession, resumeSession, sendMessage, setPrivate, type ChatFrame } from '../src/chat'
import { setPrivate as setPrivateFor } from '../src/chatProviders'
import { privateChats } from '../src/chatProviders/privateErase'
import { CHAT_BACKENDS } from '../src/chatProviders/backends'
import { runHeadlessTurn } from '../src/chatProviders/headlessTurn'
import { useTempHome } from './support/tempHome'
import { tempDir } from './helpers'

const mark = (id: string) => bismuthHome('private-chats', id)

async function until(check: () => boolean): Promise<void> {
    const deadline = Date.now() + 10_000
    while (!check()) {
        if (Date.now() > deadline) throw new Error('timed out')
        await Bun.sleep(10)
    }
}

describe('private chat marks', () => {
    useTempHome()

    test('a mark is an empty file named by the session id, made and removed', () => {
        expect(isPrivateChat('a-1_B')).toBe(false)
        markPrivateChat('a-1_B', true)
        expect(statSync(mark('a-1_B')).size).toBe(0)
        if (process.platform !== 'win32') expect(statSync(bismuthHome('private-chats')).mode & 0o777).toBe(0o700)
        expect(isPrivateChat('a-1_B')).toBe(true)
        markPrivateChat('a-1_B', false)
        expect(isPrivateChat('a-1_B')).toBe(false)
        markPrivateChat('a-1_B', false)
    })

    test('an id that is not a plain file name writes nothing and counts as private', () => {
        for (const id of ['', '.', '..', '../x', 'a/b', 'a b', 'a.jsonl']) {
            markPrivateChat(id, true)
            expect(isPrivateChat(id)).toBe(true)
        }
        expect(existsSync(bismuthHome('x'))).toBe(false)
    })

    test('a mark that cannot be written is warned about, and one that cannot be looked for throws', () => {
        rmSync(bismuthHome('private-chats'), { recursive: true, force: true })
        mkdirSync(bismuthHome(), { recursive: true })
        writeFileSync(bismuthHome('private-chats'), '')
        const warn = spyOn(console, 'warn').mockImplementation(() => {})
        try {
            expect(() => markPrivateChat('a', true)).not.toThrow()
            expect(warn).toHaveBeenCalledTimes(1)
            if (process.platform !== 'win32') expect(() => isPrivateChat('a')).toThrow()
        } finally {
            warn.mockRestore()
            rmSync(bismuthHome('private-chats'), { force: true })
        }
    })

    test('the toggle turned off unmarks only a session that was private', () => {
        togglePrivateMark('t', false, true)
        expect(isPrivateChat('t')).toBe(true)
        togglePrivateMark('t', false, false)
        expect(isPrivateChat('t')).toBe(true)
        togglePrivateMark('t', true, false)
        expect(isPrivateChat('t')).toBe(false)
    })

    test('after an erase the mark goes only when no project folder holds the log or its subagents', () => {
        const config = tempDir('bismuth-marks-claude-')
        const env = { CLAUDE_CONFIG_DIR: config }
        const projects = claudeProjectsDir(env)
        markPrivateChat('s', true)
        for (const left of [join(projects, '-a', 's.jsonl'), join(projects, '-b', 's', 'agent.jsonl')]) {
            mkdirSync(join(left, '..'), { recursive: true })
            writeFileSync(left, 'x')
            unmarkErasedChat('s', env)
            expect(isPrivateChat('s')).toBe(true)
            rmSync(join(projects, left.slice(projects.length + 1).split(/[\\/]/)[0]!), { recursive: true })
        }
        writeFileSync(join(projects, '.DS_Store'), '')
        unmarkErasedChat('s', env)
        expect(isPrivateChat('s')).toBe(false)
    })
})

describe('the Claude driver keeps the mark of a private chat', () => {
    useTempHome()
    let restoreSdk = () => {}
    let savedConfig: string | undefined
    let config = ''
    let vault = ''
    /** The session id the fake `claude` answers with. */
    let sessionId = ''

    beforeAll(async () => {
        const sdk = await import('@anthropic-ai/claude-agent-sdk')
        const originalExports = { ...sdk }
        restoreSdk = () => void mock.module('@anthropic-ai/claude-agent-sdk', () => originalExports)
        mock.module('@anthropic-ai/claude-agent-sdk', () => ({
            ...originalExports,
            query: (args: { prompt: AsyncIterable<unknown> }) => {
                let close = () => {}
                const closed = new Promise<void>(r => (close = r))
                async function* stream() {
                    const inbox = args.prompt[Symbol.asyncIterator]()
                    if ((await Promise.race([inbox.next(), closed])) === undefined) return
                    yield { type: 'system', subtype: 'init', session_id: sessionId }
                    yield { type: 'result', subtype: 'success', is_error: false, num_turns: 1, total_cost_usd: 0 }
                    await closed
                }
                return Object.assign(stream(), {
                    supportedModels: async () => [],
                    initializationResult: async () => ({ commands: [] }),
                    mcpServerStatus: async () => [],
                    getContextUsage: () => Promise.reject(new Error('none')),
                    setModel: () => Promise.resolve(),
                    setPermissionMode: () => Promise.resolve(),
                    interrupt: () => Promise.resolve(),
                    close: () => close(),
                })
            },
        }))
        savedConfig = process.env.CLAUDE_CONFIG_DIR
        config = tempDir('bismuth-marks-config-')
        process.env.CLAUDE_CONFIG_DIR = config
        vault = tempDir('bismuth-marks-vault-')
    })

    afterAll(() => {
        restoreSdk()
        if (savedConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR
        else process.env.CLAUDE_CONFIG_DIR = savedConfig
    })

    const writeLog = (id: string) => {
        const log = join(config, 'projects', '-vault', `${id}.jsonl`)
        mkdirSync(join(log, '..'), { recursive: true })
        writeFileSync(log, 'made up')
        return log
    }

    test('marked when the id is learned, unmarked after the erase', async () => {
        sessionId = 'learned-1'
        const chatId = newChatId()
        const frames: ChatFrame[] = []
        let markedAtFirstFrame: boolean | undefined
        const sink = (f: ChatFrame) => {
            if (f.type === 'session') markedAtFirstFrame = isPrivateChat(sessionId)
            frames.push(f)
        }
        try {
            await openSession(chatId, vault, sink)
            setPrivate(chatId, true)
            expect(isPrivateChat(sessionId)).toBe(false)
            await sendMessage(chatId, 'hello', vault, sink)
            await until(() => frames.some(f => f.type === 'done'))
            expect(markedAtFirstFrame).toBe(true)
            const log = writeLog(sessionId)
            closeChat(chatId)
            await until(() => !isPrivateChat(sessionId))
            expect(existsSync(log)).toBe(false)
        } finally {
            closeChat(chatId)
        }
    })

    test('the toggle marks and unmarks a chat that has an id', async () => {
        sessionId = 'toggled-1'
        const chatId = newChatId()
        const frames: ChatFrame[] = []
        try {
            await openSession(chatId, vault, f => frames.push(f))
            await sendMessage(chatId, 'hello', vault, f => frames.push(f))
            await until(() => frames.some(f => f.type === 'done'))
            expect(isPrivateChat(sessionId)).toBe(false)
            setPrivate(chatId, true)
            expect(isPrivateChat(sessionId)).toBe(true)
            setPrivate(chatId, false)
            expect(isPrivateChat(sessionId)).toBe(false)
        } finally {
            closeChat(chatId)
        }
    })

    test('the toggle marks a chat whose agent has ended', () => {
        const chatId = newChatId()
        setPrivateFor(chatId, true, 'ended-1')
        expect(isPrivateChat('ended-1')).toBe(true)
        setPrivateFor(chatId, false, 'ended-1')
        expect(isPrivateChat('ended-1')).toBe(false)
    })

    test('a resumed chat that starts private is marked at once', async () => {
        const chatId = newChatId()
        privateChats.add(chatId)
        try {
            await resumeSession(chatId, 'resumed-1', vault, () => {})
            expect(isPrivateChat('resumed-1')).toBe(true)
        } finally {
            privateChats.delete(chatId)
            closeChat(chatId)
        }
    })

    test('a headless turn leaves no mark', async () => {
        sessionId = 'headless-1'
        const log = writeLog(sessionId)
        await runHeadlessTurn({ backend: 'claude', cwd: vault, text: 'hello' }, { backends: CHAT_BACKENDS })
        await until(() => !existsSync(log) && !isPrivateChat(sessionId))
        expect(existsSync(mark(sessionId))).toBe(false)
    })
})
