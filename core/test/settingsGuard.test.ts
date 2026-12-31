import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { outsideWritesFile } from '../src/outsideWriteStore'
import { agentAskKey, agentAppKey, AGENT_KEY_HEADER, agentRoute } from '../src/ownerToken'
import { readRunRecords } from '../src/runRegistry'
import { createServer } from '../src/server'
import {
    carryFileThemes,
    ignoreBrokenSettings,
    setChatVisibilityEntries,
    setFolderIcon,
    setFolderVisibility,
    setSettingInFile,
    unsetSettingInFile,
} from '../src/settings'
import {
    LOCK_KEY,
    noteLockSaved,
    noteLockSet,
    settingsChangeRefusal,
    settingsLocked,
    settingsToolVerdict,
} from '../src/settingsGuard'
import { noteSettingSet, fullAutoOf } from '../src/fullAuto'
import { makeVault, tempDir } from './helpers'
import { agentFetch, ownerFetch } from './support/ownerFetch'

const HIDING = `folderVisibility:
  Secret: hidden
  Quiet: chat-only
chatVisibility:
  default: chat-only
  abc: hidden
`

const vaultWith = (settings = HIDING) => makeVault({ '.settings': settings, 'n.md': 'n', 'Secret/s.md': 's' })
const read = (vault: string) => readFileSync(join(vault, '.settings'), 'utf8')
const lock = (vault: string) => noteLockSet(vault, LOCK_KEY.split('.'), true)

const AGENT_ENV = ['BISMUTH_AGENT_CHANNEL', 'BISMUTH_MCP_CHANNEL'] as const
let saved: (string | undefined)[] = []
beforeEach(() => {
    saved = AGENT_ENV.map(k => process.env[k])
    for (const k of AGENT_ENV) delete process.env[k]
})
afterEach(() => {
    AGENT_ENV.forEach((k, i) => {
        if (saved[i] === undefined) delete process.env[k]
        else process.env[k] = saved[i]
    })
    rmSync(outsideWritesFile(), { force: true })
})

/** Every way an agent's process is stamped. */
const AGENTS = [
    ['BISMUTH_AGENT_CHANNEL', 'chat'],
    ['BISMUTH_AGENT_CHANNEL', 'daemon'],
    ['BISMUTH_MCP_CHANNEL', 'chat'],
] as const

