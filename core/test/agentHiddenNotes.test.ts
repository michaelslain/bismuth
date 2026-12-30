// What an agent is kept from in a vault that hides notes, beyond the hidden files themselves: a hidden folder
// its sandbox shuts, writes to the git history, the text of logged errors, stale summaries, and the turns a
// command runs for it.
import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import * as fs from 'node:fs'
import { chmodSync, existsSync, mkdirSync, realpathSync, renameSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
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
    buildAgentDeny, buildDenyPaths, buildSandboxDenyPaths, claudeSandboxDenyRead, inAgentSandbox, isDeniedPath, otherCheckoutForms, resolveDenyPlan, sandboxAllowWrite, sandboxDenyRead, sandboxDenyWrite,
    sessionAllowWrite, vaultWriteProtectedPaths,
    type DenyEntry,
} from '../src/visibility'
import { writeDeniedPath } from '../src/readDenied'
import { decideCliGate, gateCliInvocation } from '../src/visibilityCliGate'
import { HiddenUnreadableError, hiddenText } from '../src/hiddenInChats'
import { runRegistryDir } from '../src/runRegistry'
import { makeVault } from './helpers'
import { sweepTempDirs, tempDir } from './tempDirs'
import { useTempHome } from './support/tempHome'
import { holds, ruled } from './support/agentRules'

useTempHome()
// a busy disk takes longer than the 5 s a hook gets
afterAll(sweepTempDirs, 60_000)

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
                for (const p of [join(outside, 'later.md'), ...(platform === 'darwin' ? [join(vault, 'P/later.md')] : [])]) expect(ruled(buildAgentDeny(deny, platform), tool, p), p).toBe(true)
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

    test('an entry prints whole unless it names or quotes a hidden note, or cannot be checked', async () => {
        const open = makeVault({ 'a.md': 'x' })
        const hiding = makeVault({
            'Private/a.md': 'the spare key sits under the third stone by the door\n',
            'b.md': '---\nvisibility: hidden\n---\nDoctor Amsel moved the scan to Tuesday and wants the films\n',
            'seen.md': 'x',
            '.settings': RULES,
        })
        const broken = makeVault({ '.settings': 'folderVisibility: [\n' })
        // the default entry names a file in `Private/`
        const fine = [entry(open), entry(hiding, { where: 'preview: image seen.png', source: 'http://x/file?path=seen.md:1:2' })]
        const bad = [
            entry(hiding, { message: 'SECRET cannot read Private/a.md', stack: undefined }),
            entry(hiding, { message: 'SECRET b.md is no good', stack: undefined }),
            entry(hiding, { message: 'SECRET: the spare key sits under the third stone by the door', stack: undefined }),
            entry(broken),
            entry('/nowhere/at/all'),
            entry(undefined),
        ]
        const out = await errorsForAgent([...fine, ...bad], 'chat')
        expect(out.slice(0, 2)).toEqual(fine)
        for (const e of out.slice(2)) {
            expect(JSON.stringify(e)).not.toContain('SECRET')
            expect(e.message).toBe(WITHHELD)
        }
        expect(out[5]!.stack).toBe('    at parse (http://localhost/a.js:1:2)\nload@http://localhost/a.js:3:4')
    })

    test('a frame-shaped line of a cause goes, and the frames of every engine stay', async () => {
        const hiding = makeVault({ 'Private/a.md': 'x', '.settings': RULES })
        const line = '    at SECRET (http://x/y:1:2)'
        const frames = ['    at async http://x/b.js:3:4', '    at boom (/$bunfs/root/a.js:1:2)', 'global code@tauri://localhost/a.js:1:2', 'f@tauri://localhost/a.js:3:4']
        const e = entry(hiding, { where: 'preview: image Private/a.md', message: `outer (cause: bad line:\n${line})`, stack: ['Error: bad line:', line, ...frames].join('\n') })
        expect((await errorsForAgent([e], 'chat'))[0]!.stack).toBe(frames.join('\n'))
    })

    test('a route stays; the channel decides what counts as hidden', async () => {
        const vault = makeVault({ 'a.md': '---\nvisibility: chat-only\n---\n' })
        const e = entry(vault, { kind: 'server', where: 'POST /rows', message: 'bad line in a.md: SECRET' })
        expect((await errorsForAgent([e], 'chat'))[0]).toEqual(e)
        expect((await errorsForAgent([e], 'daemon'))[0]).toMatchObject({ message: WITHHELD, where: 'POST /rows' })
    })
})

