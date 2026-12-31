import { afterEach, beforeEach, describe, expect, spyOn } from 'bun:test'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { commands } from '../src/commands/settings'
import { outsideWritesFile } from '../../core/src/outsideWriteStore'
import { agentAskKey } from '../../core/src/ownerToken'
import { readRunRecords } from '../../core/src/runRegistry'
import { createServer } from '../../core/src/server'
import { settingsLocked } from '../../core/src/settingsGuard'
import { SECRET_SET } from '../../core/src/settingsKeyPlaces'
import { withKeys } from '../../core/src/settingsKeys'
import { trustCommand } from '../../core/src/statusBarTrust'
import { makeVault, tempDir } from '../../core/test/helpers'
import { test } from './cliHarness'

const HIDING = `folderVisibility:
  Secret: hidden
statusBar:
  - text: '{notes} notes'
  - run: 'echo hi'
`

const KEYS = ['BISMUTH_AGENT_CHANNEL', 'BISMUTH_MCP_CHANNEL', 'BISMUTH_TRUST_FILE'] as const
let saved: (string | undefined)[] = []
beforeEach(() => {
    saved = KEYS.map(k => process.env[k])
    for (const k of KEYS) delete process.env[k]
})
afterEach(() => {
    KEYS.forEach((k, i) => {
        if (saved[i] === undefined) delete process.env[k]
        else process.env[k] = saved[i]
    })
    rmSync(outsideWritesFile(), { force: true })
})

const vaultWith = (settings: string) => makeVault({ '.settings': settings, 'a.md': '# a\n', 'Secret/s.md': '# s\n' })
const read = (vault: string) => readFileSync(join(vault, '.settings'), 'utf8')

/** The command run in this process, with the env this test set: what it printed. The gate, which the binary
 *  asks first, is not in the way. */
async function run(name: string, vault: string, ...args: string[]): Promise<string> {
    const log = spyOn(console, 'log').mockImplementation(() => {})
    try {
        await commands[name]!.run([...args, '--vault', vault])
        return log.mock.calls.map(c => String(c[0])).join('\n')
    } finally {
        log.mockRestore()
    }
}

describe('an agent in a vault that hides notes', () => {
    test('sets, unsets and tightens, and is refused what would show a hidden note', async () => {
        process.env.BISMUTH_AGENT_CHANNEL = 'chat'
        const vault = vaultWith(HIDING)
        await run('settings set', vault, 'editor.lineHeight', '2')
        await run('folder-icon', vault, 'Secret', 'Star')
        await run('folder-visibility', vault, 'More', 'hidden')
        await run('settings unset', vault, 'editor.lineHeight')
        expect(read(vault)).toContain('Secret: Star')
        expect(read(vault)).toContain('More: hidden')
        expect(read(vault)).not.toContain('lineHeight')

        const before = read(vault)
        for (const [name, ...args] of [
            ['settings set', 'folderVisibility', '{}'],
            ['settings set', 'folderVisibility.Secret', 'chat-only'],
            ['settings set', 'chatVisibility.default', 'hiden'],
            ['settings unset', 'folderVisibility'],
            ['folder-visibility', 'Secret', '--clear'],
        ] as [string, ...string[]][])
            await expect(run(name, vault, ...args), args.join(' ')).rejects.toThrow('Refused:')
        expect(read(vault)).toBe(before)
    })

    test('reads the status bar, with the shell segment alone withheld', async () => {
        const vault = vaultWith(HIDING)
        process.env.BISMUTH_TRUST_FILE = join(tempDir('bismuth-trust-'), 'trusted.json')
        trustCommand(vault, 'echo hi')
        const texts = async (of = vault) => (JSON.parse(await run('settings status-bar', of)).segments as { text: string }[]).slice(0, 2).map(s => s.text)
        expect(await texts()).toEqual(['2 notes', 'hi'])
        process.env.BISMUTH_AGENT_CHANNEL = 'daemon'
        expect(await texts()).toEqual(['1 notes', 'withheld'])
        // an agent in a vault that hides nothing reads the shell segment too
        const open = vaultWith(HIDING.replace('  Secret: hidden\n', '  Gone: all\n'))
        trustCommand(open, 'echo hi')
        expect(await texts(open)).toEqual(['2 notes', 'hi'])
    })
})

test('the owner turns the lock on and off by command', async () => {
    const vault = vaultWith(HIDING)
    await run('settings set', vault, 'agents.lockSettings', 'true')
    writeFileSync(join(vault, '.settings'), HIDING)
    expect(settingsLocked(vault)).toBe(true)
    // the file says nothing of the lock, or says false already
    await run('settings set', vault, 'agents.lockSettings', 'false')
    expect(settingsLocked(vault)).toBe(false)
    await run('settings set', vault, 'agents.lockSettings', 'true')
    await run('settings unset', vault, 'agents.lockSettings')
    expect(settingsLocked(vault)).toBe(false)
})

test('unset drops the lock only where it took the lock out of the file', async () => {
    const vault = vaultWith(HIDING)
    await run('settings set', vault, 'agents.lockSettings', 'true')
    writeFileSync(join(vault, '.settings'), HIDING)
    await run('settings unset', vault, 'agents.lockSettings')
    expect(settingsLocked(vault)).toBe(true)
})