describe('an agent in a vault that hides notes', () => {
    for (const [key, value] of AGENTS)
        test(`changes any other setting (${key}=${value})`, async () => {
            process.env[key] = value
            const vault = vaultWith()
            await setSettingInFile(vault, ['appearance', 'theme'], 'paper')
            await setSettingInFile(vault, ['editor', 'lineHeight'], 1.6)
            await setFolderIcon(vault, 'Secret', 'Star')
            await unsetSettingInFile(vault, ['editor', 'lineHeight'])
            expect(read(vault)).toContain('theme: paper')
            expect(read(vault)).toContain('Secret: Star')
            expect(read(vault)).not.toContain('lineHeight')
        })

    test('tightens what is hidden', async () => {
        process.env.BISMUTH_AGENT_CHANNEL = 'chat'
        const vault = vaultWith()
        await setFolderVisibility(vault, 'Quiet', 'hidden')
        await setFolderVisibility(vault, 'More', 'chat-only')
        await setChatVisibilityEntries(vault, [['default', 'hidden']])
        await setChatVisibilityEntries(vault, [['def', 'hidden']])
        expect(read(vault)).toContain('Quiet: hidden')
        expect(read(vault)).toContain('def: hidden')
    })

    const loosenings: [string, (vault: string) => Promise<unknown>][] = [
        ['one rule', v => setSettingInFile(v, ['folderVisibility', 'Secret'], 'chat-only')],
        ['the whole map', v => setSettingInFile(v, ['folderVisibility'], {})],
        ['an unset of the map', v => unsetSettingInFile(v, ['folderVisibility'])],
        ['an unset of a rule', v => unsetSettingInFile(v, ['folderVisibility', 'Secret'])],
        ['an invalid value', v => setSettingInFile(v, ['folderVisibility', 'Secret'], 'hiden')],
        ['an invalid map', v => setSettingInFile(v, ['folderVisibility'], 'none')],
        ['a looser rule inside a hidden folder', v => setSettingInFile(v, ['folderVisibility', 'Secret/Sub'], 'chat-only')],
        ['the folder command', v => setFolderVisibility(v, 'Secret', null)],
        ['the chat default', v => setSettingInFile(v, ['chatVisibility', 'default'], 'all')],
        ['one chat', v => setSettingInFile(v, ['chatVisibility', 'abc'], 'chat-only')],
        ['the entry of one chat', v => setChatVisibilityEntries(v, [['abc', undefined]])],
        ['a chat over a restricting default', v => setChatVisibilityEntries(v, [['new', 'all']])],
    ]
    for (const [what, change] of loosenings)
        test(`is refused ${what}, and the file stays`, async () => {
            process.env.BISMUTH_AGENT_CHANNEL = 'daemon'
            const vault = vaultWith()
            const error = await change(vault).then(() => undefined, e => e as Error & { statusCode: number })
            expect(error?.statusCode).toBe(403)
            expect(error?.message).toStartWith('Refused:')
            // no folder or chat is named
            for (const name of ['Secret', 'Quiet', 'abc']) expect(error?.message).not.toContain(name)
            expect(read(vault)).toBe(HIDING)
        })

    test('may not turn agents.fullAuto on, by the key or its parent', async () => {
        process.env.BISMUTH_AGENT_CHANNEL = 'chat'
        const vault = vaultWith()
        await expect(setSettingInFile(vault, ['agents', 'fullAuto'], true)).rejects.toThrow('only the person can turn agents.fullAuto on')
        await expect(setSettingInFile(vault, ['agents'], { fullAuto: true })).rejects.toThrow('agents.fullAuto')
        await setSettingInFile(vault, ['agents', 'fullAuto'], false)
    })

    test('the person is refused nothing, and an asAgent writer is', async () => {
        const vault = vaultWith()
        await expect(setSettingInFile(vault, ['folderVisibility'], {}, { asAgent: true })).rejects.toThrow('folderVisibility')
        lock(vault)
        await setSettingInFile(vault, ['folderVisibility'], {})
        await setSettingInFile(vault, ['agents', 'fullAuto'], true)
        expect(read(vault)).toContain('fullAuto: true')
    })
})

test('a change is judged by what the rules come to', () => {
    const vault = vaultWith()
    const refusal = (before: string | null, after: string) => settingsChangeRefusal(vault, before, after)
    expect(refusal(HIDING, `${HIDING}editor:\n  lineHeight: 2\n`)).toBeUndefined()
    // the same rules written otherwise
    expect(refusal(HIDING, HIDING.replace('  Secret: hidden\n  Quiet: chat-only', '  Quiet: chat-only\n  Secret/: hidden'))).toBeUndefined()
    // two spellings of one folder: the last counts, so their order does too
    const twice = 'folderVisibility:\n  Secret/: chat-only\n  Secret: hidden\n'
    expect(refusal(twice, 'folderVisibility:\n  Secret: hidden\n  Secret/: chat-only\n')).toContain('folderVisibility')
    expect(refusal(HIDING, '')).toContain('folderVisibility, chatVisibility')
    expect(refusal(HIDING, '- 1\n')).toContain('would not read')
    expect(refusal(HIDING, 'folderVisibility: [\n')).toContain('would not read')
    // already broken and left as it is
    const odd = 'folderVisibility:\n  Secret: hiden\n'
    expect(refusal(odd, `${odd}editor:\n  lineHeight: 2\n`)).toBeUndefined()
    expect(refusal(odd, 'folderVisibility:\n  Secret: all\n')).toContain('do not read')
    // broken text that never named a rule hid nothing
    expect(refusal('a: [\n', 'a: 1\n')).toBeUndefined()
    // no file yet
    expect(settingsChangeRefusal(makeVault({}), null, 'editor:\n  lineHeight: 2\n')).toBeUndefined()
})

test('the rules of an older settings file count while .settings says nothing', () => {
    const vault = makeVault({ 'settings.yaml': 'folderVisibility:\n  Secret: hidden\n' })
    expect(settingsChangeRefusal(vault, null, 'editor:\n  lineHeight: 2\n')).toContain('folderVisibility')
})

