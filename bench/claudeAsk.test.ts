import { expect, test } from 'bun:test'
import { ask, type Msg, type Sdk } from './claudeAsk'

type Call = { prompt: unknown; options: Record<string, unknown> }
const fake = (replies: (Msg | Error)[], calls: Call[]) => async (): Promise<Sdk> => ({
    bin: '/bin/claude',
    env: () => ({}),
    query: a => {
        calls.push(a as Call)
        const r = replies.shift()!
        return (async function* () {
            if (r instanceof Error) throw r
            yield r
        })()
    },
})
const ok: Msg = { type: 'result', subtype: 'success', result: 'yes', usage: { input_tokens: 3 }, total_cost_usd: 0.5 }

test('retries once, then returns the reply with its usage and cost', async () => {
    const calls: Call[] = []
    const r = await ask('m', 's', 'p', { cwd: '/tmp', load: fake([new Error('x'), ok], calls) })
    expect(r).toEqual({ text: 'yes', usage: { input_tokens: 3 }, cost: 0.5 })
    expect(calls.length).toBe(2)
})

test('gives up after the attempts it was given', async () => {
    const calls: Call[] = []
    expect(await ask('m', 's', 'p', { cwd: '/tmp', attempts: 1, load: fake([new Error('x'), ok], calls) })).toBeNull()
    expect(calls.length).toBe(1)
})

test('extra options cannot undo the isolation', async () => {
    const calls: Call[] = []
    await ask('m', 's', 'p', { cwd: '/tmp', extra: { maxTurns: 12, settingSources: ['user'], persistSession: true }, load: fake([ok], calls) })
    expect(calls[0]!.options).toMatchObject({ maxTurns: 12, tools: [], settingSources: [], persistSession: false })
})
