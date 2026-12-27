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
    buildAgentDeny, buildDenyPaths, buildSandboxDenyPaths, claudeSandboxDenyRead, inAgentSandbox, isDeniedPath, resolveDenyPlan, sandboxDenyRead, sandboxDenyWrite,
    type DenyEntry,
} from '../src/visibility'
import { writeDeniedPath } from '../src/readDenied'
import { HiddenUnreadableError, hiddenText } from '../src/hiddenInChats'
import { runRegistryDir } from '../src/runRegistry'
import { makeVault } from './helpers'
import { sweepTempDirs, tempDir } from './tempDirs'
import { useTempHome } from './support/tempHome'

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
        expect(buildAgentDeny(deny)).toContain('Read(Private/**)')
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
        expect(mac).toContain(join(vault, '.git'))
        expect(mac).toContain(join(vault, '.daemon/logs/runs'))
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
        const real = (paths: string[]) => paths.filter(p => p === outside || p.startsWith(`${outside}/`))
        // a link to one file, hidden by its own folder, and a name the macOS sandbox reads as a pattern
        const files = realpathSync(makeVault({ 'one.md': 'x', 'two [1].md': 'x', 'other.md': 'x' }))
        const linked = realpathSync(makeVault({ 'open.md': 'x', '.settings': 'folderVisibility:\n  P: hidden\n' }))
        mkdirSync(join(linked, 'P'))
        symlinkSync(join(files, 'one.md'), join(linked, 'P/one.md'))
        symlinkSync(join(files, 'two [1].md'), join(linked, 'P/two.md'))
        symlinkSync(join(linked, 'open.md'), join(linked, 'P/open.md'))
        const each = await buildDenyPaths(linked, 'daemon')
        for (const list of [sandboxDenyWrite(each, linked, 'darwin'), sandboxDenyWrite(each, linked, 'linux'), sandboxDenyRead(each, linked)]) {
            expect(list).toContain(join(files, 'one.md'))
            expect(list).toContain(join(files, 'two [1].md'))
            expect(list).not.toContain(join(files, 'other.md'))
            expect(list).not.toContain(join(linked, 'open.md'))
        }
        expect(sandboxDenyWrite(each, linked, 'darwin')).toContain(join(files, 'two ?1?.md'))
        expect(isDeniedPath(each, 'open.md')).toBe(false)
        // the file tools are held at the real place by a rule from the root of the disk
        for (const rule of [`Read(/${join(files, 'one.md')})`, `Edit(/${join(files, 'two ?1?.md')})`]) expect(buildAgentDeny(each)).toContain(rule)

        for (const platform of ['darwin', 'linux'] as const) {
            expect(claudeSandboxDenyRead(each, linked, platform)).toContain(join(files, 'two ?1?.md'))
            const closed = real(sandboxDenyWrite(deny, vault, platform))
            expect(closed).not.toEqual([])
            expect(closed).toEqual(real(sandboxDenyRead(deny, vault)))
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

    test('is itself closed to a rename on macOS, and nothing above or beside it', async () => {
        const { outside, vault, deny } = await at()
        const list = sandboxDenyWrite(deny, vault, 'darwin')
        expect(list).toContain(join(outside, 'C ?1?'))
        expect(list).toContain(join(outside, 'C ?1?/sub'))
        expect(list).not.toContain(join(outside, 'C ?1?/**'))
        expect(list).not.toContain(outside)
        // a folder of the vault may hold visible notes the agent writes
        expect(list).not.toContain(join(vault, 'P/in ?2?'))
        expect(sandboxDenyWrite(deny, vault, 'linux')).not.toContain(join(outside, 'C ?1?'))
    })

    test('is closed to a rename while the hidden folder in it is still empty', async () => {
        const outside = realpathSync(makeVault({ 'C [1]/in/.keep': '' }))
        const vault = realpathSync(makeVault({ '.settings': 'folderVisibility:\n  P: hidden\n' }))
        symlinkSync(join(outside, 'C [1]/in'), join(vault, 'P'))
        const list = sandboxDenyWrite(await buildDenyPaths(vault, 'daemon'), vault, 'darwin')
        for (const folder of ['C ?1?', 'C ?1?/in']) expect(list).toContain(join(outside, folder))
    })

    test('stays open when it holds the vault too', async () => {
        const { outside, vault, deny } = await at('C [1]/v')
        const list = sandboxDenyWrite(deny, vault, 'darwin')
        expect(list).toContain(join(outside, 'C ?1?/sub'))
        expect(list).not.toContain(join(outside, 'C ?1?'))
    })
})

test('a hidden link does not hide an outside file that a visible path leads to as well', async () => {
    const outside = realpathSync(makeVault({ 'x.md': 'x', 'y.md': 'x', 'n/z.md': 'x' }))
    const vault = realpathSync(makeVault({ '.settings': 'folderVisibility:\n  P: hidden\n' }))
    for (const d of ['P', 'Public']) mkdirSync(join(vault, d))
    symlinkSync(join(outside, 'x.md'), join(vault, 'P/x.md'))
    symlinkSync(join(outside, 'x.md'), join(vault, 'Public/x.md'))
    symlinkSync(join(outside, 'y.md'), join(vault, 'P/y.md'))
    symlinkSync(join(outside, 'n/z.md'), join(vault, 'P/z.md'))
    symlinkSync(join(outside, 'n'), join(vault, 'Notes'))
    const deny = await buildDenyPaths(vault, 'daemon')
    for (const p of ['P/x.md', 'P/y.md', 'P/z.md', join(outside, 'y.md')]) expect(isDeniedPath(deny, p), p).toBe(true)
    for (const p of ['Public/x.md', 'Notes/z.md', join(outside, 'x.md'), join(outside, 'n/z.md')]) expect(isDeniedPath(deny, p), p).toBe(false)
    expect(sandboxDenyRead(deny, vault)).not.toContain(join(outside, 'x.md'))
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
