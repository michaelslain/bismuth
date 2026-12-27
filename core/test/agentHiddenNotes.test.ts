// What an agent is kept from in a vault that hides notes, beyond the hidden files themselves: a hidden folder
// its sandbox shuts, writes to the git history, the text of logged errors, stale summaries, and the turns a
// command runs for it.
import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { confineArgv, holdTurn, resolveConfinement, turnHold } from '../src/agentBackends/confinement'
import { materializeSandboxProfile, SANDBOX_EXEC_PATH } from '../src/agentBackends/sandboxWrapper'
import { errorsForAgent, WITHHELD } from '../src/appErrorsForAgent'
import type { AppErrorEntry } from '../src/appErrors'
import { gatherAskDocs } from '../src/askVault'
import { contentHash, summariesFile } from '../src/noteSummaryStore'
import { runHeadlessTurn } from '../src/chatProviders/headlessTurn'
import type { ChatBackend } from '../src/chatProviders/backends'
import type { BackendId } from '../src/agentBackends/catalog'
import type { ChatSink } from '../src/chat'
import { createInvalidation, type InvalidationDeps } from '../src/server/invalidation'
import { sessions, type ChatSession } from '../src/chat/registry'
import {
    buildAgentDeny, buildDenyPaths, buildSandboxDenyPaths, claudeSandboxDenyRead, inAgentSandbox, isDeniedPath, resolveDenyPlan, sandboxAllowWrite, sandboxDenyRead, sandboxDenyWrite,
    sessionAllowWrite,
    type DenyEntry,
} from '../src/visibility'
import { writeDeniedPath } from '../src/readDenied'
import { HiddenUnreadableError, hiddenText } from '../src/hiddenInChats'
import { runRegistryDir } from '../src/runRegistry'
import { makeVault } from './helpers'
import { sweepTempDirs, tempDir } from './tempDirs'
import { useTempHome } from './support/tempHome'
import { holds, ruled } from './support/agentRules'

useTempHome()
afterAll(sweepTempDirs)

const RULES = 'folderVisibility:\n  Private: hidden\n'
const onMac = process.platform === 'darwin' && existsSync(SANDBOX_EXEC_PATH) ? test : test.skip

/** What `code` prints as JSON when it runs inside the sandbox an agent of `vault` gets. `shut` is one more
 *  folder to close. */
async function inside(vault: string, code: string, shut: string[] = []): Promise<any> {
    const deny = [...buildSandboxDenyPaths(await buildDenyPaths(vault, 'chat'), vault), ...shut.map(r => join(vault, r))]
    mkdirSync(runRegistryDir(), { recursive: true })
    const profile = await materializeSandboxProfile(vault, deny)
    const proc = Bun.spawn([SANDBOX_EXEC_PATH, '-f', profile!, process.execPath, '-e', code], {
        cwd: join(import.meta.dir, '..'),
        env: { ...process.env, VAULT: vault, BISMUTH_MCP_CHANNEL: 'chat' },
        stdout: 'pipe',
        stderr: 'pipe',
    })
    const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
    expect(await proc.exited, err).toBe(0)
    return JSON.parse(out)
}
const PLAN = (channel: string) =>
    `const { resolveDenyPlan } = await import('./src/visibility'); console.log(JSON.stringify(await resolveDenyPlan(process.env.VAULT, '${channel}')))`

describe('a folder that the sandbox shuts', () => {
    onMac('hidden by a rule, it is one entry, and the rest of the vault still lists', async () => {
        const vault = realpathSync(makeVault({ 'open.md': 'x', 'z/c.md': 'x', 'Private/a.md': 'x', 'Private/in/b.md': 'x', '.settings': RULES }))
        const plan = await inside(vault, PLAN('chat'), ['Private'])
        expect(plan.entries.map((d: DenyEntry) => [d.rel, d.kind])).toEqual([['Private', 'folder']])
        const listed = await inside(vault, `const { listMarkdown } = await import('./src/files'); console.log(JSON.stringify(await listMarkdown(process.env.VAULT)))`, ['Private'])
        expect(listed.sort()).toEqual(['open.md', 'z/c.md'])
    })

    onMac('a folder the rules show stays undetermined, for the channel that sees it', async () => {
        const vault = realpathSync(makeVault({ 'Journal/e.md': 'x', 'a.md': '---\nvisibility: hidden\n---\n', '.settings': 'folderVisibility:\n  Journal: chat-only\n' }))
        expect((await inside(vault, PLAN('chat'), ['Journal'])).determined).toBe(false)
        expect((await inside(vault, PLAN('daemon'), ['Journal'])).determined).toBe(true)
    })

    test('its entry covers all it holds, and the history of the vault', async () => {
        const vault = realpathSync(makeVault({ 'open.md': 'x', 'Private/a.md': 'x' }))
        const deny: DenyEntry[] = [{ rel: 'Private', abs: join(vault, 'Private'), kind: 'folder' }]
        for (const p of ['Private', 'Private/a.md', 'private/in/b.md', join(vault, 'Private/a.md')]) expect(isDeniedPath(deny, p)).toBe(true)
        expect(isDeniedPath(deny, 'open.md')).toBe(false)
        expect(writeDeniedPath(deny, 'Private', () => null)).toBe(true)
        expect(sandboxDenyRead(deny, vault)).toContain(join(vault, '.git'))
        for (const platform of ['darwin', 'linux'] as const) expect(ruled(buildAgentDeny(deny, platform), 'Read', join(vault, 'Private/in/b.md'))).toBe(true)
    })

    test('its notes cannot be compared with a past chat, so no chat reads as clean', async () => {
        const vault = realpathSync(makeVault({ 'open.md': 'x', 'Diary/a.md': 'x' }))
        const deny: DenyEntry[] = [{ rel: 'Diary', abs: join(vault, 'Diary'), kind: 'folder' }]
        expect(() => hiddenText(deny[0]!)).toThrow(HiddenUnreadableError)
    })
})

