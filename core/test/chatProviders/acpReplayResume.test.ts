// core/test/chatProviders/acpReplayResume.test.ts
// A resume against an ACP agent that replays the stored conversation on `session/load` answers with
// exactly one history frame holding that replay, and the replayed frames never reach the sink live.
// Driven through the real router (resumeSession) and the real ACP driver against fakeAcpAgent.ts with
// FAKE_ACP_REPLAY_ON_LOAD=1; zero network, zero CLI dependency.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import type { ChatFrame } from '../../src/chat'
import { CHAT_BACKENDS } from '../../src/chatProviders/backends'
import { resumeSession } from '../../src/chatProviders'
import { makeChatFrameCollector } from '../support/chatFrameCollector'
import { makeAcpFakeAgentStubDir } from '../support/acpFakeAgentProcess'
import { tempDir } from '../helpers'
import { shouldRunSlowTests } from '../slowGate'

const FAKE_AGENT_SCRIPT = join(
    import.meta.dir,
    '..',
    'support',
    'fakeAcpAgent.ts',
)

const describeOrSkipSlow = shouldRunSlowTests(process.env)
    ? describe
    : describe.skip

describeOrSkipSlow('acp resume with a replaying agent', () => {
    const ENV_KEYS = [
        'PATH',
        'CLINE_DIR',
        'FAKE_ACP_REPLAY_ON_LOAD',
        'FAKE_ACP_MODEL_SHAPE',
    ] as const
    const saved: Record<string, string | undefined> = {}
    let stubDir: string
    let pidDir: string
    const chatIds: string[] = []

    beforeEach(() => {
        for (const k of ENV_KEYS) saved[k] = process.env[k]
        pidDir = tempDir('bismuth-acp-replay-pid-')
        stubDir = makeAcpFakeAgentStubDir(
            'bismuth-acp-replay-stub-',
            'cline',
            FAKE_AGENT_SCRIPT,
            join(pidDir, 'agent.pid'),
        )
        process.env.PATH = `${stubDir}:${saved.PATH ?? ''}`
        process.env.CLINE_DIR = join(stubDir, 'cline-home')
        process.env.FAKE_ACP_MODEL_SHAPE = 'new'
        process.env.FAKE_ACP_REPLAY_ON_LOAD = '1'
    })

    afterEach(() => {
        for (const id of chatIds.splice(0)) CHAT_BACKENDS.cline.closeChat(id)
        for (const k of ENV_KEYS) {
            if (saved[k] === undefined) delete process.env[k]
            else process.env[k] = saved[k]
        }
        rmSync(stubDir, { recursive: true, force: true })
        rmSync(pidDir, { recursive: true, force: true })
    })

    test('the history is the replay, once, and nothing replayed arrives live', async () => {
        const chatId = `acp-replay-${Date.now()}`
        chatIds.push(chatId)
        const c = makeChatFrameCollector(15_000)
        resumeSession(
            chatId,
            'stored-session-1',
            tempDir('bismuth-acp-replay-cwd-'),
            c.sink,
            undefined,
            'cline',
        )
        const history = (await c.waitFor(f => f.type === 'history')) as Extract<
            ChatFrame,
            { type: 'history' }
        >
        // Let any stray replayed frame land before counting.
        await new Promise(r => setTimeout(r, 500))
        expect(c.frames.filter(f => f.type === 'history').length).toBe(1)
        expect(
            history.frames.filter(f => f.type === 'user-message'),
        ).toEqual([{ type: 'user-message', text: 'prior question' }])
        expect(
            history.frames.filter(f => f.type === 'assistant-text'),
        ).toEqual([{ type: 'assistant-text', text: 'prior answer' }])
        expect(c.frames.some(f => f.type === 'assistant-text')).toBe(false)
        expect(c.frames.some(f => f.type === 'user-message')).toBe(false)
    }, 30_000)
})