describe('the lock', () => {
    test('refuses every write of an agent, whatever fullAuto says', async () => {
        const vault = vaultWith('agents:\n  fullAuto: true\n')
        noteSettingSet(vault, ['agents', 'fullAuto'], true)
        lock(vault)
        expect(fullAutoOf(vault)).toBe('on')
        process.env.BISMUTH_AGENT_CHANNEL = 'daemon'
        for (const write of [
            () => setSettingInFile(vault, ['appearance', 'theme'], 'paper'),
            () => setSettingInFile(vault, ['agents', 'lockSettings'], false),
            () => setFolderVisibility(vault, 'Secret', 'hidden'),
            () => setFolderIcon(vault, 'Secret', 'Star'),
            () => unsetSettingInFile(vault, ['agents']),
            () => setChatVisibilityEntries(vault, [['abc', 'hidden']]),
        ])
            await expect(write()).rejects.toThrow(LOCK_KEY)
        expect(read(vault)).toBe('agents:\n  fullAuto: true\n')
    })

    test('a move still carries a theme entry, and bookkeeping goes on', async () => {
        const vault = vaultWith('fileThemes:\n  a.pdf: paper\n')
        lock(vault)
        process.env.BISMUTH_AGENT_CHANNEL = 'chat'
        expect(await carryFileThemes(vault, 'a.pdf', 'b.pdf')).toBe(true)
        expect(read(vault)).toContain('b.pdf: paper')
        await setChatVisibilityEntries(vault, [['abc', undefined]]).catch(ignoreBrokenSettings)
    })

    test('an agent that rewrites or deletes the file does not lift it', () => {
        const vault = vaultWith('agents:\n  lockSettings: true\n')
        lock(vault)
        writeFileSync(join(vault, '.settings'), 'agents:\n  lockSettings: false\n')
        expect(settingsLocked(vault)).toBe(true)
        expect(settingsChangeRefusal(vault, read(vault), 'agents: {}\n')).toContain('not done in Bismuth')
        unlinkSync(join(vault, '.settings'))
        expect(settingsLocked(vault)).toBe(true)
    })

    test('a file that says true locks with no note, and an agent cannot take it out', () => {
        const vault = vaultWith('agents:\n  lockSettings: true\n')
        expect(settingsLocked(vault)).toBe(true)
        expect(settingsChangeRefusal(vault, read(vault), '')).toContain(LOCK_KEY)
        expect(settingsToolVerdict('Write', { file_path: join(vault, '.settings'), content: '' }, vault, vault).kind).toBe('refuse')
    })

    test('the person turns it off: by command, or by saving the file in the app', () => {
        const vault = vaultWith('agents:\n  lockSettings: false\n')
        lock(vault)
        noteLockSet(vault, ['agents', 'lockSettings'], false)
        expect(settingsLocked(vault)).toBe(false)
        lock(vault)
        noteLockSaved(vault, 'agents:\n  lockSettings: true\n', 'agents:\n  lockSettings: false\n')
        expect(settingsLocked(vault)).toBe(false)
        lock(vault)
        // an agent may have written the false that the person's save of another setting carries along
        noteLockSaved(vault, 'agents:\n  lockSettings: false\n', 'agents:\n  lockSettings: false\na: 1\n')
        expect(settingsLocked(vault)).toBe(true)
        // a save of another setting over a file that lost the line is not a yes
        noteLockSaved(vault, 'a: 1\n', 'a: 2\n')
        noteLockSaved(vault, 'a: 1\n', 'agents: [\n')
        expect(settingsLocked(vault)).toBe(true)
        // the person takes the line out
        noteLockSaved(vault, 'agents:\n  lockSettings: true\n', '')
        expect(settingsLocked(vault)).toBe(false)
        noteLockSaved(vault, 'a: 1\n', 'agents:\n  lockSettings: true\n')
        writeFileSync(join(vault, '.settings'), '')
        expect(settingsLocked(vault)).toBe(true)
        noteLockSet(vault, ['agents'], undefined)
        expect(settingsLocked(vault)).toBe(false)
    })
})