/** `bismuth <args>` as a chat's sandboxed shell runs it, asking the app through `ask` when there is one. */
async function sandboxed(vault: string, ask: string | undefined, ...args: string[]) {
    const env: Record<string, string | undefined> = { ...process.env, BISMUTH_AGENT_CHANNEL: 'chat', SANDBOX_RUNTIME: '1', BISMUTH_ASK_FILE: ask, FORCE_COLOR: undefined }
    for (const k of ['BISMUTH_API', 'BISMUTH_AGENT_KEY', 'CLAUDE_RELAY_URL', 'HTTP_PROXY', 'http_proxy']) delete env[k]
    const proc = Bun.spawn(['bun', 'run', join(import.meta.dir, '../src/index.ts'), ...args, '--vault', vault], { stdout: 'pipe', stderr: 'pipe', env })
    const [outText, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
    return { code, outText, err }
}

// The vault here hides nothing: with one that does, the gate refuses these commands to an agent until it
// classes them as ones that filter themselves (visibilityCliGate.ts).
describe('a sandboxed shell', () => {
    test('has the app write the setting, and hears its refusal', async () => {
        const vault = makeVault({ '.settings': 'editor:\n  lineHeight: 2\n' })
        const server = createServer({ vault, port: 0 })
        const ask = join(tempDir('bismuth-ask-'), 'ask.json')
        try {
            const token = readRunRecords().find(r => r.vault === vault)!.token!
            writeFileSync(ask, JSON.stringify({ api: `http://localhost:${server.port}`, key: agentAskKey(token) }))
            const refused = await sandboxed(vault, ask, 'settings', 'set', 'agents.fullAuto', 'true')
            expect(refused.code).toBe(1)
            expect(refused.err).toContain('only the person can turn agents.fullAuto on')
            // the folder rule comes last: from then on the vault hides something, and the gate is in the way
            for (const args of [
                ['settings', 'set', 'appearance.theme', 'paper'],
                ['settings', 'unset', 'editor.lineHeight'],
                ['folder-icon', 'Notes', 'Star'],
                ['folder-visibility', 'Notes', 'chat-only'],
            ]) {
                const r = await sandboxed(vault, ask, ...args)
                expect(r.err, args.join(' ')).toBe('')
                expect(r.code).toBe(0)
            }
            expect(read(vault)).toContain('theme: paper')
            expect(read(vault)).toContain('Notes: Star')
            expect(read(vault)).toContain('Notes: chat-only')
            expect(read(vault)).not.toContain('lineHeight')
        } finally {
            server.stop(true)
        }
    }, 60_000)

    test('has the app set the theme of one file, and switch on a mod that reads notes where none are hidden', async () => {
        const vault = makeVault({
            '.settings': 'editor:\n  lineHeight: 2\n',
            'budget.sheet': '',
            '.mods/tally/mod.json': JSON.stringify({ id: 'tally', name: 'T', description: 'd', version: '1.0.0', entry: 'main.js', permissions: ['notes:read'], adds: {} }),
            '.mods/tally/main.js': 'x',
        })
        const server = createServer({ vault, port: 0 })
        const ask = join(tempDir('bismuth-ask-'), 'ask.json')
        try {
            const token = readRunRecords().find(r => r.vault === vault)!.token!
            writeFileSync(ask, JSON.stringify({ api: `http://localhost:${server.port}`, key: agentAskKey(token) }))
            for (const args of [
                ['theme', 'use', 'cathode', '--file', 'budget.sheet'],
                ['mod', 'enable', 'tally'],
            ]) {
                const r = await sandboxed(vault, ask, ...args)
                expect(r.err, args.join(' ')).toBe('')
                expect(r.code).toBe(0)
            }
            expect(read(vault)).toContain('budget.sheet: cathode')
            expect(read(vault)).toContain('tally: true')
        } finally {
            server.stop(true)
        }
    }, 60_000)

    test('with no app to ask is told to use bismuth_cli, and writes nothing', async () => {
        const vault = makeVault({ '.settings': 'editor:\n  lineHeight: 2\n' })
        const r = await sandboxed(vault, undefined, 'settings', 'set', 'appearance.theme', 'paper')
        expect(r.code).toBe(1)
        expect(r.err).toContain('bismuth_cli')
        expect(read(vault)).toBe('editor:\n  lineHeight: 2\n')
    })
})

describe('the keys in the settings', () => {
    const KEYED = `localModel:
  apiKey: sk-one
chat:
  opencodeServers:
    - {id: local-a, name: A, url: "http://a:1", apiKey: sk-a}
`
    const SHOWS: [string, ...string[]][] = [
        ['settings get'],
        ['settings get', 'localModel'],
        ['settings get', 'localModel.apiKey'],
        ['settings get', 'chat.opencodeServers.0.apiKey'],
        ['settings find', 'apiKey'],
    ]

    test('are shown only as set, to the person too', async () => {
        const vault = vaultWith(KEYED)
        for (const channel of [undefined, 'chat', 'daemon']) {
            if (channel) process.env.BISMUTH_AGENT_CHANNEL = channel
            for (const [name, ...args] of SHOWS) {
                const told = await run(name, vault, ...args)
                expect(told, args.join(' ')).not.toContain('sk-')
                expect(told, args.join(' ')).toContain(SECRET_SET)
            }
        }
    })

    test('stay when an agent sets a section to what it read, with one thing changed', async () => {
        process.env.BISMUTH_AGENT_CHANNEL = 'chat'
        const vault = vaultWith(KEYED)
        const local = JSON.parse(await run('settings get', vault, 'localModel', '--json'))
        await run('settings set', vault, 'localModel', JSON.stringify({ ...local, model: 'm' }))
        const servers = JSON.parse(await run('settings get', vault, 'chat.opencodeServers', '--json'))
        await run('settings set', vault, 'chat.opencodeServers', JSON.stringify([{ ...servers[0], name: 'B' }]))
        expect(read(vault)).toContain('model: m')
        expect(withKeys(vault, Bun.YAML.parse(read(vault)) as object).data).toMatchObject({ localModel: { apiKey: 'sk-one' }, chat: { opencodeServers: [{ apiKey: 'sk-a' }] } })
    })
})
