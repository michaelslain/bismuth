import {
    query as claudeQuery,
    type Options as SdkOptions,
} from '@anthropic-ai/claude-agent-sdk'
import { readFile } from 'node:fs/promises'
import type { VaultContext } from '../lib/config.ts'
import { isOwner } from '../lib/owner.ts'
import { augmentPath } from '../lib/childEnv.ts'
import {
    whichClaude,
    withoutHostClaudeSession,
} from '../../../core/src/claudeWhich.ts'
import { agentShellEnv } from '../../../core/src/agentEnvFile.ts'
import { BACKEND_LIST } from '../../../core/src/agentBackends/catalog.ts'
import {
    buildDenyPaths,
    withOtherVaults,
    sessionAllowWrite,
    sandboxFailIfUnavailable,
    otherVaultsOf,
    settingsOfOthers,
    type DenyEntry,
    hidesAnything,
    unnamedRefusal,
    VisibilityUndeterminedError,
    vaultWriteProtectedPaths,
} from '../../../core/src/visibility.ts'
import { mcpBin, cliBin, docsDir } from '../../../core/src/installedTools.ts'
import { recordDaemonSessionId } from './sessionIds.ts'
import { archiveSessionTranscript } from '../lib/sessionArchive.ts'
import { writeOwn } from '../lib/ownFolder.ts'
import { CodexUnconfinedError, sendCodexMessage } from './codexSession.ts'
import { resolveTier } from './tier.ts'
import { buildDaemonPersona, DAEMON_PERSONA_CHANNELS } from './persona.ts'
import { armSessionTimeout } from './awakeTimeout.ts'
import { recorderHooks, type HooksForQuery } from './runHooks.ts'
import { serversIn } from '../../../core/src/claudeServers.ts'
import { claudeHoldsFolders, closedByClaudeSettings } from '../../../core/src/claudeSettings.ts'
import { guardOthersSettings, guardSearches, guardSettings, guardWrites } from '../../../core/src/agentWriteGuard.ts'
import { withinArgLimit } from '../../../core/src/claudeArgs.ts'
import { otherVaults } from '../../../core/src/strayLink.ts'
import { copiesShutTo, dropFromSessionCopies, readyCopiesFolders } from '../../../core/src/hiddenFreeCopy.ts'
import { holdHidden, writeReach } from '../../../core/src/agentWriteReach.ts'
import { claudeRules, claudeSearchesSkipHidden, READ_ONLY_SHELL_NOTE } from '../../../core/src/claudeRules.ts'
import { closedShell } from '../../../core/src/closedShell.ts'
import { followAgentsMd } from '../../../core/src/agentBackends/agentsMdSync.ts'
import type { RunRecorder } from '../../../core/src/daemonRuns/recorder.ts'

// The compiled daemon binary doesn't bundle the Agent SDK's native CLI, and runs under launchd with
// a minimal PATH, so the SDK can't find `claude` on its own — resolve the user's real binary once
// and pass it via pathToClaudeCodeExecutable. Cached: the path doesn't change within a run.
let claudeBinPath: string | null | undefined
function claudeBin(): string | undefined {
    if (claudeBinPath === undefined) claudeBinPath = whichClaude()
    return claudeBinPath ?? undefined
}

/** The Claude a send starts; tests put a stand-in here, so that the choice of backend is tried without one. */
export const sessionSeams = { query: claudeQuery, claudeBin }

/** Messages emitted by the Claude Agent SDK query stream. */
interface SdkMessage {
    type?: string
    subtype?: string
    session_id?: string
    result?: string
}

/** Per-vault conversation continuity: each vault's brain keeps its own session id under
 *  <vault>/.daemon/session-id, so the single runtime resumes the right thread per vault. */
async function getSessionId(
    ctx: VaultContext,
): Promise<string | undefined> {
    try {
        const id = (await readFile(ctx.sessionFile, 'utf-8')).trim()
        return id || undefined
    } catch {
        return undefined
    }
}

