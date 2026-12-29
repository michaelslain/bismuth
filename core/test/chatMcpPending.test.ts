import { test, expect, mock } from 'bun:test'
import { chmodSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { closeChat, newChatId, openSession } from '../src/chat'
import { sessions } from '../src/chat/registry'
import type { ChatFrame } from '../src/chat/frames'
import { tempDir } from './helpers'

test('a server still connecting is read again until it settles, with no message sent', async () => {
    const sdk = await import('@anthropic-ai/claude-agent-sdk')
    const original = { ...sdk }
    const closed = Promise.withResolvers<void>()
    let reads = 0
    mock.module('@anthropic-ai/claude-agent-sdk', () => ({
        ...original,
        query: () => {
            async function* empty() {
                await closed.promise
            }
            return Object.assign(empty(), {
                supportedModels: async () => [],
                initializationResult: async () => ({ commands: [] }),
                mcpServerStatus: async () => [
                    { name: 'a', status: ++reads < 3 ? 'pending' : 'connected' },
                    { name: 'b', status: reads < 2 ? 'pending' : 'failed' },
                ],
                setModel: () => Promise.resolve(),
                setPermissionMode: () => Promise.resolve(),
                interrupt: () => Promise.resolve(),
                close: () => closed.resolve(),
            })
        },
    }))
    const vault = tempDir('bismuth-chat-mcp-')
    // the chat looks for a `claude` to run before it asks the mocked query
    const bin = tempDir('bismuth-chat-mcp-bin-')
    writeFileSync(join(bin, 'claude'), '#!/bin/bash\nexit 0\n')
    chmodSync(join(bin, 'claude'), 0o755)
    const savedPath = process.env.PATH
    process.env.PATH = `${bin}:${savedPath ?? ''}`
    const chatId = newChatId()
    const frames: ChatFrame[] = []
    const settled = Promise.withResolvers<void>()
    try {
        await openSession(chatId, vault, f => {
            frames.push(f)
            if (f.type === 'mcp-status' && f.mcpServers.every(s => s.status !== 'pending'))
                settled.resolve()
        })
        await settled.promise
        const updates = frames.filter(f => f.type === 'mcp-status').map(f => f.mcpServers.map(s => s.status))
        expect(updates).toEqual([
            ['pending', 'failed'],
            ['connected', 'failed'],
        ])
        // a reloaded window opens from the kept manifest
        const kept = sessions.get(chatId)!.header!.get('manifest') as Extract<ChatFrame, { type: 'manifest' }>
        expect(kept.manifest.mcpServers.map(s => s.status)).toEqual(['connected', 'failed'])
    } finally {
        process.env.PATH = savedPath
        closeChat(chatId)
        mock.module('@anthropic-ai/claude-agent-sdk', () => original)
        await rm(vault, { recursive: true, force: true })
    }
}, 15_000)
