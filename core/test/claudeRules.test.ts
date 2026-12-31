// The lists a Claude Code session starts with in a vault that hides hundreds of notes one by one. On macOS they
// travel on the command line of every shell command, and older versions write several rules for each path.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { chmodSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import * as sdk from '@anthropic-ai/claude-agent-sdk'
import { chatWriteReach, hiddenRefusal, holdHidden, toolWriteRefusal, writeReach } from '../src/agentWriteReach'
import { guardWrites } from '../src/agentWriteGuard'
import { closeChat, newChatId, openSession } from '../src/chat'
import { claudeRules, READ_ONLY_SHELL_NOTE, repeatedRulesSize, type ClaudeRules } from '../src/claudeRules'
import { claudeRepeatsRules, hasManagedSettings, repeatsRules } from '../src/claudeSettings'
import { buildAgentDeny, buildDenyPaths, claudeSandboxDenyRead, machineDenyPaths, sandboxDenyWrite, vaultWriteProtectedPaths, type DenyEntry } from '../src/visibility'
import { makeVault } from './helpers'
import { holds, isPattern, patternSource, ruled } from './support/agentRules'
import { useTempHome } from './support/tempHome'
import { sweepTempDirs, tempDir } from './tempDirs'

afterAll(sweepTempDirs)
const HIDDEN = '---\nvisibility: hidden\n---\nx\n'
/** `n` folders, each with a hidden and a visible note. */
const folders = (n: number, more: Record<string, string> = {}) =>
    realpathSync(makeVault({ ...Object.fromEntries(Array.from({ length: n }, (_, i) => [[`area ${i % 20}/project ${i}/secret.md`, HIDDEN], [`area ${i % 20}/project ${i}/open.md`, 'x']]).flat()), ...more }))
