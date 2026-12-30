import { afterEach, expect, test } from 'bun:test'
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { claudeProjectDirs } from '../../memory/src/chatVisibility'
import agentsRoutes from '../src/routes/agents'
import type { RouteContext } from '../src/routes/context'
import { makeVault, tempDir } from './helpers'
import { useNoAgents } from './support/noAgents'

useNoAgents()

const saved = { claude: process.env.CLAUDE_CONFIG_DIR, codex: process.env.CODEX_HOME }
afterEach(() => {
    for (const [key, value] of [['CLAUDE_CONFIG_DIR', saved.claude], ['CODEX_HOME', saved.codex]] as const)
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
})

test('GET /chat/sessions?every=1 lists the ids of more chats than the history list shows', async () => {
    process.env.CLAUDE_CONFIG_DIR = tempDir('chat-every-claude-')
    process.env.CODEX_HOME = tempDir('chat-every-codex-')
    const vault = realpathSync(makeVault({ 'a.md': 'x' }))
    const dir = claudeProjectDirs([vault])[0]!
    mkdirSync(dir, { recursive: true })
    const ids = Array.from({ length: 60 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`)
    for (const id of ids)
        writeFileSync(
            join(dir, `${id}.jsonl`),
            `${JSON.stringify({ type: 'user', uuid: id, sessionId: id, parentUuid: null, isSidechain: false, userType: 'external', version: '2.0.0', cwd: vault, timestamp: '2026-12-01T00:00:00Z', message: { role: 'user', content: 'hello' } })}\n`,
        )
    const ctx = { cfg: { vault }, requestChannel: () => 'owner', appConfig: {} } as unknown as RouteContext
    const get = async (query: string) => {
        const url = new URL(`http://x/chat/sessions?quick=1${query}`)
        const res = await agentsRoutes(ctx)['GET /chat/sessions']!(new Request(url), url, ctx.cfg)
        return ((await res.json()) as { sessions: { sessionId: string }[] }).sessions.map(s => s.sessionId)
    }
    expect(await get('')).toHaveLength(50)
    expect((await get('&every=1&scope=all')).filter(id => ids.includes(id))).toHaveLength(60)
})