const root = process.getuid?.() === 0
;(root || process.platform === 'win32' ? test.skip : test)('a hidden folder an agent shut with chmod leaves the vault undetermined', async () => {
    const vault = makeVault({ 'open.md': 'x', 'Private/a.md': 'x', '.settings': RULES })
    chmodSync(join(vault, 'Private'), 0o000)
    try {
        expect((await resolveDenyPlan(vault, 'chat')).determined).toBe(false)
        process.env.SANDBOX_RUNTIME = '1'
        expect((await resolveDenyPlan(vault, 'chat')).determined).toBe(false)
    } finally {
        delete process.env.SANDBOX_RUNTIME
        chmodSync(join(vault, 'Private'), 0o755)
    }
})

describe('what a script may not write', () => {
    test('the git history and the run records, in a vault that hides a note', async () => {
        const vault = realpathSync(makeVault({ 'a.md': '---\nvisibility: hidden\n---\n', '.git/HEAD': 'x' }))
        const deny = await buildDenyPaths(vault, 'chat')
        const mac = sandboxDenyWrite(deny, vault, 'darwin')
        for (const path of ['a.md', '.git/HEAD', '.daemon/logs/runs/one.json']) expect(holds(mac, join(vault, path)), path).toBe(true)
        expect(holds(mac, join(vault, 'open.md'))).toBe(false)
        // Linux's sandbox puts a file where a missing path would be
        const linux = sandboxDenyWrite(deny, vault, 'linux')
        expect(linux).toContain(join(vault, '.git'))
        expect(linux.every(p => existsSync(p))).toBe(true)
        expect(sandboxDenyWrite([], vault)).toEqual([])
    })

    test('a hidden file at its real place, when the vault reaches it through a link', async () => {
        const outside = realpathSync(makeVault({ 'in.md': 'x' }))
        const vault = realpathSync(makeVault({ 'a.md': 'x', '.settings': 'folderVisibility:\n  Dl: hidden\n' }))
        symlinkSync(outside, join(vault, 'Dl'))
        const deny = await buildDenyPaths(vault, 'daemon')
        // a link to one file, hidden by its own folder, and a name the macOS sandbox reads as a pattern
        const files = realpathSync(makeVault({ 'one.md': 'x', 'two [1].md': 'x', 'other.md': 'x' }))
        const linked = realpathSync(makeVault({ 'open.md': 'x', '.settings': 'folderVisibility:\n  P: hidden\n' }))
        mkdirSync(join(linked, 'P'))
        symlinkSync(join(files, 'one.md'), join(linked, 'P/one.md'))
        symlinkSync(join(files, 'two [1].md'), join(linked, 'P/two.md'))
        symlinkSync(join(linked, 'open.md'), join(linked, 'P/open.md'))
        const each = await buildDenyPaths(linked, 'daemon')
        expect(isDeniedPath(each, 'open.md')).toBe(false)
        for (const platform of ['darwin', 'linux'] as const) {
            for (const list of [sandboxDenyWrite(each, linked, platform), claudeSandboxDenyRead(each, linked, platform)]) {
                for (const name of ['one.md', 'two [1].md']) expect(holds(list, join(files, name)), name).toBe(true)
                expect(holds(list, join(files, 'other.md'))).toBe(false)
                expect(holds(list, join(linked, 'open.md'))).toBe(false)
            }
            // the file tools are held at the real place by a rule from the root of the disk
            const rules = buildAgentDeny(each, platform)
            for (const tool of ['Read', 'Edit'] as const) for (const name of ['one.md', 'two [1].md']) expect(ruled(rules, tool, join(files, name))).toBe(true)
            for (const list of [sandboxDenyWrite(deny, vault, platform), claudeSandboxDenyRead(deny, vault, platform)]) expect(holds(list, join(outside, 'in.md'))).toBe(true)
        }
    })
})

