// core/src/agentBackends/localModel.ts
// The vault's `localModel` setting → per-backend spawn-time env/argv. Pure: no I/O, only a type
// import from the import-free catalog, so it stays bundle-safe and trivially unit-testable. Reading
// `.settings` and asking the server which models it has live in ./localModelProbe.ts.
//
// The whole point is that Bismuth NEVER edits a CLI's own config to do this. Each mapping below is a
// mechanism the CLI itself documents for "use this other endpoint", applied only to the processes
// Bismuth spawns — so the user's terminal Claude/Codex keep their real accounts. The same mappings
// (minus the model plumbing) are what core/test/support/backendEnv.ts verified live against the mock
// LLM server: ANTHROPIC_BASE_URL for claude, a custom `wire_api="responses"` provider for codex
// (codex rejects `wire_api="chat"` and refuses to override its built-in "openai" provider), an inline
// `OPENCODE_CONFIG_CONTENT` provider for opencode, and GOOSE_PROVIDER + host env for goose.
import type { BackendId } from './catalog'

/** A resolved, enabled local-model setting. `url` carries no trailing `/` and no trailing `/v1`. */
export type LocalModel = { url: string; model: string; apiKey: string; /** The settings say a key is set, and none is kept here for this address. */ needsKey?: true }

/** What a driver merges into its spawn: extra env, extra argv, and the model id it resolved to. */
export type LocalSpawn = {
    env: Record<string, string>
    args: string[]
    model: string
}

/** opencode's provider id for the local server — its models show up as `local/<id>`. */
export const LOCAL_PROVIDER_ID = 'local'

/** Codex's custom provider id. Not "openai": codex refuses to override a built-in provider. */
const CODEX_PROVIDER_ID = 'bismuth_local'
/** The env var codex's custom provider reads its key from (codex insists on SOME key). */
const CODEX_KEY_ENV = 'BISMUTH_LOCAL_MODEL_KEY'

/** Placeholder credential for servers that ignore auth but whose clients insist on one. */
const PLACEHOLDER_KEY = 'local'

/** Strip trailing slashes and a trailing `/v1` — every mapping appends its own path. */
export function normalizeUrl(raw: string): string {
    let url = raw.trim()
    while (url.endsWith('/')) url = url.slice(0, -1)
    if (url.endsWith('/v1')) url = url.slice(0, -3)
    while (url.endsWith('/')) url = url.slice(0, -1)
    return url
}

/**
 * Parse the `localModel` section of a vault's `.settings`. Null unless it is an object with
 * `enabled: true` and a non-empty `url` — anything malformed degrades to "off", never throws.
 */
export function parseLocalModel(section: unknown): LocalModel | null {
    if (!section || typeof section !== 'object') return null
    const s = section as Record<string, unknown>
    if (s.enabled !== true) return null
    const url = typeof s.url === 'string' ? normalizeUrl(s.url) : ''
    if (!url) return null
    return {
        url,
        model: typeof s.model === 'string' ? s.model.trim() : '',
        apiKey: typeof s.apiKey === 'string' ? s.apiKey.trim() : '',
    }
}

/**
 * The context limit opencode is given for a model whose loaded window is `window`: `context` is the
 * window; `output` is the model's known output limit (the window when unknown), capped at the window.
 * Measured, not chosen: with `limit {context: 8192, output: 8192}` opencode compacted before sending
 * an over-window request and the turn still answered, so no fraction or margin is applied. See
 * `.claude/bust/opencode-chat/limit-verdict.md`.
 */
export function windowLimit(
    window: number,
    knownOutput: number | null,
): { context: number; output: number } {
    return { context: window, output: Math.min(knownOutput ?? window, window) }
}

/** The thinking switch Bismuth offers on a model it injects: `off` and `high` reasoning effort. */
export const THINKING_VARIANTS = {
    none: { reasoningEffort: 'none' },
    high: { reasoningEffort: 'high' },
}

/** opencode's declaration of a model that reads images. */
const IMAGE_INPUT = { attachment: true, modalities: { input: ['text', 'image'], output: ['text'] } }

/**
 * The opencode `provider.local` block declaring the local server as an OpenAI-compatible provider.
 * Every model carries the thinking variants and, when its loaded window is known, its `limit`. opencode
 * withholds an image from a model not declared to read it, so each is, unless the server says it cannot.
 */
export function opencodeLocalProviderBlock(
    lm: LocalModel,
    model: string,
    models: string[],
    windows: Record<string, number> = {},
    vision: Record<string, boolean> = {},
): Record<string, unknown> {
    const ids = models.includes(model) ? models : [model, ...models]
    const modelEntries: Record<string, unknown> = {}
    for (const id of ids) {
        const window = windows[id]
        modelEntries[id] = {
            // The server's id after its publisher (`qwen/qwen3.5-9b` → `qwen3.5-9b`): the chat's model
            // word and the dialog row show this name, and the publisher repeats the provider.
            name: id.slice(id.lastIndexOf('/') + 1),
            variants: structuredClone(THINKING_VARIANTS),
            ...(window ? { limit: windowLimit(window, null) } : {}),
            ...(vision[id] === false ? {} : IMAGE_INPUT),
        }
    }
    return {
        npm: '@ai-sdk/openai-compatible',
        name: 'Local model',
        options: {
            baseURL: `${lm.url}/v1`,
            ...(lm.apiKey ? { apiKey: lm.apiKey } : {}),
        },
        models: modelEntries,
    }
}

