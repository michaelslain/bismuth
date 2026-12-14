// core/test/chatProviders/acpTranscriptLog.test.ts
// The ACP driver keeps a transcript log per live session (sessionSink.ts recordFrame) and exposes it
// through ChatBackend.transcriptLog / liveSessionId / seedTranscript, driven against the fake agent
// (core/test/support/fakeAcpAgent.ts) the way acpFakeAgent.test.ts does.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { CHAT_BACKENDS } from '../../src/chatProviders/backends'
import { tempDir } from '../helpers'
import { makeChatFrameCollector } from '../support/chatFrameCollector'
import {
    makeAcpFakeAgentStubDir,
    waitForPidFile,
    waitProcessesGone,
} from '../support/acpFakeAgentProcess'
import type { ChatFrame } from '../../src/chat'
import { shouldRunSlowTests } from '../slowGate'

// An empty vault: a bare /tmp is too big for the hidden-file walk, and a chat there is refused.
const vaultDir = tempDir('bismuth-chat-vault-')

const FAKE_AGENT_SCRIPT = join(
    import.meta.dir,
    '..',
    'support',
    'fakeAcpAgent.ts',
)

const describeOrSkipSlow = shouldRunSlowTests(process.env)
    ? describe
    : describe.skip

describeOrSkipSlow('the ACP driver transcript log', () => {
    let stubDir: string | undefined
    let pidDir: string | undefined
    let pidFile: string | undefined
    let savedPath: string | undefined
    let savedClineDir: string | undefined
    const chatIds: string[] = []
    const spawnedPids: number[] = []

    beforeEach(() => {
        savedPath = process.env.PATH
        savedClineDir = process.env.CLINE_DIR
        pidDir = tempDir('bismuth-acp-log-pid-')
        pidFile = join(pidDir, 'agent.pid')
        stubDir = makeAcpFakeAgentStubDir(
            'bismuth-acp-log-stub-',
            'cline',
            FAKE_AGENT_SCRIPT,
            pidFile,
        )
        process.env.PATH = `${stubDir}:${savedPath ?? ''}`
        process.env.CLINE_DIR = join(stubDir, 'cline-home')
    })

    afterEach(async () => {
        for (const id of chatIds.splice(0)) CHAT_BACKENDS.cline.closeChat(id)
        if (savedClineDir === undefined) delete process.env.CLINE_DIR
        else process.env.CLINE_DIR = savedClineDir
        if (savedPath === undefined) delete process.env.PATH
        else process.env.PATH = savedPath
        const stillAlive = await waitProcessesGone(spawnedPids.splice(0))
        if (stubDir) rmSync(stubDir, { recursive: true, force: true })
        if (pidDir) rmSync(pidDir, { recursive: true, force: true })
        if (stillAlive.length > 0)
            throw new Error(`fake agent pid(s) ${stillAlive} still alive`)
    }, 30_000)

    test('a turn logs the user message first, then seedTranscript replaces the log', async () => {
        const chatId = 'acp-log-' + Date.now()
        chatIds.push(chatId)
        const { sink, frames, waitFor } = makeChatFrameCollector(24_000)
        const backend = CHAT_BACKENDS.cline

        backend.sendMessage({ chatId, cwd: vaultDir, sink, text: 'hello log' })
        spawnedPids.push(await waitForPidFile(pidFile!))

        const session = await waitFor(f => f.type === 'session')
        await waitFor(f => f.type === 'done')

        const log = backend.transcriptLog!(chatId)!
        expect(log.turnActive).toBe(false)
        expect(log.frames[0]).toEqual({
            type: 'user-message',
            text: 'hello log',
        })
        expect(log.frames[1]).toMatchObject({ type: 'assistant-text' })
        const joinText = (fs: ChatFrame[]) =>
            fs
                .filter(f => f.type === 'assistant-text')
                .map(f => (f.type === 'assistant-text' ? f.text : ''))
                .join('')
        const doneIdx = frames.findIndex(f => f.type === 'done')
        expect(joinText(log.frames)).toBe(joinText(frames.slice(0, doneIdx)))
        expect(backend.liveSessionId!(chatId)).toBe(
            session.type === 'session' ? session.sessionId : undefined,
        )

        backend.seedTranscript!(chatId, [
            { type: 'user-message', text: 'old' },
        ])
        expect(backend.transcriptLog!(chatId)!.frames).toEqual([
            { type: 'user-message', text: 'old' },
        ])
        expect(backend.transcriptLog!('no-such-chat')).toBeUndefined()
    }, 30_000)

    test('a Stop while a permission waits leaves no unanswered prompt for a reload', async () => {
        process.env.FAKE_ACP_PROMPT_HOLD = 'permission'
        try {
            const chatId = 'acp-log-stop-' + Date.now()
            chatIds.push(chatId)
            const { sink, waitFor } = makeChatFrameCollector(24_000)
            const backend = CHAT_BACKENDS.cline

            backend.sendMessage({ chatId, cwd: vaultDir, sink, text: 'needs approval' })
            spawnedPids.push(await waitForPidFile(pidFile!))
            await waitFor(f => f.type === 'permission')
            expect(backend.transcriptLog!(chatId)!.prompts.length).toBe(1)

            backend.abortTurn(chatId)
            await waitFor(f => f.type === 'done')
            const log = backend.transcriptLog!(chatId)!
            expect(log.turnActive).toBe(false)
            expect(log.prompts).toEqual([])
        } finally {
            delete process.env.FAKE_ACP_PROMPT_HOLD
        }
    }, 30_000)
})