describe('a folder with a pattern character in its name, above a linked hidden file', () => {
    const at = async (vaultIn = '') => {
        const outside = realpathSync(makeVault({ 'C [1]/sub/one.md': 'x', 'C [1]/v/.keep': '' }))
        const vault = vaultIn ? join(outside, vaultIn) : realpathSync(makeVault({ 'a.md': 'x' }))
        mkdirSync(join(vault, 'P/in [2]'), { recursive: true })
        writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  P: hidden\n')
        writeFileSync(join(vault, 'P/in [2]/b.md'), 'x')
        symlinkSync(join(outside, 'C [1]/sub/one.md'), join(vault, 'P/one.md'))
        return { outside, vault, deny: await buildDenyPaths(vault, 'daemon') }
    }

    test('is itself closed to a rename on macOS, and what is in it is not closed to a write', async () => {
        const { outside, vault, deny } = await at()
        const list = sandboxDenyWrite(deny, vault, 'darwin')
        for (const folder of [join(outside, 'C [1]'), join(outside, 'C [1]/sub')]) {
            expect(holds(list, folder), folder).toBe(true)
            expect(holds(list, join(folder, 'new.md')), folder).toBe(false)
        }
        expect(holds(list, outside)).toBe(false)
        expect(holds(sandboxDenyWrite(deny, vault, 'linux'), join(outside, 'C [1]'))).toBe(false)
    })

    test('is closed to a rename in the vault too, beside notes an agent may write', async () => {
        const vault = realpathSync(makeVault({ 'N/a [1]/one.md': '---\nvisibility: hidden\n---\n', 'N/a [1]/open.md': 'x' }))
        const list = sandboxDenyWrite(await buildDenyPaths(vault, 'daemon'), vault, 'darwin')
        for (const path of ['N/a [1]', 'N/a [1]/one.md']) expect(holds(list, join(vault, path)), path).toBe(true)
        for (const path of ['N/a [1]/open.md', 'N/a [1]/new.md', 'N']) expect(holds(list, join(vault, path)), path).toBe(false)
    })

    test('is closed to a rename while the hidden folder in it is still empty', async () => {
        const outside = realpathSync(makeVault({ 'C [1]/in/.keep': '' }))
        const vault = realpathSync(makeVault({ '.settings': 'folderVisibility:\n  P: hidden\n' }))
        symlinkSync(join(outside, 'C [1]/in'), join(vault, 'P'))
        const list = sandboxDenyWrite(await buildDenyPaths(vault, 'daemon'), vault, 'darwin')
        for (const folder of ['C [1]', 'C [1]/in']) expect(holds(list, join(outside, folder)), folder).toBe(true)
    })

    test('is closed to a rename when it holds the vault, which stays open to writes', async () => {
        const { outside, vault, deny } = await at('C [1]/v')
        const list = sandboxDenyWrite(deny, vault, 'darwin')
        for (const folder of ['C [1]', 'C [1]/sub']) expect(holds(list, join(outside, folder)), folder).toBe(true)
        expect(holds(list, join(vault, 'new.md'))).toBe(false)
    })
})

describe('a file outside the vault that a hidden path leads to', () => {
    const linked = async (files: Record<string, string>) => {
        const outside = realpathSync(makeVault(files))
        const vault = realpathSync(makeVault({ '.settings': 'folderVisibility:\n  P: hidden\n' }))
        for (const d of ['P', 'Public']) mkdirSync(join(vault, d))
        return { outside, vault }
    }

    test('stays hidden when a visible path leads to it too, which an agent can make', async () => {
        const { outside, vault } = await linked({ 'x.md': 'x', 'n/z.md': 'x', 'n/other.md': 'x' })
        symlinkSync(join(outside, 'x.md'), join(vault, 'P/x.md'))
        symlinkSync(join(outside, 'x.md'), join(vault, 'Public/x.md'))
        symlinkSync(join(outside, 'n/z.md'), join(vault, 'P/z.md'))
        symlinkSync(join(outside, 'n'), join(vault, 'Notes'))
        const deny = await buildDenyPaths(vault, 'daemon')
        for (const p of ['P/x.md', 'Public/x.md', 'Notes/z.md', join(outside, 'x.md'), join(outside, 'n/z.md')]) expect(isDeniedPath(deny, p), p).toBe(true)
        for (const p of ['Notes/other.md', join(outside, 'n/other.md')]) expect(isDeniedPath(deny, p), p).toBe(false)
        expect(sandboxDenyRead(deny, vault)).toContain(join(outside, 'x.md'))
    })

    test('is shown by a level of its own', async () => {
        const { outside, vault } = await linked({ 'x.md': '---\nvisibility: all\n---\n' })
        symlinkSync(join(outside, 'x.md'), join(vault, 'P/x.md'))
        symlinkSync(join(outside, 'x.md'), join(vault, 'Public/x.md'))
        expect(await buildDenyPaths(vault, 'daemon')).toEqual([])
    })

    test('is hidden by a link to it in the trash, unless it has a level of its own', async () => {
        const { outside, vault } = await linked({ 'x.md': '---\nvisibility: all\n---\n', 'only.md': 'x' })
        mkdirSync(join(vault, '.trash'))
        symlinkSync(join(outside, 'x.md'), join(vault, 'Public/x.md'))
        symlinkSync(join(outside, 'x.md'), join(vault, '.trash/1700000000000-x.md'))
        symlinkSync(join(outside, 'only.md'), join(vault, '.trash/1700000000000-only.md'))
        // what a script can make once the hidden link is deleted
        symlinkSync(join(outside, 'only.md'), join(vault, 'Public/only.md'))
        const deny = await buildDenyPaths(vault, 'daemon')
        for (const p of ['Public/x.md', join(outside, 'x.md')]) expect(isDeniedPath(deny, p), p).toBe(false)
        for (const p of ['.trash/1700000000000-x.md', 'Public/only.md', join(outside, 'only.md')]) expect(isDeniedPath(deny, p), p).toBe(true)
    })

    test('has file-tool rules at its real place before it arrives', async () => {
        const outside = realpathSync(tempDir('hidden-later-'))
        const vault = realpathSync(makeVault({ '.settings': 'folderVisibility:\n  P: hidden\n' }))
        symlinkSync(outside, join(vault, 'P'))
        const deny = await buildDenyPaths(vault, 'daemon')
        expect(deny).toEqual([])
        for (const platform of ['darwin', 'linux'] as const)
            for (const tool of ['Read', 'Edit'] as const)
                for (const p of [join(outside, 'later.md'), join(vault, 'P/later.md')]) expect(ruled(buildAgentDeny(deny, platform), tool, p), p).toBe(true)
        // Linux's sandbox would put a file where a missing path is
        const missing = realpathSync(makeVault({ '.settings': 'folderVisibility:\n  Gone: hidden\n' }))
        const rules = buildAgentDeny(await buildDenyPaths(missing, 'daemon'), 'linux')
        expect(ruled(rules, 'Read', join(missing, 'Gone/a.md'))).toBe(true)
        expect(ruled(rules, 'Edit', join(missing, 'Gone/a.md'))).toBe(false)
    })
})

