// app/src/ui/_fakeProviders.ts
// The `/agents/provider` routes for fakeTransport: four providers, two of them behind. An update takes
// two reads, a save sticks, and the checks a save goes through are core's own rules in short.
import type { ProviderConfig } from '../../../core/src/agentBackends/providerConfig'
import type { ProviderStatus } from '../../../core/src/agentBackends/providerUpdates'
import type { JsonSchema } from '../editor/jsonSchema'

export type FakeProvider = {
    label: string
    version: string
    latest: string
    path: string
    text: string | null
    fixed?: string
    byApp?: boolean
    /** What its update ends with, in place of the new version. */
    fails?: string
}

export const FAKE_PROVIDERS: Record<string, FakeProvider> = {
    claude: { label: 'Claude Code', version: '2.1.290', latest: '2.1.316', path: '/Users/me/.claude/settings.json', text: '{\n    "model": "opus",\n    "permissions": {\n        "allow": ["Bash(bun test:*)"]\n    }\n}\n' },
    opencode: { label: 'opencode', version: '1.19.6', latest: '1.19.6', path: '/Users/me/.config/opencode/opencode.json', text: '{\n    "$schema": "https://opencode.ai/config.json"\n}\n' },
    codex: { label: 'OpenAI Codex', version: '0.151.0', latest: '0.158.0', path: '/Users/me/.codex/config.toml', text: 'model = "gpt-5-codex"\nmodel_reasoning_effort = "high"\n', fixed: 'comes with the ChatGPT app, which updates it', byApp: true },
    goose: { label: 'Goose', version: '1.24.0', latest: '1.25.0', path: '/Users/me/.config/goose/config.yaml', text: null, fails: 'error: EACCES: permission denied, rename /usr/local/bin/goose' },
}

/** Parts of the schemas claude code and codex publish. */
const FAKE_SCHEMAS: Record<string, JsonSchema> = {
    claude: {
        type: 'object',
        additionalProperties: true,
        properties: {
            model: { type: 'string', description: 'Override the default model used by Claude Code.' },
            permissions: {
                type: 'object',
                description: 'Tool usage permissions configuration.',
                additionalProperties: false,
                properties: {
                    allow: { type: 'array', items: { type: 'string' }, description: 'List of permission rules for allowed operations.' },
                    ask: { type: 'array', items: { type: 'string' }, description: 'List of permission rules that should always prompt.' },
                    deny: { type: 'array', items: { type: 'string' }, description: 'List of permission rules for denied operations.' },
                    defaultMode: { type: 'string', enum: ['acceptEdits', 'bypassPermissions', 'default', 'plan'], description: 'Default permission mode.' },
                },
            },
            autoUpdatesChannel: { type: 'string', enum: ['stable', 'latest'], default: 'latest', description: 'Release channel to follow for updates.' },
            cleanupPeriodDays: { type: 'integer', minimum: 1, default: 30, description: 'Number of days to keep chat transcripts.' },
            alwaysThinkingEnabled: { type: 'boolean', description: 'Whether extended thinking is always on.' },
        },
    },
    codex: {
        type: 'object',
        additionalProperties: false,
        properties: {
            model: { type: 'string', description: 'Model to use.' },
            model_reasoning_effort: { type: 'string', enum: ['minimal', 'low', 'medium', 'high'], description: 'How hard the model thinks.' },
            sandbox_mode: { type: 'string', enum: ['read-only', 'workspace-write', 'danger-full-access'], description: 'What commands may touch.' },
            history: { type: 'object', additionalProperties: false, properties: { persistence: { type: 'string', enum: ['save-all', 'none'] } } },
        },
    },
}

let reset = () => {}
/** Put the providers back as they were seeded, so one story's update or save never shows in the next. */
export const resetFakeProviders = (): void => reset()

export function fakeProviders(seed: Record<string, FakeProvider> = FAKE_PROVIDERS) {
    let rows = structuredClone(seed)
    const running = new Map<string, number>()
    const problems = new Map<string, string>()
    reset = () => {
        rows = structuredClone(seed)
        running.clear()
        problems.clear()
    }
    const status = (id: string, latest: boolean): ProviderStatus => {
        const p = rows[id]
        const base = { id: id as ProviderStatus['id'], latest: null, newer: false, updating: false }
        if (!p) return { ...base, label: id, installed: false, version: null, config: '' }
        const left = running.get(id)
        if (left !== undefined) {
            if (left > 0) {
                running.set(id, left - 1)
                return { ...base, label: p.label, installed: true, version: null, updating: true, config: p.path }
            }
            running.delete(id)
            if (p.fails) problems.set(id, p.fails)
            else p.version = p.latest
        }
        return {
            ...base,
            label: p.label,
            installed: true,
            version: p.version,
            latest: latest ? p.latest : null,
            newer: latest && p.version !== p.latest,
            config: p.path,
            ...(p.fixed ? { fixed: p.fixed, byApp: p.byApp } : {}),
            ...(problems.has(id) ? { problem: problems.get(id) } : {}),
        }
    }
    const row = (id: string): FakeProvider => {
        const p = rows[id]
        if (!p) throw new Error(`no ai provider "${id}"`)
        return p
    }
    return {
        get(path: string, params: URLSearchParams): ProviderStatus | ProviderConfig | { schema: JsonSchema | null } | undefined {
            const id = params.get('id') ?? ''
            if (path === '/agents/provider') return status(id, params.get('latest') === '1')
            if (path === '/agents/provider/config') return { path: row(id).path, text: row(id).text }
            if (path === '/agents/provider/schema') return { schema: FAKE_SCHEMAS[id] ?? null }
            return undefined
        },
        post(path: string, body: unknown): ProviderStatus | ProviderConfig | undefined {
            const b = body as { id: string; text: string; was: string | null }
            if (path === '/agents/provider/update') {
                problems.delete(b.id)
                running.set(b.id, 2)
                return status(b.id, false)
            }
            if (path === '/agents/provider/config') {
                const p = row(b.id)
                if (p.text !== b.was) throw new Error('the file changed since it was opened; open it again to edit it')
                if (b.id === 'claude') {
                    try {
                        JSON.parse(b.text)
                    } catch (e) {
                        throw new Error(`not valid JSON: ${(e as Error).message}`)
                    }
                }
                p.text = b.text
                return { path: p.path, text: p.text }
            }
            return undefined
        },
    }
}
