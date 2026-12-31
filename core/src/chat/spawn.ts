import { randomUUID } from 'node:crypto'
import {
    query,
    type CanUseTool,
    type EffortLevel,
    type HookInput,
    type Options,
    type PermissionMode,
    type Query,
} from '@anthropic-ai/claude-agent-sdk'
import { claudeSdkSpawnOption, claudeSpawnEnv } from '../claudeWhich'
import { recallServiceFor, recallWithin } from '../memoryRecall'
import { can } from '../agentBackends/catalog'
import { turnHold } from '../agentBackends/confinement'
import { withoutCloudEnv } from '../agentBackends/localModel'
import { isTurnFolder } from '../agentBackends/localModelProbe'
import { claudeHoldsFolders, closedByClaudeSettings, type SettingSource } from '../claudeSettings'
import { chatWriteReach, holdHidden } from '../agentWriteReach'
import { closedShell } from '../closedShell'
import { claudeRules, claudeSearchesSkipHidden, READ_ONLY_SHELL_NOTE, type ClaudeRules } from '../claudeRules'
import { skillsAtStart, skillsFromElsewhere } from '../sessionSkills'
import { guardOthersSettings, guardSearches, guardSettings, guardWrites, refusalFor, settingsVerdict, type SessionHooks } from '../agentWriteGuard'
import { withinArgLimit } from '../claudeArgs'
import { otherVaults } from '../strayLink'
import { copiesShutTo, dropFromCopies, readyCopiesFolders } from '../hiddenFreeCopy'
import { askInChat } from '../chatProviders/outsideAsk'
import {
    sessionAllowWrite,
    otherVaultsOf,
    sandboxFailIfUnavailable,
    isDeniedPath,
    type DenyEntry,
    hidesAnything,
} from '../visibility'
import { agentShellEnv } from '../agentEnvFile'
import { agentAppAccess, type AgentAppAccess } from '../agentAppAccess'
import {
    claudeLeanOptions,
    claudeOutputEnv,
    claudeSkillsEnv,
    claudeRetryEnv,
    claudeTier,
    claudeTurnEnv,
    CLAUDE_TURN_OPTIONS,
    tierHasBrain,
    tierIsLean,
} from '../chatProviders/claudeBudget'
import { claudeMcpServers } from '../chatProviders/claudeMcp'
import { personalityCharsFor } from '../chatPersonaNote'
import { isAnswersLeftToBrain } from '../chatAnswersNote'
import { findVaultRoot } from '../findVaultRoot'
import { emit } from '../chatProviders/sessionSink'
import { ASK_USER_QUESTION_TOOL, extractAskUserQuestions } from './frames'
import type { SdkPermissionResult, ChatSession } from './registry'
import {
    claudeChatSystemPrompt,
    claudeSmallWindowSystemPrompt,
} from './systemPrompt'

/**
 * Pure: the `sandbox` SDK option for spawnChatQuery — undefined when nothing is restricted, so an
 * unrestricted vault's spawn omits `sandbox` entirely, exactly as before (spawnChatQuery ALSO gates
 * its whole call site on `hidesAnything(denyEntries)`, so this internal check is belt-and-suspenders,
 * mirroring sandboxDenyRead's own double-guard in visibility.ts). Extracted from spawnChatQuery so
 * it is unit-testable without spawning the real SDK query().
 *
 * `denyRead` comes from `claudeSandboxDenyRead`, not `sandboxDenyRead`: the restricted files and
 * `.git` are only two thirds of the set. The third is the owner-token run record — read it and the
 * HTTP surface hands back every hidden note unfiltered, which makes a deny list that omits it
 * self-defeating. See that function's doc comment.
 *
 * `allowUnsandboxedCommands: false` (Task 9) is the fix for a live probe that found the model
 * calling its OWN Bash tool with `dangerouslyDisableSandbox: true` to skip the OS sandbox on its
 * own initiative, TWICE, while being asked to read a hidden note — not an adversarial bypass, just
 * the app's own agent behaving normally. `failIfUnavailable` only gates a sandbox that fails to
 * START; it does nothing about a sandbox the model itself asks to skip on a per-call basis. Per
 * sdk.d.ts's `Settings.sandbox.allowUnsandboxedCommands` docstring (0.3.186, line 5659 — the only
 * prose anywhere in the bundled types describing this field; `Options.sandbox`'s zod-derived
 * `SandboxSettings` at line 2596 shares the identical field/shape but carries no doc comment of its
 * own at its declaration site — see docs/vault/visibility.md for the full citation + verification
 * notes): "Allow commands to run outside the sandbox via the dangerouslyDisableSandbox parameter.
 * When false, the dangerouslyDisableSandbox parameter is completely ignored and all commands must
 * run sandboxed. Default: true."
 */
