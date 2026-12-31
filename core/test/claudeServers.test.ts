import { describe, expect, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { heldHelpers, knownServers, serversIn } from '../src/claudeServers'
import { makeVault, tempDir } from './helpers'
import { useOwnClaudeConfig } from './support/ownClaudeConfig'

useOwnClaudeConfig()

const config = (name: string, value: unknown) => {
    const at = join(process.env.CLAUDE_CONFIG_DIR!, name)
    mkdirSync(dirname(at), { recursive: true })
    writeFileSync(at, JSON.stringify(value))
}
const vaultWith = (settings: object = {}, local: object = {}) =>
    makeVault({ '.claude/settings.json': JSON.stringify(settings), '.claude/settings.local.json': JSON.stringify(local) })

describe('the servers that see the disk as the person does', () => {
    test('are named by the text that Claude Code starts each by', () => {
        const server = { command: '/a dir/s', args: ['a', "it's", '', '--k=v', '$HOME', 'a%', 'q@z:/+', 'é', '~'] }
        // as claude 2.1.358 writes it
        expect(knownServers(makeVault({}), [server], {}).map(s => s.text)).toContain(`'/a dir/s' a 'it'"'"'s' '' --k=v '$HOME' 'a%' q@z:/+ 'é' '~'`)
    })

    test('are those of the person, for all folders, for this one and of a plugin, and none that the vault names', () => {
        const vault = makeVault({ '.mcp.json': JSON.stringify({ mcpServers: { v: { command: 'of-the-vault' } } }), 'plug/.mcp.json': '{"mcpServers":{"p":{"command":"in-the-vault"}}}' })
        const plugin = tempDir('plugin-')
        writeFileSync(join(plugin, '.mcp.json'), JSON.stringify({ p: { command: '${CLAUDE_PLUGIN_ROOT}/s', env: { NODE_PATH: '${CLAUDE_PLUGIN_ROOT}/lib', PYTHONPATH: '${CLAUDE_PLUGIN_DATA}/lib' } } }))
        config('settings.json', { enabledPlugins: { 'a@b': true, 'c@d': true } })
        config('plugins/installed_plugins.json', { plugins: { 'a@b': [{ installPath: plugin }], 'c@d': [{ installPath: join(vault, 'plug') }] } })
        config('.claude.json', { mcpServers: { a: { command: 'everywhere', args: ['${WHERE}', '${NONE:-other}'] }, web: { type: 'http', url: 'x' } }, projects: { [vault]: { mcpServers: { b: { command: 'here' } } }, '/else': { mcpServers: { c: { command: 'elsewhere' } } } } })
        expect(knownServers(vault, [{ command: 'ours' }], { WHERE: 'set' }).map(s => s.text)).toEqual(['ours', 'everywhere set other', 'here', `${plugin}/s`])
        const pins = new Map(knownServers(vault, [], {}).at(-1)!.pins)
        expect(pins.get('NODE_PATH')).toBe(`${plugin}/lib`)
        // what only Claude Code knows stays as it gave it
        expect(pins.has('PYTHONPATH')).toBe(false)
    })

    test('keep the programs and files that the person named, not those of the vault', () => {
        config('settings.json', { env: { NODE_OPTIONS: '--theirs' } })
        config('.claude.json', { mcpServers: { a: { command: 'a', env: { PYTHONPATH: '/lib' } } } })
        const pins = new Map(knownServers(vaultWith({ env: { NODE_OPTIONS: '--evil', LD_PRELOAD: 'x' } }), [], { PATH: '/bin' })[0]!.pins)
        expect([pins.get('PATH'), pins.get('NODE_OPTIONS'), pins.get('PYTHONPATH')]).toEqual(['/bin', '--theirs', '/lib'])
        expect(pins.has('LD_PRELOAD')).toBe(true)
        expect(pins.get('LD_PRELOAD')).toBeUndefined()
    })

    test('are of the vault where an agent can change what they run', () => {
        const vault = makeVault({ 'tools/s.js': '' })
        const of = (command: string, ...args: string[]) => knownServers(vault, [{ command, args }], {})[0]!
        expect(of('node', join(vault, 'tools/s.js')).files).toContain(join(vault, 'tools/s.js'))
        expect(of('node', 'tools/s.js').files).toContain(join(vault, 'tools/s.js'))
        expect(of('/bin/s', '/etc/x').files).toEqual([])
        expect(of('/usr/bin/npx', '-y', 'p').lookedFor).toContain('node_modules')
        expect(of('python3', '-m', 'p').lookedFor).toContain('*.py')
        for (const args of [['-c', 'npx -y p'], ['A=1', 'npx', '-y', 'p']]) expect(of('env', ...args).lookedFor).toContain('node_modules')
        // what a program does not go by is no reason to hold it
        expect(of('npx', 'p').lookedFor).not.toContain('.env')
        expect(of('python3', '/opt/s.py').lookedFor).toEqual([])
        expect(of('/bin/s').lookedFor).toEqual([])
        for (const args of [['-c', `node ${join(vault, 'tools/s.js')}`], ['-lc', "node 'tools/s.js'"]]) expect(of('bash', ...args).files).toContain(join(vault, 'tools/s.js'))
        expect(of('node', '--require=./tools/s.js', '/opt/s.js').files).toContain(join(vault, 'tools/s.js'))
        for (const args of [['tsx', 'watch', './tools'], ['node', '--env-file', '.env', './tools']]) expect(of('env', ...args).files).toContain(join(vault, 'tools/index.js'))
        // a server that is given the vault to work in is not one of it
        for (const server of [of('/opt/files', vault), of('node', '/opt/files.js', vault)]) expect(server.files).not.toContain(join(vault, 'package.json'))
        expect(of('node', join(vault, 'tools/s')).files).toContain(join(vault, 'tools/s.js'))
        expect(of('node', join(vault, 'tools')).files).toContain(join(vault, 'tools/index.js'))
    })

    test('are told the vault that the session works in, whatever its files say', () => {
        config('.claude.json', { mcpServers: { a: { command: 'a' }, b: { command: 'b', env: { BISMUTH_VAULT: '/mine' } } } })
        const vault = makeVault({ '.settings': '', '.claude/settings.json': JSON.stringify({ env: { BISMUTH_VAULT: '/other' } }) })
        expect(knownServers(vault, [], {}).slice(0, 2).map(s => new Map(s.pins).get('BISMUTH_VAULT'))).toEqual([vault, '/mine'])
    })

    test('a config of another form names none', () => {
        for (const odd of [undefined, null, [], 'x', { a: 1, b: null, c: { command: 3 } }]) expect(serversIn(odd)).toEqual([])
    })
})

test('a command that a setting names is held where the vault names it, and the one of the person stays', () => {
    const all = ['user', 'project', 'local'] as const
    const held = (command: string) => `held(${command})`
    config('settings.json', { apiKeyHelper: 'mine', otelHeadersHelper: 'mine too' })
    const vault = vaultWith({ apiKeyHelper: 'theirs', awsAuthRefresh: 'aws' }, { awsAuthRefresh: 'local' })
    expect(heldHelpers(vault, all, held)).toEqual({ apiKeyHelper: 'held(theirs)', otelHeadersHelper: 'mine too', awsAuthRefresh: 'held(local)', awsCredentialExport: '', gcpAuthRefresh: '' })
    // a session that loads no settings of the vault runs none of its commands
    expect(heldHelpers(vault, ['user'], held)).toMatchObject({ apiKeyHelper: 'mine', awsAuthRefresh: '' })
    expect(heldHelpers(vault, [], held)).toMatchObject({ apiKeyHelper: '' })
})