describe('a vault that hides many notes, on macOS', () => {
    const lists = (deny: DenyEntry[], vault: string) => [claudeSandboxDenyRead(deny, vault, 'darwin'), sandboxDenyWrite(deny, vault, 'darwin')]
    const many = (n: number, name: (i: number) => string, text = 'x') => Object.fromEntries(Array.from({ length: n }, (_, i) => [name(i), text]))
    const total = (lists: string[][]) => lists.flat().length

    test('a folder hidden whole costs the same for one note as for hundreds', async () => {
        const of = async (n: number) => {
            const vault = realpathSync(makeVault({ '.settings': RULES, ...many(n, i => `Private/s${i % 5}/n${i}.md`) }))
            const deny = await buildDenyPaths(vault, 'daemon')
            expect(deny).toHaveLength(n)
            const rules = buildAgentDeny(deny, 'darwin')
            for (const list of lists(deny, vault)) for (const p of ['Private/s0/n0.md', 'Private/later.md']) expect(holds(list, join(vault, p)), p).toBe(true)
            for (const tool of ['Read', 'Edit'] as const) expect(ruled(rules, tool, join(vault, 'Private/s0/n0.md'))).toBe(true)
            return total([...lists(deny, vault), rules])
        }
        expect(await of(300)).toBe(await of(1))
    })

    test('a visible note keeps its folder open, and what is hidden beside it closed', async () => {
        const vault = realpathSync(makeVault({
            '.settings': 'folderVisibility:\n  Private: hidden\n  Private/shown: all\n',
            'Private/a.md': 'x', 'Private/in/b.md': 'x', 'Private/mix/open.md': '---\nvisibility: all\n---\n', 'Private/mix/c.md': 'x',
        }))
        const deny = await buildDenyPaths(vault, 'daemon')
        const rules = buildAgentDeny(deny, 'darwin')
        for (const list of lists(deny, vault)) {
            for (const p of ['Private/a.md', 'Private/in/b.md', 'Private/in/later.md', 'Private/mix/c.md']) expect(holds(list, join(vault, p)), p).toBe(true)
            for (const p of ['Private/mix/open.md', 'Private/shown/new.md']) expect(holds(list, join(vault, p)), p).toBe(false)
        }
        expect(ruled(rules, 'Read', join(vault, 'Private/mix/open.md'))).toBe(false)
    })

    test('a hidden folder that is a link closes its real place, unless that holds the vault', async () => {
        const outside = realpathSync(makeVault({ 'far/a.md': 'x', 'far/b/c.md': 'x', 'near/a.md': 'x' }))
        const vault = join(outside, 'near/vault')
        mkdirSync(vault)
        writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Far: hidden\n  Near: hidden\n')
        writeFileSync(join(vault, 'open.md'), 'x')
        symlinkSync(join(outside, 'far'), join(vault, 'Far'))
        symlinkSync(join(outside, 'near'), join(vault, 'Near'))
        const deny = await buildDenyPaths(vault, 'daemon')
        for (const list of lists(deny, vault)) {
            for (const p of ['far/b/c.md', 'far/later.md', 'near/a.md']) expect(holds(list, join(outside, p)), p).toBe(true)
            expect(holds(list, join(vault, 'new.md'))).toBe(false)
        }
    })

    test('the trash costs a few rules, and what is deleted later stays open to a restore', async () => {
        const stamp = 1766012345678
        const vault = realpathSync(makeVault({
            '.settings': RULES, 'Private/a.md': 'x', '.trash/by hand.md': 'x', [`.trash/${stamp}-dir/in/a.md`]: 'x', [`.trash/${Date.now() + 9e9}-later.md`]: 'x',
            ...many(200, i => `.trash/${stamp - i * 1_654_321_000}-n${i}.md`),
        }))
        const deny = await buildDenyPaths(vault, 'daemon')
        const rules = buildAgentDeny(deny, 'darwin')
        for (const list of lists(deny, vault)) {
            for (const e of deny.filter(e => e.rel.startsWith('.trash/'))) expect(holds(list, e.abs), e.rel).toBe(true)
            for (const name of [`${stamp + 1}-new.md`, `${stamp + 10}-dir/a.md`, `${Date.now()}-new.md`]) expect(holds(list, join(vault, '.trash', name)), name).toBe(false)
            expect(list.filter(p => p.includes('.trash')).length).toBeLessThan(40)
        }
        for (const e of deny) expect(ruled(rules, 'Read', e.abs), e.rel).toBe(true)
        expect(ruled(rules, 'Edit', join(vault, '.trash', `${stamp + 1}-new.md`))).toBe(false)
    })

    test('the trash is closed by time only when all of it is hidden', async () => {
        const vault = realpathSync(makeVault({ '.trash/1700000000005-h.md': '---\nvisibility: hidden\n---\n', '.trash/1600000000005-ok.md': 'x', 'a.md': 'x' }))
        const deny = await buildDenyPaths(vault, 'daemon')
        for (const list of lists(deny, vault)) {
            expect(holds(list, join(vault, '.trash/1700000000005-h.md'))).toBe(true)
            expect(holds(list, join(vault, '.trash/1600000000005-ok.md'))).toBe(false)
        }
        expect(ruled(buildAgentDeny(deny, 'darwin'), 'Read', join(vault, '.trash/1600000000005-ok.md'))).toBe(false)
    })

    test('a folder that stands beside a hidden chat, and a git folder that is all a hidden folder holds, are closed with what is in them', async () => {
        const vault = realpathSync(makeVault({ '.settings': 'folderVisibility:\n  P: hidden\n', 'P/.git/HEAD': 'x', 'P/a.md': '---\nvisibility: all\n---\n' }))
        const list = claudeSandboxDenyRead(await buildDenyPaths(vault, 'daemon'), vault, 'darwin')
        expect(holds(list, join(vault, 'P/.git/logs/HEAD'))).toBe(true)
        expect(holds(list, join(vault, 'P/a.md'))).toBe(false)
        const chat = (abs: string): DenyEntry => ({ rel: abs, abs, kind: 'chat' })
        const chats = claudeSandboxDenyRead([chat('/c/one.jsonl'), chat('/c/one')], vault, 'darwin')
        for (const p of ['/c/one.jsonl', '/c/one/subagents/x.jsonl']) expect(holds(chats, p), p).toBe(true)
    })

    test('the daemon folder is never closed whole, since the agent works in it', async () => {
        const vault = realpathSync(makeVault({ '.settings': 'folderVisibility:\n  .daemon: hidden\n', '.daemon/crons/a.md': 'x' }))
        const deny = await buildDenyPaths(vault, 'daemon')
        for (const list of lists(deny, vault)) {
            expect(holds(list, join(vault, '.daemon/crons/a.md'))).toBe(true)
            expect(holds(list, join(vault, '.daemon/memory/new.md'))).toBe(false)
        }
    })
})

