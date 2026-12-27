// The lists a Claude Code session starts with in a vault that hides hundreds of notes one by one. On macOS they
// travel on the command line of every shell command, and older versions write several rules for each path.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { chmodSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import * as sdk from '@anthropic-ai/claude-agent-sdk'
import { chatWriteReach, hiddenRefusal, holdHidden, toolWriteRefusal, writeReach } from '../src/agentWriteReach'
import { guardWrites } from '../src/agentWriteGuard'
import { closeChat, newChatId, openSession } from '../src/chat'
import { claudeRules, READ_ONLY_SHELL_NOTE, repeatedRulesSize, type ClaudeRules } from '../src/claudeRules'
import { claudeRepeatsRules, repeatsRules } from '../src/claudeSettings'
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

const old = { platform: 'darwin', repeats: () => true } as const
const lists = async (vault: string, opts: Parameters<typeof claudeRules>[2] = old) => {
    const entries = await buildDenyPaths(vault, 'chat')
    return { entries, rules: claudeRules(entries, vault, opts) }
}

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
        const vault = folders(30)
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
        for (const p of ['/opt/no-such/a', '.settings', '.daemon/processes/p.md']) expect(await decided(p), p).toBe('ask')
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
            const deny: string[] = options!.managedSettings.permissions.deny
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