/**
 * The spawn-time env/argv that points one backend at the local server, or null when that backend
 * has no such mechanism (the catalog's `localModel: false`). `model` is the already-resolved id;
 * `models` (opencode only) is every id to declare in its provider block so the header picker can
 * switch between them — defaults to just `model`; `windows` maps an id to its loaded context window and
 * `vision` to whether it reads images.
 */
export function localSpawnFor(
    id: BackendId,
    lm: LocalModel,
    model: string,
    models: string[] = [model],
    windows: Record<string, number> = {},
    vision: Record<string, boolean> = {},
): LocalSpawn | null {
    const key = lm.apiKey || PLACEHOLDER_KEY
    switch (id) {
        case 'claude':
            // Every model-role var, or background/subagent calls still name a Claude model the local
            // server has never heard of. AUTH_TOKEN (Bearer), not API_KEY: it is what satisfies Claude
            // Code's own auth check without an approval prompt. Attribution header + nonessential
            // traffic off: neither means anything to a local server.
            return {
                env: {
                    ANTHROPIC_BASE_URL: lm.url,
                    ANTHROPIC_AUTH_TOKEN: key,
                    ANTHROPIC_MODEL: model,
                    ANTHROPIC_DEFAULT_MODEL: model,
                    ANTHROPIC_DEFAULT_OPUS_MODEL: model,
                    ANTHROPIC_DEFAULT_SONNET_MODEL: model,
                    ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
                    ANTHROPIC_DEFAULT_FABLE_MODEL: model,
                    CLAUDE_CODE_SUBAGENT_MODEL: model,
                    CLAUDE_CODE_ATTRIBUTION_HEADER: '0',
                    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
                    // Claude Code assumes a window for a model it does not know and auto-compacts
                    // within it; its own notice says to set this to the model's real window. The
                    // loaded window, when the server reports one, keeps it from overflowing a small
                    // load or compacting a large one early.
                    ...(windows[model]
                        ? { CLAUDE_CODE_MAX_CONTEXT_TOKENS: String(windows[model]) }
                        : {}),
                },
                args: [],
                model,
            }
        case 'codex':
            // The model itself rides the driver's own `--model` flag.
            return {
                env: { [CODEX_KEY_ENV]: key },
                args: [
                    '--config',
                    `model_provider="${CODEX_PROVIDER_ID}"`,
                    '--config',
                    `model_providers.${CODEX_PROVIDER_ID}.name="Local model"`,
                    '--config',
                    `model_providers.${CODEX_PROVIDER_ID}.base_url="${lm.url}/v1"`,
                    '--config',
                    `model_providers.${CODEX_PROVIDER_ID}.wire_api="responses"`,
                    '--config',
                    `model_providers.${CODEX_PROVIDER_ID}.env_key="${CODEX_KEY_ENV}"`,
                    // Codex assumes a fallback window for a model outside its catalog. The loaded
                    // window sizes its prompt budgets and auto-compaction instead (codex keeps 5% of
                    // it in reserve: 12,345 is reported as 11,727, verified against 0.158).
                    ...(windows[model]
                        ? ['--config', `model_context_window=${windows[model]}`]
                        : []),
                ],
                model,
            }
        case 'opencode':
            return {
                env: {
                    OPENCODE_CONFIG_CONTENT: JSON.stringify({
                        provider: {
                            [LOCAL_PROVIDER_ID]: opencodeLocalProviderBlock(
                                lm,
                                model,
                                models,
                                windows,
                                vision,
                            ),
                        },
                        model: `${LOCAL_PROVIDER_ID}/${model}`,
                    }),
                },
                args: [],
                model,
            }
        case 'goose':
            // goose's `openai` provider appends OPENAI_BASE_PATH to OPENAI_HOST, so the host carries
            // no `/v1`. Env outranks ~/.config/goose/config.yaml for the spawned process.
            return {
                env: {
                    GOOSE_PROVIDER: 'openai',
                    GOOSE_MODEL: model,
                    OPENAI_HOST: lm.url,
                    OPENAI_BASE_PATH: 'v1/chat/completions',
                    OPENAI_API_KEY: key,
                    // goose assumes a window for a model it does not know; the loaded window sizes
                    // its turn context and auto-compaction instead (verified against goose 1.59.1:
                    // at a 2,000 limit it drops its per-turn context block). Its own system prompt
                    // is not trimmed, so a window smaller than that prompt cannot hold a turn.
                    ...(windows[model] ? { GOOSE_CONTEXT_LIMIT: String(windows[model]) } : {}),
                },
                args: [],
                model,
            }
        default:
            return null
    }
}

/**
 * Cloud credentials and routing a backend's CLI reads from the user's own environment. A local-model
 * spawn must not inherit them: a real key would be sent to whatever host `localModel.url` names, and
 * Bedrock/Vertex routing ignores the base URL entirely (a silent cloud fallback).
 */
export const CLOUD_ENV: Partial<Record<BackendId, string[]>> = {
    claude: [
        'ANTHROPIC_API_KEY',
        'CLAUDE_CODE_OAUTH_TOKEN',
        'ANTHROPIC_CUSTOM_HEADERS',
        'CLAUDE_CODE_USE_BEDROCK',
        'CLAUDE_CODE_USE_VERTEX',
        'ANTHROPIC_BEDROCK_BASE_URL',
        'ANTHROPIC_VERTEX_BASE_URL',
        'ANTHROPIC_SMALL_FAST_MODEL',
    ],
}

/** Pure: a copy of `env` without the backend's cloud credentials/routing vars. */
export function withoutCloudEnv(
    id: BackendId,
    env: Record<string, string | undefined>,
): Record<string, string | undefined> {
    const out = { ...env }
    for (const k of CLOUD_ENV[id] ?? []) delete out[k]
    return out
}
