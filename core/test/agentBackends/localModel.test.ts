import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { realpathSync } from 'node:fs'
import { rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BACKEND_LIST, can } from '../../src/agentBackends/catalog'
import {
    CLOUD_ENV,
    LOCAL_PROVIDER_ID,
    localSpawnFor,
    opencodeLocalProviderBlock,
    parseLocalModel,
    withoutCloudEnv,
    type LocalModel,
} from '../../src/agentBackends/localModel'
import {
    listLocalModels,
    localUnreachableMessage,
    readLocalModel,
    resolveLocalSpawn,
    setTurnVault,
} from '../../src/agentBackends/localModelProbe'
import { tempDir } from '../tempDirs'

const LM: LocalModel = { url: 'http://localhost:1234', model: '', apiKey: '' }

describe('parseLocalModel', () => {
    test('off unless enabled with a url', () => {
        expect(parseLocalModel(undefined)).toBeNull()
        expect(parseLocalModel('yes')).toBeNull()
        expect(parseLocalModel({ enabled: false, url: 'http://x' })).toBeNull()
        expect(parseLocalModel({ enabled: true, url: '  ' })).toBeNull()
        expect(parseLocalModel({ enabled: 'true', url: 'http://x' })).toBeNull()
    })

    test('normalizes the url and trims fields', () => {
        expect(
            parseLocalModel({
                enabled: true,
                url: ' http://localhost:11434/v1/ ',
                model: ' gpt-oss:20b ',
                apiKey: ' k ',
            }),
        ).toEqual({
            url: 'http://localhost:11434',
            model: 'gpt-oss:20b',
            apiKey: 'k',
        })
        expect(
            parseLocalModel({ enabled: true, url: 'http://h:1/', model: 3 }),
        ).toEqual({ url: 'http://h:1', model: '', apiKey: '' })
    })
})

describe('withoutCloudEnv', () => {
    test('drops every claude cloud credential and routing var, keeps the rest', () => {
        const env: Record<string, string | undefined> = { PATH: '/bin', HOME: '/h' }
        for (const k of CLOUD_ENV.claude!) env[k] = 'x'
        const out = withoutCloudEnv('claude', env)
        for (const k of CLOUD_ENV.claude!) expect(k in out).toBe(false)
        expect(out.PATH).toBe('/bin')
        expect(out.HOME).toBe('/h')
        expect(env.ANTHROPIC_API_KEY).toBe('x') // the input is not mutated
    })
    test('a backend with no cloud list is passed through unchanged', () => {
        const env = { ANTHROPIC_API_KEY: 'x' }
        expect(withoutCloudEnv('codex', env)).toEqual(env)
    })
})