/** Persist a freshly minted session id for this vault: the `session-id` POINTER (this vault's
 *  current thread) plus an append to the `session-ids` DURABLE SET.
 *
 *  The two are not redundant. The pointer is overwritten on every new session, so it answers only
 *  "what is the daemon's latest session?"; the set answers "did the daemon mint THIS session?" for
 *  every session it ever minted. Bismuth's chat page needs the latter to keep the daemon's cron
 *  sessions off the user's History (core/src/chat.ts), and a future daemon-sessions surface needs
 *  it to find them — see sessionIds.ts for the on-disk contract.
 *
 *  The set write is best-effort: provenance bookkeeping must never fail the daemon's real work. */
async function saveSessionId(ctx: VaultContext, id: string): Promise<void> {
    // Record BEFORE overwriting the pointer — the first-write backfill in recordDaemonSessionId
    // reads the pointer's OLD value to recover the one pre-existing daemon session still nameable.
    try {
        await recordDaemonSessionId(ctx, id)
    } catch (err) {
        console.error(
            `[session:${ctx.name}] Failed to record daemon session id:`,
            err,
        )
    }
    writeOwn(ctx, ctx.daemonDir, ctx.sessionFile, id)
}

export interface BotResponse {
    result: string
    sessionId: string
    /** Set when resolveDaemonBackend downgraded settings.daemon.backend for THIS run (a vault with
     *  hidden notes requesting a non-Claude backend). This is the only carrier of that decision a
     *  caller can act on — sendMessage's console.error is a daemon log nobody reads. Undefined
     *  whenever the requested backend ran as asked (including every unrestricted vault). Callers
     *  fold it into whatever they already show the user via {@link composeBackendRefusalNote}. */
    backendRefusal?: string
}

/**
 * Fold resolveDaemonBackend's refusal into text a caller already shows the user for this run —
 * the shared, pure carrier for the ONLY place that downgrade becomes visible (pages.ts's
 * daemonNote, rendered verbatim by app/src/InboxPageView.tsx; cron.ts's notify() OS notification).
 * Refusal-first: someone reading a done page or a cron notification should see WHY before the
 * result, not buried after it. A no-op (returns `base` unchanged) when there's nothing to report.
 */
export function composeBackendRefusalNote(
    base: string,
    backendRefusal?: string,
): string {
    if (!backendRefusal) return base
    return base ? `${backendRefusal}\n\n${base}` : backendRefusal
}

/**
 * Assemble the BotResponse sendMessage's Claude-backend path returns. Extracted (same reason as
 * buildQueryOptions above) so the wiring from resolveDaemonBackend's `refusal` onto
 * BotResponse.backendRefusal — the fix in this file — is unit-tested without invoking the real
 * SDK. `refusal` passes straight through: undefined stays undefined (an unrestricted vault's
 * response is unaffected), a string is carried onto the field callers read.
 */
export function finalizeBotResponse(
    result: string,
    sessionId: string,
    refusal?: string,
): BotResponse {
    return { result, sessionId, backendRefusal: refusal }
}

/**
 * The backends whose DAEMON-channel visibility gate is `"native"` in
 * `core/src/agentBackends/catalog.ts` (`BackendCapabilities.visibilityGate.daemon`): each has its
 * OWN policy/sandbox layer that enforces the gate on the daemon's `bypassPermissions` session
 * (Claude: `managedSettings.permissions.deny` + `sandbox.filesystem.denyRead` + hooks,
 * set together by `buildQueryOptions` below, docs/vault/visibility.md; Codex: the permission profile
 * codexSession.ts builds and proves before each run). `"wrapper-macos"` never
 * qualifies, even for a backend that has it for CHAT (opencode does): the OS wrapper needs a
 * dedicated per-session-or-per-turn process for ONE vault, and this runtime is one process
 * multiplexing every enabled vault's brain. The system-prompt appendix that names hidden notes (see
 * `buildDaemonPersona` in persona.ts) is ADVISORY, defense-in-depth only, never the gate.
 */
