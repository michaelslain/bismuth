// A local stand-in for the Messages API that has a real `claude` make the tool calls it is given, one after
// another, once a prompt says PROBE-START, and keeps what each answered.
import { stream } from './standInModel.ts'

export type ToolAnswer = { failed: boolean; text: string }

/** Starts it and points this process's `ANTHROPIC_BASE_URL` at it. */
export function serveToolCalls(calls: [string, Record<string, unknown>][]): { answers: ToolAnswer[]; stop: () => void } {
    const answers: ToolAnswer[] = []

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
    return { answers, stop: () => void server.stop(true) }
}