test('a git worktree, which holds every committed note again, is closed before it is made', async () => {
    const around = realpathSync(makeVault({ '.git/HEAD': 'x', 'v/s.md': '---\nvisibility: hidden\n---\n', 'v/open.md': 'x' }))
    const vault = join(around, 'v')
    const copies = [vault, around].map(d => join(d, '.claude/worktrees/w1/open.md'))
    const deny = await buildDenyPaths(vault, 'daemon')
    for (const p of copies) {
        for (const tool of ['Read', 'Edit'] as const) expect(ruled(buildAgentDeny(deny, 'darwin'), tool, p), p).toBe(true)
        expect(ruled(buildAgentDeny(deny, 'linux'), 'Read', p), p).toBe(true)
        for (const list of [claudeSandboxDenyRead(deny, vault, 'darwin'), claudeSandboxDenyRead(deny, vault, 'linux'), sandboxDenyWrite(deny, vault, 'darwin')])
            expect(holds(list, p), p).toBe(true)
    }
    // one that is there is closed to the CLI as well, and one that the vault is in stays open
    mkdirSync(join(vault, '.claude/worktrees/w1'), { recursive: true })
    expect(isDeniedPath(await buildDenyPaths(vault, 'daemon'), '.claude/worktrees/w1/s.md')).toBe(true)
    const inner = join(around, '.claude/worktrees/w2/v')
    mkdirSync(inner, { recursive: true })
    writeFileSync(join(inner, 's.md'), '---\nvisibility: hidden\n---\n')
    expect(holds(claudeSandboxDenyRead(await buildDenyPaths(inner, 'daemon'), inner, 'darwin'), join(inner, 'open.md'))).toBe(false)
    expect(holds(claudeSandboxDenyRead([], vault, 'darwin'), copies[0]!)).toBe(false)
    // the vault is a worktree itself, in a repository of its own: Claude Code makes the next one beside the shared git folder
    const main = realpathSync(makeVault({ '.git/worktrees/l/commondir': '../..\n', '.git/HEAD': 'x', '.git/objects/pack/.keep': '', '.git/refs/heads/.keep': '' }))
    const other = realpathSync(makeVault({ '.git': `gitdir: ${main}/.git/worktrees/l\n`, 's.md': '---\nvisibility: hidden\n---\n' }))
    writeFileSync(join(main, '.git/worktrees/l/HEAD'), 'x')
    expect(ruled(buildAgentDeny(await buildDenyPaths(other, 'daemon'), 'darwin'), 'Read', join(main, '.claude/worktrees/w/s.md'))).toBe(true)
})

