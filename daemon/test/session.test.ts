import { copiesFolder, copiesShutTo } from '../../core/src/hiddenFreeCopy'
import { test, expect } from 'bun:test'
import { realpathSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import {
    buildQueryOptions,
    sendMessage,
    resolveDaemonBackend,
    DAEMON_BACKENDS_WITH_VISIBILITY_GATE,
    composeBackendRefusalNote,
    finalizeBotResponse,
    MEMORY_TOOLS_NOTE,
} from '../src/daemon/session.ts'
import { DEFAULT_DAEMON_IDENTITY } from '../src/daemon/persona.ts'
import { buildCodexEnv } from '../src/daemon/codexSession.ts'
import type { VaultContext } from '../src/lib/config.ts'
import { ownerTokenDenyPaths } from '../../core/src/ownerToken.ts'
import { buildDenyPaths, claudeSandboxDenyRead, withOtherVaults } from '../../core/src/visibility.ts'
import { holds, ruled } from '../../core/test/support/agentRules.ts'
import { tempDir } from '../../core/test/tempDirs.ts'
import { useOwnClaudeConfig } from '../../core/test/support/ownClaudeConfig.ts'
import {
    BISMUTH_BIN_DIR,
    HOST_CLAUDE_SESSION_VARS,
} from '../../core/src/claudeWhich.ts'
import { agentEnvFilePath } from '../../core/src/agentEnvFile.ts'

useOwnClaudeConfig()

const ctx = {
    root: '/vault',
    name: 'Atlas',
    memoryDir: '/vault/.daemon/memory',
} as unknown as VaultContext

test('buildQueryOptions delivers the persona through the SDK preset append, not a dead key', () => {
    const o = buildQueryOptions(ctx, undefined, undefined, {
        persona: 'You are Atlas.',
    })
    expect(o.systemPrompt).toEqual({
        type: 'preset',
        preset: 'claude_code',
        append: 'You are Atlas.',
    })
    expect('appendSystemPrompt' in o).toBe(false)
})

test('buildQueryOptions names the memory tool ids after the persona only when the bismuth MCP is wired', () => {
    const select =
        'select:mcp__bismuth__remember,mcp__bismuth__recall,mcp__bismuth__forget'
    const wired = buildQueryOptions(ctx, undefined, undefined, {
        persona: 'You are Atlas.',
        mcp: '/home/me/.bismuth/bin/bismuth-mcp',
    })
    const append = (wired.systemPrompt as { append: string }).append
    expect(append.startsWith('You are Atlas.')).toBe(true)
    expect(append).toContain('mcp__bismuth__remember')
    expect(append).toContain(select)
    expect(append).toContain(MEMORY_TOOLS_NOTE)
    const bare = buildQueryOptions(ctx, undefined, undefined, {
        persona: 'You are Atlas.',
    })
    const bareAppend = (bare.systemPrompt as { append: string }).append
    expect(bareAppend).toBe('You are Atlas.')
    expect(bareAppend).not.toContain('mcp__bismuth__remember')
    expect(bareAppend).not.toContain(select)
})

test('buildQueryOptions wires mcpServers.bismuth with vault-scoped env when the mcp binary exists', () => {
    const o = buildQueryOptions(ctx, undefined, undefined, {
        claudeBin: '/usr/local/bin/claude',
        persona: 'You are Atlas.',
        mcp: '/home/me/.bismuth/bin/bismuth-mcp',
        cli: '/home/me/.bismuth/bin/bismuth',
        docs: '/home/me/.bismuth/docs',
    })
    expect(o.cwd).toBe('/vault')
    expect(o.pathToClaudeCodeExecutable).toBe('/usr/local/bin/claude')
    expect(o.mcpServers).toEqual({
        bismuth: {
            command: '/home/me/.bismuth/bin/bismuth-mcp',
            env: {
                BISMUTH_VAULT: '/vault',
                BISMUTH_MEMORY_DIR: '/vault/.daemon/memory',
                BISMUTH_DOCS_DIR: '/home/me/.bismuth/docs',
                BISMUTH_CLI: '/home/me/.bismuth/bin/bismuth',
                BISMUTH_MCP_CHANNEL: 'daemon',
                BISMUTH_AGENT_CHANNEL: 'daemon',
            },
        },
    })
    // Explicit-only: the daemon must not inherit a human's ambient `-s user` MCP servers.
    expect(o.settingSources).toEqual([])
})

// The CLI-dispatch visibility gate (core/src/visibilityCliGate.ts) reads BISMUTH_AGENT_CHANNEL to
// tell the daemon's own `bismuth` invocations (this session's Bash tool) from the vault owner's
// (unstamped) ones. Stamped on BOTH the base session env and the MCP server's own env — see the
// comments in session.ts for why the MCP block needs it set explicitly (it's a replacement object,
// not a spread of process.env).
test('buildQueryOptions stamps BISMUTH_AGENT_CHANNEL=daemon on the base session env', () => {
    const o = buildQueryOptions(ctx, undefined, undefined, {
        persona: 'x',
    })
    expect((o.env as Record<string, string>).BISMUTH_AGENT_CHANNEL).toBe(
        'daemon',
    )
})

test('buildQueryOptions omits the MCP block entirely when the mcp binary is absent (graceful degrade)', () => {
    const o = buildQueryOptions(ctx, undefined, undefined, {
        persona: 'You are Atlas.',
    })
    expect(o.mcpServers).toBeUndefined()
    expect(o.settingSources).toEqual([])
    // The base options still hold (memory dir injected via env).
    expect((o.env as Record<string, string>).BISMUTH_MEMORY_DIR).toBe(
        '/vault/.daemon/memory',
    )
})

// Opt-in ambient MCP (settings.daemon.inheritUserMcp). 'user' ONLY — never 'project'/'local':
// cwd is the vault root, so those would auto-load a .mcp.json planted inside user CONTENT and
// execute it unattended under bypassPermissions.
test('buildQueryOptions inherits user-scope MCP only when inheritUserMcp is on', () => {
    const o = buildQueryOptions(
        { ...ctx, inheritUserMcp: true },
        undefined,
        undefined,
        { persona: 'x', mcp: '/home/me/.bismuth/bin/bismuth-mcp' },
    )
    expect(o.settingSources).toEqual(['user'])
})

// The programmatic entry WINS a name collision against the user's own unstamped ~/.claude.json
// `bismuth` server, so vault targeting + both visibility-gate channel stamps survive inheritance.
test('buildQueryOptions keeps the bismuth MCP vault-targeted under inheritance', () => {
    const o = buildQueryOptions(
        { ...ctx, inheritUserMcp: true },
        undefined,
        undefined,
        { persona: 'x', mcp: '/home/me/.bismuth/bin/bismuth-mcp' },
    )
    const servers = o.mcpServers as unknown as {
        bismuth: { env: Record<string, string> }
    }
    expect(servers.bismuth.env.BISMUTH_VAULT).toBe('/vault')
    expect(servers.bismuth.env.BISMUTH_MCP_CHANNEL).toBe('daemon')
    expect(servers.bismuth.env.BISMUTH_AGENT_CHANNEL).toBe('daemon')
})

// The degraded path used to set NOTHING, so settingSources stayed undefined — the SDK's PERMISSIVE
// default. A machine with no bundled MCP silently inherited everything, the exact inverse of the
// intended posture.
test('buildQueryOptions pins settingSources even when the mcp binary is absent', () => {
    const o = buildQueryOptions(ctx, undefined, undefined, { persona: 'x' })
    expect(o.mcpServers).toBeUndefined()
    expect(o.settingSources).toEqual([])
})

// Bug #105: a cron worker inherits this env; its Bash `bismuth checkpoint …` must resolve
// regardless of the minimal PATH launchd hands the daemon, so PATH is augmented with the CLI's
// install dirs no matter the ambient PATH.
test('buildQueryOptions augments the child env PATH with the CLI install dirs', () => {
    const o = buildQueryOptions(ctx, undefined, undefined, {
        persona: 'x',
    })
    const path = (o.env as Record<string, string>).PATH
    expect(path).toContain('/usr/local/bin')
    expect(path).toContain('/opt/homebrew/bin')
    expect(path).toContain(BISMUTH_BIN_DIR)
})

// Belt-and-suspenders: when the CLI is installed, its absolute path is exported so a cron body can
// prefer "$BISMUTH_CLI" over a bare-name PATH lookup. Absent → not set (graceful degrade).
test('buildQueryOptions exports BISMUTH_CLI only when the CLI binary is present', () => {
    const withCli = buildQueryOptions(ctx, undefined, undefined, {
        persona: 'x',
        cli: '/home/me/.bismuth/bin/bismuth',
    })
    expect((withCli.env as Record<string, string>).BISMUTH_CLI).toBe(
        '/home/me/.bismuth/bin/bismuth',
    )
    const withoutCli = buildQueryOptions(ctx, undefined, undefined, {
        persona: 'x',
    })
    expect(
        (withoutCli.env as Record<string, string>).BISMUTH_CLI,
    ).toBeUndefined()
})

// 2026-07-30 measurement (docs/vault/visibility.md, visibility-acceptance.md): buildQueryOptions
// used to hardcode `sandbox.failIfUnavailable: false`, so a session whose OS sandbox couldn't
// start ran anyway with only managedSettings standing guard — which restricts the Read/Edit/Grep/
// Glob tool CALLING CONVENTION and does nothing to a raw Bash `cat`/`bismuth read`/`python3 -c`.
// It's now derived from the deny list: a restricted vault fails closed, an unrestricted one is
// unaffected (the whole sandbox block stays omitted, same as before this fix).
test('buildQueryOptions: sandbox.failIfUnavailable is true when the vault restricts notes', () => {
    const o = buildQueryOptions(ctx, undefined, undefined, { persona: 'x' }, [
        { rel: 'secret.md', abs: '/vault/secret.md' },
    ])
    expect(
        (o.sandbox as { failIfUnavailable?: boolean } | undefined)
            ?.failIfUnavailable,
    ).toBe(true)
})

test('buildQueryOptions: a restricted vault has the same tools as one that hides nothing', () => {
    const o = buildQueryOptions(ctx, undefined, undefined, { persona: 'x' }, [
        { rel: 'secret.md', abs: '/vault/secret.md' },
    ])
    expect(o.disallowedTools).toBeUndefined()
    const open = buildQueryOptions(ctx, undefined, undefined, { persona: 'x' }, [])
    expect(open.disallowedTools).toBeUndefined()
})

test('buildQueryOptions: a vault that hides nothing gets rules for what another vault hides, and no sandbox', async () => {
    const prior = process.env.BISMUTH_DAEMON_DIR
    process.env.BISMUTH_DAEMON_DIR = tempDir('others-daemon-')
    try {
        const root = realpathSync(tempDir('own-'))
        const other = realpathSync(tempDir('other-'))
        writeFileSync(join(other, 's.md'), '---\nvisibility: hidden\n---\nx')
        writeFileSync(join(process.env.BISMUTH_DAEMON_DIR, 'vaults.json'), JSON.stringify([root, other]))
        const denied = await withOtherVaults(await buildDenyPaths(root, 'daemon'), root, 'daemon')
        const o = buildQueryOptions({ ...ctx, root }, undefined, undefined, { persona: 'x' }, denied)
        const { permissions } = o.managedSettings as { permissions: { deny: string[] } }
        expect(ruled(permissions.deny, 'Read', join(other, 's.md'))).toBe(true)
        expect([o.sandbox, o.disallowedTools]).toEqual([undefined, undefined])
        expect(o.hooks?.PreToolUse?.map(m => m.matcher)).toEqual(['Bash|Grep|Glob|Read|Write|Edit|MultiEdit|NotebookEdit|NotebookRead', 'Write|Edit|MultiEdit|NotebookEdit', 'Write|Edit|MultiEdit|NotebookEdit'])
    } finally {
        if (prior === undefined) delete process.env.BISMUTH_DAEMON_DIR
        else process.env.BISMUTH_DAEMON_DIR = prior
    }
})

test('buildQueryOptions: a restricted vault denies the file tools the folder of owner tokens', () => {
    const o = buildQueryOptions(ctx, undefined, undefined, { persona: 'x' }, [
        { rel: 'secret.md', abs: '/vault/secret.md' },
    ])
    const { permissions } = o.managedSettings as { permissions: { deny: string[] } }
    expect(ruled(permissions.deny, 'Read', `${process.env.BISMUTH_RUN_DIR}/v.json`)).toBe(true)
})

test("buildQueryOptions gives the session's Bash the CLI: CLAUDE_ENV_FILE survives Claude Code's PATH swap, BISMUTH_VAULT aims flagless commands", () => {
    const o = buildQueryOptions(ctx, undefined, undefined, {
        persona: 'x',
        cli: '/opt/bismuth/bin/bismuth',
    })
    const env = o.env as Record<string, string>
    expect(env.CLAUDE_ENV_FILE).toBe(agentEnvFilePath())
    expect(env.BISMUTH_VAULT).toBe('/vault')
    // The wired CLI path wins over the default install location.
    expect(env.BISMUTH_CLI).toBe('/opt/bismuth/bin/bismuth')
})

test('buildQueryOptions: sandbox is omitted entirely (not merely failIfUnavailable:false) when nothing is restricted — an unrestricted vault must not risk failing on a machine with no sandbox support', () => {
    const o = buildQueryOptions(ctx, undefined, undefined, { persona: 'x' }, [])
    expect(o.sandbox).toBeUndefined()
    expect(o.managedSettings).toBeUndefined()
})

// Task 9: a live probe of the previous task found the model calling its OWN Bash tool with
// `dangerouslyDisableSandbox: true` to skip the OS sandbox on its own initiative, TWICE, while
// being asked to read a hidden note — not an adversarial bypass, just the app's own agent behaving
// normally. `failIfUnavailable` alone only gates a sandbox that fails to START; it does nothing
// about a sandbox the model itself asks to skip per-call. `allowUnsandboxedCommands: false` is what
// makes the SDK ignore that parameter outright (sdk.d.ts's `Settings.sandbox.allowUnsandboxedCommands`
// docstring — the only prose in the bundled types describing this field; see docs/vault/visibility.md
// for the full citation). Conditional on the same `denyEntries.length > 0` guard as every other gate
// here — the negative case (unrestricted vault → sandbox omitted entirely) is already covered by the
// test directly above.
test('buildQueryOptions: sandbox.allowUnsandboxedCommands is false when the vault restricts notes', () => {
    const o = buildQueryOptions(ctx, undefined, undefined, { persona: 'x' }, [
        { rel: 'secret.md', abs: '/vault/secret.md' },
    ])
    expect(
        (o.sandbox as { allowUnsandboxedCommands?: boolean } | undefined)
            ?.allowUnsandboxedCommands,
    ).toBe(false)
})

// The owner token (core/src/ownerToken.ts) makes an HTTP request the OWNER — unfiltered. It lives
// in the run record OUTSIDE the vault, so no vault-derived deny reaches it, and its 0600 mode stops
// another user rather than this session, which runs as the uid that wrote it. A daemon session that
// can read that file can present X-Bismuth-Token to GET /file and read back every note this sandbox
// exists to hide, which makes a deny list that omits it self-defeating.
test('buildQueryOptions: sandbox.filesystem.denyRead covers the owner-token run records', () => {
    const o = buildQueryOptions(ctx, undefined, undefined, { persona: 'x' }, [
        { rel: 'secret.md', abs: '/vault/secret.md' },
    ])
    const denyRead =
        (o.sandbox as { filesystem?: { denyRead?: string[] } } | undefined)
            ?.filesystem?.denyRead ?? []
    // on Linux the list names the token folder's real place alone, the last of its spellings
    const tokens = ownerTokenDenyPaths().slice(process.platform === 'darwin' ? 0 : -1)
    for (const path of [...tokens.map(dir => join(dir, 'v.json')), '/vault/secret.md', '/vault/.git/HEAD']) expect(holds(denyRead, path), path).toBe(true)
    expect(holds(denyRead, '/vault/open.md')).toBe(false)
})

// Claude Code's sandbox limits writes to the vault and temp, so a run told to save a file to Downloads is
// refused there without this. Only that folder, and the denies stay as they are.
test('buildQueryOptions: a restricted vault can write to ~/Downloads and nothing wider', () => {
    const entries = [{ rel: 'secret [1].md', abs: '/vault/secret [1].md' }]
    const o = buildQueryOptions(ctx, undefined, undefined, { persona: 'x' }, entries)
    const fs = o.sandbox?.filesystem
    expect(fs?.allowWrite).toEqual([join(homedir(), 'Downloads'), ...(process.platform === 'linux' ? ['/vault/.daemon'] : []), copiesFolder('daemon', ctx.root)])
    // beside the vault's own, the worktree copies of chats, which hold their chat-only notes
    const shut = copiesShutTo('daemon', ctx.root)
    expect(shut).toContain(copiesFolder('chat', ctx.root))
    for (const path of claudeSandboxDenyRead(entries, ctx.root)) expect(fs?.denyRead).toContain(path)
    for (const path of shut.flatMap(folder => [folder, join(folder, 'one'), join(folder, 'one/sub/n.md')])) expect(holds(fs?.denyRead ?? [], path), path).toBe(true)
    // and nothing else: not the copies of the run's own agents, nor the temp folder
    for (const path of [copiesFolder('daemon', ctx.root), join(copiesFolder('daemon', ctx.root), 'one/n.md'), join(tmpdir(), 'n.md')]) expect(holds(fs?.denyRead ?? [], path), path).toBe(false)
    expect(fs?.denyRead).toHaveLength(claudeSandboxDenyRead(entries, ctx.root).length + shut.length * (process.platform === 'darwin' ? 2 : 1))
    expect(holds(fs?.denyRead ?? [], '/vault/secret [1].md')).toBe(true)
})

test('buildQueryOptions resumes an existing session unless newSession is set', () => {
    expect(
        buildQueryOptions(ctx, undefined, 'sess-1', { persona: 'x' }).resume,
    ).toBe('sess-1')
    expect(
        buildQueryOptions(ctx, { newSession: true }, 'sess-1', {
            persona: 'x',
        }).resume,
    ).toBeUndefined()
})

// The auto-injected daemon guidance must name the CURRENT source of truth (this vault's
// .daemon/memory) and must NOT carry the stale post-absorption framing that a standalone
// "claude-bot" store is authoritative or that Claude Code's built-in memory is deprecated /
// should stay empty. Regression guard for the injected system-prompt path.
test('DEFAULT_DAEMON_IDENTITY names .daemon/memory as the single source of truth', () => {
    expect(DEFAULT_DAEMON_IDENTITY).toContain('.daemon/memory')
    expect(DEFAULT_DAEMON_IDENTITY.toLowerCase()).toContain(
        'single source of truth',
    )
})

test('DEFAULT_DAEMON_IDENTITY does not present claude-bot / a built-in store as authoritative', () => {
    const lower = DEFAULT_DAEMON_IDENTITY.toLowerCase()
    // It's fine (and intended) to NEUTRALIZE the stale framing, but never to assert it: the
    // identity must not tell the daemon that claude-bot is the source of truth or that the
    // built-in dir is deprecated / must be kept empty as standing guidance.
    expect(lower).not.toContain('claude-bot memory is the source of truth')
    expect(lower).not.toContain('deprecated')
    // The only mention of claude-bot / built-in memory is inside the disregard clause.
    const disregardClause =
        /disregard[\s\S]*claude code's built-in memory|claude code's built-in memory[\s\S]*disregard/i
    if (lower.includes('claude-bot') || lower.includes('built-in memory')) {
        expect(disregardClause.test(DEFAULT_DAEMON_IDENTITY)).toBe(true)
    }
})

// --- the visibility-gate guardrail on backend choice ---------------------------------------------
// A backend runs a vault's brain over hidden notes only when the catalog says something of its own keeps
// them hidden on the daemon channel: Claude Code's settings and sandbox, or Codex's permission profile
// (backendCodex.test.ts). The advisory system-prompt appendix is NOT the gate.

test('claude is always allowed, hidden notes or not', () => {
    expect(resolveDaemonBackend('claude', 0)).toEqual({ backend: 'claude' })
    expect(resolveDaemonBackend('claude', 7)).toEqual({ backend: 'claude' })
})

test('an unset backend defaults to claude', () => {
    expect(resolveDaemonBackend(undefined, 0)).toEqual({ backend: 'claude' })
    expect(resolveDaemonBackend('', 3)).toEqual({ backend: 'claude' })
    expect(resolveDaemonBackend('   ', 3)).toEqual({ backend: 'claude' })
})

test('a backend with no mechanism of its own is allowed only when the vault hides nothing', () => {
    expect(resolveDaemonBackend('opencode', 0)).toEqual({ backend: 'opencode' })
})

test('such a backend is REFUSED when any note is hidden, degrading to claude with a reason', () => {
    const r = resolveDaemonBackend('opencode', 1)
    expect(r.backend).toBe('claude')
    expect(r.refusal).toContain('opencode')
    expect(r.refusal).toContain('visibility gate')
    // Degrades rather than throwing: the daemon is always-on and its crons must keep firing.
    expect(r.refusal).toContain('1 hidden note')
})

test('the refusal pluralises the hidden-note count', () => {
    expect(resolveDaemonBackend('opencode', 4).refusal).toContain('4 hidden notes')
})

test('codex keeps its place with hidden notes, since each run proves its permission profile first', () => {
    for (const hidden of [0, 1, 50]) expect(resolveDaemonBackend('codex', hidden)).toEqual({ backend: 'codex' })
})

// The configured reasoning effort must reach the SDK under the field the SDK actually reads.
// It used to be assigned to `options.thinkingBudget`, which is not a member of the SDK's Options in
// either installed version, so the setting was silently dropped on every call — and because
// buildQueryOptions builds a Record<string, unknown>, no compiler error ever surfaced it. These
// pin the real field name, which is the only part a typo can break.
test("buildQueryOptions passes reasoning effort as `effort` (the SDK's real field), not thinkingBudget", () => {
    const o = buildQueryOptions(ctx, { effort: 'high' }, undefined, {
        persona: 'x',
    })
    expect(o.effort).toBe('high')
    expect((o as Record<string, unknown>).thinkingBudget).toBeUndefined()
})

test('buildQueryOptions maps low/medium effort onto `effort` too, and omits it entirely when unset', () => {
    expect(
        buildQueryOptions(ctx, { effort: 'low' }, undefined, {
            persona: 'x',
        }).effort,
    ).toBe('low')
    expect(
        buildQueryOptions(ctx, { effort: 'medium' }, undefined, {
            persona: 'x',
        }).effort,
    ).toBe('medium')
    // No effort configured → the key is absent, so the SDK keeps its own default.
    expect(
        buildQueryOptions(ctx, undefined, undefined, { persona: 'x' }).effort,
    ).toBeUndefined()
})

// --- surfacing the refusal to the user -------------------------------------------------------
// resolveDaemonBackend's `refusal` string is real, but sendMessage only ever console.errors it —
// a daemon log nobody reads. composeBackendRefusalNote is the shared, pure carrier both real
// callers (pages.ts's daemonNote — rendered verbatim by app/src/InboxPageView.tsx — and cron.ts's
// notify() OS notification) use to fold it into text the user actually sees. A user-visible
// signal means: given a refusal, the text a caller displays CONTAINS it.

test("composeBackendRefusalNote: passes the base text through unchanged when there's no refusal", () => {
    expect(composeBackendRefusalNote('Consolidated 3 notes.', undefined)).toBe(
        'Consolidated 3 notes.',
    )
})

test('composeBackendRefusalNote: a refusal is folded into the displayed text, not dropped', () => {
    const refusal =
        `daemon.backend "codex" cannot enforce this vault's visibility gate (1 hidden note); ` +
        `only the Claude Code backend can. Running on "claude" instead — clear the vault's ` +
        `hidden/chat-only notes to use another backend.`
    const note = composeBackendRefusalNote('Consolidated 3 notes.', refusal)
    expect(note).toContain('Consolidated 3 notes.')
    expect(note).toContain(`cannot enforce this vault's visibility gate`)
})

test("composeBackendRefusalNote: the refusal alone is the whole note when there's no base text", () => {
    expect(
        composeBackendRefusalNote(
            '',
            "cannot enforce this vault's visibility gate",
        ),
    ).toBe("cannot enforce this vault's visibility gate")
})

// finalizeBotResponse is the exact wiring sendMessage's Claude-backend path uses to build its
// return value — this is what closes the gap between resolveDaemonBackend's `refusal` and the
// BotResponse a caller actually receives, without invoking the live SDK.

test("finalizeBotResponse: carries resolveDaemonBackend's refusal onto the returned BotResponse", () => {
    expect(
        finalizeBotResponse(
            'done',
            'sess-1',
            "cannot enforce this vault's visibility gate",
        ),
    ).toEqual({
        result: 'done',
        sessionId: 'sess-1',
        backendRefusal: "cannot enforce this vault's visibility gate",
    })
})

test('finalizeBotResponse: backendRefusal is undefined when the requested backend ran as asked', () => {
    const r = finalizeBotResponse('done', 'sess-1', undefined)
    expect(r.backendRefusal).toBeUndefined()
})

// ── The Codex daemon backend's child env ───────────────────────────────────────────────────────
//
// Bug (observed 2026-08-06): a cron run left two plain, frontmatter-less markdown files in
// `<vault>/memory/` rather than the memory graph at `<vault>/.daemon/memory`. The Claude path was
// never at fault — buildQueryOptions above sets BISMUTH_MEMORY_DIR unconditionally, in BOTH the
// base session env and the MCP server's env. The Codex path did not set it AT ALL: its env carried
// PATH, CODEX_HOME and BISMUTH_AGENT_CHANNEL and nothing else, so a cron running on
// `daemon.backend: "codex"` had cwd = the vault root, no memory location anywhere in its
// environment, and (with settings.codex.writeAgentsMd off, the default) not even the AGENTS.md
// persona block that would otherwise have mentioned it. There is no error and no log on that path
// — a missing env key is silent — which is why it is pinned here.
test("buildCodexEnv injects this vault's memory dir and vault root, unconditionally", () => {
    const env = buildCodexEnv(ctx, '/vault/.daemon/codex', { PATH: '/usr/bin' })
    expect(env.BISMUTH_MEMORY_DIR).toBe('/vault/.daemon/memory')
    expect(env.BISMUTH_VAULT).toBe('/vault')
    expect(env.CODEX_HOME).toBe('/vault/.daemon/codex')
    expect(env.BISMUTH_AGENT_CHANNEL).toBe('daemon')
})

// Per-vault, not process-global: ONE runtime multiplexes every enabled vault, so two concurrent
// codex sends must never see each other's brain. A hardcoded or cached path passes the test above
// and fails this one.
test("buildCodexEnv's memory dir follows the vault, so concurrent vaults never share a brain", () => {
    const other = {
        root: '/other',
        name: 'Bo',
        memoryDir: '/other/.daemon/memory',
    } as unknown as VaultContext
    const a = buildCodexEnv(ctx, '/vault/.daemon/codex', {})
    const b = buildCodexEnv(other, '/other/.daemon/codex', {})
    expect(a.BISMUTH_MEMORY_DIR).toBe('/vault/.daemon/memory')
    expect(b.BISMUTH_MEMORY_DIR).toBe('/other/.daemon/memory')
    expect(b.BISMUTH_VAULT).toBe('/other')
})

// The env is a REPLACEMENT handed to Bun.spawn, so the parent's PATH must survive augmentation —
// launchd hands the daemon a minimal PATH and the session's Bash `bismuth …` calls depend on it.
test('buildCodexEnv augments PATH with the CLI install dirs and preserves the inherited env', () => {
    const env = buildCodexEnv(ctx, '/vault/.daemon/codex', {
        PATH: '/usr/bin',
        HOME: '/home/me',
    })
    expect(env.PATH).toContain('/usr/bin')
    expect(env.PATH).toContain('/opt/homebrew/bin')
    expect(env.HOME).toBe('/home/me')
})

// --- sendMessage persona-channel guard -----------------------------------------------------------
// A backend with no DAEMON_PERSONA_CHANNELS entry must be refused BEFORE any SDK/binary is touched.
// `'toString'` is `in` every object, so the guard must use an own-property check.
for (const backend of ['opencode', 'toString']) {
    test(`sendMessage rejects backend "${backend}" with no declared persona channel`, async () => {
        const root = await mkdtemp(join(tmpdir(), 'session-'))
        try {
            const c = {
                root,
                name: 'Atlas',
                daemonDir: join(root, '.daemon'),
                sessionFile: join(root, '.daemon', 'session-id'),
                backend,
            } as unknown as VaultContext
            await expect(sendMessage('hi', c)).rejects.toThrow(
                /persona channel/,
            )
        } finally {
            await rm(root, { recursive: true, force: true })
        }
    })
}

// The persona-channel guard stands after the refusal, so a run that gets past it starts nothing either.
test.skipIf(process.platform !== 'linux')('sendMessage refuses a vault with a hidden file at its top that no rule can name, and keeps its name', async () => {
    const root = realpathSync(tempDir('session-odd-'))
    writeFileSync(join(root, '.settings'), '')
    writeFileSync(Buffer.concat([Buffer.from(join(root, 'caf')), Buffer.from([0xe9])]), '---\nvisibility: hidden\n---\nx')
    const c = { root, name: 'Atlas', daemonDir: join(root, '.daemon'), sessionFile: join(root, '.daemon', 'session-id'), backend: 'opencode' } as unknown as VaultContext
    const refusal = await sendMessage('hi', c).then(() => '', (e: Error) => e.message)
    expect(refusal).toContain('Rename')
    expect(refusal).toContain(root)
    expect(refusal).not.toContain('caf')
})

test("buildQueryOptions keeps the host Claude session's markers out of the daemon session env", () => {
    // A daemon started from inside a Claude Code session inherits CLAUDE_CODE_CHILD_SESSION and the host's
    // session id; the daemon's `claude` is its own session, so they are dropped.
    const saved: Record<string, string | undefined> = {}
    for (const k of HOST_CLAUDE_SESSION_VARS) {
        saved[k] = process.env[k]
        process.env[k] = 'host-value'
    }
    try {
        const o = buildQueryOptions(ctx, undefined, undefined, { persona: 'You are Atlas.' })
        const env = o.env as Record<string, string | undefined>
        for (const k of HOST_CLAUDE_SESSION_VARS) expect(k in env).toBe(false)
        expect(env.BISMUTH_AGENT_CHANNEL).toBe('daemon')
    } finally {
        for (const k of HOST_CLAUDE_SESSION_VARS) {
            if (saved[k] === undefined) delete process.env[k]
            else process.env[k] = saved[k]
        }
    }
})

// The daemon's gate set comes from the catalog's daemon column, so a catalog change that adds a backend
// here shows up in this test.
test('the daemon visibility-gate set is the catalog backends with a native daemon gate', () => {
    expect([...DAEMON_BACKENDS_WITH_VISIBILITY_GATE]).toEqual(['claude', 'codex'])
    expect(resolveDaemonBackend('codex', 1).backend).toBe('codex')
    expect(resolveDaemonBackend('goose', 1).backend).toBe('claude')
    expect(resolveDaemonBackend('goose', 1).refusal).toContain('only "claude" and "codex" can')
})
