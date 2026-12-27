// core/src/agentBackends/providerConfig.ts
// The one file a person edits to configure an agent CLI: where it is, reading it, saving it.
// The file is the person's own, shared with the CLI outside Bismuth, so a save refuses when the file
// changed since it was read, keeps a symlink pointing where it did, and refuses text that would stop
// the CLI from starting (JSON and YAML only: opencode, gemini and openclaw allow comments in theirs).
import { existsSync } from 'node:fs'
import { lstat, mkdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { parseDocument } from 'yaml'
import { createFileAtomic, replaceFileAtomic } from '../atomicWrite'
import { AppError } from '../error'
import { clineDirs, envPath, type AgentEnv } from '../visibility'
import { BACKENDS, type BackendId } from './catalog'

export interface ProviderConfig {
    path: string
    /** Null when the CLI has no config file yet. */
    text: string | null
}

export interface ConfigPlace {
    home: string
    env: AgentEnv
    platform: NodeJS.Platform
}

const here = (): ConfigPlace => ({ home: homedir(), env: process.env, platform: process.platform })

/** A provider a person can pick: a catalog id that is not an npx-fetched adapter. */
export function providerId(id: unknown): BackendId {
    if (typeof id === 'string' && Object.hasOwn(BACKENDS, id) && !BACKENDS[id as BackendId].hidden)
        return id as BackendId
    throw new AppError('ENOENT', `no ai provider "${String(id)}"`, 404)
}

/** Where `id` keeps its config. A file that exists wins over a name the CLI also reads. */
export function providerConfigPath(id: BackendId, at: ConfigPlace = here()): string {
    const { home, env } = at
    const xdg = envPath(env, 'XDG_CONFIG_HOME') ?? join(home, '.config')
    switch (id) {
        case 'claude':
        case 'claude-code-acp':
            return join(envPath(env, 'CLAUDE_CONFIG_DIR') ?? join(home, '.claude'), 'settings.json')
        case 'codex':
        case 'codex-acp':
            return join(envPath(env, 'CODEX_HOME') ?? join(home, '.codex'), 'config.toml')
        case 'opencode': {
            const named = envPath(env, 'OPENCODE_CONFIG')
            if (named) return named
            const files = ['opencode.jsonc', 'opencode.json', 'config.json'].map(f => join(xdg, 'opencode', f))
            return files.find(f => existsSync(f)) ?? files[1]!
        }
        case 'cline':
            return join(clineDirs(home, env).data, 'settings', 'providers.json')
        case 'gemini':
            return join(envPath(env, 'GEMINI_CLI_HOME') ?? home, '.gemini', 'settings.json')
        case 'goose': {
            const root = envPath(env, 'GOOSE_PATH_ROOT')
            if (root) return join(root, 'config', 'config.yaml')
            const appData = at.platform === 'win32' ? env.APPDATA : undefined
            return appData
                ? join(appData, 'Block', 'goose', 'config', 'config.yaml')
                : join(xdg, 'goose', 'config.yaml')
        }
        case 'openclaw':
            return (
                envPath(env, 'OPENCLAW_CONFIG_PATH') ??
                join(envPath(env, 'OPENCLAW_STATE_DIR') ?? join(home, '.openclaw'), 'openclaw.json')
            )
        case 'hermes':
            return join(envPath(env, 'HERMES_HOME') ?? join(home, '.hermes'), 'config.yaml')
    }
}

async function readOrNull(path: string): Promise<string | null> {
    try {
        return await readFile(path, 'utf8')
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw e
    }
}

/** Why `text` would not load as `id`'s config, or null when it would (or nothing here can tell). */
export function configProblem(id: BackendId, text: string): string | null {
    if (id === 'claude' || id === 'cline') {
        try {
            JSON.parse(text)
        } catch (e) {
            return `not valid JSON: ${(e as Error).message}`
        }
    }
    // These read JSON with comments, which nothing here parses; an empty file is still not a config.
    if ((id === 'gemini' || id === 'openclaw' || id === 'opencode') && !text.trim()) return 'the file would be empty'
    if (id === 'goose' || id === 'hermes') {
        const problem = parseDocument(text).errors[0]
        if (problem) return `not valid YAML: ${problem.message.split('\n')[0]}`
    }
    return null
}

export async function readProviderConfig(id: BackendId, at?: ConfigPlace): Promise<ProviderConfig> {
    const path = providerConfigPath(id, at)
    return { path, text: await readOrNull(path) }
}

/** Save `text`, given the text it was edited from (`was`, null for no file). */
export async function saveProviderConfig(
    id: BackendId,
    text: string,
    was: string | null,
    at?: ConfigPlace,
): Promise<ProviderConfig> {
    const problem = configProblem(id, text)
    if (problem) throw new AppError('PARSE_ERROR', problem, 400)
    const path = providerConfigPath(id, at)
    const changed = () => new AppError('ECONFLICT', 'the file changed since it was opened; open it again to edit it', 409)
    if ((await readOrNull(path)) !== was) throw changed()
    if (was === null) {
        // A dotfiles link to a file not made yet is written through; a new file is the person's alone,
        // since these can hold keys.
        const link = await lstat(path).then(s => s.isSymbolicLink(), () => false)
        if (link) await replaceFileAtomic(path, text, { mode: 0o600 })
        else {
            await mkdir(dirname(path), { recursive: true, mode: 0o700 })
            if (!(await createFileAtomic(path, text, { mode: 0o600 }))) throw changed()
        }
    } else await replaceFileAtomic(path, text, { mustExist: true })
    return { path, text }
}