export function buildChatSandboxOption(
    denyEntries: DenyEntry[],
    cwd: string,
    appAccess?: AgentAppAccess,
    claudeBin?: string,
    settingSources?: readonly SettingSource[],
    rules: ClaudeRules = claudeRules(denyEntries, cwd, { claudeBin }),
): Record<string, unknown> | undefined {
    if (!hidesAnything(denyEntries)) return undefined
    return {
        enabled: true,
        failIfUnavailable: sandboxFailIfUnavailable(denyEntries),
        allowUnsandboxedCommands: false,
        filesystem: {
            denyRead: rules.denyRead,
            denyWrite: rules.denyWrite,
            allowWrite: [
                ...sessionAllowWrite(denyEntries, cwd, process.platform, {
                    held: process.platform === 'linux' && claudeHoldsFolders(claudeBin),
                    closed: closedByClaudeSettings(cwd, settingSources),
                }),
                // where an agent in a worktree of this chat works (hiddenFreeCopy.ts)
                ...readyCopiesFolders('chat', cwd),
            ],
        },
        // The app's own port, so `bismuth app …` works from the shell (agentAppAccess.ts).
        ...(appAccess ? { network: { allowedDomains: appAccess.allowedDomains } } : {}),
    }
}

/**
 * What a turn held to a vault's hidden files (confinement.ts's `holdTurn`) runs with. It answers from its
 * text alone: no built-in tool, no MCP server, and no attachments, since Claude Code itself reads the file
 * an `@path` in the text names. With no shell to confine it needs no sandbox.
 */
export const HELD_TURN_OPTIONS = {
    tools: [] as string[],
    mcpServers: {},
    strictMcpConfig: true,
}
export const HELD_TURN_ENV = { CLAUDE_CODE_DISABLE_ATTACHMENTS: '1' }

/** What a Claude process still owes its chat of the brain block: any, only one with the vault map, or none. */
type BrainDue = 'any' | 'map' | false

/**
 * Build query() for a session from a fresh deny list and assign `session.q`. Extracted so a
 * mid-conversation visibility change can respawn (see respawnSession) — managedSettings +
 * sandbox are fixed at spawn and cannot be updated on a running query(), so re-gating them means
 * a new query(). Returns false (after pushing a spawn error to the sink) if query() throws.
 */