describe('localSpawnFor', () => {
    test('claude points every model role at the server', () => {
        const s = localSpawnFor('claude', LM, 'qwen3')!
        expect(s.args).toEqual([])
        expect(s.model).toBe('qwen3')
        expect(s.env.ANTHROPIC_BASE_URL).toBe('http://localhost:1234')
        expect(s.env.ANTHROPIC_AUTH_TOKEN).toBe('local')
        for (const k of [
            'ANTHROPIC_MODEL',
            'ANTHROPIC_DEFAULT_MODEL',
            'ANTHROPIC_DEFAULT_OPUS_MODEL',
            'ANTHROPIC_DEFAULT_SONNET_MODEL',
            'ANTHROPIC_DEFAULT_HAIKU_MODEL',
            'ANTHROPIC_DEFAULT_FABLE_MODEL',
            'CLAUDE_CODE_SUBAGENT_MODEL',
        ])
            expect(s.env[k]).toBe('qwen3')
        expect(
            localSpawnFor('claude', { ...LM, apiKey: 'sk' }, 'q')!.env
                .ANTHROPIC_AUTH_TOKEN,
        ).toBe('sk')
    })

    test('codex defines an inline responses provider', () => {
        const s = localSpawnFor('codex', LM, 'qwen3')!
        expect(s.args).toEqual([
            '--config',
            'model_provider="bismuth_local"',
            '--config',
            'model_providers.bismuth_local.name="Local model"',
            '--config',
            'model_providers.bismuth_local.base_url="http://localhost:1234/v1"',
            '--config',
            'model_providers.bismuth_local.wire_api="responses"',
            '--config',
            'model_providers.bismuth_local.env_key="BISMUTH_LOCAL_MODEL_KEY"',
        ])
        expect(s.env).toEqual({ BISMUTH_LOCAL_MODEL_KEY: 'local' })
    })

    test('codex gets the loaded window as model_context_window, only when known', () => {
        const s = localSpawnFor('codex', LM, 'qwen3', ['qwen3'], { qwen3: 8192 })!
        expect(s.args.slice(-2)).toEqual([
            '--config',
            'model_context_window=8192',
        ])
        expect(
            localSpawnFor('codex', LM, 'qwen3', ['qwen3'], {})!.args.join(' '),
        ).not.toContain('model_context_window')
    })

    test('opencode declares every listed model under the local provider', () => {
        const s = localSpawnFor('opencode', { ...LM, apiKey: 'k' }, 'b', [
            'a',
            'b',
        ])!
        const cfg = JSON.parse(s.env.OPENCODE_CONFIG_CONTENT!)
        expect(cfg.model).toBe(`${LOCAL_PROVIDER_ID}/b`)
        const p = cfg.provider[LOCAL_PROVIDER_ID]
        expect(p.npm).toBe('@ai-sdk/openai-compatible')
        expect(p.options).toEqual({
            baseURL: 'http://localhost:1234/v1',
            apiKey: 'k',
        })
        expect(Object.keys(p.models)).toEqual(['a', 'b'])
        // a model the list lacks is still declared, first
        const c = JSON.parse(
            localSpawnFor('opencode', LM, 'z', ['a'])!.env
                .OPENCODE_CONFIG_CONTENT!,
        )
        expect(Object.keys(c.provider.local.models)).toEqual(['z', 'a'])
        expect(c.provider.local.options.apiKey).toBeUndefined()
    })

    test('opencode models carry the thinking variants and a known window as limit', () => {
        const cfg = JSON.parse(
            localSpawnFor('opencode', LM, 'a', ['a', 'b'], { b: 8192 })!.env
                .OPENCODE_CONFIG_CONTENT!,
        )
        for (const id of ['a', 'b']) {
            expect(cfg.provider.local.models[id].variants.none.reasoningEffort).toBe(
                'none',
            )
            expect(cfg.provider.local.models[id].variants.high.reasoningEffort).toBe(
                'high',
            )
        }
        expect(cfg.provider.local.models.a.limit).toBeUndefined()
        expect(cfg.provider.local.models.b.limit.context).toBe(8192)
        expect(opencodeLocalProviderBlock(LM, 'a', ['a'], {}).name).toBe('Local model')
    })

    test('an injected model is named by its id after the publisher', () => {
        const block = opencodeLocalProviderBlock(LM, 'qwen/qwen3.5-9b', ['qwen/qwen3.5-9b', 'plain'], {}) as {
            models: Record<string, { name: string }>
        }
        expect(block.models['qwen/qwen3.5-9b'].name).toBe('qwen3.5-9b')
        expect(block.models.plain.name).toBe('plain')
    })

    test('goose uses its openai provider via env', () => {
        expect(localSpawnFor('goose', LM, 'qwen3')!.env).toEqual({
            GOOSE_PROVIDER: 'openai',
            GOOSE_MODEL: 'qwen3',
            OPENAI_HOST: 'http://localhost:1234',
            OPENAI_BASE_PATH: 'v1/chat/completions',
            OPENAI_API_KEY: 'local',
        })
    })

    test('goose gets the loaded window as GOOSE_CONTEXT_LIMIT, only when known', () => {
        expect(
            localSpawnFor('goose', LM, 'qwen3', ['qwen3'], { qwen3: 8192 })!.env
                .GOOSE_CONTEXT_LIMIT,
        ).toBe('8192')
        expect(
            localSpawnFor('goose', LM, 'qwen3', ['qwen3'], {})!.env.GOOSE_CONTEXT_LIMIT,
        ).toBeUndefined()
    })

    test('a mapping exists exactly where the catalog claims one', () => {
        for (const b of BACKEND_LIST)
            expect(localSpawnFor(b.id, LM, 'm') !== null).toBe(
                can(b.id, 'localModel'),
            )
    })
})

