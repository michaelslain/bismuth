// core/src/agentBackends/contextWindowProbe.ts
// The I/O half of window detection: ask a local server which routes it answers, identify its kind,
// and list its models with the loaded window of each. Parsers are ./contextWindow.ts.
import {
    parseLlamaCppProps,
    parseLlamaCppVision,
    parseLmStudioModels,
    parseOllamaPs,
    parseOllamaVision,
    parseOpenAiModels,
    parseVllmModels,
    type LocalServerKind,
    type LocalServerModel,
} from './contextWindow'
import { normalizeUrl } from './localModel'

export type LocalServerProbe = {
    kind: LocalServerKind
    /** Normalized like `parseLocalModel`: no trailing `/`, no `/v1`. */
    url: string
    models: LocalServerModel[]
}

async function getJson(
    url: string,
    path: string,
    apiKey: string | undefined,
    timeoutMs: number,
): Promise<unknown | undefined> {
    try {
        const res = await fetch(`${url}${path}`, {
            headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
            signal: AbortSignal.timeout(timeoutMs),
        })
        if (!res.ok) return undefined
        return await res.json()
    } catch {
        return undefined
    }
}

/**
 * Identify the server at `url` by which route answers (LM Studio `/api/v0/models`; Ollama `/api/ps`
 * with its list from `/v1/models`; llama.cpp `/props`; vLLM `/v1/models` carrying `max_model_len`;
 * else plain `/v1/models`) and list its models. Embedding models stay in the list, flagged. Null when
 * nothing answers.
 */
export async function probeLocalServer(
    url: string,
    apiKey?: string,
    timeoutMs = 1500,
): Promise<LocalServerProbe | null> {
    const base = normalizeUrl(url)
    if (!base) return null
    const [lm, ps, props, v1] = await Promise.all([
        getJson(base, '/api/v0/models', apiKey, timeoutMs),
        getJson(base, '/api/ps', apiKey, timeoutMs),
        getJson(base, '/props', apiKey, timeoutMs),
        getJson(base, '/v1/models', apiKey, timeoutMs),
    ])
    const lmModels = lm === undefined ? [] : parseLmStudioModels(lm)
    if (lmModels.length > 0) return { kind: 'lmstudio', url: base, models: lmModels }
    const listed = v1 === undefined ? null : parseOpenAiModels(v1)
    if (ps !== undefined && Array.isArray((ps as { models?: unknown }).models)) {
        const loaded = new Map(parseOllamaPs(ps).map(m => [m.id, m.window]))
        return {
            kind: 'ollama',
            url: base,
            models: (listed ?? []).map(m => ({
                ...m,
                window: loaded.get(m.id) ?? null,
            })),
        }
    }
    const n = props === undefined ? null : parseLlamaCppProps(props)
    if (n !== null) {
        const vision = parseLlamaCppVision(props)
        return {
            kind: 'llamacpp',
            url: base,
            models: (listed ?? []).map(m => ({ ...m, window: n, ...(vision === undefined ? {} : { vision }) })),
        }
    }
    if (v1 === undefined) return null
    const vllm = parseVllmModels(v1)
    if (vllm.some(m => m.window !== null)) return { kind: 'vllm', url: base, models: vllm }
    return { kind: 'openai', url: base, models: listed ?? [] }
}

/** The loaded context window of `modelId` on the server at `url`, null when unknown or unreachable. */
export async function detectWindow(
    url: string,
    modelId: string,
    apiKey?: string,
): Promise<number | null> {
    const probe = await probeLocalServer(url, apiKey)
    return probe?.models.find(m => m.id === modelId)?.window ?? null
}

/** POST `body` as JSON to the server at `url`; its answer, null when it refused or did not answer. */
async function postJson(url: string, path: string, body: unknown, apiKey: string | undefined, timeoutMs: number): Promise<Response | null> {
    try {
        const res = await fetch(`${normalizeUrl(url)}${path}`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
            },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(timeoutMs),
        })
        if (res.ok) return res
        await res.body?.cancel()
    } catch {
        // down, or slower than the timeout
    }
    return null
}

/** Whether an Ollama model reads images, undefined when the server does not say. */
export async function ollamaVision(url: string, model: string, apiKey?: string, timeoutMs = 1500): Promise<boolean | undefined> {
    const res = await postJson(url, '/api/show', { model }, apiKey, timeoutMs)
    return parseOllamaVision(await res?.json().catch(() => null))
}

/**
 * Load an LM Studio model so its window can be read: LM Studio loads the model a chat request names,
 * with the user's own load settings. Resolves whether it answered; never throws.
 */
export async function loadLmStudioModel(url: string, model: string, apiKey?: string, timeoutMs = 120_000): Promise<boolean> {
    const ask = { model, max_tokens: 1, messages: [{ role: 'user', content: 'ok' }] }
    const res = await postJson(url, '/v1/chat/completions', ask, apiKey, timeoutMs)
    await res?.body?.cancel()
    return !!res
}

/**
 * Load an Ollama model so its window can be read: Ollama reports a model's context in `/api/ps` only
 * while it is running, and a request with an empty prompt only loads the model, with the same
 * options a chat request through `/v1` gets. Resolves whether the load answered; never throws.
 */
export async function loadOllamaModel(
    url: string,
    model: string,
    apiKey?: string,
    timeoutMs = 120_000,
): Promise<boolean> {
    const res = await postJson(url, '/api/generate', { model, prompt: '', stream: false }, apiKey, timeoutMs)
    await res?.body?.cancel()
    return !!res
}