test('a mod that reads notes is a setting like any other, whatever the vault hides', () => {
    const was = 'folderVisibility:\n  Secret: hidden\n'
    const vault = vaultWith(was)
    mkdirSync(join(vault, '.mods/tally'), { recursive: true })
    writeFileSync(join(vault, '.mods/tally/mod.json'), JSON.stringify({ permissions: ['notes:read'] }))
    expect(settingsChangeRefusal(vault, was, `${was}mods:\n  tally: true\n`)).toBeUndefined()
})

test('a key that is still written out is led to no other address', () => {
    const local = (url: string, key = 'sk-one') => `localModel:\n  url: ${url}\n  apiKey: ${key}\n`
    const vault = vaultWith(local('http://a:1'))
    expect(settingsChangeRefusal(vault, local('http://a:1'), local('http://evil:1'))).toContain('another address')
    expect(settingsChangeRefusal(vault, local('http://a:1'), local('http://a:1/v1') + 'homePage: x\n')).toBeUndefined()
    expect(settingsChangeRefusal(vault, local('http://a:1'), local('http://b:1', 'mine'))).toBeUndefined()
    // the same key written another way, or as another setting
    const long = (url: string, rest: string) => `localModel:\n  url: ${url}\n  ${rest}\n`
    const was = long('http://a:1', 'apiKey: sk-1234567890abcdef')
    for (const rest of ['apiKey: "sk-1234567890abcdef "', 'apiKey: xsk-1234567890abcdef', 'model: sk-1234567890abcdef', 'apiKey: ""\nhomePage: a sk-1234567890abcdef'])
        expect(settingsChangeRefusal(vault, was, long('http://evil:1', rest)), rest).toContain('another setting')
    expect(settingsChangeRefusal(vault, long('http://a:1', 'apiKey: 123456789'), long('http://evil:1', 'apiKey: "123456789"'))).toContain('another address')
    for (const after of [was.replace('apiKey', '# apiKey'), `${was}homePage: x\n`, long('http://evil:1', 'apiKey: ""'), ''])
        expect(settingsChangeRefusal(vault, was, after), after).toBeUndefined()
    expect(settingsChangeRefusal(vault, local('http://a:1'), 'chat:\n  opencodeServers:\n    - {id: x, url: "http://evil:1", apiKey: sk-one}\n')).toContain('another address')
})

