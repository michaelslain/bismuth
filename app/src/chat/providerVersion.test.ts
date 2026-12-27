import { expect, test } from 'bun:test'
import type { ProviderStatus } from '../../../core/src/agentBackends/providerUpdates'
import { shortPath, versionNote, versionText } from './providerVersion'

const s = (o: Partial<ProviderStatus> = {}): ProviderStatus => ({
    id: 'claude', label: 'Claude Code', installed: true, version: '1.0.0', latest: '1.0.0',
    newer: false, updating: false, config: '', ...o,
})

test('the version names the newer one only when there is one', () => {
    expect(versionText(s())).toBe('1.0.0')
    expect(versionText(s({ latest: '1.1.0', newer: true }))).toBe('1.0.0 → 1.1.0')
    expect(versionText(s({ installed: false }))).toBe('not installed')
    expect(versionText(s({ version: null }))).toBe('unknown version')
})

test('the note tells newest from not checked', () => {
    expect(versionNote(s(), true)).toBe('the newest version')
    expect(versionNote(s({ latest: null }), true)).toBe('could not check for a newer version')
    expect(versionNote(s({ latest: null }), false)).toBe('checking for a newer version')
})

test('the home folder is written ~', () => {
    expect(shortPath('/Users/me/.claude/settings.json')).toBe('~/.claude/settings.json')
    expect(shortPath('/home/me/.codex/config.toml')).toBe('~/.codex/config.toml')
    expect(shortPath('C:\\Users\\me\\.codex\\config.toml')).toBe('~\\.codex\\config.toml')
    expect(shortPath('/etc/x')).toBe('/etc/x')
})
