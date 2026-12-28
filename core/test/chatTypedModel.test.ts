import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { chmodSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { closeChat, invalidateChatVisibility, openSession, sendMessage, setModel } from '../src/chat'
import { loadSessionModel } from '../src/chatModelStore'
import { tempDir } from './helpers'

// The CLI answers a typed `/model` itself: `init` (still naming the model before it), the printed
// answer, the command as it read it, then a result with no model turn. Only a later question about the context names the new one.
const SONNET = 'claude-sonnet-5-6'
const OPUS = 'claude-opus-5-6'
const RUNS: Record<string, string> = { sonnet: SONNET, opus: OPUS, opusplan: SONNET, default: OPUS }
const SESSION = '22222222-2222-4222-8222-222222222222'

type Frame = Record<string, unknown> & { type: string }

let vault = ''
let state = ''
let chatId = ''
let frames: Frame[] = []
let running = SONNET
/** Holds back the CLI's answer about the context until released. */
let gate: Promise<void> = Promise.resolve()
let asked = 0
/** Holds back a turn until released, so later messages queue behind it. */
let turn: Promise<void> = Promise.resolve()
/** Every model put on a query from outside. */
let set: string[] = []
let original: Record<string, unknown> = {}
const savedDir = process.env.BISMUTH_CHAT_DIR
const savedPath = process.env.PATH

const models = () =>
    frames
        .filter(f => f.type === 'manifest')
        .map(f => (f.manifest as { model: string }).model)
const wait = async (ok: () => boolean) => {
    for (let i = 0; i < 100 && !ok(); i++)
        await new Promise(r => setTimeout(r, 10))
    expect(ok()).toBe(true)
}
const send = (text: string) =>
    sendMessage(chatId, text, vault, f => frames.push(f as never))
const contexts = () => frames.filter(f => f.type === 'context').length

beforeEach(async () => {
    original = { ...(await import('@anthropic-ai/claude-agent-sdk')) }
    vault = tempDir('bismuth-typed-model-')
    state = tempDir('bismuth-typed-model-state-')
    process.env.BISMUTH_CHAT_DIR = state
    writeFileSync(join(state, 'claude'), '#!/bin/bash\nexit 0\n')
    chmodSync(join(state, 'claude'), 0o755)
    process.env.PATH = `${state}:${savedPath ?? ''}`
    chatId = `typed-model-${crypto.randomUUID()}`
    frames = []
    running = SONNET
    gate = Promise.resolve()
    asked = 0
    turn = Promise.resolve()
    set = []
    mock.module('@anthropic-ai/claude-agent-sdk', () => ({
        ...original,
        query: (args: { prompt: AsyncIterable<{ message: { content: unknown } }> }) => {
            async function* stream() {
                for await (const m of args.prompt) {
                    const text = String(m.message.content)
                    yield { type: 'system', subtype: 'init', session_id: SESSION, model: running, permissionMode: 'default' }
                    const name = text.match(/^\/model (\S+)/)?.[1]
                    if (name) {
                        const to = RUNS[name]
                        if (to) running = to
                        const said = to ? `Set model to \`${name}\` for this session only` : `Model '${name}' not found`
                        yield { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: said }] }, session_id: SESSION, parent_tool_use_id: null }
                        yield { type: 'user', isReplay: true, message: { role: 'user', content: `<command-name>/model</command-name>\n<command-args>${name}</command-args>` }, session_id: SESSION, parent_tool_use_id: null }
                    } else await turn
                    yield {
                        type: 'result',
                        subtype: 'success',
                        is_error: false,
                        num_turns: name ? 0 : 1,
                        total_cost_usd: 0,
                        session_id: SESSION,
                    }
                }
            }
            return Object.assign(stream(), {
                supportedModels: async () => [],
                supportedCommands: async () => [],
                initializationResult: async () => ({ commands: [] }),
                mcpServerStatus: async () => [],
                setModel: async (m: string) => void set.push(m),
                setPermissionMode: async () => {},
                interrupt: async () => {},
                getContextUsage: async () => {
                    asked++
                    const model = running
                    await gate
                    return { percentage: 0, totalTokens: 0, maxTokens: 1, model }
                },
                close: () => {},
            })
        },
    }))
    await openSession(chatId, vault, f => frames.push(f as never))
})

afterEach(() => {
    closeChat(chatId)
    mock.module('@anthropic-ai/claude-agent-sdk', () => original)
    if (savedDir === undefined) delete process.env.BISMUTH_CHAT_DIR
    else process.env.BISMUTH_CHAT_DIR = savedDir
    process.env.PATH = savedPath
    rmSync(vault, { recursive: true, force: true })
    rmSync(state, { recursive: true, force: true })
})

describe('a typed /model', () => {
    test('names the new model without waiting for the next turn, and keeps it across a respawn', async () => {
        setModel(chatId, 'sonnet')
        await send('/model opus')
        await wait(() => models().at(-1) === OPUS)
        expect(models()).toContain(SONNET)
        expect(loadSessionModel(SESSION)).toBe('opus')
        set = []
        invalidateChatVisibility()
        await send('hello')
        expect(set).toEqual(['opus'])
    })

    test('is saved when another message is already behind it', async () => {
        setModel(chatId, 'sonnet')
        let release = () => {}
        gate = new Promise<void>(r => (release = r))
        await Promise.all([send('/model opus'), send('hello')])
        await wait(() => asked === 2)
        release()
        await wait(() => contexts() === 2)
        expect(models().at(-1)).toBe(OPUS)
        expect(loadSessionModel(SESSION)).toBe('opus')
    })

    test('is saved as typed, so opusplan and default stay what they are', async () => {
        for (const [i, name] of ['opusplan', 'default'].entries()) {
            await send(`/model ${name}`)
            await wait(() => contexts() === i + 1)
            expect(loadSessionModel(SESSION)).toBe(name)
            expect(models().at(-1)).toBe(RUNS[name]!)
        }
    })

    test('wins over a model picked while it was still waiting its turn', async () => {
        let release = () => {}
        turn = new Promise<void>(r => (release = r))
        await send('hello')
        await wait(() => models().length > 0)
        await send('/model opus')
        setModel(chatId, 'haiku')
        release()
        await wait(() => contexts() === 2)
        expect(models().at(-1)).toBe(OPUS)
        expect(loadSessionModel(SESSION)).toBe('opus')
    })

    test('typed twice in a row ends on the second', async () => {
        await Promise.all([send('/model opus'), send('/model sonnet')])
        await wait(() => contexts() === 2)
        expect(models().at(-1)).toBe(SONNET)
        expect(loadSessionModel(SESSION)).toBe('sonnet')
    })

    test('that is refused keeps the old model and the saved pick', async () => {
        setModel(chatId, 'sonnet')
        await send('/model nonsense')
        await wait(() => contexts() === 1)
        expect(models().at(-1)).toBe(SONNET)
        expect(loadSessionModel(SESSION)).toBe('sonnet')
    })

    test('loses to a model picked while the answer was on its way', async () => {
        let release = () => {}
        gate = new Promise<void>(r => (release = r))
        await send('/model opus')
        await wait(() => asked === 1)
        setModel(chatId, 'haiku')
        release()
        await wait(() => contexts() === 1)
        expect(models()).not.toContain(OPUS)
        expect(loadSessionModel(SESSION)).toBe('haiku')
    })

    test('an ordinary message never replaces the picked name with the resolved one', async () => {
        setModel(chatId, 'sonnet')
        await send('hello')
        await wait(() => contexts() === 1)
        expect(loadSessionModel(SESSION)).toBe('sonnet')
    })
})