describe('a vault that is in a folder of worktrees', () => {
    const beside = async (own: string) => {
        const repo = realpathSync(makeVault({ '.git/HEAD': 'x' }))
        const at = (name: string) => join(repo, '.claude/worktrees', name, 's.md')
        for (const name of [own, 'agent-old', 'w1']) {
            mkdirSync(join(at(name), '..'), { recursive: true })
            writeFileSync(at(name), '---\nvisibility: hidden\n---\n')
        }
        const vault = join(at(own), '..')
        return { at, vault, deny: await buildDenyPaths(vault, 'chat') }
    }

    test('has those beside it closed, and the ones agents get later', async () => {
        const { at, vault, deny } = await beside('mine')
        for (const platform of ['darwin', 'linux'] as const) {
            for (const name of ['agent-old', 'w1', 'agent-a1b2']) {
                for (const tool of ['Read', 'Edit'] as const) expect(ruled(buildAgentDeny(deny, platform), tool, at(name)), name).toBe(true)
                // Linux's sandbox looks the pattern up and closes the folder it finds
                const path = platform === 'linux' ? join(at(name), '..') : at(name)
                expect(holds(claudeSandboxDenyRead(deny, vault, platform), path), name).toBe(true)
            }
            const open = join(vault, 'open.md')
            for (const list of [claudeSandboxDenyRead(deny, vault, platform), sandboxDenyWrite(deny, vault, platform)]) expect(holds(list, open)).toBe(false)
            for (const tool of ['Read', 'Edit'] as const) expect(ruled(buildAgentDeny(deny, platform), tool, open)).toBe(false)
        }
    })

    test('stays open itself when an agent got it, with those that are there closed', async () => {
        const { at, vault, deny } = await beside('agent-mine')
        for (const platform of ['darwin', 'linux'] as const) {
            const rules = buildAgentDeny(deny, platform)
            for (const name of ['agent-old', 'w1']) expect(ruled(rules, 'Read', at(name)), name).toBe(true)
            expect(ruled(rules, 'Read', join(vault, 'open.md'))).toBe(false)
        }
    })

    test('has the history it shares with the repository closed by itself, which Claude Code opens the folder of', async () => {
        const { vault, deny } = await beside('mine')
        const git = join(vault, '../../..', '.git')
        mkdirSync(join(git, 'objects/pack'), { recursive: true })
        mkdirSync(join(git, 'worktrees/w1/rebase-apply'), { recursive: true })
        for (const platform of ['darwin', 'linux'] as const)
            for (const p of ['objects/pack/a.pack', 'worktrees/w1/rebase-apply/patch']) expect(holds(claudeSandboxDenyRead(deny, vault, platform).filter(r => !holds([r], git)), join(git, p)), p).toBe(true)
    })

    test('has no such rule when it hides nothing', async () => {
        const { at, vault } = await beside('mine')
        writeFileSync(at('mine'), 'x')
        expect(buildAgentDeny(await buildDenyPaths(vault, 'chat'))).toEqual([])
    })
})

test('the run records of a vault opened through a link are closed at their real place', async () => {
    const vault = realpathSync(makeVault({ 's.md': '---\nvisibility: hidden\n---\n' }))
    const link = join(realpathSync(tempDir('hidden-link-')), 'v')
    symlinkSync(vault, link)
    expect(holds(claudeSandboxDenyRead(await buildDenyPaths(link, 'daemon'), link, 'darwin'), join(vault, '.daemon/state/x.json'))).toBe(true)
})

onMac('an agent can list a vault where a visible link leads to a folder above a hidden one', async () => {
    const outside = realpathSync(makeVault({ 'sub/a.md': 'x', 'open.md': 'x' }))
    const vault = realpathSync(makeVault({ '.settings': 'folderVisibility:\n  Stuff/Private: hidden\n  Priv: hidden\n', 'Stuff/Private/a.md': 'x', 'Stuff/open.md': 'x' }))
    mkdirSync(join(vault, 'Public'))
    symlinkSync(join(vault, 'Stuff'), join(vault, 'Public/up'))
    symlinkSync(outside, join(vault, 'Public/o'))
    symlinkSync(join(outside, 'sub'), join(vault, 'Priv'))
    mkdirSync(join(vault, '.claude/worktrees'), { recursive: true })
    symlinkSync(join(vault, '.claude'), join(vault, 'cl'))
    const code = `import { buildDenyPaths, isDeniedPath } from ${JSON.stringify(join(import.meta.dir, '../src/visibility.ts'))}
process.env.SANDBOX_RUNTIME = '1'
const d = await buildDenyPaths(process.env.VAULT, 'chat')
console.log(JSON.stringify(['Public/up/Private/a.md', 'Public/o/sub/a.md', 'Public/up/open.md', 'Public/o/open.md'].map(p => isDeniedPath(d, p))))`
    expect(await inside(vault, code, ['Stuff/Private', 'Public/o/sub', '.claude/worktrees'])).toEqual([true, true, false, false])
})

describe('on Linux a folder that cannot be moved is a mount of its own', () => {
    test("the daemon's folder, around what is read-only in it", () => {
        expect(sessionAllowWrite([], '/v', 'linux')).toEqual([...sandboxAllowWrite(), '/v/.daemon'])
        expect(sessionAllowWrite([], '/v', 'darwin')).toEqual(sandboxAllowWrite())
    })

    test('every folder above a hidden note, after the one that holds it, and no other', async () => {
        const vault = realpathSync(makeVault({
            'N/in/s.md': '---\nvisibility: hidden\n---\n', 'N/open.md': 'x', 'Other/open.md': 'x', 'W/all/deep/a.md': 'x', '.daemon/logs/runs/r.json': '{}',
            '.settings': 'folderVisibility:\n  W/all: hidden\n',
        }))
        symlinkSync(join(vault, 'N'), join(vault, 'link'))
        const deny = await buildDenyPaths(vault, 'chat')
        const folders = sessionAllowWrite(deny, vault, 'linux').slice(sandboxAllowWrite().length)
        expect(folders.map(f => f.slice(vault.length + 1)).sort()).toEqual(['.daemon', '.daemon/logs', 'N', 'N/in', 'W', 'W/all', 'W/all/deep'])
        folders.forEach((f, i) => expect(folders.slice(i + 1).some(later => f.startsWith(`${later}/`)), f).toBe(false))
        expect(sessionAllowWrite(deny, vault, 'darwin')).toEqual(sandboxAllowWrite())
    })

    test('none in a folder that is closed whole, which the sandbox would open again, and none outside the vault', async () => {
        const outside = realpathSync(makeVault({ 'far/deep/one.md': 'x', 'disk/.keep': '' }))
        const vault = realpathSync(makeVault({ 'P/.keep': '', '.claude/worktrees/w/Q/s.md': 'x', 'Empty/in/.git/HEAD': 'x', '.settings': 'folderVisibility:\n  P: hidden\n  Empty/in: hidden\n' }))
        symlinkSync(join(outside, 'far/deep/one.md'), join(vault, 'P/one.md'))
        const deny = await buildDenyPaths(vault, 'chat')
        const shut = sandboxDenyRead(deny, vault)
        const folders = sessionAllowWrite(deny, vault, 'linux').slice(sandboxAllowWrite().length)
        expect(folders).toContain(join(vault, 'P'))
        for (const f of folders) {
            expect(f.startsWith(vault), f).toBe(true)
            expect(shut.some(s => f === s || f.startsWith(`${s}/`)), f).toBe(false)
        }
    })
})

