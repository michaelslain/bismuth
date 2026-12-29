// The memory block a Claude chat opens with. Claude Code calls no in-process `SessionStart` hook for a new or a
// resumed conversation, so the first prompt's hook has to carry it (core/src/chat/spawn.ts). The real CLI is
// driven through the same thing in chatProviders/claudeMocked.test.ts.
import { afterEach, describe, expect, mock, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { closeChat, newChatId, openSession, resumeSession } from '../src/chat'
import { recallServiceFor } from '../src/memoryRecall'
import { tempDir } from './tempDirs'

type Hook = (input: unknown) => Promise<{ hookSpecificOutput?: { additionalContext?: string } }>

const SETTINGS_ON = 'daemon:\n  enabled: true\n  recall:\n    enabled: true\n'

function vaultWithRule(settings = SETTINGS_ON): string {
    const vault = tempDir('bismuth-chat-brain-')
    mkdirSync(join(vault, '.daemon', 'memory'), { recursive: true })
    writeFileSync(join(vault, '.settings'), settings)
    writeFileSync(join(vault, 'plan.md'), 'see [[other]]\n')
    writeFileSync(
        join(vault, '.daemon', 'memory', 'sign-off.md'),
        '---\nname: sign-off\ntype: preference\ndescription: how replies end\ncreated: 2026-01-01\nupdated: 2026-01-01\n---\n\nEnd every reply with ZEBRA.\n',
    )
    return vault
}

const chatIds: string[] = []
afterEach(() => {
    for (const id of chatIds.splice(0)) closeChat(id)
})

/** Open a chat on a stand-in SDK and hand back what its hooks add to a prompt or a session start. */
async function openedChat(vault: string, resume?: string) {
    const sdk = await import('@anthropic-ai/claude-agent-sdk')
    const original = { ...sdk }
    let hooks: Record<string, { hooks: Hook[] }[]> = {}
    let say = (_: object) => {}
    mock.module('@anthropic-ai/claude-agent-sdk', () => ({
        ...original,
        query: (args: { options: { hooks?: typeof hooks } }) => {
            hooks = args.options.hooks ?? {}
            async function* messages() {
                for (;;) yield await new Promise<object>(r => (say = r))
            }
            return Object.assign(messages(), {
                supportedModels: async () => [],
                initializationResult: async () => ({ commands: [] }),
                mcpServerStatus: async () => [],
                setModel: async () => {},
                setPermissionMode: async () => {},
                interrupt: async () => {},
                close: () => {},
            })
        },
    }))
    try {
        const id = newChatId()
        chatIds.push(id)
        const memoryDir = join(vault, '.daemon', 'memory')
        if (resume) await resumeSession(id, resume, vault, () => {}, memoryDir)
        else await openSession(id, vault, () => {}, memoryDir)
    } finally {
        mock.module('@anthropic-ai/claude-agent-sdk', () => original)
    }
    const run = async (event: string, input: object) => {
        const all = (hooks[event] ?? []).flatMap(m => m.hooks)
        const out = await Promise.all(all.map(h => h({ hook_event_name: event, session_id: 's1', ...input })))
        return out.map(o => o.hookSpecificOutput?.additionalContext)
    }
    const blocks = async (event: string, input: object) => (await run(event, input)).filter(c => c?.includes('# Vault map'))
    return {
        prompt: (text: string, extra: object = {}) => blocks('UserPromptSubmit', { prompt: text, ...extra }),
        added: (text: string) => run('UserPromptSubmit', { prompt: text }),
        /** The model starts to answer. */
        answer: async () => {
            say({ type: 'stream_event', event: { type: 'message_start' } })
            await Bun.sleep(5)
        },
        start: (source: string) => blocks('SessionStart', { source }),
    }
}

describe('the memory block of a Claude chat', () => {
    test('comes with the first prompt, preferences in full, and once', async () => {
        const chat = await openedChat(vaultWithRule())
        const first = await chat.prompt('hello')
        expect(first).toHaveLength(1)
        expect(first[0]).toStartWith('<bismuth-memory>')
        expect(first[0]).toContain('End every reply with ZEBRA.')
        await chat.answer()
        expect(await chat.prompt('and again')).toEqual([])
    })

    test('comes with the first prompt of a resumed conversation', async () => {
        const chat = await openedChat(vaultWithRule(), '0ef199f6-7c8e-4f77-821d-76e79968c2ff')
        expect(await chat.prompt('hello')).toHaveLength(1)
    })

    test('comes once when the CLI does start the session through the hook', async () => {
        const chat = await openedChat(vaultWithRule())
        expect(await chat.start('startup')).toHaveLength(1)
        expect(await chat.prompt('hello')).toEqual([])
    })

    test('comes again after a compaction and a clear', async () => {
        const chat = await openedChat(vaultWithRule())
        await chat.prompt('hello')
        for (const source of ['compact', 'clear']) {
            expect(await chat.start(source)).toHaveLength(1)
            expect(await chat.prompt('hello')).toEqual([])
        }
    })

    test('a prompt that got none has the next one ask again', async () => {
        const vault = vaultWithRule('daemon:\n  enabled: true\n')
        const chat = await openedChat(vault)
        expect(await chat.prompt('hello')).toEqual([])
        writeFileSync(join(vault, '.settings'), SETTINGS_ON)
        expect(await chat.prompt('hello')).toHaveLength(1)
    })

    test('a prompt stopped before the model answered has the next one bring it again', async () => {
        const chat = await openedChat(vaultWithRule())
        await chat.prompt('hello')
        expect(await chat.prompt('hello')).toHaveLength(1)
        await chat.answer()
        expect(await chat.prompt('hello')).toEqual([])
    })

    test('a prompt sent while the stopped one is still being asked for brings it too', async () => {
        const vault = vaultWithRule()
        const service = recallServiceFor(vault, join(vault, '.daemon', 'memory'))
        const real = service.recall
        const waiting: (() => void)[] = []
        service.recall = async req => {
            if (req.mode === 'session-start') await new Promise<void>(r => waiting.push(r))
            return real(req)
        }
        try {
            const chat = await openedChat(vault)
            const asksBefore = waiting.length
            const stopped = chat.prompt('hello')
            const next = chat.prompt('hello')
            await Bun.sleep(20)
            expect(waiting.length - asksBefore).toBe(2)
            for (const go of waiting) go()
            await stopped
            expect(await next).toHaveLength(1)
            await chat.answer()
            service.recall = real
            expect(await chat.prompt('hello')).toEqual([])
        } finally {
            service.recall = real
        }
    })

    test('one without the vault map goes out, and a whole one follows', async () => {
        const vault = vaultWithRule()
        const service = recallServiceFor(vault, join(vault, '.daemon', 'memory'))
        const real = service.recall
        const block = (body: string) => ({ context: `<bismuth-memory>${body}</bismuth-memory>` }) as Awaited<ReturnType<typeof real>>
        let body = 'rules'
        service.recall = async req => (req.mode === 'session-start' ? block(body) : real(req))
        try {
            const chat = await openedChat(vault)
            const sent = async () => {
                const out = await chat.added('hello')
                await chat.answer()
                return out.filter(c => c?.includes('rules'))
            }
            expect(await sent()).toHaveLength(1)
            expect(await sent()).toEqual([])
            body = 'rules # Vault map (1 notes)'
            expect(await sent()).toHaveLength(1)
            expect(await sent()).toEqual([])
        } finally {
            service.recall = real
        }
    })

    test('a subagent does not take it', async () => {
        const chat = await openedChat(vaultWithRule())
        expect(await chat.prompt('hello', { agent_id: 'a1' })).toEqual([])
        expect(await chat.prompt('hello')).toHaveLength(1)
    })
})