export function spawnChatQuery(
    session: ChatSession,
    denyEntries: DenyEntry[],
    resume?: string,
): boolean {
    // Where the file tools may write in a vault that hides something: what its shell may (agentWriteReach.ts).
    const closed = hidesAnything(denyEntries) ? copiesShutTo('chat', session.cwd, otherVaults(session.cwd)) : []
    const rules = claudeRules(denyEntries, session.cwd, { claudeBin: session.bin, closed })
    const shellReach = hidesAnything(denyEntries) ? chatWriteReach(session.cwd, denyEntries) : undefined
    const reach = shellReach && rules.readOnlyShell ? holdHidden(shellReach, denyEntries) : shellReach
    const vault = findVaultRoot(session.cwd) ?? session.cwd
    if (reach) {
        reach.skipsHidden = claudeSearchesSkipHidden(session.bin)
        // a write outside goes to the person on the card of the `bismuth` command, whatever the permission mode
        reach.ask = (asked, command) =>
            askInChat({ chatId: session.id, session }, asked, command, command.args[0]!, { input: { command: command.args.join(' ') } })
        // a note hidden since a worktree copy was made is taken out of it
        dropFromCopies(session.cwd, denyEntries, 'chat')
    }

    // canUseTool fires ONLY for tools not already allowed by the user's settings (pre-allowed tools
    // run silently — correct Claude Code behavior). It reads session.deniedEntries LIVE so a respawn
    // that swapped the set takes effect immediately.
    const canUseTool = (
        toolName: string,
        toolInput: Record<string, unknown>,
        opts: { toolUseID?: string },
    ): Promise<SdkPermissionResult> => {
        // Path-aware visibility auto-deny (same-process layer, belt-and-suspenders with managedSettings):
        // denies OUTRIGHT — no prompt, no "always allow" override — when the tool targets a restricted
        // file. Read/Edit/Write carry it as `file_path`; NotebookEdit as `notebook_path`; Grep/Glob as
        // `path` (what a search of a folder returns leaves such a file out by itself). Both relative
        // and absolute forms are in deniedPathSet (the model isn't consistent — see denyPathSet).
        for (const key of ['file_path', 'notebook_path', 'path'] as const) {
            const p = toolInput[key]
            // isDeniedPath, NOT deniedPathSet.has(p): the set is an exact byte comparison, and a model's
            // reported path is not byte-identical to ours. On macOS's case-insensitive filesystem
            // "Private/SECRET.md" opens the same file as "Private/secret.md" and slipped straight through.
            if (
                typeof p === 'string' &&
                isDeniedPath(session.deniedEntries, p)
            ) {
                return Promise.resolve({
                    behavior: 'deny',
                    message:
                        'This file is marked hidden from chat (visibility).',
                })
            }
        }
        const settings = settingsVerdict(toolName, toolInput, session.cwd, vault)
        if (settings.kind === 'refuse') return Promise.resolve({ behavior: 'deny', message: settings.reason })
        // AskUserQuestion (Claude's interactive multiple-choice tool) reaches us HERE, through canUseTool
        // — not as a normal permission (no allow/deny), but as a question the user must ANSWER. Surface
        // it as a `question` frame (interactive option buttons) and PARK the canUseTool promise until the
        // client answers via respondQuestion(): a pending question naturally blocks the turn from ending.
        // A malformed input (no usable question) is allowed straight through so the tool emits its own
        // error rather than hanging forever on a card that can't render.
        if (toolName === ASK_USER_QUESTION_TOOL) {
            const questions = extractAskUserQuestions(toolInput)
            if (!questions)
                return Promise.resolve({
                    behavior: 'allow',
                    updatedInput: toolInput,
                })
            const id = opts.toolUseID ?? randomUUID()
            return new Promise<SdkPermissionResult>(resolve => {
                session.pendingDialogs.set(id, { resolve, toolInput })
                emit(session, { type: 'question', id, questions })
            })
        }
        // "Always" was said of writes to the vault, not of one outside what the vault leaves open.
        const beyond = reach !== undefined && refusalFor(toolName, toolInput, session.cwd, reach) !== undefined
        if (session.alwaysAllow.has(toolName) && !beyond) {
            return Promise.resolve({
                behavior: 'allow',
                updatedInput: toolInput,
            })
        }
        const id = opts.toolUseID ?? randomUUID()
        return new Promise<SdkPermissionResult>(resolve => {
            session.pending.set(id, ({ behavior, always }) => {
                if (behavior === 'allow') {
                    if (always) session.alwaysAllow.add(toolName)
                    resolve({ behavior: 'allow', updatedInput: toolInput })
                } else {
                    resolve({ behavior: 'deny', message: 'Denied by the user' })
                }
            })
            emit(session, {
                type: 'permission',
                id,
                toolName,
                input: toolInput,
            })
        })
    }

    // The sandbox holds the shell alone. The file tools are held to the same places here, a search that names a hidden
    // place is refused, and an agent that asks for a worktree gets a copy without the hidden notes. In the one mode that
    // asks before a write, the person decides about each. Grep and Glob stay on: Claude Code leaves a file with a `Read`
    // deny rule out of them. A vault that hides nothing still has its settings checked.
    const guard: SessionHooks = guardOthersSettings(denyEntries, reach
        ? guardWrites(reach, {}, mode => mode === 'default')
        : guardSettings(vault, otherVaultsOf(denyEntries).length > 0 ? guardSearches(denyEntries, { vaultRoot: session.cwd, skipsHidden: claudeSearchesSkipHidden(session.bin) }) : {}))
    // Only a sandboxed shell needs it: an open one reads the run registry like any other CLI call.
    const held = turnHold(session.cwd) !== undefined
    const appAccess = hidesAnything(denyEntries) && !held
        ? agentAppAccess(findVaultRoot(session.cwd) ?? undefined)
        : undefined

    // How much this chat opens with: the loaded window of a local model picks the profile (full or
    // lean), so a small window's first request fits (claudeBudget.ts). Cloud and unknown windows are full.
    const localWindow = session.local
        ? session.local.windows[session.local.model]
        : null
    const notes = [session.lineRefNote, rules.readOnlyShell && !held ? READ_ONLY_SHELL_NOTE : ''].filter(Boolean).join('\n\n')
    const oneTurn = !!session.local && isTurnFolder(session.cwd)
    const tier = oneTurn ? 'lean' : claudeTier(localWindow)

    // The brain block (profile, vault map, memory index) is owed to this process until a hook delivers it.
    // One that came back empty or too late is asked for again on the next prompt; one that went out
    // before the vault map was built is followed by a whole one (`map`). A small window leaves no
    // room for it. It goes through the recall service, so `daemon.recall.enabled` applies.
    let brainDue: BrainDue = tierHasBrain(tier) ? 'any' : false
    // What was due before the last prompt took it: a Stop before the model answers drops what the
    // hooks added, so until the drain loop sees an answer it is still owed.
    let unanswered: BrainDue = false
    let promptsAsked = 0
    session.onAnswer = () => void (unanswered = false)
    const instructed = !isAnswersLeftToBrain(session.cwd)
    const askBrain = async (sessionId: string, source: string): Promise<string | null> => {
        if (!session.memoryDir) return null
        const { context } = await recallWithin(
            recallServiceFor(session.cwd, session.memoryDir),
            { mode: 'session-start', sessionId, source, channel: 'chat', instructed },
            3000,
        ).catch(() => ({ context: null }))
        return context
    }
    const takeBrain = async (sessionId: string, source: string): Promise<string | null> => {
        const due = brainDue
        if (!due) return null
        brainDue = false
        const context = await askBrain(sessionId, source)
        const hasMap = !!context?.includes('# Vault map')
        const isSent = !!context && (due === 'any' || hasMap)
        brainDue = !isSent ? due : hasMap ? false : 'map'
        return isSent ? context : null
    }

    let q: Query
    try {
        const spawnEnv = claudeSpawnEnv(session.local ? withoutCloudEnv('claude', process.env) : process.env)
        // In a vault that hides nothing the shell has no sandbox: it is kept from what other vaults hide by this alone.
        const shell = held ? undefined : closedShell(denyEntries, session.cwd, { env: spawnEnv, sources: tierIsLean(tier) ? CLAUDE_TURN_OPTIONS.settingSources : undefined })
        q = query({
            prompt: session.input,
            options: withinArgLimit<Options>({
                pathToClaudeCodeExecutable: session.bin,
                ...claudeSdkSpawnOption(),
                cwd: session.cwd,
                // Explicit `env` (SPREADING process.env, never replacing it — see the SDK's own doc comment
                // on Options.env) so BISMUTH_AGENT_CHANNEL reaches this session's `claude` subprocess: the
                // signal core/src/visibilityCliGate.ts's CLI-dispatch gate reads to tell an agent's own hand
                // (this session, running its own Bash tool) from the vault owner's (an unstamped `bismuth`
                // invocation). This IS the chat surface, so "chat" — never "daemon", which is the DIFFERENT
                // always-on session daemon/src/daemon/session.ts spawns.
                // A local-model chat drops the cloud credentials/routing the user exported (withoutCloudEnv),
                // so a real key is never sent to the local host and Bedrock/Vertex can't bypass the base URL.
                // claudeSpawnEnv adds the augmented PATH: a Finder-launched app hands core launchd's
                // bare PATH, and without it the session's own Bash cannot find `bismuth`.
                env: {
                    ...spawnEnv,
                    ...shell?.env,
                    ...session.local?.env,
                    // Cap the CLI's own retries (default 10, minutes of backoff on a 500) unless the
                    // user set it; each retry reaches the chat as a `retry` frame.
                    ...claudeRetryEnv(!!session.local, process.env),
                    ...(oneTurn ? claudeTurnEnv(localWindow) : claudeOutputEnv(tier, localWindow, process.env)),
                    ...claudeSkillsEnv(tier, process.env),
                    // CLAUDE_ENV_FILE puts `bismuth` back on the Bash tool's PATH, which Claude Code
                    // replaces with the login shell's; BISMUTH_VAULT aims a flagless command (and the
                    // visibility gate) at this chat's vault (core/src/agentEnvFile.ts).
                    ...agentShellEnv(
                        process.env,
                        findVaultRoot(session.cwd) ?? undefined,
                    ),
                    BISMUTH_AGENT_CHANNEL: 'chat',
                    // where a question of the agent's own `bismuth` commands is shown (outsideAsk.ts)
                    BISMUTH_CHAT_ID: session.id,
                    // A sandboxed shell cannot read the run registry: hand it the app's address and
                    // its agent app key instead (agentAppAccess.ts).
                    ...(appAccess ? appAccess.env : {}),
                    ...(held ? HELD_TURN_ENV : {}),
                },
                ...(shell ? { settings: shell.settings } : {}),
                includePartialMessages: true,
                // The lean profile (small window): the vault's own CLAUDE.md and skills, Bismuth's MCP
                // server alone, five tools (claudeBudget.ts). A one-turn folder has none.
                ...(oneTurn
                    ? CLAUDE_TURN_OPTIONS
                    : tierIsLean(tier)
                      ? claudeLeanOptions(
                            claudeMcpServers(
                                findVaultRoot(session.cwd) ?? session.cwd,
                                session.memoryDir ?? undefined,
                            ),
                        )
                      : {}),
                // resume an existing Claude Code session (keeps its history + session_id) when asked; a
                // brand-new session simply omits it.
                ...(resume ? { resume } : {}),
                // With no mode to set, the SDK passes `--permission-mode default`, whatever the user's
                // Claude Code settings name. Set here: the mode the client asked the chat to start in,
                // or on a respawn the one it is on, so it holds from the first tool call. The in-app
                // chat's app default (Bypass) is the CLIENT's pick (BUG #14), so it can't leak into
                // non-UI callers and the live permission tests keep exercising the real canUseTool
                // prompt flow (bypassPermissions suppresses canUseTool entirely).
                ...(session.permissionMode
                    ? {
                          permissionMode:
                              session.permissionMode as PermissionMode,
                      }
                    : {}),
                //
                // BUG #60 ("bypass doesn't work in chat"): `bypassPermissions` — whether set at spawn OR via
                // the runtime setPermissionMode control request — is GATED behind this capability flag. The
                // SDK only passes `--allow-dangerously-skip-permissions` to the CLI when it's true; without
                // it the CLI silently refuses to enter bypass mode, so canUseTool kept firing and every tool
                // call still prompted even after the client selected Bypass. Enabling the capability does NOT
                // change the starting mode (still resolved from config above) — it only lets the client's
                // set_permission_mode actually take effect. Visibility stays enforced under bypass: the
                // managedSettings deny + sandbox denyRead are policy-tier and survive the permission mode.
                allowDangerouslySkipPermissions: true,
                // Reasoning effort (FEATURE #63) is applied LIVE via applyFlagSettings, but a visibility
                // respawn rebuilds query() from scratch — so thread the session's chosen effort through the
                // spawn `effort` option too so the respawn preserves it (this path also covers levels the
                // runtime flag layer rejects, e.g. 'max'). Omitted until the user picks a level.
                ...(session.effort
                    ? { effort: session.effort as EffortLevel }
                    : {}),
                // Browser/computer-use capability (--chrome): always on for a backend the catalog says
                // supports it — passes `--chrome` (a boolean flag, hence `null`) so the spawned claude
                // process can launch and control a Chromium browser. No client input decides this
                // anymore; it is unconditional the moment the capability exists.
                // `replay-user-messages` echoes each pushed user message back as the SDK takes it up,
                // which is how a message sent mid-turn learns it was delivered (see drain).
                extraArgs: {
                    'replay-user-messages': null,
                    ...(can('claude', 'computerUse') && !held ? { chrome: null } : {}),
                },
                // Use Claude Code's own preset system prompt — this is a VISUAL CLAUDE CODE, so it must
                // behave like the TUI: the preset injects the `<env>` context + loads CLAUDE.md, skills, and
                // the full tool guidance. Without it the SDK ships a bare prompt with NO cwd context, so
                // relative paths resolve against $HOME instead of `cwd`. The append says how the chat
                // transcript renders the reply (KaTeX math), which a terminal tab's TUI never gets,
                // then how to cite a note's lines when the editor shows line numbers
                // (chatLineRefNote.ts), and, in a vault, who the agent is and that the `bismuth` CLI
                // is the way into Bismuth: chatInstructions.ts, which every backend shares.
                systemPrompt: tierHasBrain(tier)
                    ? claudeChatSystemPrompt(session.cwd, notes, personalityCharsFor(localWindow))
                    : claudeSmallWindowSystemPrompt(session.cwd, notes),
                // The SDK CanUseTool type carries many optional fields we don't read; cast our narrow
                // closure to it. (canUseTool ALSO carries the AskUserQuestion interactive-question flow — see
                // the ASK_USER_QUESTION_TOOL branch above.)
                canUseTool: canUseTool as unknown as CanUseTool,
                // Visibility gate, continued: `managedSettings` is the SDK's restrictive-only policy tier —
                // it layers UNDER the user's own config (deny outranks any pre-existing "always allow") and
                // survives this session's permission mode (Step-0 spike). `sandbox` additionally blocks a
                // Bash `cat`/`grep` at the OS level (verified on macOS). Omitted entirely when nothing is
                // restricted, so a vault with no visibility settings behaves exactly as before.
                //
                // `failIfUnavailable: sandboxFailIfUnavailable(denyEntries)` (never a fixed `false`) — a
                // 2026-07-30 measurement (docs/vault/visibility.md, visibility-acceptance.md) found that a
                // fixed `false` let a session whose sandbox couldn't start run anyway with ONLY
                // managedSettings standing guard, which a raw Bash `cat`/`bismuth read`/`python3 -c` walks
                // straight past (managedSettings only restricts the Read/Edit/Grep/Glob tool calling
                // convention). Restricted vault → fail closed; unrestricted vault → unaffected, exactly as
                // before this fix (sandboxFailIfUnavailable([]) is false, and this whole block is only
                // included when hidesAnything(denyEntries) anyway).
                //
                // sandbox itself is now built by buildChatSandboxOption (Task 9), which additionally sets
                // `allowUnsandboxedCommands: false` — see its doc comment for why (stops the model turning
                // its own sandbox off via the Bash tool's `dangerouslyDisableSandbox` parameter).
                // A vault that hides nothing itself still gets the rules for what other vaults hide.
                ...(rules.deny.length > 0 ? { managedSettings: { permissions: { deny: rules.deny } } } : {}),
                ...(hidesAnything(denyEntries)
                    ? {
                          ...(held
                              ? {}
                              : {
                                    sandbox: buildChatSandboxOption(
                                        denyEntries,
                                        session.cwd,
                                        appAccess,
                                        session.bin,
                                        tierIsLean(tier) ? CLAUDE_TURN_OPTIONS.settingSources : undefined,
                                        rules,
                                    ),
                                }),
                      }
                    : {}),
                // Memory auto-recall (daemon-gated). The visual chat is an SDK session with NO relay
                // plugin, so the relay's terminal-tab UserPromptSubmit recall hook never fires here — the
                // app's PRIMARY Claude surface saw none of the 3rd brain. Mirror that hook in-process: when
                // this vault's daemon is enabled (session.memoryDir is set), on every user turn recall the
                // memory relevant to the prompt and inject it as `additionalContext`. the recall service wraps the
                // block in a `<bismuth-memory>` envelope that demarcates the vault's 3rd brain from Claude's
                // OWN memory, so an in-app chat never conflates the two stores. Read session.memoryDir via the
                // closure so a respawnSession respawn keeps recall wired. captureToMemory already strips that
                // injected `<bismuth-memory>` block (stripInjectedBlocks) before collecting, so recall never
                // amplifies through the recall→collect→recall loop. the recall service never throws and each call
                // is raced through recallWithin (prompt 1500 ms, tool batch 700 ms), so a bloated/slow graph
                // degrades to "no recall" rather than stalling the turn.
                ...(session.memoryDir
                    ? {
                          hooks: {
                              ...guard,
                              UserPromptSubmit: [
                                  ...(guard.UserPromptSubmit ?? []),
                                  {
                                      hooks: [
                                          // The brain is a hook of its own: Claude Code caps each hook's
                                          // context at 10,000 characters, and the brain and the prompt's
                                          // recall together are longer.
                                          async (input: HookInput) => {
                                              if (input.hook_event_name !== 'UserPromptSubmit' || input.agent_id)
                                                  return {}
                                              if (unanswered) brainDue = unanswered
                                              const asked = ++promptsAsked
                                              unanswered = brainDue
                                              const context = await takeBrain(
                                                  input.session_id,
                                                  resume ? 'resume' : 'startup',
                                              )
                                              // a later prompt owes for itself
                                              if (asked === promptsAsked && !context) unanswered = false
                                              return context
                                                  ? {
                                                        hookSpecificOutput: {
                                                            hookEventName: 'UserPromptSubmit' as const,
                                                            additionalContext: context,
                                                        },
                                                    }
                                                  : {}
                                          },
                                          async (input: HookInput) => {
                                              const dir = session.memoryDir
                                              if (
                                                  !dir ||
                                                  input.hook_event_name !==
                                                      'UserPromptSubmit'
                                              )
                                                  return {}
                                              const { context } =
                                                  await recallWithin(
                                                      recallServiceFor(
                                                          session.cwd,
                                                          dir,
                                                      ),
                                                      {
                                                          mode: 'prompt',
                                                          sessionId:
                                                              input.session_id,
                                                          ...(input.agent_id
                                                              ? {
                                                                    agentId:
                                                                        input.agent_id,
                                                                }
                                                              : {}),
                                                          prompt: input.prompt,
                                                          transcriptPath:
                                                              input.transcript_path,
                                                      },
                                                      1500,
                                                  )
                                              return context
                                                  ? {
                                                        hookSpecificOutput: {
                                                            hookEventName:
                                                                'UserPromptSubmit' as const,
                                                            additionalContext:
                                                                context,
                                                        },
                                                    }
                                                  : {}
                                          },
                                      ],
                                  },
                              ],
                              // Compaction and /clear drop injected text from the model's context: the
                              // service resets its ledger for those sources and the brain goes in again.
                              // Claude Code calls no in-process hook for `startup` or `resume`
                              // (measured on 2.1.358), so a new chat's brain rides its first prompt.
                              SessionStart: [
                                  {
                                      hooks: [
                                          async (input: HookInput) => {
                                              if (input.hook_event_name !== 'SessionStart') return {}
                                              if (input.source === 'compact' || input.source === 'clear')
                                                  brainDue = tierHasBrain(tier) ? 'any' : false
                                              unanswered = false
                                              const context = await takeBrain(input.session_id, input.source)
                                              return context
                                                  ? {
                                                        hookSpecificOutput: {
                                                            hookEventName: 'SessionStart' as const,
                                                            additionalContext: context,
                                                        },
                                                    }
                                                  : {}
                                          },
                                      ],
                                  },
                              ],
                              // Mid-turn recall: once per tool batch, from what the agent just read,
                              // searched or ran. The service dedups against what this session was
                              // already shown and applies the stricter tool threshold.
                              PostToolBatch: [
                                  {
                                      hooks: [
                                          async (input: HookInput) => {
                                              const dir = session.memoryDir
                                              if (
                                                  !dir ||
                                                  input.hook_event_name !==
                                                      'PostToolBatch'
                                              )
                                                  return {}
                                              const { context } =
                                                  await recallWithin(
                                                      recallServiceFor(
                                                          session.cwd,
                                                          dir,
                                                      ),
                                                      {
                                                          mode: 'tool',
                                                          sessionId:
                                                              input.session_id,
                                                          ...(input.agent_id
                                                              ? {
                                                                    agentId:
                                                                        input.agent_id,
                                                                }
                                                              : {}),
                                                          toolCalls:
                                                              input.tool_calls,
                                                          transcriptPath:
                                                              input.transcript_path,
                                                      },
                                                      700,
                                                  )
                                              return context
                                                  ? {
                                                        hookSpecificOutput: {
                                                            hookEventName:
                                                                'PostToolBatch' as const,
                                                            additionalContext:
                                                                context,
                                                        },
                                                    }
                                                  : {}
                                          },
                                      ],
                                  },
                              ],
                          },
                      }
                    : { hooks: guard }),
                // Last: it wins over the lean profile's own tools and servers.
                ...(held ? HELD_TURN_OPTIONS : {}),
            }),
        })
    } catch (e) {
        session.sink({
            type: 'error',
            code: 'spawn',
            message: (e as Error).message,
        })
        return false
    }
    session.q = q
    // Builds the vault map while the person types, so the first prompt seldom waits for it.
    if (brainDue) void askBrain(session.id, 'startup')
    // Claude Code answers this before the first turn, so it names no skill that a script made since.
    const known = reach?.skills
    if (reach && known) {
        const learn = async () => {
            const commands = await q.supportedCommands()
            for (const name of skillsAtStart(session.cwd, commands.map(c => c.name))) known.add(name)
        }
        const start = learn().catch(() => {})
        reach.learnSkills = async () => {
            await start
            const { skills } = await q.getContextUsage()
            for (const name of skillsFromElsewhere(session.cwd, skills?.skillFrontmatter ?? [])) known.add(name)
        }
    }
    // Re-apply the user's chosen model on respawn. The SDK's query() options don't accept a base
    // model (unlike effort which has a spawn option), so we call setModel() again after the new
    // query is created (Bug #89).
    if (session.model) {
        try {
            q.setModel(session.model)?.catch(() => {})
        } catch {
            /* */
        }
    }
    return true
}
