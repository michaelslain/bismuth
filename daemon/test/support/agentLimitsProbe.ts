// Run by agentLimits.test.ts in a process with an environment of its own. Drives the real `claude`, with the
// options a daemon session starts with, through the tool calls it is given, one after another, against a stand-in
// for the Messages API. Prints what each answered, as one JSON line.
import { query } from '@anthropic-ai/claude-agent-sdk'
import { buildDenyPaths } from '../../../core/src/visibility.ts'
import type { VaultContext } from '../../src/lib/config.ts'
import { buildQueryOptions } from '../../src/daemon/session.ts'
import { stream } from './standInModel.ts'

const vault = process.argv[2]!
const calls = JSON.parse(process.argv[3]!) as [string, Record<string, unknown>][]
const answers: { failed: boolean; text: string }[] = []

const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    idleTimeout: 255,
    async fetch(req) {
        if (!new URL(req.url).pathname.endsWith('/v1/messages')) return Response.json({ input_tokens: 1 })
        const body = (await req.json()) as { model: string; messages: { role: string; content: any }[] }
        if (!JSON.stringify(body.messages).includes('PROBE-START')) return stream([{ type: 'text', text: 'ok' }], body.model)
        for (const m of body.messages) {
            if (m.role !== 'user' || !Array.isArray(m.content)) continue
            for (const c of m.content) {
                if (c.type !== 'tool_result') continue
                const text = typeof c.content === 'string' ? c.content : (c.content ?? []).map((x: any) => x.text ?? '').join('\n')
                answers[Number(c.tool_use_id.split('_')[1])] = { failed: !!c.is_error, text }
            }
        }
        const next = calls[answers.length]
        if (!next) return stream([{ type: 'text', text: 'done' }], body.model)
        return stream([{ type: 'tool_use', id: `toolu_${answers.length}`, name: next[0], input: next[1] }], body.model)
    },
})
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.port}`

const ctx = { root: vault, name: 'probe', memoryDir: `${vault}/.daemon/memory` } as unknown as VaultContext
const options = buildQueryOptions(ctx, undefined, undefined, { persona: 'probe', claudeBin: process.env.PROBE_CLAUDE }, await buildDenyPaths(vault, 'daemon'))
for await (const _ of query({ prompt: 'PROBE-START', options: { ...options, maxTurns: calls.length + 3 } }));
server.stop(true)
console.log(JSON.stringify(answers))
