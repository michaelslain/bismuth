// The Claude driver's reconnect transcript members (liveSessionId / transcriptLog / seedTranscript),
// driven below the SDK with a fake Query so no real `claude` runs.
import { expect, mock, test } from 'bun:test'
import { rm } from 'node:fs/promises'
import {
    closeChat,
    liveSessionId,
    newChatId,
    openSession,
    seedTranscript,
    sendMessage,
    transcriptLog,
} from '../../src/chat'
import { CHAT_BACKENDS } from '../../src/chatProviders/backends'
import { tempDir } from '../helpers'

test('claude transcript log: user message first, seed replaces, unknown chat undefined', async () => {
    const sdk = await import('@anthropic-ai/claude-agent-sdk')
    const originalExports = { ...sdk }
    let release: () => void = () => {}
    const gate = new Promise<void>(r => (release = r))
    mock.module('@anthropic-ai/claude-agent-sdk', () => ({
        ...originalExports,
        query: (args: { prompt: AsyncIterable<Record<string, unknown>> }) => {
            async function* stream() {
                const inbox = args.prompt[Symbol.asyncIterator]()
                await inbox.next()
                yield { type: 'system', subtype: 'init', session_id: 'sess-1' }
                await gate
            }
            return Object.assign(stream(), {
                supportedModels: async () => [],
                initializationResult: async () => ({ commands: [] }),
                mcpServerStatus: async () => [],
                setModel: () => Promise.resolve(),
                setPermissionMode: () => Promise.resolve(),
                interrupt: () => Promise.resolve(),
                close: () => {},
            })
        },
    }))
    const vault = tempDir('bismuth-claude-translog-')
    const chatId = newChatId()
    try {
        expect(transcriptLog('nope')).toBeUndefined()
        expect(liveSessionId('nope')).toBeUndefined()
        await openSession(chatId, vault, () => {})
        expect(liveSessionId(chatId)).toBeUndefined()
        await sendMessage(chatId, 'hello', vault, () => {}, [
            { media_type: 'image/png', data: 'AAAA' },
        ])
        const t = transcriptLog(chatId)!
        expect(t.turnActive).toBe(true)
        expect(t.frames[0]).toEqual({
            type: 'user-message',
            text: 'hello',
            images: ['data:image/png;base64,AAAA'],
        })
        for (let i = 0; i < 100 && !liveSessionId(chatId); i++)
            await new Promise(r => setTimeout(r, 20))
        expect(liveSessionId(chatId)).toBe('sess-1')

        seedTranscript(chatId, [{ type: 'user-message', text: 'old' }])
        expect(transcriptLog(chatId)!.frames).toEqual([
            { type: 'user-message', text: 'old' },
        ])
        seedTranscript('nope', [])

        // /mcp is answered locally; a reload still shows the command above its answer. The turn above
        // is still running, so the answer brings no result of its own.
        await sendMessage(chatId, '/mcp', vault, () => {})
        expect(
            transcriptLog(chatId)!
                .frames.slice(-2)
                .map(f => (f.type === 'user-message' ? `user:${f.text}` : f.type)),
        ).toEqual(['user:/mcp', 'assistant-text'])

        const b = CHAT_BACKENDS.claude
        expect(b.liveSessionId?.(chatId)).toBe('sess-1')
        expect(b.transcriptLog?.('nope')).toBeUndefined()
    } finally {
        release()
        closeChat(chatId)
        mock.module('@anthropic-ai/claude-agent-sdk', () => originalExports)
        await rm(vault, { recursive: true, force: true })
    }
})