const pathsOf = (rules: string[], tool: string) => rules.filter(r => r.startsWith(`${tool}(`)).map(r => r.slice(tool.length + 1, -1).replace(/^\/\//, '/'))

/** The rules an old sandbox writes, with the longest tag a command gives them (@anthropic-ai/sandbox-runtime 0.0.55). */
function oldProfile({ deny, denyRead, denyWrite }: ClaudeRules): string {
    const tag = `CMD64_${'x'.repeat(136)}_END__xxxxxxxxx_SBX`
    const rule = (op: string, what: string) => `(deny ${op}\n  (${what})\n  (with message "${tag}"))\n`
    const of = (op: string, paths: string[]) =>
        paths.map(p => {
            const what = isPattern(p) ? `regex ${JSON.stringify(patternSource(p))}` : `subpath ${JSON.stringify(p)}`
            const moves = (w: string) => rule('file-write-unlink', w) + rule('file-write-create', w)
            let out = rule(op, what) + moves(what)
            const from = isPattern(p) ? `${p.slice(0, p.search(/[[\]*?]/))}x` : p
            for (let d = dirname(from); d !== '/'; d = dirname(d)) out += moves(`literal ${JSON.stringify(d)}`)
            return out
        }).join('')
    return of('file-read*', [...pathsOf(deny, 'Read'), ...denyRead]) + of('file-write*', [...pathsOf(deny, 'Edit'), ...denyWrite])
}

const old = { platform: 'darwin', repeats: () => true, isManaged: () => false } as const
const lists = async (vault: string, opts: Parameters<typeof claudeRules>[2] = old) => {
    const entries = await buildDenyPaths(vault, 'chat')
    return { entries, rules: claudeRules(entries, vault, opts) }
}

test('where a few notes more would be too many for an old command line, what is named twice goes first, and the shell keeps its writes', async () => {
    // as long as a vault in the temp folder of macOS, where the live tests of agentLimits.test.ts have theirs
    const like = '/private/var/folders/23/tg3n1wxj07j5zs8wmfvy01mh0000gn/T/bt-SN6V19/limits-home-tRsZOc/vault'
    const top = realpathSync(tempDir('long-'))
    const root = `${top}/${'a/'.repeat(Math.max(0, like.split('/').length - top.split('/').length - 2))}`.padEnd(like.length - '/vault'.length, 'b')
    const vault = join(root, 'vault')
    const put = (rel: string, text = HIDDEN) => {
        mkdirSync(dirname(join(vault, rel)), { recursive: true })
        writeFileSync(join(vault, rel), text)
    }
    for (let i = 0; i < 75; i++) put(`Notes/sub ${i % 9}/note ${i}.md`)
    for (let i = 0; i < 100; i++) put(`.trash/${1_700_000_000_000 + i * 86_400_000}-note ${i}.md`)
    put('.settings', 'folderVisibility:\n  Private: hidden\n')
    put('Private/a.md')
    put('copy (1).md')
    put('half (1.md')
    put('Notes/sub 1/open.md', 'x')
    expect(vault.length).toBeGreaterThanOrEqual(like.length)
    const had = process.env.BISMUTH_HOME
    process.env.BISMUTH_HOME = join(root, '.bismuth')
    try {
        const copies = join(root, 'tmp/bismuth-copies-501/chat-0123456789abcdef')
        const opts = { ...old, readOnly: vaultWriteProtectedPaths(vault), closed: [copies] }
        const size = (r: ClaudeRules) => repeatedRulesSize([...pathsOf(r.deny, 'Read'), ...pathsOf(r.deny, 'Edit'), ...r.denyRead, ...r.denyWrite])
        const whole = (await lists(vault, { ...opts, repeats: () => false })).rules
        const { rules } = await lists(vault, opts)
        expect(size(whole)).toBeGreaterThan(800_000)
        expect(rules.readOnlyShell).toBe(false)
        expect(size(rules)).toBeLessThan(760_000)
        expect(oldProfile(rules).length).toBeLessThan(760_000)
        // only what a rule names as well is gone, and the rest is as it was
        const read = [...pathsOf(rules.deny, 'Read'), ...rules.denyRead]
        for (const name of ['copy (1).md', 'half (1.md']) {
            // the sandbox gets no such rule, so the list names it still
            expect(holds(rules.denyRead, join(vault, name)), name).toBe(true)
            for (const tool of ['Read', 'Edit'] as const) expect(ruled(rules.deny, tool, join(vault, name)), name).toBe(true)
        }
        // of one that is no pair, some versions take no rule at all
        const halves = rules.deny.filter(r => r.includes('half '))
        expect(halves).toHaveLength(2)
        for (const r of halves) expect(r).toMatch(/^(Read|Edit)\([^()]+\)$/)
        // nor any rule where an organisation's settings come first
        const managed = (await lists(vault, { ...opts, isManaged: () => true })).rules
        for (const p of ['Notes/sub 1/note 1.md', 'Private/a.md']) expect(holds(managed.denyRead, join(vault, p)), p).toBe(true)
        expect(new Set(read)).toEqual(new Set([...pathsOf(whole.deny, 'Read'), ...whole.denyRead]))
        expect([rules.deny, rules.denyWrite]).toEqual([whole.deny, whole.denyWrite])
        for (const p of [...['Notes/sub 1/note 1.md', 'Private/a.md', 'Private/later.md', '.git/HEAD'].map(rel => join(vault, rel)), join(copies, 'one/n.md')]) expect(holds(read, p), p).toBe(true)
        for (const list of [read, rules.denyWrite]) expect(holds(list, join(vault, 'Notes/sub 1/open.md'))).toBe(false)
    } finally {
        if (had === undefined) delete process.env.BISMUTH_HOME
        else process.env.BISMUTH_HOME = had
    }
})

test('folders that a session closes besides take little of the room for its shell on macOS, and are closed there and on Linux', async () => {
    const vault = folders(2)
    const entries = await buildDenyPaths(vault, 'chat')
    // a real one is as deep as this
    const closed = ['chat-0123456789abcdef', 'daemon-0123456789abcdef'].map(name => `/private/var/folders/23/tg3n1wxj07j5zs8wmfvy01mh0000gn/T/bismuth-copies-501/${name}`)
    for (const platform of ['darwin', 'linux'] as const) {
        const rules = claudeRules(entries, vault, { platform, repeats: () => true, closed })
        for (const folder of closed) {
            for (const p of [folder, `${folder}/one`, `${folder}/one/sub/n.md`]) expect(holds(rules.denyRead, p), `${platform} ${p}`).toBe(true)
            expect(ruled(rules.deny, 'Read', `${folder}/one/sub/n.md`), platform).toBe(true)
        }
        for (const p of ['chat-1123456789abcdef/one/n.md', 'n.md']) expect(holds(rules.denyRead, join(dirname(closed[0]!), p))).toBe(false)
    }
    const size = (more: string[]) => oldProfile(claudeRules(entries, vault, { ...old, closed: more })).length
    expect((size(closed) - size([])) / closed.length).toBeLessThan(5_000)
})

test('the rules for hundreds of hidden notes, each in a folder of its own, fit an old command line and close every note', async () => {
    const vault = folders(600, { 'top.md': HIDDEN, '.settings': 'folderVisibility:\n  Private: hidden\n', 'Private/a.md': 'x' })
    const far = realpathSync(makeVault({ 'far/n.md': 'x' }))
    symlinkSync(join(far, 'far/n.md'), join(vault, 'linked.md'))
    writeFileSync(join(far, 'far/n.md'), HIDDEN)
    const { rules } = await lists(vault, { ...old, readOnly: vaultWriteProtectedPaths(vault) })
    expect(rules.readOnlyShell).toBe(true)
    // macOS takes 1 MB, and the environment and the command go in there too
    expect(oldProfile(rules).length).toBeLessThan(800_000)
    const read = [...pathsOf(rules.deny, 'Read'), ...rules.denyRead]
    for (const p of ['top.md', 'area 3/project 3/secret.md', 'area 19/project 599/secret.md', 'Private/a.md', 'Private/later.md', '.git/HEAD', '.daemon/logs/runs/r.json']) {
        expect(holds(read, join(vault, p)), p).toBe(true)
        expect(holds(rules.denyWrite, join(vault, p)), p).toBe(true)
    }
    for (const p of ['open.md', 'area 3/project 3/open.md', '.settings']) expect(holds(read, join(vault, p)), p).toBe(false)
    for (const p of ['top.md', 'area 19/project 599/secret.md', 'Private/a.md']) expect(ruled(rules.deny, 'Read', join(vault, p)), p).toBe(true)
    // what is hidden outside the vault keeps rules of its own
    expect(holds(read, join(far, 'far/n.md'))).toBe(true)
    expect(holds(rules.denyWrite, join(far, 'far/n.md'))).toBe(true)
    expect(holds(rules.denyWrite, join(far, 'other.md'))).toBe(false)
    for (const p of machineDenyPaths()) expect(holds(read, p), p).toBe(true)
    expect(rules.denyWrite.some(p => p.startsWith(`${homedir()}/Downloads/`))).toBe(true)
})

test('all of the vault is closed to writes and the folders above it hold, whatever is in its name', async () => {
    const top = realpathSync(tempDir('rules-name-'))
    const vault = join(top, 'my [vault]?')
    symlinkSync(folders(400), join(top, 'real'))
    const real = realpathSync(join(top, 'real'))
    for (const v of [vault, join(top, 'real')]) {
        if (v === vault) symlinkSync(real, vault)
        const { rules } = await lists(v)
        expect(rules.readOnlyShell).toBe(true)
        for (const p of [join(real, 'new.md'), join(real, 'area 1/project 1/open.md')]) expect(holds(rules.denyWrite, p), p).toBe(true)
        expect(rules.denyWrite).toContain(real)
    }
})

describe('the lists stay as they are', () => {
    const plain = (entries: DenyEntry[], vault: string, platform: NodeJS.Platform) => ({
        deny: buildAgentDeny(entries, platform), denyRead: claudeSandboxDenyRead(entries, vault, platform), denyWrite: sandboxDenyWrite(entries, vault, platform), readOnlyShell: false,
    })
    test('in a version that does not repeat rules, and on Linux', async () => {
        const vault = folders(600)
        const now = await lists(vault, { platform: 'darwin', repeats: () => false })
        expect(now.rules).toEqual(plain(now.entries, vault, 'darwin'))
        const unknown = await lists(vault, { platform: 'darwin', claudeBin: '/no/such/claude' })
        expect(unknown.rules).toEqual(now.rules)
        const linux = await lists(vault, { ...old, platform: 'linux' })
        expect(linux.rules).toEqual(plain(linux.entries, vault, 'linux'))
    })

    test('while they fit, and the version is not asked for', async () => {
        const vault = folders(20)
        const { entries, rules } = await lists(vault, { platform: 'darwin', repeats: () => { throw new Error('asked') } })
        expect(rules).toEqual(plain(entries, vault, 'darwin'))
        expect(oldProfile(rules).length).toBeLessThan(800_000)
        expect(claudeRules([], vault, old)).toEqual({ deny: [], denyRead: [], denyWrite: [], readOnlyShell: false })
    })
})

test('the size that decides is no less than what an old sandbox writes', async () => {
    const long = '長い名前のフォルダ'.repeat(5)
    const deep = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`${long}/${long}/${long}${i}/秘密.md`, HIDDEN]))
    for (const [n, vault] of [[1, folders(1)], [50, folders(50)], [300, folders(300)], ['long names', realpathSync(makeVault(deep))]] as const) {
        const { rules } = await lists(vault, { platform: 'darwin', repeats: () => false })
        const size = repeatedRulesSize([...rules.deny.map(r => r.replace(/^\w+\(\//, '').slice(0, -1)), ...rules.denyRead, ...rules.denyWrite])
        expect(size, String(n)).toBeGreaterThan(Buffer.byteLength(oldProfile(rules)) * 0.95)
    }
})

test('settings of an organisation are seen wherever they may be', () => {
    const had = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = tempDir('config-')
    try {
        const at = (rel?: string) => {
            const top = tempDir('managed-')
            if (rel) {
                mkdirSync(dirname(join(top, rel)), { recursive: true })
                writeFileSync(join(top, rel), '{}')
            }
            return hasManagedSettings(top, top)
        }
        expect(at()).toBe(false)
        expect(at('other.json')).toBe(false)
        for (const rel of ['managed-settings.json', 'managed-settings.d/a.json', 'com.anthropic.claudecode.plist', `${userInfo().username}/com.anthropic.claudecode.plist`]) expect(at(rel), rel).toBe(true)
        writeFileSync(join(process.env.CLAUDE_CONFIG_DIR, 'remote-settings.json'), '{}')
        expect(at()).toBe(true)
    } finally {
        if (had === undefined) delete process.env.CLAUDE_CONFIG_DIR
        else process.env.CLAUDE_CONFIG_DIR = had
    }
})

test('the versions that repeat rules', () => {
    for (const v of ['2.1.45 (Claude Code)', '2.1.186', '2.1.228']) expect(repeatsRules(v), v).toBe(true)
    // the first takes permission rules alone, so nothing would close the vault to its shell's writes
    for (const v of ['2.1.44', '2.0.76', '2.1.229 (Claude Code)', '2.2.0', '3.0.0', '', 'claude']) expect(repeatsRules(v), v).toBe(false)
    expect(claudeRepeatsRules(undefined)).toBe(false)
})

describe('the file tools beside a shell that may not write', () => {
    let vault = ''
    let entries: DenyEntry[] = []
    beforeAll(async () => {
        vault = realpathSync(makeVault({ '.settings': 'folderVisibility:\n  Private: hidden\n', 'Private/a.md': 'x', 'in/s.md': HIDDEN, 'in/open.md': 'x', 'open.md': 'x' }))
        symlinkSync(join(vault, 'in/s.md'), join(vault, 'L.md'))
        symlinkSync(join(vault, 'Private'), join(vault, 'P'))
        entries = await buildDenyPaths(vault, 'chat')
    })

    test('no hidden note is written, by its name, another case or a link, and visible ones are', () => {
        const reach = holdHidden(writeReach(vault, entries), entries)
        const at = (file_path: string, tool = 'Write') => toolWriteRefusal(tool, { file_path }, vault, reach)
        for (const p of ['in/s.md', join(vault, 'in/s.md'), 'IN/S.md', 'L.md', 'P/a.md', 'P/new.md', 'Private/new.md', 'in/../in/s.md', 'in/s.md ', ' in/s.md']) {
            expect(at(p), p).toContain('off-limits')
            expect(at(p, 'Edit'), p).toContain('off-limits')
        }
        expect(toolWriteRefusal('NotebookEdit', { notebook_path: 'Private/n.ipynb' }, vault, reach)).toContain('off-limits')
        for (const p of ['open.md', 'in/open.md', 'in/new.md', 'new/x.md']) expect(at(p), p).toBeUndefined()
        expect(toolWriteRefusal('Read', { file_path: 'open.md' }, vault, reach)).toBeUndefined()
    })

    test('the person is not asked to allow one', async () => {
        const reach = holdHidden(writeReach(vault, entries), entries)
        const before = guardWrites(reach, {}, () => true).PreToolUse![0]!.hooks[0]!
        const decided = async (file_path: string) =>
            ((await before({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path }, cwd: vault } as never, 't', { signal: new AbortController().signal })) as { hookSpecificOutput?: { permissionDecision: string } }).hookSpecificOutput?.permissionDecision
        expect(await decided('L.md')).toBe('deny')
        // ones that are not hidden stay the person's to allow
        for (const p of ['/opt/no-such/a', '.daemon/processes/p.md']) expect(await decided(p), p).toBe('ask')
        expect(await decided('open.md')).toBeUndefined()
    })

    test('a hidden folder that is closed for another reason too is still hidden', async () => {
        const own = realpathSync(makeVault({ '.settings': 'folderVisibility:\n  .claude/skills: hidden\n', '.claude/skills/a.md': 'x' }))
        const hides = await buildDenyPaths(own, 'chat')
        const reach = holdHidden(chatWriteReach(own, hides), hides)
        expect(hiddenRefusal('Write', { file_path: '.claude/skills/new.md' }, own, reach)).toContain('off-limits')
        expect(hiddenRefusal('Write', { file_path: '.settings' }, own, reach)).toBeUndefined()
    })
})

;(process.platform === 'win32' ? describe.skip : describe)('a chat', () => {
    useTempHome()
    const real = { ...sdk }
    const platform = process.platform
    const path = process.env.PATH
    let options: Record<string, any> | undefined
    beforeEach(() => {
        options = undefined
        mock.module('@anthropic-ai/claude-agent-sdk', () => ({
            ...real,
            query: (args: { options: Record<string, unknown> }) => {
                options = args.options
                const closed = Promise.withResolvers<void>()
                const none = (async function* () { await closed.promise })()
                const later = async () => {}
                return Object.assign(none, {
                    supportedModels: async () => [], initializationResult: async () => ({ commands: [] }), mcpServerStatus: async () => [],
                    setModel: later, setPermissionMode: later, interrupt: later, close: () => closed.resolve(),
                })
            },
        }))
        Object.defineProperty(process, 'platform', { value: 'darwin' })
    })
    afterEach(() => {
        Object.defineProperty(process, 'platform', { value: platform })
        process.env.PATH = path
        mock.module('@anthropic-ai/claude-agent-sdk', () => real)
    })

    test.each([['2.1.186', true], ['2.1.400', false]] as const)('on macOS with Claude Code %s', async (version, readOnly) => {
        const bin = tempDir('claude-bin-')
        writeFileSync(join(bin, 'claude'), `#!/bin/sh\necho '${version} (Claude Code)'\n`)
        chmodSync(join(bin, 'claude'), 0o755)
        process.env.PATH = `${bin}:${path}`
        const vault = folders(200)
        const id = newChatId()
        try {
            await openSession(id, vault, () => {})
            const { filesystem } = options!.sandbox
            expect(filesystem.denyWrite.includes(vault)).toBe(readOnly)
            // among the settings where an organisation has some on this computer (claudeArgs.ts)
            const deny: string[] = (options!.managedSettings ?? options!.settings).permissions.deny
            expect(deny.some(r => r.startsWith('Edit('))).toBe(!readOnly)
            expect(String(options!.systemPrompt.append).includes(READ_ONLY_SHELL_NOTE)).toBe(readOnly)
            const write = options!.hooks.PreToolUse[0].hooks[0]
            const out = await write({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: 'area 1/project 1/secret.md' }, cwd: vault, permission_mode: 'default' })
            expect(out.hookSpecificOutput?.permissionDecision).toBe(readOnly ? 'deny' : undefined)
        } finally {
            closeChat(id)
        }
    })
})