describe('probe', () => {
    let server: ReturnType<typeof Bun.serve>
    let url: string
    let seenAuth: string | null = null
    const dirs: string[] = []

    beforeAll(() => {
        server = Bun.serve({
            port: 0,
            fetch(req) {
                seenAuth = req.headers.get('authorization')
                if (new URL(req.url).pathname === '/v1/models')
                    return Response.json({
                        object: 'list',
                        data: [{ id: 'gemma' }, { id: 'qwen' }, { nope: 1 }],
                    })
                return new Response('no', { status: 404 })
            },
        })
        url = `http://localhost:${server.port}`
    })
    afterAll(async () => {
        server.stop(true)
        for (const d of dirs) await rm(d, { recursive: true, force: true })
    })

    async function vault(settings: string): Promise<string> {
        const d = tempDir('bismuth-localmodel-')
        dirs.push(d)
        await writeFile(join(d, '.settings'), settings)
        return d
    }

    test('listLocalModels reads ids and sends the key', async () => {
        expect(await listLocalModels({ url, model: '', apiKey: 'sk' })).toEqual(
            ['gemma', 'qwen'],
        )
        expect(seenAuth).toBe('Bearer sk')
        expect(
            await listLocalModels({
                url: 'http://127.0.0.1:9',
                model: '',
                apiKey: '',
            }),
        ).toEqual([])
    })

    test('readLocalModel reads the vault section', async () => {
        const v = await vault(
            `localModel:\n  enabled: true\n  url: ${url}/v1\n  model: qwen\n`,
        )
        expect(await readLocalModel(v)).toEqual({
            url,
            model: 'qwen',
            apiKey: '',
        })
        expect(
            await readLocalModel(await vault('chat:\n  provider: claude\n')),
        ).toBeNull()
        expect(
            await readLocalModel(join(tmpdir(), 'no-such-vault-xyz')),
        ).toBeNull()
    })

    test('resolveLocalSpawn picks the model: listed pick > setting > first', async () => {
        const on = await vault(`localModel:\n  enabled: true\n  url: ${url}\n`)
        const first = await resolveLocalSpawn('claude', on)
        expect(first.kind === 'ready' && first.local.model).toBe('gemma')
        expect(first.kind === 'ready' && first.local.models).toEqual([
            'gemma',
            'qwen',
        ])
        const picked = await resolveLocalSpawn('claude', on, 'qwen')
        expect(picked.kind === 'ready' && picked.local.model).toBe('qwen')
        const prefixed = await resolveLocalSpawn('opencode', on, 'local/qwen')
        expect(prefixed.kind === 'ready' && prefixed.local.model).toBe('qwen')
        // a cloud model remembered from before is ignored
        const stale = await resolveLocalSpawn('claude', on, 'opus')
        expect(stale.kind === 'ready' && stale.local.model).toBe('gemma')
        const set = await vault(
            `localModel:\n  enabled: true\n  url: ${url}\n  model: custom\n`,
        )
        const fromSetting = await resolveLocalSpawn('codex', set)
        expect(fromSetting.kind === 'ready' && fromSetting.local.model).toBe(
            'custom',
        )
    })

    test('a turn in a folder of its own runs on the local model of the vault its text is from', async () => {
        const on = await vault(`localModel:\n  enabled: true\n  url: ${url}\n`)
        const at = tempDir('bismuth-turn-')
        expect((await resolveLocalSpawn('claude', at)).kind).toBe('off')
        setTurnVault(at, on)
        for (const cwd of [at, realpathSync(at)]) {
            const r = await resolveLocalSpawn('claude', cwd)
            expect(r.kind === 'ready' && r.local.model).toBe('gemma')
        }
        const down = await vault('localModel:\n  enabled: true\n  url: http://127.0.0.1:9\n')
        const at2 = tempDir('bismuth-turn-')
        setTurnVault(at2, down)
        expect((await resolveLocalSpawn('claude', at2)).kind).toBe('unreachable')
    })

    test('resolveLocalSpawn is off for unsupported backends and disabled settings', async () => {
        const on = await vault(`localModel:\n  enabled: true\n  url: ${url}\n`)
        expect((await resolveLocalSpawn('cline', on)).kind).toBe('off')
        const off = await vault(
            `localModel:\n  enabled: false\n  url: ${url}\n`,
        )
        expect((await resolveLocalSpawn('claude', off)).kind).toBe('off')
    })

    test('an LM Studio server: embeddings dropped, loaded windows reach the opencode config', async () => {
        const lm = Bun.serve({
            port: 0,
            fetch(req) {
                const path = new URL(req.url).pathname
                if (path === '/api/v0/models')
                    return Response.json({
                        data: [
                            {
                                id: 'qwen/qwen3.5-9b',
                                type: 'vlm',
                                state: 'loaded',
                                max_context_length: 262144,
                                loaded_context_length: 8192,
                            },
                            {
                                id: 'text-embedding-nomic-embed-text-v1.5',
                                type: 'embeddings',
                                state: 'not-loaded',
                            },
                        ],
                    })
                return new Response('no', { status: 404 })
            },
        })
        try {
            const u = `http://localhost:${lm.port}`
            expect(await listLocalModels({ url: u, model: '', apiKey: '' })).toEqual([
                'qwen/qwen3.5-9b',
            ])
            const v = await vault(`localModel:\n  enabled: true\n  url: ${u}\n`)
            const r = await resolveLocalSpawn('opencode', v)
            if (r.kind !== 'ready') throw new Error('expected ready')
            expect(r.local.kind).toBe('lmstudio')
            expect(r.local.models).toEqual(['qwen/qwen3.5-9b'])
            expect(r.local.windows).toEqual({ 'qwen/qwen3.5-9b': 8192 })
            const cfg = JSON.parse(r.local.env.OPENCODE_CONFIG_CONTENT!)
            expect(Object.keys(cfg.provider.local.models)).toEqual(['qwen/qwen3.5-9b'])
            expect(cfg.provider.local.models['qwen/qwen3.5-9b'].limit.context).toBe(8192)
        } finally {
            lm.stop(true)
        }
    })

    test('a down server is unreachable, never a silent fallback', async () => {
        const down = await vault(
            'localModel:\n  enabled: true\n  url: http://127.0.0.1:9\n  model: qwen\n',
        )
        expect(await resolveLocalSpawn('claude', down)).toEqual({
            kind: 'unreachable',
            url: 'http://127.0.0.1:9',
        })
        expect(localUnreachableMessage('http://127.0.0.1:9')).toContain(
            'http://127.0.0.1:9',
        )
    })
    // Ollama reports a model's context only while it runs: the chosen model is loaded first (an
    // empty-prompt /api/generate), so the first turn gets the window it loaded with.
    test('an Ollama model that is not running is loaded, and its window read', async () => {
        const loads: string[] = []
        const listed = ['qwen', 'gemma']
        const ollama = Bun.serve({
            port: 0,
            fetch: async req => {
                const path = new URL(req.url).pathname
                if (path === '/v1/models')
                    return Response.json({ data: listed.map(id => ({ id })) })
                if (path === '/api/ps')
                    return Response.json({
                        models: loads.map(name => ({ name, model: name, context_length: 4096 })),
                    })
                if (path === '/api/generate' && req.method === 'POST') {
                    const body = (await req.json()) as { model: string; prompt: string }
                    if (body.prompt === '') loads.push(body.model)
                    return Response.json({ done: true, done_reason: 'load' })
                }
                return new Response('not found', { status: 404 })
            },
        })
        try {
            const v = await vault(
                `localModel:\n  enabled: true\n  url: http://localhost:${ollama.port}\n  model: qwen\n`,
            )
            const r = await resolveLocalSpawn('codex', v)
            expect(loads).toEqual(['qwen'])
            expect(r.kind === 'ready' && r.local.windows.qwen).toBe(4096)
            expect(r.kind === 'ready' && r.local.args).toContain('model_context_window=4096')
            // already running: no second load
            await resolveLocalSpawn('goose', v)
            expect(loads).toEqual(['qwen'])
            // a setting without the `:latest` tag Ollama lists the model under still gets its window
            const bare = await vault(
                `localModel:\n  enabled: true\n  url: http://localhost:${ollama.port}\n  model: mine\n`,
            )
            listed.push('mine:latest')
            const r2 = await resolveLocalSpawn('codex', bare)
            expect(loads).toEqual(['qwen', 'mine:latest'])
            expect(r2.kind === 'ready' && r2.local.model).toBe('mine')
            expect(r2.kind === 'ready' && r2.local.args).toContain('model_context_window=4096')
        } finally {
            ollama.stop(true)
        }
    })
})