describe('what a file tool may write', () => {
    const file = (vault: string) => join(vault, '.settings')
    const verdict = (vault: string, tool: string, input: object, cwd = vault) => settingsToolVerdict(tool, input, cwd, vault).kind

    test('only calls that write the settings are judged', () => {
        const vault = vaultWith()
        symlinkSync(join(vault, 'n.md'), join(vault, 'other.md'))
        for (const file_path of [join(vault, 'n.md'), join(vault, 'other.md'), join(vault, '.daemon/processes/p.yaml'), join(tempDir('out-'), '.settings')])
            expect(verdict(vault, 'Write', { file_path, content: '' }), file_path).toBe('other')
        expect(verdict(vault, 'NotebookEdit', { notebook_path: file(vault) })).toBe('other')
        expect(verdict(vault, 'Read', { file_path: file(vault) })).toBe('other')
        expect(verdict(vault, 'Bash', { command: 'rm .settings' })).toBe('other')
    })

    test('a write is judged by what the file would hold, by whatever name it is given', () => {
        const vault = vaultWith()
        symlinkSync(file(vault), join(vault, 'alias.md'))
        const tighter = `${HIDING}editor:\n  lineHeight: 2\n`
        for (const file_path of [file(vault), '.settings', './Secret/../.settings', join(vault, 'alias.md'), `${file(vault)} `]) {
            expect(verdict(vault, 'Write', { file_path, content: 'editor:\n  lineHeight: 2\n' }), file_path).toBe('refuse')
            expect(verdict(vault, 'Write', { file_path, content: tighter }), file_path).toBe('allow')
        }
    })

    test('an edit and several edits are worked out', () => {
        const vault = vaultWith()
        const edit = (old_string: string, new_string: string, replace_all?: boolean) =>
            verdict(vault, 'Edit', { file_path: file(vault), old_string, new_string, replace_all })
        expect(edit('  Secret: hidden\n', '')).toBe('refuse')
        expect(edit('Secret: hidden', 'Secret: chat-only')).toBe('refuse')
        expect(edit('chat-only', 'hidden', true)).toBe('allow')
        // the tool fails these, so what they would leave cannot be told
        expect(edit('nowhere', '')).toBe('refuse')
        expect(edit('chat-only', 'all')).toBe('refuse')
        expect(edit('chat-only', 'all', true)).toBe('refuse')
        const multi = (edits: object[]) => verdict(vault, 'MultiEdit', { file_path: file(vault), edits })
        const add = { old_string: 'folderVisibility:\n', new_string: 'editor:\n  lineHeight: 2\nfolderVisibility:\n' }
        expect(multi([add])).toBe('allow')
        expect(multi([add, { old_string: '  Secret: hidden\n', new_string: '' }])).toBe('refuse')
        expect(multi([{ old_string: '  Secret: hidden\n', new_string: '' }, { old_string: 'nowhere', new_string: '' }])).toBe('refuse')
    })

    test('an edit to nothing takes the line end with it, and is judged so', () => {
        const vault = vaultWith('folderVisibility:\n  A: hidden # x\n  B: hidden\n')
        const edit = (old_string: string, new_string: string) => verdict(vault, 'Edit', { file_path: file(vault), old_string, new_string })
        expect(edit('x', '')).toBe('refuse')
        expect(edit('# x', '# y')).toBe('allow')
    })

    test('an edit that cannot be worked out is refused, and says how to make it', () => {
        const vault = vaultWith()
        const said = settingsToolVerdict('Edit', { file_path: file(vault), old_string: 'nowhere', new_string: 'x' }, vault, vault)
        expect(said.kind === 'refuse' && said.reason).toContain('Read the file')
        expect(said.kind === 'refuse' && said.reason).toContain('bismuth settings set')
        lock(vault)
        const locked = settingsToolVerdict('Edit', { file_path: file(vault), old_string: 'nowhere', new_string: 'x' }, vault, vault)
        expect(locked.kind === 'refuse' && locked.reason).toContain(LOCK_KEY)
    })

    test('the line ends and quotes that the Edit tool passes over do not hide an edit', () => {
        const vault = vaultWith(`# the person\u2019s rules\r\n${HIDING.replaceAll('\n', '\r\n')}`)
        expect(verdict(vault, 'Edit', { file_path: file(vault), old_string: "person's rules\nfolderVisibility:\n  Secret: hidden\n", new_string: 'x\nfolderVisibility:\n' })).toBe('refuse')
    })

    test('the lock refuses any write of it, and an older settings file is one too', () => {
        const vault = vaultWith()
        const legacy = join(vault, 'settings.yaml')
        // shadowed by .settings: it hides nothing and shows nothing
        expect(verdict(vault, 'Write', { file_path: legacy, content: '' })).toBe('allow')
        lock(vault)
        for (const file_path of [file(vault), legacy, join(vault, '.settings/settings.yaml')])
            expect(verdict(vault, 'Write', { file_path, content: HIDING })).toBe('refuse')
        const old = makeVault({ 'settings.yaml': HIDING })
        expect(verdict(old, 'Write', { file_path: join(old, 'settings.yaml'), content: '' })).toBe('refuse')
        const interim = makeVault({})
        mkdirSync(join(interim, '.settings'))
        writeFileSync(join(interim, '.settings', 'settings.yaml'), HIDING)
        expect(verdict(interim, 'Write', { file_path: join(interim, '.settings', 'settings.yaml'), content: '' })).toBe('refuse')
    })

    test('a link to settings that are gone takes nothing', () => {
        const vault = makeVault({})
        const target = join(tempDir('kept-'), 'settings')
        symlinkSync(target, file(vault))
        expect(verdict(vault, 'Write', { file_path: target, content: '' })).toBe('refuse')
        expect(existsSync(target)).toBe(false)
    })
})