test('an agent is not sent a summary made before the note last changed', async () => {
    const vault = makeVault({ 'trip.md': 'new text' })
    mkdirSync(join(summariesFile(vault), '..'), { recursive: true })
    writeFileSync(summariesFile(vault), `${JSON.stringify({ path: 'trip.md', hash: contentHash('old'), summary: 'OLD', points: [] })}\n`)
    const docs = (currentSummariesOnly: boolean) =>
        gatherAskDocs({ vault, question: 'trip?', now: new Date(), memoryDir: join(vault, '.daemon/memory'), channel: 'chat', hits: ['trip.md'], allowed: () => true, currentSummariesOnly })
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
    const chat = { id: 'held-rules', deniedEntries: [], visibilityDirty: false } as unknown as ChatSession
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

describe('the settings, hooks and skills of Claude Code in a subfolder', () => {
    test('are closed to a script on macOS at any depth, made later and moved in from a temp folder included', async () => {
        const vault = realpathSync(makeVault({ 's.md': '---\nvisibility: hidden\n---\n', '.claude/notes.md': 'x' }))
        const list = sandboxDenyWrite(await buildDenyPaths(vault, 'chat'), vault, 'darwin')
        for (const p of ['a/.claude', 'a/.claude/skills/x/SKILL.md', 'a/b/c/.claude/settings.json']) expect(holds(list, join(vault, p)), p).toBe(true)
        const elsewhere = sandboxDenyWrite([{ rel: 's.md', abs: '/v/s.md' }], '/v', 'darwin')
        for (const p of ['/v/a/.claude', '/tmp/a/.claude/skills/x/SKILL.md', '/tmp/.claude', join(sandboxAllowWrite()[0]!, 'a/.claude/hooks')]) expect(holds(elsewhere, p), p).toBe(true)
        for (const p of ['a/new.md', 'a/claude/x.md', 'a/.claude.md', '.claude/notes.md', '.claude/new.md']) expect(holds(list, join(vault, p)), p).toBe(false)
    })

    test('on Linux each folder that is there is read-only, and one in a closed worktree is left to that', async () => {
        const vault = realpathSync(makeVault({ 's.md': '---\nvisibility: hidden\n---\n', 'a/.claude/skills/x/SKILL.md': 'x', '.claude/notes.md': 'x', '.claude/worktrees/w/.claude/a.md': 'x' }))
        const list = sandboxDenyWrite(await buildDenyPaths(vault, 'chat'), vault, 'linux')
        const at = join(vault, 'a/.claude')
        expect(list).toContain(at)
        expect(list).not.toContain(join(vault, '.claude'))
        expect(list).not.toContain(join(vault, '.claude/worktrees/w/.claude'))
        // Claude Code puts files there to keep these from being made, which it can only do before the folder is closed
        expect(list.slice(list.indexOf(at) - 2, list.indexOf(at) + 1)).toEqual([join(at, 'commands'), join(at, 'agents'), at])
    })

    test('are closed on macOS in any letter case', async () => {
        const vault = realpathSync(makeVault({ 's.md': '---\nvisibility: hidden\n---\n' }))
        const list = sandboxDenyWrite(await buildDenyPaths(vault, 'chat'), vault, 'darwin')
        for (const p of ['a/.CLAUDE/skills/x/SKILL.md', 'a/b/.Claude']) expect(holds(list, join(vault, p)), p).toBe(true)
    })

    test('do not close a vault in a temp folder that is a link', async () => {
        const at = realpathSync(makeVault({ 'real/.claude/v/s.md': '---\nvisibility: hidden\n---\n' }))
        symlinkSync(join(at, 'real'), join(at, 'tmp'))
        const before = process.env.TMPDIR
        process.env.TMPDIR = join(at, 'tmp')
        try {
            for (const top of ['real', 'tmp']) {
                const vault = join(at, top, '.claude/v')
                const list = sandboxDenyWrite(await buildDenyPaths(vault, 'chat'), vault, 'darwin')
                for (const t of ['real', 'tmp']) expect(holds(list, join(at, t, '.claude/v/open.md')), `${top} ${t}`).toBe(false)
            }
        } finally {
            if (before === undefined) delete process.env.TMPDIR
            else process.env.TMPDIR = before
        }
    })

    test('do not close a vault that is in such a folder itself', async () => {
        const vault = realpathSync(makeVault({ '.claude/worktrees/v/s.md': '---\nvisibility: hidden\n---\n' })) + '/.claude/worktrees/v'
        const list = sandboxDenyWrite(await buildDenyPaths(vault, 'chat'), vault, 'darwin')
        expect(holds(list, join(vault, 'open.md'))).toBe(false)
        expect(holds(list, join(vault, 'a/.claude/skills'))).toBe(true)
    })
})

describe('the main checkout of a vault that is in a git worktree', () => {
    const repo = (inside = '') => {
        const main = realpathSync(makeVault({ '.git/HEAD': 'ref: refs/heads/main\n', '.git/worktrees/w/commondir': '../..\n', '.git/worktrees/w/HEAD': 'ref: refs/heads/w\n' }))
        const top = realpathSync(makeVault({ '.git': `gitdir: ${main}/.git/worktrees/w\n` }))
        const vault = join(top, inside)
        mkdirSync(join(vault, 'Private'), { recursive: true })
        writeFileSync(join(vault, 's.md'), '---\nvisibility: hidden\n---\n')
        writeFileSync(join(vault, 'Private/a.md'), 'x')
        writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Private: hidden\n  Later: hidden\n')
        return { main: join(main, inside), vault }
    }

    test('has its copy of each hidden note closed, and no other', async () => {
        for (const inside of ['', 'notes/v']) {
            const { main, vault } = repo(inside)
            const deny = await buildDenyPaths(vault, 'chat')
            expect(deny.filter(e => e.kind === undefined).map(e => e.rel).sort()).toEqual(['Private/a.md', 's.md'])
            for (const platform of ['darwin', 'linux'] as const) {
                for (const p of ['s.md', 'Private/a.md', 'Later/new.md']) {
                    expect(ruled(buildAgentDeny(deny, platform), 'Read', join(main, p)), p).toBe(true)
                    expect(holds(claudeSandboxDenyRead(deny, vault, platform), join(main, p)), p).toBe(true)
                }
                expect(holds(claudeSandboxDenyRead(deny, vault, platform), join(main, 'open.md'))).toBe(false)
            }
            // one rule for a folder that is hidden whole, there as in the vault
            expect(holds(claudeSandboxDenyRead(deny, vault, 'darwin'), join(main, 'Private/other.md'))).toBe(true)
        }
    })

    const git = (cwd: string, ...a: string[]) => {
        const p = Bun.spawnSync(['git', '-c', 'user.name=a', '-c', 'user.email=a@example.com', '-c', 'protocol.file.allow=always', ...a], { cwd })
        expect(p.exitCode, p.stderr.toString()).toBe(0)
    }
    const NOTES = { 's.md': '---\nvisibility: hidden\n---\n', 'open.md': 'x' }
    const holdsCopy = async (vault: string, main: string) => {
        for (const platform of ['darwin', 'linux'] as const) {
            const deny = await buildDenyPaths(vault, 'chat')
            const list = claudeSandboxDenyRead(deny, vault, platform)
            expect(holds(list, join(main, 's.md')), platform).toBe(true)
            expect(ruled(buildAgentDeny(deny, platform), 'Read', join(main, 's.md')), platform).toBe(true)
            expect(holds(list, join(main, 'open.md')), platform).toBe(false)
        }
        const gate = await gateCliInvocation(['search', 'x', '--vault', main], { BISMUTH_AGENT_CHANNEL: 'chat', BISMUTH_VAULT: vault })
        expect(gate.allowed).toBe(false)
    }

    test('is found for a submodule, which its git folder names, moved with the repository around it or not', async () => {
        const from = realpathSync(makeVault(NOTES))
        for (const a of [['init', '-q'], ['add', '-A'], ['commit', '-qm', 'x']]) git(from, ...a)
        const around = realpathSync(tempDir('hidden-sub-'))
        const old = join(around, 'old')
        mkdirSync(old)
        git(old, 'init', '-q')
        git(old, 'submodule', '--quiet', 'add', from, 'notes/sub')
        const vault = join(around, 'tree')
        git(join(old, 'notes/sub'), 'worktree', 'add', '-q', '-b', 'w', vault)
        await holdsCopy(vault, join(old, 'notes/sub'))
        // as git writes it with `extensions.worktreeConfig`, and quoted
        const store = join(old, '.git/modules/notes/sub')
        writeFileSync(join(store, 'config'), '[core]\n\tbare = false\n[other]\n\tworktree = /usr\n')
        writeFileSync(join(store, 'config.worktree'), '[core] worktree = "../../../../notes/sub" ; here\n')
        await holdsCopy(vault, join(old, 'notes/sub'))
        // a config that names a folder of the system closes nothing there
        writeFileSync(join(store, 'config.worktree'), '[core]\n\tworktree = /usr\n')
        expect(otherCheckoutForms(vault)('bin').filter(p => p.startsWith('/usr'))).toEqual([])
    })

    test('is found with --separate-git-dir around the vault or the git folder, or named as that is', async () => {
        for (const [main, store, tree] of [['notes', 'gits/notes.git', 'notes/trees/w'], ['notes', 'notes/.store', 'w'], ['notes', 'gits/notes.git', 'w'], ['notes', 'gits/.notes', 'w'], ['notes', 'gits/notes/.git', 'w']] as const) {
            const around = realpathSync(tempDir('hidden-apart-'))
            const at = (p: string) => join(around, p)
            mkdirSync(at('gits/notes'), { recursive: true })
            mkdirSync(at(main))
            git(at(main), 'init', '-q', `--separate-git-dir=${at(store)}`)
            for (const [f, text] of Object.entries(NOTES)) writeFileSync(join(at(main), f), text)
            git(at(main), 'add', 's.md', 'open.md')
            git(at(main), 'commit', '-qm', 'x')
            git(at(main), 'worktree', 'add', '-q', '-b', 'w', at(tree))
            await holdsCopy(at(tree), at(main))
        }
    })

    test('stays closed when a folder of the vault, or the vault, gets a repository of its own', async () => {
        for (const git of [{ '.git/HEAD': 'ref: refs/heads/main\n' }, { '.git': 'gitdir: /nowhere\n' }]) {
            const { main, vault } = repo('notes/v')
            for (const [f, text] of Object.entries(git)) {
                mkdirSync(join(vault, f, '..'), { recursive: true })
                writeFileSync(join(vault, f), text)
            }
            expect(holds(claudeSandboxDenyRead(await buildDenyPaths(vault, 'chat'), vault, 'linux'), join(main, 's.md'))).toBe(true)
        }
    })

    test('has a note closed where a link to it leads', async () => {
        const { main, vault } = repo('notes/v')
        const top = join(main, '../..')
        mkdirSync(join(top, 'shared'))
        writeFileSync(join(top, 'shared/far.md'), 'x')
        mkdirSync(join(main, 'Private'), { recursive: true })
        writeFileSync(join(main, 'open.md'), 'x')
        for (const [name, to] of [['a.md', '../../../shared/far.md'], ['b.md', '../open.md']] as const) symlinkSync(to, join(main, 'Private', name))
        writeFileSync(join(vault, 'Private/b.md'), 'x')
        for (const platform of ['darwin', 'linux'] as const) {
            const list = claudeSandboxDenyRead(await buildDenyPaths(vault, 'chat'), vault, platform)
            expect(holds(list, join(top, 'shared/far.md')), platform).toBe(true)
            expect(holds(list, join(main, 'open.md')), platform).toBe(false)
        }
    })

    test('never closes the vault itself, and an ordinary repository has none', async () => {
        const main = realpathSync(makeVault({ '.git/HEAD': 'ref: refs/heads/main\n', '.git/worktrees/w/commondir': '../..\n', '.git/worktrees/w/HEAD': 'x' }))
        const vault = join(main, 'wt/w')
        mkdirSync(vault, { recursive: true })
        writeFileSync(join(vault, '.git'), `gitdir: ${main}/.git/worktrees/w\n`)
        writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  wt: hidden\n')
        expect(otherCheckoutForms(vault)('wt')).toEqual([])
        expect(otherCheckoutForms(vault)('a.md')).toEqual([join(main, 'a.md')])
        expect(holds(claudeSandboxDenyRead(await buildDenyPaths(vault, 'chat'), vault, 'linux'), join(vault, 'open.md'))).toBe(false)
        expect(otherCheckoutForms(main)('a.md')).toEqual([])
    })
})

describe('a linked worktree of the repository a vault is in, wherever it is', () => {
    const git = (cwd: string, ...a: string[]) => {
        const p = Bun.spawnSync(['git', '-c', 'user.name=a', '-c', 'user.email=a@example.com', ...a], { cwd })
        expect(p.exitCode, p.stderr.toString()).toBe(0)
    }
    const NOTES = { 's.md': '---\nvisibility: hidden\n---\n', 'Private/a.md': 'x', 'open.md': 'x', '.settings': RULES }
    /** A repository with `NOTES` at `at` in it. */
    const repo = (at = '') => {
        const top = realpathSync(makeVault(Object.fromEntries(Object.entries(NOTES).map(([f, text]) => [join(at, f), text]))))
        git(top, 'init', '-q')
        git(top, 'add', '-A')
        git(top, 'commit', '-qm', 'x')
        return top
    }
    const away = () => join(realpathSync(tempDir('hidden-tree-')), 'tree')
    const closed = async (vault: string, path: string) => {
        const deny = await buildDenyPaths(vault, 'chat')
        return (['darwin', 'linux'] as const).map(platform => ({
            read: ruled(buildAgentDeny(deny, platform), 'Read', path),
            shell: holds(claudeSandboxDenyRead(deny, vault, platform), path),
        }))
    }
    const ALL = [{ read: true, shell: true }, { read: true, shell: true }]
    const NONE = [{ read: false, shell: false }, { read: false, shell: false }]

    test.each(['', 'notes/v'])('is closed whole, for a vault at "%s" in it, and stays so for one that is a worktree itself', async at => {
        const top = repo(at)
        const [one, two] = [away(), away()]
        git(top, 'worktree', 'add', '-q', '-b', 'one', one)
        git(top, 'worktree', 'add', '-q', '-b', 'two', two)
        // as git writes the record with `worktree.useRelativePaths`
        const record = join(top, '.git/worktrees/tree1/gitdir')
        writeFileSync(record, `${relative(join(record, '..'), join(two, '.git'))}\n`)
        for (const p of [join(one, at, 's.md'), join(two, at, 'Private/a.md'), join(two, 'moved.md')]) expect(await closed(join(top, at), p), p).toEqual(ALL)
        expect(await closed(join(one, at), join(two, at, 's.md'))).toEqual(ALL)
        expect(await closed(join(one, at), join(top, at, 's.md'))).toEqual(ALL)
        expect(await closed(join(one, at), join(one, at, 'open.md'))).toEqual(NONE)
        expect(sandboxDenyWrite(await buildDenyPaths(join(top, at), 'chat'), join(top, at), 'linux')).toContain(one)
    })

    test('is closed beside a bare repository, and at its real place when it is reached through a link', async () => {
        const top = repo()
        const project = realpathSync(tempDir('hidden-bare-'))
        git(project, 'clone', '-q', '--bare', top, '.bare')
        for (const name of ['main', 'other']) git(join(project, '.bare'), 'worktree', 'add', '-q', '-b', `b-${name}`, join(project, name))
        expect(await closed(join(project, 'main'), join(project, 'other/s.md'))).toEqual(ALL)
        const link = join(realpathSync(tempDir('hidden-link-')), 'l')
        symlinkSync(join(project, 'other'), link)
        writeFileSync(join(project, '.bare/worktrees/other/gitdir'), `${link}/.git\n`)
        expect(await closed(join(project, 'main'), join(project, 'other/s.md'))).toEqual(ALL)
    })

    test('is closed in the vault too, for a command as well', async () => {
        const vault = repo()
        git(vault, 'worktree', 'add', '-q', '-b', 'in', 'trees/in')
        expect(await closed(vault, join(vault, 'trees/in/Private/a.md'))).toEqual(ALL)
        const deny = await buildDenyPaths(vault, 'chat')
        expect(isDeniedPath(deny, 'trees/in/Private/a.md')).toBe(true)
        expect(isDeniedPath(deny, 'open.md')).toBe(false)
    })

    onMac('is closed in the vault for a command in the sandbox, which lists the rest', async () => {
        const vault = repo()
        git(vault, 'worktree', 'add', '-q', '-b', 'in', 'trees/in')
        const plan = await inside(vault, PLAN('chat'))
        expect(plan.determined).toBe(true)
        expect(plan.entries.map((d: DenyEntry) => d.rel)).toContain('trees/in')
        const listed = await inside(vault, `const { listMarkdown } = await import('./src/files'); console.log(JSON.stringify(await listMarkdown(process.env.VAULT)))`)
        expect(listed).toContain('open.md')
        expect(listed.filter((f: string) => f.startsWith('trees/'))).toEqual([])
    })

    test('is closed while its disk is away, once the repository has moved, and whatever its own `.git` says', async () => {
        const old = repo()
        const [tree, gone] = [away(), away()]
        git(old, 'worktree', 'add', '-q', '-b', 'one', tree)
        git(old, 'worktree', 'add', '-q', '-b', 'two', gone)
        rmSync(gone, { recursive: true })
        const vault = `${old}-moved`
        renameSync(old, vault)
        try {
            for (const p of [tree, gone]) expect(await closed(vault, join(p, 's.md')), p).toEqual(ALL)
            writeFileSync(join(tree, '.git'), 'gitdir: /nowhere\n')
            expect(await closed(vault, join(tree, 's.md'))).toEqual(ALL)
            rmSync(join(tree, '.git'))
            expect(await closed(vault, join(tree, 's.md'))).toEqual(ALL)
        } finally {
            rmSync(vault, { recursive: true })
        }
    })

    test('is only what git lists: a script that writes a list of its own closes no folder of the system', async () => {
        const listed = async (vault: string) => claudeSandboxDenyRead(await buildDenyPaths(vault, 'chat'), vault, 'linux')
        const own = repo()
        mkdirSync(join(own, 'worktrees/a'), { recursive: true })
        writeFileSync(join(own, 'worktrees/a/gitdir'), '/usr/.git\n')
        expect(await listed(own)).not.toContain('/usr')
        const none = realpathSync(makeVault(NOTES))
        mkdirSync(join(none, '.git/worktrees/a'), { recursive: true })
        writeFileSync(join(none, '.git/HEAD'), 'ref: refs/heads/main\n')
        for (const named of ['/usr/.git', '/usr/./.git', '/nowhere/../usr/.git', `${'../'.repeat(40)}usr/.git`]) {
            writeFileSync(join(none, '.git/worktrees/a/gitdir'), `${named}\n`)
            const list = await listed(none)
            expect(list.filter(p => resolve(p) === '/usr'), named).toEqual([])
        }
        // nor one that has the name of a hidden note
        writeFileSync(join(none, 'bin'), NOTES['s.md'])
        writeFileSync(join(none, 'usr'), NOTES['s.md'])
        for (const named of ['/usr/.git', '/.git']) {
            writeFileSync(join(none, '.git/worktrees/a/gitdir'), `${named}\n`)
            const list = await listed(none)
            expect(list.filter(p => ['/usr', '/usr/bin', '/bin'].includes(resolve(p))), named).toEqual([])
        }
    })

    test('of a repository in the vault that holds a hidden note is closed too', async () => {
        const vault = realpathSync(makeVault({ 'open.md': 'x', 'code/s.md': NOTES['s.md'] }))
        const tree = away()
        const code = join(vault, 'code')
        for (const a of [['init', '-q'], ['add', '-A'], ['commit', '-qm', 'x'], ['worktree', 'add', '-q', '-b', 'one', tree]]) git(code, ...a)
        expect(await closed(vault, join(tree, 's.md'))).toEqual(ALL)
    })

    test('in the vault is not moved with the folder around it, and its name is no hidden word', async () => {
        const vault = repo()
        git(vault, 'worktree', 'add', '-q', '-b', 'in', 'trees/draft')
        git(vault, 'worktree', 'add', '-q', '-b', 'word', 'draft')
        // no note in the worktree is hidden by itself, so only the worktree holds the folder in place
        rmSync(join(vault, 's.md'))
        for (const t of ['trees/draft', 'draft']) for (const f of ['s.md', 'Private']) rmSync(join(vault, t, f), { recursive: true })
        const deny = await buildDenyPaths(vault, 'chat')
        for (const p of ['trees/draft', 'trees', 'draft']) expect(writeDeniedPath(deny, p, () => null), p).toBe(true)
        const gate = (argv: string[]) => decideCliGate(argv, deny, { vaultRoot: vault }).allowed
        for (const argv of [['search', 'drafts of growth'], ['search', 'draft'], ['search', '--query=draft'], ['task', 'list', '--status', 'draft']]) expect(gate(argv), argv.join(' ')).toBe(true)
        expect(gate(['search', 'draft/open.md'])).toBe(false)
        expect(gate(['read', 'draft/open.md'])).toBe(false)
    })

    test('that the vault is, inside its main checkout, closes nothing at its own path again', async () => {
        const top = repo()
        git(top, 'worktree', 'add', '-q', '-b', 'in', 'wt')
        const vault = join(top, 'wt')
        expect(await closed(vault, join(vault, 'wt/s.md'))).toEqual(NONE)
        expect(await closed(vault, join(top, 's.md'))).toEqual(ALL)
    })

    test('is no vault for a command of an agent, and gives it no file', async () => {
        const vault = repo()
        const tree = away()
        git(vault, 'worktree', 'add', '-q', '-b', 'in', 'draft')
        git(vault, 'worktree', 'add', '-q', '-b', 'one', tree)
        // an older copy of the rules hides less
        for (const t of [join(vault, 'draft'), tree]) writeFileSync(join(t, '.settings'), 'x: 1\n')
        for (const t of [join(vault, 'draft'), tree]) rmSync(join(t, 's.md'))
        const gate = async (env: Record<string, string>, ...argv: string[]) => (await gateCliInvocation(argv, { BISMUTH_AGENT_CHANNEL: 'chat', ...env })).allowed
        const env = { BISMUTH_VAULT: vault }
        const cwd = process.cwd()
        process.chdir(vault)
        try {
            for (const at of [join(vault, 'draft'), './draft', 'draft', tree, relative(vault, tree), join(tree, 'Private')])
                for (const e of [env, {}]) {
                    expect(await gate(e, 'search', 'x', '--vault', at), at).toBe(false)
                    expect(await gate(e, 'search', 'x', `--vault=${at}`), at).toBe(false)
                    expect(await gate(e, 'search', 'x', '--dir', at), at).toBe(false)
                }
            expect(await gate(env, 'search', join(tree, 'open.md'))).toBe(false)
            // a folder above holds the vault's notes with none of its rules
            for (const at of ['..', dirname(tree)]) expect(await gate(env, 'search', 'x', '--vault', at), at).toBe(false)
            // from a worktree, the main checkout is a second copy too, and a word with a slash is no path
            writeFileSync(join(tree, '.settings'), RULES)
            expect(await gate({ BISMUTH_VAULT: tree }, 'search', 'x', '--vault', vault)).toBe(false)
            process.chdir(tree)
            for (const argv of [['search', 'and/or'], ['read', 'sub/open.md'], ['search', 'x', '--vault', '.']]) expect(await gate({ BISMUTH_VAULT: tree }, ...argv), argv.join(' ')).toBe(true)
            expect(isDeniedPath(await buildDenyPaths('.', 'chat'), 'open.md')).toBe(false)
            for (const argv of [['search', 'and/or'], ['read', 'sub/open.md']]) expect(await gate(env, ...argv), argv.join(' ')).toBe(true)
            // the session's own vault is named from a worktree of it that hides notes too
            for (const argv of [['search', 'x', '--vault', vault], ['read', join(vault, 'open.md'), '--vault', vault], ['search', 'x', '--dir', vault]]) expect(await gate(env, ...argv), argv.join(' ')).toBe(true)
            for (const argv of [['read', 's.md', '--vault', vault], ['search', 'x', '--vault', tree], ['search', join(tree, 'open.md')]]) expect(await gate(env, ...argv), argv.join(' ')).toBe(false)
            process.chdir(vault)
            for (const argv of [['search', 'draft'], ['search', 'a/b'], ['search', 'x', '--vault', vault], ['search', 'x', '--vault', '.']]) expect(await gate(env, ...argv), argv.join(' ')).toBe(true)
        } finally {
            process.chdir(cwd)
        }
    })

    test('that the vault is in keeps the main checkout closed, whatever `.git` a script puts in the vault', async () => {
        const top = repo('vault')
        const tree = away()
        git(top, 'worktree', 'add', '-q', '-b', 'one', tree)
        const vault = join(tree, 'vault')
        for (const p of ['s.md', 'Private/a.md']) expect(await closed(vault, join(top, 'vault', p)), p).toEqual(ALL)
        mkdirSync(join(vault, '.git'))
        writeFileSync(join(vault, '.git/HEAD'), 'ref: refs/heads/main\n')
        writeFileSync(join(vault, '.git/commondir'), `${top}/.git\n`)
        for (const p of ['s.md', 'Private/a.md']) expect(await closed(vault, join(top, 'vault', p)), p).toEqual(ALL)
    })

    test('stays closed when a folder that holds it and the repository gets another name', async () => {
        const around = realpathSync(tempDir('hidden-moves-'))
        const old = join(around, 'old')
        mkdirSync(old)
        git(old, 'clone', '-q', repo(), 'vault')
        const vault = join(old, 'vault')
        git(vault, 'worktree', 'add', '-q', '-b', 'in', 'trees/in')
        git(vault, 'worktree', 'add', '-q', '-b', 'by', '../by')
        renameSync(old, join(around, 'new'))
        const moved = join(around, 'new/vault')
        for (const p of [join(moved, 'trees/in/Private/a.md'), join(around, 'new/by/s.md')]) expect(await closed(moved, p), p).toEqual(ALL)
        // a folder that only has the name of a worktree is none
        const own = repo()
        git(own, 'worktree', 'add', '-q', '-b', 'x', join(away(), 'notes'))
        mkdirSync(join(own, 'notes/.git'), { recursive: true })
        writeFileSync(join(own, 'notes/open.md'), 'x')
        expect(await closed(own, join(own, 'notes/open.md'))).toEqual(NONE)
        // a submodule is another repository
        rmSync(join(own, 'notes/.git'), { recursive: true })
        writeFileSync(join(own, 'notes/.git'), 'gitdir: ../.git/modules/notes\n')
        expect(await closed(own, join(own, 'notes/open.md'))).toEqual(NONE)
    })

    test('is closed in a vault where the only hidden folder is not there yet', async () => {
        const vault = repo()
        git(vault, 'worktree', 'add', '-q', '-b', 'in', 'trees/in')
        for (const f of ['s.md', 'Private']) for (const at of [vault, join(vault, 'trees/in')]) rmSync(join(at, f), { recursive: true })
        const deny = await buildDenyPaths(vault, 'chat')
        expect(isDeniedPath(deny, 'trees/in/open.md')).toBe(true)
        expect(isDeniedPath(deny, 'open.md')).toBe(false)
    })

    test('in the temp folder of the shell stays in place, with the folders above it', async () => {
        const temp = join(realpathSync(tmpdir()), `claude-${process.getuid?.()}`)
        const made = !existsSync(temp)
        const folder = join(temp, `hidden-tree-${process.pid}-${Date.now()}`)
        const vault = repo()
        mkdirSync(folder, { recursive: true })
        try {
            git(vault, 'worktree', 'add', '-q', '-b', 'one', join(folder, 'tree'))
            expect(sessionAllowWrite(await buildDenyPaths(vault, 'chat'), vault, 'linux')).toContain(folder)
        } finally {
            rmSync(folder, { recursive: true })
            if (made) rmdirSync(temp)
        }
    })

    onMac('of a repository in the vault is closed for a command in the sandbox too', async () => {
        const vault = realpathSync(makeVault({ 'open.md': 'x', 'code/s.md': NOTES['s.md'] }))
        const code = join(vault, 'code')
        for (const a of [['init', '-q'], ['add', '-A'], ['commit', '-qm', 'x'], ['worktree', 'add', '-q', '-b', 'one', join(vault, 'code-wt')]]) git(code, ...a)
        const plan = await inside(vault, PLAN('chat'))
        expect(plan.determined).toBe(true)
        expect(plan.entries.map((d: DenyEntry) => d.rel)).toContain('code-wt')
    })

    test('has its copy of each hidden note closed when it holds the vault, and nothing else', async () => {
        const around = realpathSync(tempDir('hidden-around-'))
        const vault = join(around, 'in/vault')
        mkdirSync(join(around, 'in'))
        git(around, 'clone', '-q', repo(), vault)
        const record = join(vault, '.git/worktrees/around')
        mkdirSync(record, { recursive: true })
        for (const [f, text] of [['gitdir', `${around}/.git\n`], ['commondir', '../..\n'], ['HEAD', 'ref: refs/heads/around\n']] as const) writeFileSync(join(record, f), text)
        writeFileSync(join(around, '.git'), `gitdir: ${record}\n`)
        for (const p of ['s.md', 'Private/a.md']) expect(await closed(vault, join(around, p)), p).toEqual(ALL)
        for (const p of ['open.md', 'in/vault/open.md']) expect(await closed(vault, join(around, p)), p).toEqual(NONE)
    })

    test('is looked for by name: no folder above the vault is listed, and none without a worktree of its own', async () => {
        const vault = repo()
        const listed = async () => {
            const spy = spyOn(fs, 'readdirSync')
            try {
                await buildDenyPaths(vault, 'chat')
                return spy.mock.calls.map(c => String(c[0]))
            } finally {
                spy.mockRestore()
            }
        }
        const above = (list: string[]) => list.filter(d => vault.startsWith(`${d}/`) || d === '/')
        const none = await listed()
        expect(none.length).toBeGreaterThan(0)
        expect(above(none)).toEqual([])
        git(vault, 'worktree', 'add', '-q', '-b', 'in', 'trees/in')
        git(vault, 'worktree', 'add', '-q', '-b', 'one', away())
        const some = await listed()
        expect(above(some)).toEqual([])
        // the records of a git folder are read once
        expect(some.filter(d => d === join(vault, '.git/worktrees')).length).toBe(1)
    })

    test('stays open in a vault that hides nothing', async () => {
        const vault = repo()
        const tree = away()
        git(vault, 'worktree', 'add', '-q', '-b', 'one', tree)
        writeFileSync(join(vault, 's.md'), 'x')
        writeFileSync(join(vault, '.settings'), 'x: 1\n')
        expect(await closed(vault, join(tree, 's.md'))).toEqual(NONE)
    })
})

describe('a folder that is not the vault, given to a command of an agent', () => {
    const vaultWith = (more: Record<string, string> = {}) => realpathSync(makeVault({ 's.md': '---\nvisibility: hidden\n---\n', 'Private/a.md': 'x', 'open.md': 'x', 'Pub/b.md': 'x', '.settings': `${RULES}  Later: hidden\n`, '.daemon/memory/m.md': 'x', ...more }))
    const allowed = async (vault: string, ...argv: string[]) => (await gateCliInvocation(argv, { BISMUTH_AGENT_CHANNEL: 'chat', BISMUTH_VAULT: vault })).allowed
    const folder = (links: Record<string, string>) => {
        const f = realpathSync(makeVault({ 'own.md': 'x', '.daemon/processes/p.md': 'x' }))
        for (const [name, to] of Object.entries(links)) symlinkSync(to, join(f, name))
        return f
    }

    test('is refused when a link in it leads to something hidden, whatever the command', async () => {
        const vault = vaultWith()
        const far = realpathSync(makeVault({ 'far.md': 'x' }))
        symlinkSync(far, join(vault, 'Private/Far'))
        const folders = ([{ L: join(vault, 'Private') }, { 'x.md': join(vault, 'Private/a.md') }, { L: vault }, { L: join(vault, 'Later') }, { 'new.md': join(vault, 'Private/new.md') }, { L: far }, { L: join(vault, '.daemon/processes') }, { '.settings': join(vault, 'Private/a.md') }] as Record<string, string>[]).map(folder)
        // a link to a link, and one below the top
        const nested = folder({})
        mkdirSync(join(nested, 'sub'))
        symlinkSync(join(folders[0]!, 'L'), join(nested, 'sub/M'))
        for (const f of [...folders, nested])
            for (const argv of [['read', 'L/a.md'], ['search', 'x'], ['write', 'L/new.md'], ['tree'], ['page', 'list'], ['memory', 'recall', 'x'], ['settings', 'get']]) {
                expect(await allowed(vault, ...argv, '--vault', f), `${argv.join(' ')} ${f}`).toBe(false)
                expect(await allowed(vault, ...argv, `--dir=${f}`), `${argv.join(' ')} ${f}`).toBe(false)
            }
        // the folder itself, and a path through it with no root named
        expect(await allowed(vault, 'read', 'far.md', '--vault', far)).toBe(false)
        expect(await allowed(vault, 'pdf', 'pages', 'open.pdf', '--order', join(folders[0]!, 'L/a.pdf'))).toBe(false)
    }, 20_000)

    test('is refused when the walk passes the link by, the name lacks its ending, or the command is for a vault in trouble', async () => {
        const vault = vaultWith()
        // below a folder the walk passes by, and a note that its own text or the folder's own rules hide
        const git = folder({})
        mkdirSync(join(git, 'sub/.git'), { recursive: true })
        symlinkSync(join(vault, 'Private/a.md'), join(git, 'sub/.git/-n.md'))
        expect(await allowed(vault, 'highlights', '-d/../sub/.git/-n', '--vault', git)).toBe(false)
        symlinkSync(join(vault, 'Private'), join(git, 'sub/.git/L'))
        expect(await allowed(vault, 'read', 'sub/.git/L/a.md', '--vault', git)).toBe(false)
        // named without the ending that the command adds
        const bare = folder({})
        mkdirSync(join(bare, 'sub/.git'), { recursive: true })
        writeFileSync(join(vault, 'Private/j.base.jsonl'), '{"type":"base"}\n')
        for (const [name, to] of [['x.md', 'a.md'], ['j.base.jsonl', 'j.base.jsonl']] as const) symlinkSync(join(vault, 'Private', to), join(bare, 'sub/.git', name))
        for (const argv of [['note', 'check', 'sub/.git/x'], ['base', 'read', 'sub/.git/j']]) expect(await allowed(vault, ...argv, '--vault', bare), argv.join(' ')).toBe(false)
        // one that is for a vault in trouble reads no hidden note either
        for (const at of [join(vault, 'Private'), dirname(vault), folder({ L: join(vault, 'Private') })]) expect(await allowed(vault, 'doctor', '--fix', '--vault', at), at).toBe(false)
        mkdirSync(join(vault, 'Notes'))
        writeFileSync(join(vault, 'Notes/s.md'), '---\nvisibility: hidden\n---\nx')
        for (const to of ['Notes', 'Private']) {
            const pages = folder({ '.daemon/pages': join(vault, to) })
            writeFileSync(join(pages, '.settings'), 'folderVisibility:\n  .daemon/pages: hidden\n')
            expect(await allowed(vault, 'page', 'list', '--vault', pages), to).toBe(false)
        }
    })

    test('is refused when it is a folder of the vault with rules of its own, or the memory folder with such a link', async () => {
        const vault = vaultWith({ 'Pub/.settings': 'x: 1\n', 'Pub/Secret/c.md': 'x', '.daemon/memory/h.md': '---\nvisibility: hidden\n---\n', '.settings': `${RULES}  Pub/Secret: hidden\n` })
        expect(await allowed(vault, 'read', 'Secret/c.md', '--vault', join(vault, 'Pub'))).toBe(false)
        const memory = join(vault, '.daemon/memory')
        for (const argv of [['checkpoint', 'diff', 'dream', '--dir', memory], ['checkpoint', 'advance', 'dream', '--dir', memory], ['read', 'm.md', '--vault', memory], ['doctor', '--vault', '/nowhere']]) expect(await allowed(vault, ...argv), argv.join(' ')).toBe(true)
        symlinkSync(join(vault, 'Private'), join(memory, 'L'))
        expect(await allowed(vault, 'read', 'L/a.md', '--vault', memory)).toBe(false)
        expect(await allowed(vault, 'read', 'L/a.md', '--vault', memory, '--memory', memory)).toBe(false)
    })

    test('nor does a link in the vault itself open the files that hold the key of the app', async () => {
        const vault = vaultWith()
        mkdirSync(runRegistryDir(), { recursive: true })
        writeFileSync(join(runRegistryDir(), 'x.json'), '{}')
        symlinkSync(runRegistryDir(), join(vault, 'R'))
        for (const [name, to] of [['K.md', join(runRegistryDir(), 'x.json')], ['N.md', join(runRegistryDir(), 'new.json')], ['Q', '.daemon/processes'], ['D.md', '.daemon/processes/d.md'], ['x.png.md', '.daemon/processes/x.md']] as const) symlinkSync(to, join(vault, name))
        for (const argv of [['read', 'R/x.json'], ['find', 'K.md', 'key'], ['note', 'headings', 'K.md'], ['write', 'N.md', '--content', 'x'], ['write', 'Q/new.md', '--content', 'x'], ['note', 'new', 'D'], ['prop', 'set', 'x.png', 'command', 'x']]) expect(await allowed(vault, ...argv), argv.join(' ')).toBe(false)
        expect(await allowed(vault, 'read', 'open.md')).toBe(true)
        // the drawing beside a picture, which `highlights` opens by the name of the picture
        writeFileSync(join(vault, 'Private/i.png.draw'), '')
        mkdirSync(join(vault, 'sub/.git'), { recursive: true })
        for (const at of ['o.png.draw', 'sub/.git/i.png.draw']) symlinkSync(join(vault, 'Private/i.png.draw'), join(vault, at))
        writeFileSync(join(vault, 'open.png'), 'x')
        for (const p of ['o.png', 'sub/.git/i.png']) expect(await allowed(vault, 'highlights', p), p).toBe(false)
        expect(await allowed(vault, 'highlights', 'open.png')).toBe(true)
    })

    test('nor does a link beside a file, or in a place the walk passes by, whatever the file is named', async () => {
        const vault = vaultWith({ 'Private/i.png.draw': '', 'Private/pic.png': 'x', 'Private/p.pdf': 'x', 'c.epub.draw': '', 'open.draw': '', 'open.html': 'x', 'plain.draw': '', 'p2.draw': '', 'P3.DRAW': '', 'Taxes.pdf.md': '---\nvisibility: hidden\n---\n', 'Taxes.pdf': 'x', 'Taxes/a.md': 'x', 'Semi/shown.md': '---\nvisibility: all\n---\n', '-Hid/a.md': 'x', '.settings': `${RULES}  Semi: hidden\n  Work: hidden\n  "-Hid": hidden\n`, 'open.pdf': 'x', 'open.png': 'x' })
        mkdirSync(join(vault, 'sub/.git'), { recursive: true })
        const links: Record<string, string> = {
            '-o.png.draw': 'i.png.draw', '--x.png.draw': 'i.png.draw', 'c.epub.md': 'a.md', 'open.draw.png': 'pic.png', 'p2.draw.pdf': 'pic.png', 'P3.DRAW.png': 'pic.png', 'semi.md': '../Semi/new.md', 'shown.md': '../Semi/shown.md', 'n.png.md': 'new.md', 'n.md': 'new.md',
            'sub/.git/z.pdf': 'p.pdf', 'sub/.git/k.png.md': 'a.md', 'sub/.git/j.base.jsonl': 'a.md', 'sub/.git/open.pdf': 'p.pdf', 'sub/.git/a=b.pdf': 'p.pdf',
        }
        for (const [at, to] of Object.entries(links)) symlinkSync(join(vault, 'Private', to), join(vault, at))
        writeFileSync(join(vault, 'sub/.git/open.html'), 'x')
        symlinkSync(realpathSync(makeVault({ 'w.md': 'x' })), join(vault, 'Work'))
        for (const argv of [
            ['highlights', '-o.png'], ['highlights', '--', '--x.png'], ['highlights', 'migrate', '-o.png'],
            ['highlights', 'c.epub.draw'], ['highlights', 'sub/.git/z.pdf.draw'],
            ['render', join(vault, 'open.draw')], ['render', join(vault, 'p2.draw'), '--pdf'], ['render', join(vault, 'P3.DRAW')], ['render', 'pdf', join(vault, 'sub/.git/open.html')],
            ['pdf', 'pages', 'open.pdf', '--order', '1,@sub/.git/z.pdf'], ...['1,@sub/.git/z.pdf#2-3', '1, @sub/.git/z.pdf', '1,@sub/.git/a=b.pdf'].flatMap(o => [['pdf', 'pages', 'open.pdf', '--order', o], ['pdf', 'pages', 'open.pdf', `--order=${o}`]]),
            ['prop', 'set', 'n.png', 'tag', 'y'], ['write', 'n.md', '--content', 'x'], ['write', 'semi.md', '--content', 'x'], ['note', 'new', 'semi'], ['move', '-Hid', 'Pub/moved'], ['read', 'Work/w.md'], ['task', 'list', 'Work/w.md'],
            ['comment', 'list', 'sub/.git/k.png.md'], ['base', 'read', 'sub/.git/j'], ['note', 'headings', 'sub/.git/k.png.md'],
        ]) expect(await allowed(vault, ...argv), argv.join(' ')).toBe(false)
        for (const argv of [
            ['highlights', 'plain.draw'], ['render', join(vault, 'plain.draw')], ['render', 'pdf', join(vault, 'open.html')], ['pdf', 'pages', 'open.pdf', '--order', '1,@open.png'],
            ['write', 'Pub/new.md', '--content', 'x'], ['search', 'Private'], ['search', 'Work'], ['jot', 'Work'], ['comment', 'list', 'shown.md'], ['move', 'open.md', 'Taxes'], ['search', 'a', '--json'], ['comment', 'list', 'open.md'], ['task', 'list'],
        ]) expect(await allowed(vault, ...argv), argv.join(' ')).toBe(true)
    })

    test('what a folder rule hides stays usable where a note or the memory folder is shown', async () => {
        const vault = vaultWith({ '.settings': `${RULES}  Semi: hidden\n  .daemon: hidden\n`, 'Semi/shown.md': '---\nvisibility: all\n---\n', 'Semi/x.md': 'x' })
        symlinkSync(join(vault, 'Semi'), join(vault, 'Alias'))
        const memory = join(vault, '.daemon/memory')
        for (const argv of [
            ['comment', 'list', join(vault, 'Semi/shown.md')], ['comment', 'list', 'Alias/shown.md'], ['note', 'check', 'Alias/shown.md'], ['base', 'read', 'Alias/shown'], ['note', 'check', join(vault, 'Semi/shown')],
            ['read', 'm.md', '--vault', memory], ['search', 'x', '--vault', memory], ['comment', 'list', join(memory, 'm.md')],
            ['write', 'open.md', '--content', 'todo, @Private'], ['prop', 'set', 'open.md', 'people', '@Private,@bob'],
        ]) expect(await allowed(vault, ...argv), argv.join(' ')).toBe(true)
        for (const argv of [['comment', 'list', 'Alias/x.md'], ['note', 'check', 'Alias/x'], ['note', 'check', join(vault, 'Semi/x')], ['comment', 'list', join(vault, 'Semi/x.md')], ['note', 'new', 'Alias/new']]) expect(await allowed(vault, ...argv), argv.join(' ')).toBe(false)
    })

    test('nor is a new note made through a link into a folder whose rule is the only one', async () => {
        const vault = realpathSync(makeVault({ 'Semi/shown.md': '---\nvisibility: all\n---\n', 'open.md': 'x', '.settings': 'folderVisibility:\n  Semi: hidden\n' }))
        symlinkSync(join(vault, 'Semi/new.md'), join(vault, 'n.md'))
        expect(await allowed(vault, 'write', 'n.md', '--content', 'x')).toBe(false)
        expect(await allowed(vault, 'write', 'n.md', '--content', 'x', '--vault', folder({ 'n.md': join(vault, 'Semi/z.md') }))).toBe(false)
        expect(await allowed(vault, 'write', 'open.md', '--content', 'x')).toBe(true)
        expect(await allowed(vault, 'write', 'own.md', '--content', 'x', '--vault', folder({}))).toBe(true)
    })

    test('nor does a path from the working directory, for a command that takes one', async () => {
        const vault = vaultWith({ 'Private/f.draw': '', 'Pub/v.draw': '' })
        symlinkSync('../Private/f.draw', join(vault, 'Pub/L.draw'))
        const cwd = spyOn(process, 'cwd')
        try {
            for (const [at, argv, ok] of [
                ['Private', ['render', 'f.draw'], false], ['Pub', ['render', 'L.draw'], false], ['Private', ['plot', 'check', 'a.md'], false],
                ['Pub', ['render', 'v.draw', '--out', '../Private/f.draw'], false], ['Pub', ['render', 'v.draw'], true], ['Pub', ['plot', 'check', 'b.md'], true],
            ] as const) {
                cwd.mockReturnValue(join(vault, at))
                expect(await allowed(vault, ...argv), `${at}: ${argv.join(' ')}`).toBe(ok)
            }
            // no vault in the environment, and another one named
            cwd.mockReturnValue(join(vault, 'Private'))
            expect((await gateCliInvocation(['render', 'f.draw', '--vault', folder({})], { BISMUTH_AGENT_CHANNEL: 'chat' })).allowed).toBe(false)
        } finally {
            cwd.mockRestore()
        }
    })

    test('the note and the drawing beside a picture that leads to a hidden one are hidden with it', async () => {
        const vault = vaultWith({ 'Private/i.png': 'x', 'Pub/i.png.md': 'x', 'Pub/i.png.draw': '', 'Pub/shown.png.md': '---\nvisibility: all\n---\n', 'open.png': 'x', 'open.png.md': 'x', 'open.draw': '' })
        for (const at of ['Pub/i.png', 'Pub/shown.png', 'open.draw.png']) symlinkSync(join(vault, 'Private/i.png'), join(vault, at))
        symlinkSync(join(vault, 'Pub/i.png.md'), join(vault, 'again.md'))
        const deny = await buildDenyPaths(vault, 'chat')
        for (const p of ['Pub/i.png', 'Pub/i.png.md', 'Pub/i.png.draw', 'again.md']) expect(isDeniedPath(deny, p), p).toBe(true)
        for (const p of ['Pub/shown.png.md', 'open.png', 'open.png.md', 'open.draw', 'Pub/b.md']) expect(isDeniedPath(deny, p), p).toBe(false)
    })

    test('works when its links lead to what is visible, and for a vault that hides nothing', async () => {
        const vault = vaultWith()
        const f = folder({ L: join(vault, 'Pub'), 'o.md': join(vault, 'open.md') })
        for (const argv of [['read', 'L/b.md'], ['search', 'x'], ['page', 'list']]) expect(await allowed(vault, ...argv, '--vault', f), argv.join(' ')).toBe(true)
        const open = realpathSync(makeVault({ 'Private/a.md': 'x', '.settings': 'x: 1\n' }))
        expect(await allowed(open, 'read', 'L/a.md', '--vault', folder({ L: join(open, 'Private') }))).toBe(true)
        // text of a command that reads no path is not one
        expect(await allowed(vault, 'memory', 'remember', '--name', 'n', '--content', join(vault, 'Private/a.md'))).toBe(true)
        expect(await allowed(vault, 'memory', 'recall', 'x', '--memory', join(vault, '.daemon/memory'), '--vault', vault)).toBe(true)
    })

    test('is the memory folder of the vault when that is a link, wherever it leads', async () => {
        const vault = vaultWith()
        const far = realpathSync(makeVault({ 'm.md': 'x' }))
        rmSync(join(vault, '.daemon/memory'), { recursive: true })
        symlinkSync(far, join(vault, '.daemon/memory'))
        expect(await allowed(vault, 'memory', 'recall', 'x', '--memory', join(vault, '.daemon/memory'))).toBe(true)
    })

    test('is held to the vault the shell sits in when the environment names one that is no checkout of it', async () => {
        const vault = vaultWith()
        const f = folder({ L: join(vault, 'Private') })
        const cwd = process.cwd()
        process.chdir(vault)
        try {
            expect(await allowed(f, 'read', 'L/a.md', '--vault', f)).toBe(false)
        } finally {
            process.chdir(cwd)
        }
    })

    test('gives no older copy of a memory note, in a worktree that has the folder', async () => {
        const vault = vaultWith()
        const git = (...a: string[]) => expect(Bun.spawnSync(['git', '-c', 'user.name=a', '-c', 'user.email=a@example.com', ...a], { cwd: vault }).exitCode).toBe(0)
        for (const a of [['init', '-q'], ['add', '-A'], ['commit', '-qm', 'x']]) git(...a)
        const tree = join(realpathSync(tempDir('hidden-memory-')), 'tree')
        git('worktree', 'add', '-q', '-b', 'w', tree)
        git('worktree', 'add', '-q', '-b', 'in', 'trees/in')
        expect(await allowed(join(vault, 'trees/in'), 'read', 'm.md', '--vault', join(vault, '.daemon/memory'))).toBe(false)
        const memory = join(tree, '.daemon/memory')
        expect(existsSync(join(memory, 'm.md'))).toBe(true)
        for (const where of [['--memory', memory], ['--memory', memory, '--vault', tree], ['--vault', tree], ['--memory', join(folder({ W: memory }), 'W')]])
            for (const verb of [['recall', 'x'], ['remember', '--name', 'n', '--content', 'x'], ['forget', 'm']]) expect(await allowed(vault, 'memory', ...verb, ...where), [...verb, ...where].join(' ')).toBe(false)
    })
})

test('a vault opened through a link is named at its real place on Linux, where a path is a mount', async () => {
    const vault = realpathSync(makeVault({ 's.md': '---\nvisibility: hidden\n---\n', '.goose/recipes/r.yaml': 'x', '.settings': 'x: 1\n' }))
    const link = join(realpathSync(makeVault({})), 'link')
    symlinkSync(vault, link)
    const deny = await buildDenyPaths(link, 'daemon')
    const lists = [claudeSandboxDenyRead(deny, link, 'linux'), sandboxDenyWrite(deny, link, 'linux', vaultWriteProtectedPaths(link)), sessionAllowWrite(deny, link, 'linux'), buildAgentDeny(deny, 'linux')]
    for (const list of lists) expect(list.filter(p => p.includes(link))).toEqual([])
    expect(lists[0]).toContain(join(vault, 's.md'))
    expect(lists[1]).toContain(join(vault, '.goose/recipes'))
    // a mount cannot be renamed, so what is read-only in it stays in place
    expect(lists[2]).toContain(join(vault, '.goose'))
})

test('a worktree beside the vault that is a link is closed at its real place, and one that leads to the vault is not', async () => {
    const main = realpathSync(makeVault({ '.git/HEAD': 'ref: refs/heads/main\n', '.claude/worktrees/v/s.md': '---\nvisibility: hidden\n---\n', '.claude/worktrees/v/open.md': 'x' }))
    const far = realpathSync(makeVault({ 's.md': 'x' }))
    const vault = join(main, '.claude/worktrees/v')
    symlinkSync(far, join(main, '.claude/worktrees/w'))
    symlinkSync(vault, join(main, '.claude/worktrees/same'))
    const list = claudeSandboxDenyRead(await buildDenyPaths(vault, 'chat'), vault, 'linux')
    expect(holds(list, join(far, 's.md'))).toBe(true)
    expect(holds(list, join(vault, 'open.md'))).toBe(false)
})

test('a hidden folder is closed at each place its links lead to, while nothing is there yet', async () => {
    const away = realpathSync(makeVault({ 'x.md': 'x' }))
    symlinkSync(join(away, 'disk'), join(away, 'hop'))
    symlinkSync(join(away, 'loop'), join(away, 'loop'))
    const vault = realpathSync(makeVault({ '.settings': 'folderVisibility:\n  Later: hidden\n  Loop: hidden\n' }))
    symlinkSync(join(away, 'hop/notes'), join(vault, 'Later'))
    symlinkSync(join(away, 'loop'), join(vault, 'Loop'))
    const deny = await buildDenyPaths(vault, 'chat')
    for (const platform of ['darwin', 'linux'] as const) expect(holds(claudeSandboxDenyRead(deny, vault, platform), join(away, 'disk/notes/a.md')), platform).toBe(true)
})

test.each([
    ['a link that leads into itself', 1, 1900],
    ['a long chain of links with long targets', 60, 1900],
    ['a long chain of links with short targets', 60, 30],
])('%s does not hold up the start of a session', async (_, links, names) => {
    const vault = realpathSync(makeVault({ '.settings': 'folderVisibility:\n  Later: hidden\n', 's.md': '---\nvisibility: hidden\n---\n' }))
    const name = (i: number) => (i === 0 ? 'Later' : `L${i}`)
    // macOS takes a link target of 1,024 characters at the most
    for (let i = 0; i < links; i++) symlinkSync(`${name(links === 1 ? 0 : i + 1)}/${'a/'.repeat(process.platform === 'darwin' ? Math.min(names, 500) : names)}a`, join(vault, name(i)))
    const real = realpathSync
    const { native } = realpathSync
    const missing = join(vault, 'gone', 'a/'.repeat(200))
    /** What one look at a place that is not there takes on this machine at this moment. */
    const timeLook = () => {
        const from = performance.now()
        for (let i = 0; i < 20_000; i++) {
            try {
                real(missing)
            } catch {
                /* not there */
            }
        }
        return (performance.now() - from) / 20_000
    }
    const before = timeLook()
    let looks = 0
    const counted = spyOn(fs, 'realpathSync').mockImplementation(Object.assign((p: string) => (looks++, real(p)), { native }) as never)
    const start = performance.now()
    const deny = await buildDenyPaths(vault, 'chat')
    for (const platform of ['darwin', 'linux'] as const) {
        const lists = [
            buildAgentDeny(deny, platform),
            claudeSandboxDenyRead(deny, vault, platform),
            sandboxDenyWrite(deny, vault, platform, vaultWriteProtectedPaths(vault)),
            sessionAllowWrite(deny, vault, platform),
        ]
        // Linux takes 128 KB in one argument, and a session is given all its lists in one
        expect(JSON.stringify(lists).length).toBeLessThan(100_000)
    }
    const took = performance.now() - start
    counted.mockRestore()
    // at the most 30,000, and over a million when each missing name is looked up by itself
    expect(looks).toBeLessThan(100_000)
    // as many looks as take about 5 seconds on a machine at rest: one under load is slower at both. The work takes the
    // time of half a million, and of eight million when each missing name is looked up by itself
    expect(took).toBeLessThan(2_000_000 * Math.max(before, timeLook()))
})

describe('on macOS, where Claude Code names every folder above a closed path in the arguments of a command', () => {
    /** About how long the rules are that hold the folders above each path of `list`: two for each folder. */
    const size = (list: string[]) => {
        let n = 0
        for (const p of list.filter(p => !/[[\]*?]/.test(p))) for (let d = dirname(p); d !== dirname(d); d = dirname(d)) n += 2 * (d.length + 150)
        return n
    }

    test.each([['missing', false], ['there', true]] as const)('a chain of links that leads hundreds of folders deep, its end %s, leaves room for the command', async (_, there) => {
        const top = realpathSync(tempDir('hidden-deep-'))
        const vault = join(top, 'vault')
        mkdirSync(vault)
        writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Later: hidden\n')
        for (let i = 0; i < 20; i++) symlinkSync(i === 19 ? `../far/${'a/'.repeat(100)}` : `L${i + 1}/${'a/'.repeat(10)}`, join(vault, i ? `L${i}` : 'Later'))
        const end = join(top, 'far', 'a/'.repeat(100 + 19 * 10))
        if (there) {
            mkdirSync(end, { recursive: true })
            writeFileSync(join(end, 'n.md'), 'x')
        }
        const deny = await buildDenyPaths(vault, 'chat')
        const write = sandboxDenyWrite(deny, vault, 'darwin', vaultWriteProtectedPaths(vault))
        // macOS takes 1 MB of arguments and environment
        expect(size(write)).toBeLessThan(400_000)
        const depth = (p: string) => p.split('/').length
        expect(Math.max(...write.map(depth)) - depth(vault)).toBeLessThan(40)
        for (const p of [join(end, 'n.md'), join(vault, 'Later/n.md')]) {
            expect(holds(claudeSandboxDenyRead(deny, vault, 'darwin'), p), p).toBe(true)
            // a folder that is not there yet takes what a script puts in it
            if (there) expect(holds(write, p), p).toBe(true)
            expect(ruled(buildAgentDeny(deny, 'darwin'), 'Read', p), p).toBe(true)
        }
    })

    test('hundreds of links to one hidden folder cost what one does, and its notes stay closed', async () => {
        const make = (links: number, to: (top: string, vault: string) => string) => {
            const top = realpathSync(tempDir('hidden-many-'))
            const vault = join(top, 'vault')
            for (const d of [join(vault, 'Private'), join(top, 'far')]) mkdirSync(d, { recursive: true })
            writeFileSync(join(vault, '.settings'), RULES)
            for (let i = 0; i < 20; i++) for (const d of [join(vault, 'Private'), join(top, 'far')]) writeFileSync(join(d, `n${i}.md`), '---\nvisibility: hidden\n---\n')
            for (let i = 0; i < links; i++) symlinkSync(to(top, vault), join(vault, `L${i}`))
            return { top, vault }
        }
        for (const to of [(_: string, vault: string) => join(vault, 'Private'), (top: string) => join(top, 'far')]) {
            const lists = async (links: number) => {
                const { top, vault } = make(links, to)
                const deny = await buildDenyPaths(vault, 'chat')
                return { top, vault, deny, read: claudeSandboxDenyRead(deny, vault, 'darwin'), write: sandboxDenyWrite(deny, vault, 'darwin'), rules: buildAgentDeny(deny, 'darwin') }
            }
            const [one, many] = [await lists(1), await lists(600)]
            for (const k of ['read', 'write', 'rules'] as const) expect(many[k].length, k).toBe(one[k].length)
            for (const p of [join(many.vault, 'Private/n3.md'), ...(to(many.top, many.vault).endsWith('far') ? [join(many.top, 'far/n3.md')] : [])]) {
                expect(holds(many.read, p), p).toBe(true)
                expect(holds(many.write, p), p).toBe(true)
                expect(ruled(many.rules, 'Read', p), p).toBe(true)
            }
            // every path stays hidden from a command and from the chat's own check
            expect(isDeniedPath(many.deny, 'L599/n3.md')).toBe(true)
        }
        // a link that a rule hides stays in place beside a script's, which comes first
        const { top, vault } = make(0, t => t)
        for (const name of ['AAA', 'Private/Far', 'Far']) symlinkSync(join(top, 'far'), join(vault, name))
        rmSync(join(top, 'far'), { recursive: true })
        mkdirSync(join(top, 'far'))
        writeFileSync(join(top, 'far/x.md'), 'x')
        writeFileSync(join(top, 'far/shown.md'), '---\nvisibility: all\n---\n')
        writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Far: hidden\n')
        const write = sandboxDenyWrite(await buildDenyPaths(vault, 'chat'), vault, 'darwin')
        expect(write.filter(p => p.startsWith(`${vault}/`)).map(p => dirname(p))).toContain(join(vault, 'Far'))
        expect(holds(write, join(top, 'far/x.md'))).toBe(true)
    })

    test('the links that the next session finds a hidden place through stay held, whatever links a script adds', async () => {
        const top = realpathSync(tempDir('hidden-chain-'))
        const vault = join(top, 'vault')
        for (const d of ['vault/mid', 'far', 'ruled']) mkdirSync(join(top, d), { recursive: true })
        writeFileSync(join(top, 'far/x.md'), '---\nvisibility: hidden\n---\n')
        writeFileSync(join(top, 'ruled/y.md'), 'x')
        writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Rule: hidden\n')
        for (const [name, to] of [['Far', join(top, 'far')], ['mid/x', join(top, 'far')], ['A1', 'mid'], ['A2', 'mid/x'], ['Rule', 'T1'], ['T1', 'T2'], ['T2', join(top, 'ruled')]] as const) symlinkSync(to, join(vault, name))
        const write = sandboxDenyWrite(await buildDenyPaths(vault, 'chat'), vault, 'darwin')
        const held = new Set(write.filter(p => p.startsWith(`${vault}/`)).map(p => dirname(p)))
        // one link that leads straight there, and each hop of the way that the rule takes
        expect(['Far', 'mid/x'].some(l => held.has(join(vault, l)))).toBe(true)
        for (const l of ['T1', 'T2']) expect(held.has(join(vault, l)), l).toBe(true)
    })

    test.each([['missing', false], ['there', true]] as const)('a memory folder that is a link hundreds of folders deep, its end %s, leaves room for the command', async (_, there) => {
        const top = realpathSync(tempDir('hidden-memory-'))
        const vault = join(top, 'vault')
        mkdirSync(join(vault, '.daemon'), { recursive: true })
        writeFileSync(join(vault, 's.md'), '---\nvisibility: hidden\n---\n')
        const end = join(top, 'far', 'a/'.repeat(400))
        if (there) mkdirSync(end, { recursive: true })
        symlinkSync(end, join(vault, '.daemon/memory'))
        const write = sandboxDenyWrite(await buildDenyPaths(vault, 'chat'), vault, 'darwin', vaultWriteProtectedPaths(vault))
        expect(size(write)).toBeLessThan(100_000)
        expect(holds(write, join(vault, 's.md'))).toBe(true)
    })

    test('a vault that is deep itself stays open, and a link to hidden notes stays in place', async () => {
        const vault = join(realpathSync(tempDir('hidden-deep-')), 'a/'.repeat(50), 'vault')
        const far = realpathSync(makeVault({ 'in/x.md': '---\nvisibility: hidden\n---\n', 'open.md': 'x' }))
        mkdirSync(join(vault, 'sub'), { recursive: true })
        writeFileSync(join(vault, 'open.md'), 'x')
        symlinkSync(far, join(vault, 'sub/Far'))
        const deny = await buildDenyPaths(vault, 'chat')
        const read = claudeSandboxDenyRead(deny, vault, 'darwin')
        expect(holds(read, join(vault, 'open.md'))).toBe(false)
        expect(holds(read, join(far, 'in/x.md'))).toBe(true)
        const above = sandboxDenyWrite(deny, vault, 'darwin').filter(p => p.startsWith(`${vault}/`)).map(p => dirname(p))
        expect(above).toContain(join(vault, 'sub/Far'))
    })
})

test('on Linux a `.settings` that is a link stays named, and a `.goose` that the person closed is not opened', async () => {
    const away = realpathSync(makeVault({ 't': 'x: 1\n' }))
    const vault = realpathSync(makeVault({ 's.md': '---\nvisibility: hidden\n---\n', '.goose/recipes/r.yaml': 'x' }))
    symlinkSync(join(away, 't'), join(vault, '.settings'))
    const deny = await buildDenyPaths(vault, 'chat')
    const list = sandboxDenyWrite(deny, vault, 'linux')
    for (const p of [join(vault, '.settings'), join(away, 't')]) expect(list).toContain(p)
    const goose = join(vault, '.goose')
    expect(sessionAllowWrite(deny, vault, 'linux')).toContain(goose)
    expect(sessionAllowWrite(deny, vault, 'linux', { closed: f => f === goose })).not.toContain(goose)
})
