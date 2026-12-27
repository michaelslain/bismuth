import { beforeEach, expect, test } from 'bun:test'
import { existsSync, lstatSync, statSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
    configProblem,
    providerConfigPath,
    providerId,
    readProviderConfig,
    saveProviderConfig,
    type ConfigPlace,
} from '../../src/agentBackends/providerConfig'
import { tempDir } from '../tempDirs'

let home: string
let at: ConfigPlace
beforeEach(() => {
    home = tempDir('provider-config-')
    at = { home, env: {}, platform: 'linux' }
})
const put = (path: string, text: string) => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
}

test('each provider has its own file, moved by its own variable', () => {
    const rel = (id: Parameters<typeof providerConfigPath>[0], env = {}) =>
        providerConfigPath(id, { ...at, env }).replace(home, '~')
    expect(rel('claude')).toBe('~/.claude/settings.json')
    expect(rel('codex')).toBe('~/.codex/config.toml')
    expect(rel('opencode')).toBe('~/.config/opencode/opencode.json')
    expect(rel('gemini')).toBe('~/.gemini/settings.json')
    expect(rel('goose')).toBe('~/.config/goose/config.yaml')
    expect(rel('cline')).toBe('~/.cline/data/settings/providers.json')
    expect(rel('openclaw')).toBe('~/.openclaw/openclaw.json')
    expect(rel('hermes')).toBe('~/.hermes/config.yaml')
    expect(rel('codex', { CODEX_HOME: '/x' })).toBe('/x/config.toml')
    expect(rel('claude', { CLAUDE_CONFIG_DIR: '/x' })).toBe('/x/settings.json')
    expect(rel('goose', { XDG_CONFIG_HOME: '/x' })).toBe('/x/goose/config.yaml')
})

test('the opencode file that exists is the one opened', () => {
    put(join(home, '.config/opencode/opencode.jsonc'), '{}')
    expect(providerConfigPath('opencode', at)).toEndWith('opencode.jsonc')
})

test('only a pickable provider id is accepted', () => {
    expect(providerId('codex')).toBe('codex')
    for (const id of ['codex-acp', '../x', 'constructor', '', null, 7]) expect(() => providerId(id)).toThrow('no ai provider')
})

test('a save replaces the text it was edited from', async () => {
    const path = providerConfigPath('codex', at)
    put(path, 'a = 1\n')
    const f = await readProviderConfig('codex', at)
    await saveProviderConfig('codex', 'a = 2\n', f.text, at)
    expect(readFileSync(path, 'utf8')).toBe('a = 2\n')
})

test('a file changed since it was opened is left as it is', async () => {
    const path = providerConfigPath('codex', at)
    put(path, 'theirs\n')
    await expect(saveProviderConfig('codex', 'mine', 'older\n', at)).rejects.toThrow('changed since it was opened')
    await expect(saveProviderConfig('codex', 'mine', null, at)).rejects.toThrow('changed since it was opened')
    expect(readFileSync(path, 'utf8')).toBe('theirs\n')
})

test('a missing file reads as none and is made by the first save', async () => {
    const f = await readProviderConfig('claude', at)
    expect(f.text).toBeNull()
    await saveProviderConfig('claude', '{}\n', null, at)
    expect(readFileSync(f.path, 'utf8')).toBe('{}\n')
    expect(statSync(f.path).mode & 0o777).toBe(0o600)
})

test('text the CLI could not load is refused before anything is written', async () => {
    await expect(saveProviderConfig('claude', '{ "model": ', null, at)).rejects.toThrow('not valid JSON')
    expect(existsSync(join(home, '.claude'))).toBe(false)
    expect(configProblem('gemini', ' \n')).toContain('empty')
    expect(configProblem('claude', '')).toContain('not valid JSON')
    expect(configProblem('goose', 'a: [1')).toContain('not valid YAML')
    expect(configProblem('goose', 'GOOSE_MODEL: x\n')).toBeNull()
    // these two take comments in their JSON
    expect(configProblem('opencode', '{ // mine\n}')).toBeNull()
    expect(configProblem('gemini', '{ // mine\n}')).toBeNull()
})

test('a dotfiles symlink still points at the file that gets the text', async () => {
    const real = join(home, 'dotfiles/claude.json')
    const path = providerConfigPath('claude', at)
    put(real, '{}')
    mkdirSync(dirname(path), { recursive: true })
    symlinkSync(real, path)
    await saveProviderConfig('claude', '{"a":1}', '{}', at)
    expect(lstatSync(path).isSymbolicLink()).toBe(true)
    expect(readFileSync(real, 'utf8')).toBe('{"a":1}')
})

test('a dotfiles symlink to a file not made yet is written through', async () => {
    const real = join(home, 'codex.toml')
    const path = providerConfigPath('codex', at)
    mkdirSync(dirname(path), { recursive: true })
    symlinkSync(real, path)
    await saveProviderConfig('codex', 'a = 1\n', null, at)
    expect(lstatSync(path).isSymbolicLink()).toBe(true)
    expect(readFileSync(real, 'utf8')).toBe('a = 1\n')
    expect(statSync(real).mode & 0o777).toBe(0o600)
})