export const DAEMON_BACKENDS_WITH_VISIBILITY_GATE: ReadonlySet<string> = new Set(
    BACKEND_LIST.filter(
        b => b.capabilities.visibilityGate.daemon === 'native',
    ).map(b => b.id),
)

/**
 * Which agent CLI may run a vault's daemon brain — and the one hard constraint on that choice.
 *
 * No agent CLI outside {@link DAEMON_BACKENDS_WITH_VISIBILITY_GATE} can enforce the vault visibility
 * gate on the daemon channel. So for a vault with ANY hidden note, a backend outside that set cannot
 * enforce the gate, and running one would quietly convert a real security boundary into a polite
 * request the model is free to ignore. This function is the chokepoint that refuses that
 * combination: it is deliberately pure so the rule is unit-tested, and it MUST be the only way a
 * daemon backend is chosen — any future backend has to come through here.
 *
 * The refusal degrades to Claude rather than throwing: the daemon is an always-on service whose
 * crons must keep firing, and Claude is the default. The caller logs `refusal` so the choice is never
 * silent.
 *
 * `settings.daemon.backend` may be `"codex"` (see ./codexSession.ts), which reaches this function as
 * a REQUEST, never a grant: in a vault that hides something it runs only while its permission profile
 * is proved on this machine, and {@link sendCodexOrRefuse} sends every other run to Claude.
 */
export function resolveDaemonBackend(
    requested: string | undefined,
    hiddenNoteCount: number,
): { backend: string; refusal?: string } {
    const want = (requested || 'claude').trim() || 'claude'
    if (DAEMON_BACKENDS_WITH_VISIBILITY_GATE.has(want)) return { backend: want }
    if (hiddenNoteCount > 0) {
        return {
            backend: 'claude',
            refusal:
                `daemon.backend "${want}" cannot enforce this vault's visibility gate ` +
                `(${hiddenNoteCount} hidden note${hiddenNoteCount === 1 ? '' : 's'}); ` +
                `only ${Array.from(DAEMON_BACKENDS_WITH_VISIBILITY_GATE, id => `"${id}"`).join(' and ')} can. ` +
                `Running on "claude" instead — clear the vault's hidden/chat-only notes to use another backend.`,
        }
    }
    return { backend: want }
}

export interface SendOptions {
    model?: string
    effort?: string
    abortController?: AbortController
    /** Session timeout in seconds. AbortController signal fires when exceeded. */
    timeoutSecs?: number
    /** Start a fresh session instead of resuming the existing one. */
    newSession?: boolean
    /** Named effort tier (fast, balanced, deep) resolved per backend by tier.ts. */
    tier?: string
    /** Records what this run changes: the Claude path hooks every tool call (runHooks.ts), the Codex
     *  path reads its tool items. Absent for a session that is not a run (a reply classifier). */
    recorder?: RunRecorder
}

/** The bundled Bismuth tools available to a daemon session (undefined when the GUI app never
 *  installed them). Injected so buildQueryOptions is pure + unit-testable without touching disk. */
/** Appended after the persona when the bismuth MCP server is wired: the stock crons name the memory
 *  tools by their bare names, and Claude Code defers MCP tools, so a bare `remember` call fails
 *  "No such tool available" until the session knows the id and loads its schema. */
export const MEMORY_TOOLS_NOTE =
    "Bismuth's memory tools are `mcp__bismuth__remember`, `mcp__bismuth__recall` and " +
    '`mcp__bismuth__forget`; a prompt that says `remember`, `recall` or `forget` means these. ' +
    'Before the first call, load them with ToolSearch ' +
    '`select:mcp__bismuth__remember,mcp__bismuth__recall,mcp__bismuth__forget`.'

export interface BismuthTools {
    mcp?: string
    cli?: string
    docs?: string
}

