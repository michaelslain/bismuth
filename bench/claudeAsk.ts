// The Claude Agent SDK as the eval tools use it: one loader, and a one-shot `ask` that runs with no
// user settings and no saved session.

export type Usage = { input_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number; output_tokens?: number }
export type Msg = { type: string; subtype?: string; result?: string; usage?: Usage; num_turns?: number; total_cost_usd?: number; duration_ms?: number; is_error?: boolean; model?: string; message?: { id?: string; usage?: Usage; content?: { type?: string; name?: string; input?: Record<string, unknown>; content?: unknown }[] } }
export type Sdk = { query: (a: unknown) => AsyncIterable<Msg>; bin: string; env: () => Record<string, string | undefined> }

let sdk: Promise<Sdk> | null = null
export const loadSdk = (): Promise<Sdk> =>
    (sdk ??= (async () => {
        const { whichClaude, claudeSpawnEnv } = await import('../core/src/claudeWhich')
        const bin = whichClaude()
        if (!bin) throw new Error('claude binary not found')
        const { query } = await import('../core/node_modules/@anthropic-ai/claude-agent-sdk')
        return { query: query as never, bin, env: () => claudeSpawnEnv() as never }
    })())

export type AskOptions = {
    cwd: string
    /** Each attempt is aborted after this long; none without it. */
    timeoutMs?: number
    attempts?: number
    /** SDK options over the defaults (no tools, one turn). Isolation is not overridable. */
    extra?: Record<string, unknown>
    load?: () => Promise<Sdk>
}

/** One model reply; null when every attempt fails, times out or answers nothing. `prompt` as a function
 *  is called once per attempt, for a streamed prompt that can be read only once. */
export async function ask(model: string, system: string, prompt: string | (() => AsyncIterable<unknown>), o: AskOptions): Promise<{ text: string; usage: Usage; cost: number } | null> {
    const { query, bin, env } = await (o.load ?? loadSdk)()
    for (let attempt = 1; attempt <= (o.attempts ?? 2); attempt++) {
        const abort = new AbortController()
        const timer = o.timeoutMs === undefined ? undefined : setTimeout(() => abort.abort(), o.timeoutMs)
        try {
            let text = ''
            let usage: Usage = {}
            let cost = 0
            const options = { tools: [], maxTurns: 1, ...o.extra, model, pathToClaudeCodeExecutable: bin, cwd: o.cwd, env: env(), persistSession: false, settingSources: [], systemPrompt: system, abortController: abort }
            for await (const m of query({ prompt: typeof prompt === 'string' ? prompt : prompt(), options }))
                if (m.type === 'result' && m.subtype === 'success') (text = m.result ?? ''), (usage = m.usage ?? {}), (cost = m.total_cost_usd ?? 0)
            if (text) return { text, usage, cost }
        } catch {
            // the next attempt, if any
        } finally {
            clearTimeout(timer)
        }
    }
    return null
}
