// A local stand-in for the Messages API that has a real `claude` make the tool calls it is given, one after
// another, once a prompt says PROBE-START, and keeps what each answered. An agent that a call starts with a prompt of
// `agentPrompt` makes the calls in it the same way, in its own session.
import { stream } from './standInModel.ts'

type Call = [string, Record<string, unknown>]
type Message = { role: string; content: any }

/** `agent` is what the calls of the agent answered that this call started. */
export type ToolAnswer = { failed: boolean; text: string; agent?: ToolAnswer[] }

const AGENT_START = 'PROBE-AGENT '

/** The prompt for an agent that makes `calls`. */
export const agentPrompt = (calls: [string, object][]): string => AGENT_START + JSON.stringify(calls)

/** How long the next call waits for an agent that works in the background. */
const AGENT_WAIT_MS = 30_000

const textOf = (content: any): string => (typeof content === 'string' ? content : (content ?? []).map((x: any) => x.text ?? '').join('\n'))

/** Puts into `answers` what each tool result in `messages` says. */
function keepAnswers(messages: Message[], answers: ToolAnswer[]): void {
    for (const m of messages) {
        if (m.role !== 'user' || !Array.isArray(m.content)) continue
        for (const c of m.content) {
            if (c.type !== 'tool_result') continue
            answers[Number(c.tool_use_id.split('_')[1])] = { failed: !!c.is_error, text: textOf(c.content) }
        }
    }
}

/** Starts it and points this process's `ANTHROPIC_BASE_URL` at it. */
export function serveToolCalls(calls: Call[]): { answers: ToolAnswer[]; stop: () => void } {
    const answers: ToolAnswer[] = []
    const agents = calls.flatMap(([, { prompt }], call) =>
        typeof prompt === 'string' && prompt.startsWith(AGENT_START) ? [{ call, prompt, calls: JSON.parse(prompt.slice(AGENT_START.length)) as Call[], answers: [] as ToolAnswer[] }] : [],
    )

    const server = Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        idleTimeout: 255,
        async fetch(req) {
            if (!new URL(req.url).pathname.endsWith('/v1/messages')) return Response.json({ input_tokens: 1 })
            const { model, messages } = (await req.json()) as { model: string; messages: Message[] }
            const answerNext = (from: Call[], had: ToolAnswer[], id: string) => {
                const next = from[had.length]
                return stream([next ? { type: 'tool_use', id: `${id}_${had.length}`, name: next[0], input: next[1] } : { type: 'text', text: 'done' }], model)
            }
            const first = textOf(messages.find(m => m.role === 'user')?.content)
            const agent = agents.find(a => first.includes(a.prompt))
            if (agent) {
                keepAnswers(messages, agent.answers)
                return answerNext(agent.calls, agent.answers, `agent${agent.call}`)
            }
            if (!JSON.stringify(messages).includes('PROBE-START')) return stream([{ type: 'text', text: 'ok' }], model)
            keepAnswers(messages, answers)
            const started = agents.find(a => a.call === answers.length - 1)
            if (started && !answers[started.call]!.failed)
                for (const end = Date.now() + AGENT_WAIT_MS; started.answers.length < started.calls.length && Date.now() < end; ) await Bun.sleep(20)
            for (const a of agents) if (answers[a.call]) answers[a.call]!.agent = a.answers
            return answerNext(calls, answers, 'toolu')
        },
    })
    process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.port}`
    return { answers, stop: () => void server.stop(true) }
}