test('a script may not write what decides the limits of an agent, chats hidden or notes', async () => {
    const vault = realpathSync(makeVault({ '.settings': RULES, 'Private/a.md': 'x', '.daemon/processes/p.md': 'x' }))
    const chat: DenyEntry = { rel: '/c/x.jsonl', abs: '/c/x.jsonl', kind: 'chat' }
    for (const deny of [await buildDenyPaths(vault, 'daemon'), [chat]])
        for (const platform of ['darwin', 'linux'] as const) {
            const list = sandboxDenyWrite(deny, vault, platform, [join(vault, '.settings')])
            for (const p of ['.settings', '.daemon/processes/new.md']) expect(holds(list, join(vault, p)), p).toBe(true)
            expect(holds(list, join(vault, '.daemon/crons/new.md'))).toBe(false)
        }
})

test('a shell counts as an agent sandbox when claude marks it, and not otherwise', () => {
    expect(inAgentSandbox({})).toBe(false)
    expect(inAgentSandbox({ SANDBOX_RUNTIME: '1' })).toBe(true)
})

describe('errors for an agent', () => {
    const entry = (vault: string | undefined, over: Partial<AppErrorEntry> = {}): AppErrorEntry => ({
        ts: '2026-12-01T00:00:00Z',
        kind: 'caught',
        message: 'bad line: SECRET\n    at SECRET (http://x/home:10:30)',
        where: 'preview: image Private/SECRET.png',
        source: 'http://x/file?path=Private/SECRET.md:1:2',
        stack: 'Error: bad line: SECRET\n    at SECRET (http://x/home:10:30)\n    at parse (http://localhost/a.js:1:2)\nload@http://localhost/a.js:3:4',
        ...(vault && { vault }),
        ...over,
    })

    test('a vault that hides nothing prints whole; any other loses every free text', async () => {
        const open = makeVault({ 'a.md': 'x' })
        const hiding = makeVault({ 'Private/a.md': 'x', '.settings': RULES })
        const broken = makeVault({ '.settings': 'folderVisibility: [\n' })
        const out = await errorsForAgent([entry(open), entry(hiding), entry(broken), entry('/nowhere/at/all'), entry(undefined)], 'chat')
        expect(out[0]).toEqual(entry(open))
        for (const e of out.slice(1)) {
            expect(JSON.stringify(e)).not.toContain('SECRET')
            expect(e.message).toBe(WITHHELD)
            expect(e.stack).toBe('    at parse (http://localhost/a.js:1:2)\nload@http://localhost/a.js:3:4')
        }
    })

    test('a frame-shaped line of a cause goes, and the frames of every engine stay', async () => {
        const hiding = makeVault({ 'Private/a.md': 'x', '.settings': RULES })
        const line = '    at SECRET (http://x/y:1:2)'
        const frames = ['    at async http://x/b.js:3:4', '    at boom (/$bunfs/root/a.js:1:2)', 'global code@tauri://localhost/a.js:1:2', 'f@tauri://localhost/a.js:3:4']
        const e = entry(hiding, { message: `outer (cause: bad line:\n${line})`, stack: ['Error: bad line:', line, ...frames].join('\n') })
        expect((await errorsForAgent([e], 'chat'))[0]!.stack).toBe(frames.join('\n'))
    })

    test('a route stays; the channel decides what counts as hidden', async () => {
        const vault = makeVault({ 'a.md': '---\nvisibility: chat-only\n---\n' })
        const e = entry(vault, { kind: 'server', where: 'POST /rows' })
        expect((await errorsForAgent([e], 'chat'))[0]).toEqual(e)
        expect((await errorsForAgent([e], 'daemon'))[0]).toMatchObject({ message: WITHHELD, where: 'POST /rows' })
    })
})

test('an agent is not sent a summary made before the note last changed', async () => {
    const vault = makeVault({ 'trip.md': 'new text' })
    mkdirSync(join(summariesFile(vault), '..'), { recursive: true })
    writeFileSync(summariesFile(vault), `${JSON.stringify({ path: 'trip.md', hash: contentHash('old'), summary: 'OLD', points: [] })}\n`)
    const docs = (currentSummariesOnly: boolean) =>
        gatherAskDocs({ vault, question: 'trip?', now: new Date(), memoryDir: join(vault, '.daemon/memory'), hits: ['trip.md'], allowed: () => true, currentSummariesOnly })
    expect((await docs(false))[0]!.summary).toBe('OLD')
    expect((await docs(true))[0]).toEqual({ path: 'trip.md', layer: 'note', text: 'new text' })
})