/**
 * Assemble the SDK `query()` options for one vault session. Extracted from sendMessage so the
 * MCP/env wiring — the change most likely to silently regress — is unit-testable without invoking
 * the real SDK. Pure over its inputs (persona + tools resolved by the caller).
 *
 * The MCP block is the fix for the vault-targeting gap: without it, `bismuth_cli` from a daemon
 * session had no reliable BISMUTH_VAULT. When the bundled bismuth-mcp exists we give the session the
 * machine-wide bismuth MCP (docs + CLI + memory), targeting THIS vault via env — BISMUTH_VAULT reaches
 * the CLI through the MCP server's own env regardless of cwd (mcp/src/cli.ts passes env through). We
 * also set `settingSources: []` so the daemon does NOT inherit a human's ambient `-s user` MCP config
 * — explicit > implicit for an unattended process (chat.ts deliberately does the opposite: it wants
 * the user's interactive config). Typed as the SDK's own Options, so a misspelled or unknown
 * key fails the typecheck instead of being silently ignored.
 */
export function buildQueryOptions(
    ctx: VaultContext,
    opts: SendOptions | undefined,
    existingSessionId: string | undefined,
    tools: { claudeBin?: string; persona: string } & BismuthTools,
    denyEntries: DenyEntry[] = [],
): SdkOptions {
    const options: SdkOptions = {
        permissionMode: 'bypassPermissions',
        allowDangerouslySkipPermissions: true,
        // Operate inside the vault, with this vault's memory dir injected so the bot's memory
        // tools target the right brain, and the vault's daemon name as the bot's identity.
        cwd: ctx.root,
        // A cron worker inherits this env. Its Bash tool runs `bismuth checkpoint diff/advance`
        // (Feature #51 change-scoping), so PATH MUST include the CLI's install dirs REGARDLESS of the
        // minimal PATH launchd hands the daemon — otherwise the checkpoint calls fail "command not
        // found" and the dream/vault-review crons silently re-survey the whole vault every run (Bug
        // #105). BISMUTH_CLI carries the absolute CLI path too, so a cron body can prefer it over a
        // bare-name PATH lookup (belt-and-suspenders). See childEnv.ts.
        env: {
            ...withoutHostClaudeSession(process.env),
            BISMUTH_MEMORY_DIR: ctx.memoryDir,
            PATH: augmentPath(process.env.PATH),
            // PATH alone does not reach the Bash tool: Claude Code swaps in the login shell's PATH.
            // CLAUDE_ENV_FILE puts the CLI back, and BISMUTH_VAULT aims a flagless `bismuth` and the
            // visibility gate at this vault (core/src/agentEnvFile.ts).
            ...agentShellEnv(process.env, ctx.root),
            ...(tools.cli ? { BISMUTH_CLI: tools.cli } : {}),
            // The signal core/src/visibilityCliGate.ts's CLI-dispatch gate reads to tell this daemon
            // session's OWN Bash-tool `bismuth` invocations from the vault owner's (unstamped) ones. This
            // is the always-on daemon brain, never a chat session — "daemon", the stricter channel.
            BISMUTH_AGENT_CHANNEL: 'daemon',
        },
        // The SDK only appends through the preset shape (an `appendSystemPrompt` key is never read).
        systemPrompt: {
            type: 'preset',
            preset: 'claude_code',
            append: tools.mcp
                ? `${tools.persona}\n\n${MEMORY_TOOLS_NOTE}`
                : tools.persona,
        },
        model: opts?.model ?? 'haiku',
    }

    // Point the SDK at the user's installed claude binary (machine-login auth, no API key).
    if (tools.claudeBin) options.pathToClaudeCodeExecutable = tools.claudeBin

    if (opts?.effort) {
        // `effort`, NOT `thinkingBudget`: the latter is not a field of the SDK's Options in ANY version
        // this repo installs (0.3.186 for both daemon and core — grep sdk.d.ts: zero hits), so
        // the daemon's configured reasoning effort was being handed to the SDK under a key it ignores
        // and silently dropped on every call. `options` is typed Record<string, unknown> here, so the
        // compiler could not catch the typo. The real field is `effort?: 'low'|'medium'|'high'|'xhigh'
        // |'max' | number`, and the three values mapped below are all valid members of it.
        options.effort =
            opts.effort === 'high'
                ? 'high'
                : opts.effort === 'low'
                  ? 'low'
                  : 'medium'
    }

    if (existingSessionId && !opts?.newSession) {
        options.resume = existingSessionId
    }

    // The run recorder's snapshots around every tool call that can write. Subagents of this
    // session fire the same hooks.
    if (opts?.recorder) options.hooks = recorderHooks(opts.recorder)

    // Ambient inheritance is OPT-IN (settings.daemon.inheritUserMcp, default false = the previous
    // behavior). `['user']` admits this machine's own MCP servers (~/.claude.json) and plugins
    // (~/.claude/settings.json) — measured against CLI 2.1.258, which gates user-scope MCP on this
    // source even though it lives outside settings.json.
    //
    // 'project'/'local' are deliberately EXCLUDED: cwd is the vault root, so they would auto-load a
    // .mcp.json or .claude/settings.json planted inside user CONTENT and execute it unattended under
    // bypassPermissions. Verified: a planted <cwd>/.mcp.json loads under ['user','project','local']
    // with no prompt, and does not load under ['user'].
    //
    // SET UNCONDITIONALLY, outside the `if` below. It used to live inside it, so a machine without
    // the bundled MCP set nothing at all — leaving settingSources undefined, which is the SDK's
    // PERMISSIVE default. The "explicit only, never inherit" posture silently inverted into full
    // ambient inheritance on exactly the degraded path.
    options.settingSources = ctx.inheritUserMcp ? ['user'] : []

    if (tools.mcp) {
        // BISMUTH_MCP_CHANNEL/BISMUTH_AGENT_CHANNEL: "daemon" — this env object is a REPLACEMENT (no
        // ...process.env spread), so nothing here inherits either var from the parent unless set
        // explicitly. mcp/src/cli.ts's runCli() passes process.env straight through when it spawns the
        // actual `bismuth` binary, so whatever this MCP server process's own env says is exactly what
        // BOTH the existing mcp/src/visibilityGate.ts gate (BISMUTH_MCP_CHANNEL) and the newer CLI-
        // dispatch gate (BISMUTH_AGENT_CHANNEL, core/src/visibilityCliGate.ts) will see.
        const env: Record<string, string> = {
            BISMUTH_VAULT: ctx.root,
            BISMUTH_MEMORY_DIR: ctx.memoryDir,
            BISMUTH_MCP_CHANNEL: 'daemon',
            BISMUTH_AGENT_CHANNEL: 'daemon',
        }
        if (tools.docs) env.BISMUTH_DOCS_DIR = tools.docs
        if (tools.cli) env.BISMUTH_CLI = tools.cli
        // `--mcp-config` is ADDITIVE, and this entry WINS the `bismuth` name collision against the
        // user's own unstamped ~/.claude.json server — so BISMUTH_VAULT and both channel stamps
        // hold even with inheritance on.
        options.mcpServers = { bismuth: { command: tools.mcp, env } }
    }

    // Visibility gate. Omitted entirely when nothing is restricted, so an unrestricted vault is
    // unaffected.
    //
    // `denyRead` comes from `claudeSandboxDenyRead`, not `sandboxDenyRead`: the restricted files and
    // `.git` are only two thirds of the set. The third is the owner-token run record — read it and
    // core's HTTP surface hands this session every hidden note unfiltered, whatever the tool gate
    // says. See buildSandboxDenyPaths' doc comment.
    //
    // `failIfUnavailable: sandboxFailIfUnavailable(denyEntries)` (never a fixed `false`) — measured
    // 2026-07-30 (docs/vault/visibility.md, visibility-acceptance.md): a fixed `false` let a session
    // whose sandbox couldn't start run anyway with ONLY managedSettings standing guard, which a raw
    // Bash `cat`/`bismuth read`/`python3 -c` walks straight past. A vault that hides nothing must
    // keep running on a machine where the sandbox can't start at all, so this stays conditional.
    //
    // `allowUnsandboxedCommands: false` (Task 9) — a live probe found the model calling its OWN Bash
    // tool with `dangerouslyDisableSandbox: true` to skip the OS sandbox on its own initiative, TWICE,
    // while asked to read a hidden note. Not an adversarial bypass — the app's own agent behaving
    // normally. `failIfUnavailable` only gates a sandbox that fails to START; it does nothing about a
    // sandbox the model itself asks to skip per-call. Per sdk.d.ts's `Settings.sandbox.
    // allowUnsandboxedCommands` docstring (0.3.186, line 5659 — the only prose in the bundled types
    // describing this field; `Options.sandbox`'s zod-derived `SandboxSettings` at line 2596 shares the
    // identical field/shape but carries no doc comment of its own at its declaration site — see
    // docs/vault/visibility.md for the full citation): "Allow commands to run outside the sandbox via
    // the dangerouslyDisableSandbox parameter. When false, the dangerouslyDisableSandbox parameter is
    // completely ignored and all commands must run sandboxed. Default: true." Conditional on the same
    // guard as everything else here, so an unrestricted vault is unaffected.
    if (hidesAnything(denyEntries)) {
        // the copies made for its chats hold chat-only notes, which are hidden here
        // a note hidden since a worktree copy was made is taken out of it first
        const closed = [...dropFromSessionCopies(ctx.root, denyEntries, 'daemon'), ...copiesShutTo('daemon', ctx.root, otherVaults(ctx.root))]
        const rules = claudeRules(denyEntries, ctx.root, { claudeBin: tools.claudeBin, readOnly: vaultWriteProtectedPaths(ctx.root), closed })
        options.managedSettings = {
            permissions: { deny: rules.deny },
        }
        if (rules.readOnlyShell && typeof options.systemPrompt === 'object' && 'append' in options.systemPrompt)
            options.systemPrompt = { ...options.systemPrompt, append: `${options.systemPrompt.append}\n\n${READ_ONLY_SHELL_NOTE}` }
        options.sandbox = {
            enabled: true,
            failIfUnavailable: sandboxFailIfUnavailable(denyEntries),
            allowUnsandboxedCommands: false,
            filesystem: {
                denyRead: rules.denyRead,
                // The daemon starts what `.daemon/processes` names outside any sandbox, and other programs
                // run what the rest of these files name.
                denyWrite: rules.denyWrite,
                allowWrite: [
                    ...sessionAllowWrite(denyEntries, ctx.root, process.platform, {
                        held: process.platform === 'linux' && claudeHoldsFolders(tools.claudeBin),
                        closed: closedByClaudeSettings(ctx.root, options.settingSources),
                    }),
                    // where an agent in a worktree of this session works (hiddenFreeCopy.ts)
                    ...readyCopiesFolders('daemon', ctx.root),
                ],
            },
        }
        // The sandbox holds the shell alone. The file tools are held to the same places here, a search that names a
        // hidden place is refused, and an agent that asks for a worktree gets a copy without the hidden notes. Grep and
        // Glob stay on: Claude Code leaves a file with a `Read` deny rule out of them.
        const reach = writeReach(ctx.root, denyEntries, { sources: options.settingSources })
        reach.skipsHidden = claudeSearchesSkipHidden(tools.claudeBin)
        options.hooks = guardWrites(rules.readOnlyShell ? holdHidden(reach, denyEntries) : reach, options.hooks as HooksForQuery | undefined)
    } else {
        // Nothing of its own to hide: it gets the rules for what the other vaults of this machine hide, and a shell that
        // is kept out of it.
        const shell = closedShell(denyEntries, ctx.root, { env: options.env, sources: options.settingSources, servers: serversIn(options.mcpServers) })
        if (shell) {
            options.env = { ...options.env, ...shell.env }
            options.settings = shell.settings
        }
        const { deny } = claudeRules(denyEntries, ctx.root, { claudeBin: tools.claudeBin })
        options.hooks = guardSettings(ctx.root, options.hooks as HooksForQuery | undefined)
        if (deny.length > 0) options.managedSettings = { permissions: { deny } }
        if (otherVaultsOf(denyEntries).length > 0) {
            options.hooks = guardSearches(denyEntries, { vaultRoot: ctx.root, skipsHidden: claudeSearchesSkipHidden(tools.claudeBin) }, options.hooks as HooksForQuery | undefined)
        }
    }
    if (settingsOfOthers(denyEntries).length > 0) options.hooks = guardOthersSettings(denyEntries, options.hooks as HooksForQuery | undefined)

    return withinArgLimit(options)
}

