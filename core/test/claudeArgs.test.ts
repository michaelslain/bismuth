// The rules of a Claude session that are too long for one argument of its command line.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { agentSettingsDir, withinArgLimit } from '../src/claudeArgs'
import { hasManagedRulesOnly, managedFolder } from '../src/claudeSettings'
import { machineDenyPaths } from '../src/visibility'
import { tempDir } from './helpers'

const prior = process.env.BISMUTH_HOME
beforeEach(() => void (process.env.BISMUTH_HOME = tempDir('args-home-')))
afterEach(() => void (prior === undefined ? delete process.env.BISMUTH_HOME : (process.env.BISMUTH_HOME = prior)))

const rules = (n: number) => Array.from({ length: n }, (_, i) => `Read(//vault/a folder/a private note number ${i}.md)`)
const optionsWith = (n: number) => ({
    cwd: '/vault',
    managedSettings: { permissions: { deny: rules(n) } },
    sandbox: { enabled: true, filesystem: { denyRead: ['/vault/x'] } },
})
const made = (n: number, more = {}) => withinArgLimit({ ...optionsWith(n), ...more }, 'linux', () => false) as { settings?: unknown; managedSettings?: unknown; sandbox?: unknown; cwd: string }

describe('withinArgLimit', () => {
    test('leaves options that fit as they are, and all of them on macOS, where one argument has no such limit', () => {
        const few = optionsWith(20)
        expect(withinArgLimit(few, 'linux', () => false)).toBe(few)
        const many = optionsWith(3000)
        expect(withinArgLimit(many, 'darwin', () => false)).toBe(many)
        expect(existsSync(agentSettingsDir())).toBe(false)
    })

    test('puts every rule and the sandbox in one file that is the only settings option', () => {
        const { settings, ...rest } = made(3000, { settings: { env: { A: 'b' }, permissions: { deny: ['Read(//own)'] } } })
        expect(rest).toEqual({ cwd: '/vault' } as never)
        expect(JSON.parse(readFileSync(settings as string, 'utf8'))).toEqual({
            env: { A: 'b' }, permissions: { deny: ['Read(//own)', ...rules(3000)] }, sandbox: optionsWith(1).sandbox,
        })
    })

    test('does so for a sandbox that is too long by itself', () => {
        const sandbox = { enabled: true, filesystem: { denyRead: rules(3000) } }
        const { settings } = withinArgLimit({ sandbox }, 'linux', () => false) as { settings?: unknown }
        expect(JSON.parse(readFileSync(settings as string, 'utf8')).sandbox).toEqual(sandbox)
    })

    test('the file is the person\'s alone, closed to agents, and has its text back at each start', () => {
        const file = made(3000).settings as string
        expect([statSync(file).mode & 0o777, statSync(agentSettingsDir()).mode & 0o777]).toEqual([0o600, 0o700])
        expect(machineDenyPaths()).toContain(agentSettingsDir())
        const text = readFileSync(file, 'utf8')
        writeFileSync(file, '{}')
        expect(made(3000).settings).toBe(file)
        expect(readFileSync(file, 'utf8')).toBe(text)
        const elsewhere = join(tempDir('args-link-'), 'x.json')
        writeFileSync(elsewhere, text)
        rmSync(file)
        symlinkSync(elsewhere, file)
        made(3000)
        writeFileSync(elsewhere, '{}')
        expect(readFileSync(file, 'utf8')).toBe(text)
    })

    test('another set of rules gets a file of its own; one goes a month after it was last used, never one of this process', () => {
        const [first, second] = [made(3000), made(3001)].map(o => o.settings as string) as [string, string]
        expect(first).not.toBe(second)
        const [old, recent] = ['old.json', 'recent.json'].map(name => join(agentSettingsDir(), name)) as [string, string]
        for (const file of [old, recent]) writeFileSync(file, '{}')
        const longAgo = new Date(Date.now() - 40 * 24 * 3600 * 1000)
        for (const file of [old, first]) utimesSync(file, longAgo, longAgo)
        made(3001)
        expect(readdirSync(agentSettingsDir()).map(name => join(agentSettingsDir(), name)).sort()).toEqual([first, second, recent].sort())
    })

    test('on Windows, where the whole line is short, a file holds them sooner', () => {
        const on = (n: number) => withinArgLimit(optionsWith(n), 'win32', () => false) as unknown as { settings: unknown; managedSettings?: unknown; sandbox?: unknown }
        const few = on(20)
        expect(few).toEqual({ cwd: '/vault', settings: { permissions: { deny: rules(20) } }, sandbox: optionsWith(1).sandbox } as never)
        const { settings, managedSettings, sandbox } = on(200)
        expect([managedSettings, sandbox]).toEqual([undefined, undefined])
        expect(JSON.parse(readFileSync(settings as string, 'utf8')).permissions.deny).toEqual(rules(200))
        // nothing is hidden: nothing changes
        const none = { cwd: '/vault', settings: { env: {} } }
        expect(withinArgLimit(none, 'win32', () => false)).toBe(none)
        expect(managedFolder('win32')).toBe('C:\\Program Files\\ClaudeCode')
    })

    test('where an organisation has settings, the rules go where they count, in a file when they are many', () => {
        for (const platform of ['linux', 'darwin'] as const)
            expect(withinArgLimit({ ...optionsWith(3), settings: { env: { A: 'b' } } }, platform, () => true)).toEqual({
                cwd: '/vault', settings: { env: { A: 'b' }, permissions: { deny: rules(3) } }, sandbox: optionsWith(1).sandbox,
            } as never)
        const { settings } = withinArgLimit(optionsWith(3000), 'linux', () => true) as { settings?: unknown }
        expect(JSON.parse(readFileSync(settings as string, 'utf8')).permissions.deny).toEqual(rules(3000))
    })

    test('an organisation can have only its own rules count, on the computer or by the account', () => {
        const managed = tempDir('managed-')
        expect(hasManagedRulesOnly(managed)).toBe(false)
        writeFileSync(join(managed, 'managed-settings.json'), '{"allowManagedPermissionRulesOnly":true}')
        expect(hasManagedRulesOnly(managed)).toBe(true)
        // or by the account
        const config = process.env.CLAUDE_CONFIG_DIR
        process.env.CLAUDE_CONFIG_DIR = tempDir('config-')
        try {
            expect(hasManagedRulesOnly(tempDir('managed-'))).toBe(false)
            writeFileSync(join(process.env.CLAUDE_CONFIG_DIR, 'remote-settings.json'), '{ "allowManagedPermissionRulesOnly": true }')
            expect(hasManagedRulesOnly(tempDir('managed-'))).toBe(true)
        } finally {
            if (config === undefined) delete process.env.CLAUDE_CONFIG_DIR
            else process.env.CLAUDE_CONFIG_DIR = config
        }
    })
})