describe('a held turn', () => {
    const vaults = () => {
        const hiding = realpathSync(makeVault({ 'Private/a.md': 'BODY', 'open.md': 'OPEN', 'chatty.md': '---\nvisibility: chat-only\n---\nCHATTY', '.settings': RULES }))
        const other = realpathSync(makeVault({ 'b.md': 'x' }))
        return { hiding, other }
    }

    test('is known by both names of its folder, before the backend starts, and stays held after it', async () => {
        const at = tempDir('held-turn-')
        let during: unknown
        const backend = {
            sendMessage: (c: { sink: ChatSink }) => {
                during = turnHold(at)
                c.sink({ type: 'result', isError: false, numTurns: 1, costUsd: null })
            },
            setPrivate() {},
            closeChat() {},
        } as unknown as ChatBackend
        const hold = { vaults: ['/v'], channel: 'daemon' as const }
        await runHeadlessTurn({ backend: 'opencode', cwd: at, text: 'x', hold }, { backends: { opencode: backend } as Record<BackendId, ChatBackend> })
        expect(during).toEqual(hold)
        expect(turnHold(at)).toEqual(hold)
        expect(turnHold(realpathSync(at))).toEqual(hold)
        expect(turnHold(tempDir('held-not-'))).toBeUndefined()
    })

    onMac('runs in its own folder, kept from every vault it answers for', async () => {
        const { hiding, other } = vaults()
        for (const channel of ['chat', 'daemon'] as const) {
            const at = realpathSync(tempDir('held-dir-'))
            holdTurn(at, { vaults: [other, hiding], channel })
            const c = await resolveConfinement('opencode', at, 'opencode')
            expect(c.kind).toBe('wrapped')
            const cat = (p: string) => Bun.spawnSync(confineArgv(['/bin/cat', p], c)).stdout.toString()
            expect(cat(join(hiding, 'open.md'))).toBe('OPEN')
            expect(cat(join(hiding, 'Private/a.md'))).toBe('')
            expect(cat(join(hiding, 'chatty.md')).includes('CHATTY')).toBe(channel === 'chat')
        }
    })

    const withCodex = process.platform === 'darwin' && Bun.which('codex') ? test : test.skip
    withCodex('runs on codex with a profile that names the vault it answers for', async () => {
        const { hiding } = vaults()
        const at = realpathSync(tempDir('held-codex-'))
        holdTurn(at, { vaults: [hiding], channel: 'daemon' })
        // resolving proves the profile first: codex's own sandbox has to fail to open every hidden path
        const c = await resolveConfinement('codex', at, Bun.which('codex')!)
        expect(c.kind, JSON.stringify(c)).toBe('codex')
        if (c.kind === 'codex') expect(c.args.join(' ')).toContain('chatty.md')
    }, 60_000)

    test('is refused when a vault it answers for cannot be read, and by a backend that cannot be confined', async () => {
        const { hiding, other } = vaults()
        const broken = makeVault({ '.settings': 'folderVisibility: [\n' })
        const at = tempDir('held-bad-')
        holdTurn(at, { vaults: [other, broken], channel: 'chat' })
        expect((await resolveConfinement('opencode', at, 'opencode')).kind).toBe('refused')
        const at2 = tempDir('held-claw-')
        holdTurn(at2, { vaults: [hiding], channel: 'chat' })
        expect((await resolveConfinement('openclaw', at2, 'openclaw')).kind).toBe('refused')
    })
})

describe('an open chat when the rules in .settings change', () => {
    const chat = { id: 'held-rules', visibilityDirty: false } as unknown as ChatSession
    beforeEach(() => void sessions.set(chat.id, chat))
    afterEach(() => void sessions.delete(chat.id))

    test('is flagged for a fresh deny list by a change of the rules, and by nothing else', async () => {
        const vault = makeVault({ 'a.md': 'x', '.settings': RULES })
        const cache = { invalidate() {}, get: async () => [] }
        const { invalidate, scheduleVault } = createInvalidation({
            cfg: { vault },
            sse: { publish() {} },
            graphCache: cache, treeCache: cache, rowsCache: cache, tasksCache: cache,
            startedMs: Date.now(),
            getAppConfig: () => ({ server: { fileWatchDebounceMs: 5 } }),
            setAppConfig() {},
            effectiveMemoryDir: () => undefined,
            bumpVersion: () => 1,
            forgetDenied() {},
            feedsFollowed() {},
        } as unknown as InvalidationDeps)
        const after = async (settings: string) => {
            chat.visibilityDirty = false
            writeFileSync(join(vault, '.settings'), settings)
            await invalidate('.settings')
            return chat.visibilityDirty
        }
        expect(await after(`${RULES}graph: {}\n`)).toBe(false)
        // what `bismuth move Private Old` leaves
        expect(await after('folderVisibility:\n  Old: hidden\n')).toBe(true)
        // half a save says nothing of the rules
        expect(await after('folderVisibility: [\n')).toBe(false)
        expect(await after('folderVisibility:\n  Old: hidden\n')).toBe(false)
        expect(await after('folderVisibility:\n  Old: hidden\nchatVisibility:\n  default: hidden\n')).toBe(true)
        expect(await after('')).toBe(true)
        // a batch whose extent is unknown names no `.settings`
        chat.visibilityDirty = false
        writeFileSync(join(vault, '.settings'), RULES)
        await invalidate()
        expect(chat.visibilityDirty).toBe(true)
        chat.visibilityDirty = false
        writeFileSync(join(vault, '.settings'), 'graph: {}\n')
        scheduleVault('.settings')
        scheduleVault()
        for (let i = 0; i < 100 && !chat.visibilityDirty; i++) await Bun.sleep(10)
        expect(chat.visibilityDirty).toBe(true)
    })
})