/** Run on Codex, or say why this run has to go to Claude: Codex could not be held to the hidden files. */
export async function sendCodexOrRefuse(
    message: string,
    ctx: VaultContext,
    denyEntries: DenyEntry[],
    opts?: SendOptions,
): Promise<BotResponse | { refusal: string }> {
    try {
        return await sendCodexMessage(message, ctx, denyEntries, opts)
    } catch (e) {
        if (!(e instanceof CodexUnconfinedError)) throw e
        return { refusal: `daemon.backend "codex" cannot run here, so this run used "claude" instead. ${e.message}` }
    }
}

/**
 * Send a message to a vault's bot session. ONE machine runtime multiplexes every enabled
 * vault: the per-call cwd (vault root), env (BISMUTH_MEMORY_DIR → this vault's memory),
 * resume (this vault's session id), and appended identity (the vault's daemon name) are all
 * supplied here, so concurrent vault sessions never race a process-global anything.
 */
export async function sendMessage(
    message: string,
    ctx: VaultContext,
    opts?: SendOptions,
): Promise<BotResponse> {
    // Multi-device gating (CONTRACT v1): when this device is NOT the owner, the persistent
    // bot session stays idle. Ownership is machine-level (owner.json under MACHINE_DIR), not
    // per-vault. When unclaimed (no owner.json) isOwner() is true, so a single-device install
    // behaves as before.
    if (!(await isOwner())) {
        throw new Error(
            'This device is not the owner — bot session is idle. Use set_owner_device to claim it.',
        )
    }

    const existingSessionId = await getSessionId(ctx)

    // Visibility gate (core/src/visibility.ts, daemon channel): recomputed fresh on EVERY message (never
    // cached) so a visibility edit made a moment ago is honored on this very call — see
    // docs/vault/visibility.md. Verified (Step-0 spike) that managedSettings.permissions.deny
    // survives bypassPermissions and that sandbox.filesystem.denyRead blocks a Bash cat/grep on
    // macOS. Passed into buildQueryOptions (which folds it into managedSettings/sandbox/
    // hooks) + into the advisory system-prompt appendix.
    const denyEntries = await withOtherVaults(await buildDenyPaths(ctx.root, 'daemon'), ctx.root, 'daemon')
    const unnamed = unnamedRefusal(denyEntries, 'daemon')
    if (unnamed) throw new VisibilityUndeterminedError(unnamed)

    // Backend choice passes through the visibility-gate guardrail (see resolveDaemonBackend).
    // `ctx.backend` is settings.daemon.backend as read by registry.ts's readDaemonSettings — a
    // REQUEST, not a grant: a vault with a hidden note is refused a backend that cannot keep it hidden
    // and degraded to "claude" here regardless of what was asked for.
    let { backend, refusal } = resolveDaemonBackend(
        ctx.backend,
        denyEntries.filter(e => e.kind !== 'runs').length,
    )
    if (refusal) console.error(`[session:${ctx.name}] ${refusal}`)

    // Tiers resolve for the backend that actually runs (after any downgrade), so a Codex request
    // downgraded to Claude gets Claude's mapping and never another backend's model name.
    const asked = opts
    const tiered = (runner: string): SendOptions | undefined =>
        asked?.tier
            ? { ...asked, ...resolveTier(runner, asked.tier, { model: asked.model, effort: asked.effort }) }
            : asked
    opts = tiered(backend)

    if (backend === 'codex') {
        const ran = await sendCodexOrRefuse(message, ctx, denyEntries, opts)
        if (!('refusal' in ran)) return ran
        refusal = ran.refusal
        console.error(`[session:${ctx.name}] ${refusal}`)
        backend = 'claude'
        opts = tiered(backend)
    }
    if (!Object.hasOwn(DAEMON_PERSONA_CHANNELS, backend)) {
        throw new Error(
            `daemon backend "${backend}" has no declared persona channel (DAEMON_PERSONA_CHANNELS in persona.ts) — ` +
                `a daemon backend must deliver the vault's identity through its own system-prompt channel`,
        )
    }
    if (backend !== 'claude') {
        throw new Error(
            `daemon backend "${backend}" is not implemented — only "claude" and "codex" can run a vault brain today`,
        )
    }

    // what a run on Codex wrote of this daemon in AGENTS.md goes once it runs here
    if (ctx.backend !== 'codex') await followAgentsMd(ctx.root)

    // existsSync-gated: absent (the GUI app never installed the bundled tools) → no MCP block.
    // "Graceful degrade" undersells what is lost, which is why this is logged rather than silent:
    // without the MCP block there are no `remember`/`recall`/`forget` tools AT ALL, so a session
    // instructed to record something in memory has no way to do it. Left unannounced, that state is
    // indistinguishable from a working daemon right up until an agent improvises a location and drops
    // frontmatter-less notes somewhere in the vault (observed 2026-08-06). One line per send is
    // deliberate — this is an error condition, not a routine one, and a post-mortem needs it on the
    // record for the specific run that misbehaved.
    const mcp = mcpBin()
    if (!mcp) {
        console.error(
            `[session:${ctx.name}] bismuth-mcp is not installed (~/.bismuth/bin/bismuth-mcp) — this session ` +
                `has NO remember/recall/forget tools and cannot reach ${ctx.memoryDir}. Open the Bismuth app ` +
                `once to install the machine-wide tools. Until then, crons that record memory will report ` +
                `that they wrote nothing.`,
        )
    }

    const options = buildQueryOptions(
        ctx,
        opts,
        existingSessionId,
        {
            claudeBin: sessionSeams.claudeBin(),
            persona: await buildDaemonPersona(ctx, denyEntries),
            mcp,
            cli: cliBin(),
            docs: docsDir(),
        },
        denyEntries,
    )

    // Awake time, not wall time: a run the machine slept through is not killed on wake.
    const { ac, stop: stopTimeout } = armSessionTimeout(
        `session:${ctx.name}`,
        opts,
    )
    if (ac) options.abortController = ac

    let latestSessionId = existingSessionId ?? 'unknown'
    const q = sessionSeams.query({ prompt: message, options })
    let resultText = ''

    try {
        for await (const event of q) {
            const msg = event as SdkMessage
            if (msg.session_id && msg.session_id !== latestSessionId) {
                latestSessionId = msg.session_id
                await saveSessionId(ctx, latestSessionId)
            }
            if (msg.type === 'result' && msg.subtype === 'success') {
                resultText = (msg.result ?? '').trim()
            }
        }
    } finally {
        stopTimeout()
        // In the finally so a timed-out or failed run is archived too: those are the ones to debug.
        if (latestSessionId !== 'unknown')
            await archiveSessionTranscript(ctx, latestSessionId)
    }

    return finalizeBotResponse(resultText, latestSessionId, refusal)
}
