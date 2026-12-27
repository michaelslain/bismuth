// What a hidden-notes session takes from the person's own Claude Code: the folders their settings close, where
// notes are kept, and whether this version holds folders in place by itself.
import { afterAll, afterEach, beforeEach, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { claudeHoldsFolders, claudeMemoryDir, closedByClaudeSettings, isFrom, type SettingSource } from '../src/claudeSettings'
import { buildDenyPaths, sessionAllowWrite } from '../src/visibility'
import { makeVault } from './helpers'
import { sweepTempDirs, tempDir } from './tempDirs'

afterAll(sweepTempDirs)
const before = process.env.CLAUDE_CONFIG_DIR
let config = ''
beforeEach(() => {
    process.env.CLAUDE_CONFIG_DIR = config = realpathSync(tempDir('claude-config-'))
})
afterEach(() => {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = before
})
const settings = (s: object) => writeFileSync(join(config, 'settings.json'), JSON.stringify(s))

test('a folder the person closed is not named as a write path, which would open it again', async () => {
    const vault = realpathSync(makeVault({ 'Work/in/s.md': '---\nvisibility: hidden\n---\n', 'N/s.md': '---\nvisibility: hidden\n---\n' }))
    const deny = await buildDenyPaths(vault, 'chat')
    const named = () => sessionAllowWrite(deny, vault, 'linux', { closed: closedByClaudeSettings(vault) })
    expect(named()).toContain(join(vault, 'Work/in'))
    for (const s of [
        { permissions: { deny: [`Read(/${vault}/Work/**)`] } },
        { permissions: { deny: ['Read(Work/**)'] } },
        { permissions: { deny: ['Read(./Work)', 'Bash(rm *)'] } },
        { sandbox: { filesystem: { denyRead: [`${vault}/Work`] } } },
        { sandbox: { filesystem: { denyRead: [`${vault}/W*`] } } },
    ]) {
        settings(s)
        expect(named().filter(p => p.startsWith(join(vault, 'Work'))), JSON.stringify(s)).toEqual([])
        expect(named(), JSON.stringify(s)).toContain(join(vault, 'N'))
    }
    settings({ permissions: { deny: ['Read(**/.env)', 3], allow: ['Read(Work)'] } })
    expect(named()).toContain(join(vault, 'Work/in'))
    writeFileSync(join(config, 'settings.json'), '{')
    expect(named()).toContain(join(vault, 'Work/in'))
    mkdirSync(join(vault, '.claude'))
    writeFileSync(join(vault, '.claude/settings.local.json'), JSON.stringify({ permissions: { deny: ['Read(/Work/**)'] } }))
    expect(named()).not.toContain(join(vault, 'Work'))
})

test('a rule holds for a vault opened through a link', async () => {
    const real = realpathSync(makeVault({ 'Work/in/s.md': '---\nvisibility: hidden\n---\n' }))
    const link = join(realpathSync(tempDir('claude-link-')), 'v')
    symlinkSync(real, link)
    const deny = await buildDenyPaths(link, 'chat')
    for (const rule of ['Read(Work/**)', `Read(/${link}/Work/**)`]) {
        settings({ permissions: { deny: [rule] } })
        expect(sessionAllowWrite(deny, link, 'linux', { closed: closedByClaudeSettings(link) }).filter(p => p.includes('Work')), rule).toEqual([])
    }
})

test('a rule on the whole disk or the whole vault leaves the folders in it named', async () => {
    const vault = realpathSync(makeVault({ 'N/s.md': '---\nvisibility: hidden\n---\n' }))
    const deny = await buildDenyPaths(vault, 'chat')
    for (const rule of ['/', '/**', '//**', '.', './', './**', '**', '**/*', '*']) {
        settings({ sandbox: { filesystem: { denyRead: [rule], allowRead: ['.'] } }, permissions: { deny: [`Read(${rule})`] } })
        expect(sessionAllowWrite(deny, vault, 'linux', { closed: closedByClaudeSettings(vault) }), rule).toContain(join(vault, 'N'))
    }
})

test('only the settings the session loads count', () => {
    const vault = realpathSync(makeVault({ '.claude/settings.local.json': JSON.stringify({ permissions: { deny: ['Read(Work/**)'] } }) }))
    settings({ permissions: { deny: ['Read(Home/**)'] } })
    const closed = (folder: string, ...sources: SettingSource[]) => closedByClaudeSettings(vault, sources)(join(vault, folder))
    expect([closed('Work', 'user'), closed('Work', 'local'), closed('Home', 'user'), closed('Home', 'project')]).toEqual([false, true, true, false])
    expect(closed('Home')).toBe(false)
})

test('glob characters in the folders above are read as they stand', () => {
    const real = join(realpathSync(makeVault({ 'Notes [work] @(a)/Work/a.md': '' })), 'Notes [work] @(a)')
    const link = join(realpathSync(tempDir('claude-link-')), 'ln')
    symlinkSync(real, link)
    for (const vault of [real, link])
        for (const rule of ['Work/**', `/${link}/Work/**`, `/${link}/W*`]) {
            settings({ permissions: { deny: [`Read(${rule})`] } })
            for (const root of [real, vault]) expect(closedByClaudeSettings(vault)(join(root, 'Work')), `${vault} ${rule} ${root}`).toBe(true)
        }
})

test('parentheses and exclamation marks in a rule are read as they stand', () => {
    const real = realpathSync(makeVault({ 'F@(a)x/a.md': '', 'Work/a.md': '' }))
    for (const name of ['Dropbox (Personal)', 'Yay!']) {
        const link = join(realpathSync(tempDir('claude-link-')), name)
        symlinkSync(real, link)
        settings({ permissions: { deny: ['Read(F@(a)x/**)'] }, sandbox: { filesystem: { denyRead: [`${link}/W*`] } } })
        for (const folder of ['F@(a)x', 'Work']) expect(closedByClaudeSettings(real)(join(real, folder)), `${name} ${folder}`).toBe(true)
    }
})

test('a rule on a folder around the vault leaves the folders in it named', async () => {
    const around = realpathSync(makeVault({ 'Notes [work]/private/s.md': '---\nvisibility: hidden\n---\n' }))
    const vault = join(around, 'Notes [work]')
    const deny = await buildDenyPaths(vault, 'chat')
    const named = () => sessionAllowWrite(deny, vault, 'linux', { closed: closedByClaudeSettings(vault) })
    settings({ sandbox: { filesystem: { denyRead: [`${around}/`], allowRead: ['.'] } } })
    expect(named()).toContain(join(vault, 'private'))
    settings({ permissions: { deny: ['Read(./private/**)'] } })
    expect(named()).not.toContain(join(vault, 'private'))
})

test('a version that holds the folders itself is given none', async () => {
    const vault = realpathSync(makeVault({ 'N/s.md': '---\nvisibility: hidden\n---\n' }))
    const list = sessionAllowWrite(await buildDenyPaths(vault, 'chat'), vault, 'linux', { held: true })
    expect(list).not.toContain(join(vault, 'N'))
    expect(list).toContain(join(vault, '.daemon'))
})

test('versions are compared by number, and one that cannot be told does not count', () => {
    for (const v of ['2.1.358 (Claude Code)', '2.1.1000', '2.2.0', '10.0.0']) expect(isFrom(v), v).toBe(true)
    for (const v of ['2.1.186 (Claude Code)', '2.0.999', '1.9.999', '', 'claude']) expect(isFrom(v), v).toBe(false)
    expect(claudeHoldsFolders(undefined)).toBe(false)
    expect(claudeHoldsFolders('/no/such/claude')).toBe(false)
})

;(process.platform === 'win32' ? test.skip : test)('the version is asked again when the program changes', () => {
    const bin = join(config, 'claude')
    const make = (v: string) => (writeFileSync(bin, `#!/bin/sh\necho '${v} (Claude Code)'\n`), chmodSync(bin, 0o755))
    make('2.1.99')
    expect(claudeHoldsFolders(bin)).toBe(false)
    make('2.1.400')
    expect(claudeHoldsFolders(bin)).toBe(true)
})

test('the folder for notes is the one the settings name', () => {
    expect(claudeMemoryDir()).toBeUndefined()
    settings({ autoMemoryDirectory: '~/mem' })
    expect(claudeMemoryDir()).toBe(join(homedir(), 'mem'))
    settings({ autoMemoryDirectory: 'mem' })
    expect(claudeMemoryDir()).toBeUndefined()
})
