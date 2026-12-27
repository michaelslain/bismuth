// core/src/agentBackends/providerSchema.ts
// The JSON Schema an agent CLI publishes for its own config file: what every setting is called, what it
// takes and what it does. The config editor completes and checks the file with it. Read from where the
// provider keeps it, only when a person opens that provider's config, and kept for a day. A provider that
// publishes none, or one that cannot be reached, has null, and its file is edited without that help.
import { claudeSpawnEnv, whichBinary } from '../claudeWhich'
import { BACKENDS, type BackendId } from './catalog'
import { spawnWithTimeout } from './spawnWithTimeout'

const TTL_MS = 24 * 60 * 60_000
const TIMEOUT_MS = 10_000

export type ProviderSchema = Record<string, unknown>

/** A public address, or the arguments that make the CLI print its schema. */
const SOURCES: Partial<Record<BackendId, { url: string } | { args: string[] }>> = {
    claude: { url: 'https://json.schemastore.org/claude-code-settings.json' },
    opencode: { url: 'https://opencode.ai/config.json' },
    codex: { url: 'https://raw.githubusercontent.com/openai/codex/main/codex-rs/core/config.schema.json' },
    gemini: { url: 'https://raw.githubusercontent.com/google-gemini/gemini-cli/main/schemas/settings.schema.json' },
    openclaw: { args: ['config', 'schema'] },
}

export interface SchemaIO {
    fetchText(url: string): Promise<string | null>
    runText(id: BackendId, args: string[]): Promise<string | null>
    now(): number
}

const realIO: SchemaIO = {
    fetchText: async url => {
        const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) })
        return res.ok ? await res.text() : null
    },
    runText: async (id, args) => {
        const path = whichBinary(BACKENDS[id].binary)
        if (!path) return null
        const r = await spawnWithTimeout([path, ...args], TIMEOUT_MS, { env: claudeSpawnEnv() })
        return r.code === 0 ? r.stdout : null
    },
    now: Date.now,
}

const seen = new Map<BackendId, { at: number; schema: ProviderSchema }>()

export async function providerSchema(id: BackendId, io: SchemaIO = realIO): Promise<ProviderSchema | null> {
    const source = SOURCES[id]
    if (!source) return null
    const kept = seen.get(id)
    if (kept && io.now() - kept.at < TTL_MS) return kept.schema
    try {
        const text = 'url' in source ? await io.fetchText(source.url) : await io.runText(id, source.args)
        const schema: unknown = JSON.parse(text ?? '')
        if (!schema || typeof schema !== 'object' || Array.isArray(schema)) throw new Error('not a schema')
        seen.set(id, { at: io.now(), schema: schema as ProviderSchema })
        return schema as ProviderSchema
    } catch {
        // An old list of settings is better help than none.
        return kept?.schema ?? null
    }
}

export const resetProviderSchemas = (): void => seen.clear()