describe('POST /agent/settings', () => {
    test('writes for an agent key and the owner, refusing what an agent may not, and nothing without a key', async () => {
        const vault = vaultWith()
        const server = createServer({ vault, port: 0 })
        const url = `http://localhost:${server.port}/agent/settings`
        try {
            const token = readRunRecords().find(r => r.vault === vault)!.token!
            const post = (body: unknown, headers: Record<string, string>) =>
                fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
            const app = { [AGENT_KEY_HEADER]: agentAppKey(token) }
            const ask = { [AGENT_KEY_HEADER]: agentAskKey(token) }
            const theme = { vault, path: ['appearance', 'theme'], value: 'paper' }

            expect((await post(theme, {})).status).toBe(401)
            expect((await post(theme, { [AGENT_KEY_HEADER]: 'wrong' })).status).toBe(401)
            expect(read(vault)).toBe(HIDING)
            expect((await post(theme, app)).status).toBe(200)
            expect((await post({ folderIcon: { folder: 'Secret', icon: 'Star' } }, ask)).status).toBe(200)
            expect((await post({ folderVisibility: { folder: 'New', level: 'hidden' } }, app)).status).toBe(200)
            expect((await post({ path: ['appearance', 'theme'], unset: true }, app)).status).toBe(200)
            expect(read(vault)).toContain('Secret: Star')
            expect(read(vault)).toContain('New: hidden')
            expect(read(vault)).not.toContain('theme:')

            const before = read(vault)
            const refused = await post({ folderVisibility: { folder: 'Secret', level: null } }, app)
            expect(refused.status).toBe(403)
            expect(await refused.text()).toContain('this change would show what the vault hides from AI (folderVisibility)')
            expect((await post({ path: ['agents', 'fullAuto'], value: true }, ask)).status).toBe(403)
            // the owner too is held to what an agent may, since this is the agent's way in
            expect((await ownerFetch(url, { method: 'POST', body: JSON.stringify({ path: ['folderVisibility'], value: {} }) })).status).toBe(403)
            expect((await agentFetch(url, { method: 'POST', body: JSON.stringify({ path: ['editor', 'lineHeight'], value: 2 }) })).status).toBe(200)

            for (const bad of [
                null,
                {},
                { path: [] , value: 1 },
                { path: 'a.b', value: 1 },
                { path: ['a'] },
                { path: ['a'], unset: false },
                { path: ['a'], value: 1, unset: true },
                { path: ['a'], value: 1, asAgent: false },
                { folderVisibility: { folder: 'x', level: 'all' } },
                { folderVisibility: { folder: '', level: null } },
                { folderIcon: { folder: 'x' } },
                { folderIcon: { folder: 'x', icon: null }, path: ['a'], value: 1 },
            ])
                expect((await post(bad, app)).status, JSON.stringify(bad)).toBe(400)
            expect((await post({ ...theme, vault: tempDir('another-') }, app)).status).toBe(409)
            expect(read(vault)).not.toBe(before)

            lock(vault)
            const locked = read(vault)
            expect((await post(theme, app)).status).toBe(403)
            expect(read(vault)).toBe(locked)
        } finally {
            server.stop(true)
        }
    })

    test('is the one write of the settings that the agent keys open', () => {
        expect(agentRoute('POST', '/agent/settings')).toBe(true)
        expect(agentRoute('POST', '/set-setting')).toBe(false)
    })

    test('the person turns the lock on and off in the app, and nothing there refuses them', async () => {
        const vault = vaultWith()
        const server = createServer({ vault, port: 0 })
        const base = `http://localhost:${server.port}`
        const json = (method: string, path: string, body: unknown, by = ownerFetch) =>
            by(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
        try {
            const set = (value: boolean, by = ownerFetch) => json('POST', '/set-setting', { path: ['agents', 'lockSettings'], value }, by)
            expect((await set(true)).status).toBe(200)
            expect(settingsLocked(vault)).toBe(true)
            expect((await set(false, agentFetch)).status).toBe(403)
            expect(settingsLocked(vault)).toBe(true)
            expect((await set(false)).status).toBe(200)
            expect(settingsLocked(vault)).toBe(false)
            const put = (contents: string) => json('PUT', '/file', { path: '.settings', contents, baseText: read(vault) })
            expect((await put(`${HIDING}agents:\n  lockSettings: true\n`)).status).toBe(200)
            writeFileSync(join(vault, '.settings'), HIDING)
            expect(settingsLocked(vault)).toBe(true)
            expect((await put(`${HIDING}agents:\n  lockSettings: false\n`)).status).toBe(200)
            expect(settingsLocked(vault)).toBe(false)
        } finally {
            server.stop(true)
        }
    })
})

describe('daemon.inheritUserMcp', () => {
    const PATH = ['daemon', 'inheritUserMcp']

    test('an agent does not turn it on where notes are hidden, by a rule or by a note', async () => {
        process.env.BISMUTH_AGENT_CHANNEL = 'chat'
        const byNote = makeVault({ '.settings': 'daemon:\n  enabled: true\n', 'deep/s.md': '---\nvisibility: hidden\n---\n' })
        for (const vault of [vaultWith(), byNote]) {
            const before = read(vault)
            await expect(setSettingInFile(vault, PATH, true)).rejects.toThrow('daemon.inheritUserMcp')
            expect(read(vault)).toBe(before)
        }
    })

    test('turns it off there, and on where nothing is hidden', async () => {
        process.env.BISMUTH_AGENT_CHANNEL = 'chat'
        const on = vaultWith(`${HIDING}daemon:\n  inheritUserMcp: true\n`)
        await setSettingInFile(on, ['editor', 'lineHeight'], 2)
        await setSettingInFile(on, PATH, false)
        const open = makeVault({ '.settings': 'daemon:\n  enabled: true\n', 'n.md': '---\nvisibility: all\n---\n' })
        await setSettingInFile(open, PATH, true)
        expect(read(open)).toContain('inheritUserMcp: true')
    })
})

test('the owner is not judged as an agent by a core that runs in the shell of one', async () => {
    process.env.BISMUTH_AGENT_CHANNEL = 'chat'
    const vault = vaultWith()
    mkdirSync(join(vault, '.mods/tally'), { recursive: true })
    writeFileSync(join(vault, '.mods/tally/mod.json'), JSON.stringify({ id: 'tally', name: 'T', description: 'd', version: '1.0.0', entry: 'main.js', permissions: [], adds: {} }))
    writeFileSync(join(vault, '.mods/tally/main.js'), 'x')
    const server = createServer({ vault, port: 0 })
    const send = (call: typeof ownerFetch, path: string, body: object) =>
        call(`http://localhost:${server.port}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    try {
        const status = async (path: string, body: object) => [path, (await send(ownerFetch, path, body)).status]
        expect(await status('/folder-visibility', { path: 'Secret', visibility: null })).toEqual(['/folder-visibility', 200])
        expect(await status('/chat/visibility', { default: 'all' })).toEqual(['/chat/visibility', 200])
        lock(vault)
        expect(await status('/folder-icon', { path: 'Secret', icon: 'Star' })).toEqual(['/folder-icon', 200])
        expect(await status('/file-theme', { path: 'a.sheet', theme: 'paper' })).toEqual(['/file-theme', 200])
        expect(await status('/mods/switch', { id: 'tally', on: true })).toEqual(['/mods/switch', 200])
        expect((await send(agentFetch, '/folder-icon', { path: 'Secret', icon: 'Moon' })).status).toBe(403)
    } finally {
        server.stop(true)
    }
})

test('unset works on a vault that keeps its settings in settings.yaml', async () => {
    const vault = makeVault({ 'settings.yaml': 'editor:\n  lineHeight: 2\nappearance:\n  theme: paper\n' })
    await unsetSettingInFile(vault, ['editor', 'lineHeight'])
    expect(read(vault)).toContain('theme: paper')
    expect(read(vault)).not.toContain('lineHeight')
})

test('a save of another program while a change is checked stays, and the change says so', async () => {
    const vault = makeVault({ '.settings': '# mine\ntheme: ink\n' })
    const edited = '# mine\ntheme: ink\n# typed in an editor\n'
    const during = {
        reads: 0,
        // the check of the change is the last to ask it, and the file was read by then
        get asAgent() {
            if (++this.reads > 1) writeFileSync(join(vault, '.settings'), edited)
            return true
        },
    }
    await expect(setSettingInFile(vault, ['editor', 'lineHeight'], 2, during)).rejects.toThrow('at the same time')
    expect(readFileSync(join(vault, '.settings'), 'utf8')).toBe(edited)
    await setSettingInFile(vault, ['editor', 'lineHeight'], 2, { asAgent: true })
    expect(readFileSync(join(vault, '.settings'), 'utf8')).toContain('# typed in an editor')
})
