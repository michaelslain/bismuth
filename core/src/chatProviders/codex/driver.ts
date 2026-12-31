// core/src/chatProviders/codex/driver.ts
//
// The effectful half of the Codex chat backend: spawns the user's OWN `codex` binary directly
// (`codex exec`) via Bun.spawn and pumps its NDJSON stdout — the exact pattern ../opencode.ts's run
// mode already uses for opencode. See ./protocol.ts for the pure ThreadEvent-shaped-JSON ->
// ChatFrame translator this wraps; that module is untouched by this revision, because the wire
// events `codex exec --json`/`--experimental-json` emit are the same shape whether parsed by hand
// or by a client library (see below).
//
// WHY NOT @openai/codex-sdk (a prior revision of this file used it; removed on review):
//  - It buys NOTHING for lifecycle: reading its shipped dist/index.js showed `Thread.runStreamed()`
//    spawns a FRESH `codex exec` subprocess on every call — there is no long-lived session process
//    to manage, so there was never a lifecycle advantage over spawning the CLI ourselves.
//  - It has NO per-session MCP field (ThreadOptions carries no `mcpServers`-shaped option at all,
//    confirmed absent from the .d.ts) — surface 5 was already CLI-registrar-only either way
//    (agentBackends/mcpRegistrars.ts's `codex mcp add`), so the SDK bought nothing there either.
//  - Its own binary resolution has NO PATH lookup: without an explicit override it resolves a
//    BUNDLED platform binary via `require.resolve('@openai/codex/package.json')` — an
//    optionalDependency of `@openai/codex` that measured ~310MB on disk for one platform. Every
//    OTHER backend in this codebase drives the user's own installed CLI through the same
//    augmented-PATH lookup (`whichBinary()` in
//    ../../claudeWhich.ts) — a vendored second copy of a coding agent is the wrong shape for this
//    app, adds ~310MB to every contributor's `bun install`, and can silently drift from the actual
//    version the user has logged into and configured.
// So this driver resolves `codex` via the SAME whichBinary() every other backend uses and drives it
// as a plain subprocess — no SDK dependency at all.
//
// Lifecycle mirrors ../opencode.ts exactly: a session Map keyed by chat id, emit/
// rebindSessionSink/scheduleSessionClose from ../sessionSink for reconnect buffering, a turn queue
// serialized through the settle point at the end of runTurn, tolerant NDJSON parsing (a bad line is
// skipped, never crashes the turn), process.on("exit") teardown, and NEVER throwing into a user's
// chat. Continuity across turns rides `codex exec resume <threadId>`, learned from the first
// "thread.started" event of the stream — the same "-s <sessionID> per invocation" shape
// opencode.ts already uses for its own per-turn subprocess.
//
// `--json` vs `--experimental-json`: `codex exec --json` is a real, documented flag captured from
// the CLI's own `--help` output. Separately, reading the (now removed) SDK's compiled source showed
// IT invokes `codex exec --experimental-json` internally —
// the same OpenAI-maintained package, pinned to the exact CLI version it targets. Both are real,
// evidenced spellings for what is presumably the same wire protocol, and this driver cannot tell
// which one a given installed `codex` recognizes without running it. So `--json` is tried first
// (the documented, human-facing flag); if a turn's `codex exec` produces ZERO parseable JSON lines
// while exiting non-zero — a signature specific to "the flag was rejected before anything could
// start" (a genuine turn failure still emits at least `thread.started` first, since the thread id
// is assigned before any model call happens) — the SAME turn is retried exactly once with
// `--experimental-json`, and whichever spelling works is cached for the rest of the session. This
// mirrors ../acp/driver.ts's `fallbackArgs` retry-once pattern for the identical kind of
// version-uncertain flag spelling (Gemini CLI's `--experimental-acp`/`--acp`).
import { endChatToolWrites } from '../../chat/chatToolWrites'
import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { FileSink } from 'bun'
import type { ChatFrame, ChatImage, ChatManifest, ChatSink } from '../../chat'
import {
    detachSessionSink,
    emit,
    reattachSessionSink,
    liveTranscript,
    rebindSessionSink,
    recordUserMessage,
    scheduleSessionClose,
    seedLog,
} from '../sessionSink'
import { agentSpawn, claudeSpawnEnv, whichBinary } from '../../claudeWhich'
import { killProcessTree } from '../../shell'
import type { ChatBackend, ChatTurnContext } from '../backends'
import { buildMcpServers } from '../acp/driver'
import { readCodexModels, withExtraModel, type CodexModelOption } from './models'
import { chatInstructions } from '../../chatInstructions'
import { personalityCharsFor } from '../../chatPersonaNote'
import { bismuthHome } from '../../bismuthHome'
import {
    codexLeanArgs,
    CODEX_TURN_ARGS,
    codexLeanBasePrompt,
    codexSeededPrompt,
    codexSummaryBudget,
    codexTier,
    condenseChat,
    isCodexWindowOverflow,
    type CodexChatLine,
} from './codexBudget'
import { codexHistoryFrames } from './codexHistory'
import { chatLineRefNoteFor } from '../../chatLineRefNote'
import { readCodexOptIns } from '../../settings'
import { codexConfinedExtras, listCodexMcp, mcpServersOff, toml } from './mcpConfinement'
import { resolveConfinement, tomlString } from '../../agentBackends/confinement'
import {
    localUnreachableMessage,
    isTurnFolder,
    resolveLocalSpawn,
} from '../../agentBackends/localModelProbe'
import { CHAT_BLOCK_START, removeAgentsMdBlock, writeAgentsMdBlock } from '../../agentBackends/agentsMd'
import { writeCodexHooksFiles } from '../../agentBackends/codexHooks'
import { emitPromptTitle } from '../titleFromPrompt'
import { eraseCodexThread, privateChats } from '../privateErase'
import {
    newCodexTranslateState,
    resetCodexTurnState,
    translateThreadEvent,
    type CodexTranslateState,
} from './protocol'

/** A reasoning-effort level: whatever the selected model lists in `codex debug models`
 *  (low, medium, high, xhigh, max, ...), sent as `model_reasoning_effort`. */
type ModelReasoningEffort = string

type JsonFlag = '--json' | '--experimental-json'
function fallbackJsonFlag(flag: JsonFlag): JsonFlag {
    return flag === '--json' ? '--experimental-json' : '--json'
}

interface CodexSession {
    id: string
    cwd: string
    sink: ChatSink
    /** Resolved once at session creation (see createSession) — never re-resolved per turn. */
    bin: string
    /** The CLI's own durable thread id, learned from the first turn's `thread.started` event (or
     *  seeded on resume). `null` until the first turn actually starts. */
    /** The chat's private toggle (setPrivate): erase the thread from ~/.codex on close. */
    private?: boolean
    threadId: string | null
    /** Free-form model id for FUTURE turns (no model-list capability — see catalog.ts's rationale —
     *  so this is never populated from a picker today, only settable programmatically). */
    model?: string
    /** One of Codex's five reasoning-effort levels for FUTURE turns. */
    effort?: ModelReasoningEffort
    /** Which `--json`/`--experimental-json` spelling has worked so far — see file header. Learned
     *  once per session and reused for every later turn. */
    jsonFlag: JsonFlag
    translateState: CodexTranslateState
    turnActive: boolean
    log: ChatFrame[]
    /** Unanswered permission/question frames (sessionSink.ts). */
    prompts?: Map<string, ChatFrame>
    /** Set by abortTurn right before kill(); cleared once the turn settles (so its resulting
     *  non-zero exit is reported as a deliberate Stop, not a turn error) — mirrors opencode.ts's
     *  `aborting`. */
    aborting: boolean
    proc: ReturnType<typeof Bun.spawn> | null
    queue: { text: string; images?: ChatImage[] }[]
    detached: boolean
    buffer: ChatFrame[]
    closeTimer?: ReturnType<typeof setTimeout>
    titleSent: boolean
    /** Opened by resuming an earlier thread: its `title` frame says so. */
    resumed: boolean
    lastActivityAt: number
    /** The models frame's entries, once read (the effort levels each model lists). */
    models?: CodexModelOption[]
    modelsSent?: boolean
    /** The chat's messages so far, kept to seed a fresh session when codex's own compaction overflows
     *  a small window (codexBudget.ts condenseChat). */
    history: CodexChatLine[]
    /** Where this turn's new message sits in `history` plus one: the entries before `turnStart - 1`
     *  are the earlier chat, and a seed that lands late shifts it. */
    turnStart: number
    /** The tools this turn's codex run has used so far, so a condensed retry does not repeat them. */
    turnTools: string[]
}

const sessions = new Map<string, CodexSession>()

/** How long a run's stderr may stay open around its exit before the turn goes on without it. */
const STDERR_SETTLE_MS = 2000

export function hasSession(chatId: string): boolean {
    return sessions.has(chatId)
}

export function sessionCount(): number {
    return sessions.size
}

/** Codex has none of the dynamic manifest fields Claude/opencode report (no live tool registry, no
 *  slash-command registry — see catalog.ts's rationale for why those capabilities are false), so
 *  this is a single static frame emitted once at session open rather than something re-derived per
 *  turn. */
function blankManifest(model: string): ChatManifest {
    return {
        model,
        permissionMode: 'default',
        slashCommands: [],
        tools: [],
        mcpServers: [],
    }
}

/** codex reports, as an `error` item, that it has no metadata for any model outside its own catalog
 *  ("Model metadata for `qwen3` not found. Defaulting to fallback metadata…") — which is every local
 *  model, and any custom provider's. It is a warning (the turn goes on and completes), so no turn
 *  surfaces it as an error or ends flagged `isError`. */
export function isModelMetadataWarning(frame: ChatFrame): boolean {
    return (
        frame.type === 'error' &&
        /^Model metadata for .+ not found/.test(frame.message)
    )
}

/** Codex reports, as an `error` item, that a small context window left no room for every skill's
 *  description ("Exceeded skills context budget. All skill descriptions were removed…", seen on a
 *  12k local window with codex 0.158). The turn goes on and completes, so it is a notice, not an
 *  error, on any model. */
export function isSkillsBudgetNotice(frame: ChatFrame): boolean {
    return (
        frame.type === 'error' &&
        /^Exceeded skills context budget/.test(frame.message)
    )
}

/** `localEnv` is the local-model spawn env (`BISMUTH_LOCAL_MODEL_KEY` for the custom provider's
 *  `env_key`) — absent when the vault's `localModel` setting is off. */
export function buildCodexEnv(
    localEnv?: Record<string, string>,
): Record<string, string> {
    // claudeSpawnEnv's name is a historical artifact (see core/src/claudeWhich.ts) — it's a general
    // "spawn env for a CLI that needs Keychain/PATH access" builder, already reused unmodified by
    // ../opencode.ts and ../acp/driver.ts for their own (non-Claude) child processes.
    //
    // "chat": this IS the chat surface (an alternate backend for the same in-app chat core/src/chat.ts
    // drives for Claude) — stamps BISMUTH_AGENT_CHANNEL so a `bismuth` invocation from this codex
    // process's own Bash-equivalent tool is gated by core/src/visibilityCliGate.ts rather than running
    // as the vault owner's own hand (the unstamped default).
    return {
        ...(claudeSpawnEnv(process.env, 'chat') as Record<string, string>),
        ...localEnv,
    }
}

interface CodexExecArgsInput {
    jsonFlag: JsonFlag
    cwd: string
    model?: string
    effort?: ModelReasoningEffort
    threadId: string | null
    imagePaths: string[]
    /** Local-model provider `--config` overrides (agentBackends/localModel.ts), inserted right after
     *  `--skip-git-repo-check`. Absent = the user's own codex config decides. */
    localArgs?: string[]
    /** Bismuth's MCP server for this chat (acp/driver.ts buildMcpServers), as per-invocation
     *  `--config mcp_servers.bismuth.*` overrides. Never writes ~/.codex. */
    mcpServers?: { name: string; command: string; args: string[]; env: { name: string; value: string }[] }[]
    /** CHAT_LINE_REF_NOTE when the vault's editor shows line numbers, else '' or absent
     *  (chatLineRefNote.ts); joined into chatInstructions for `developer_instructions`. */
    lineRefNote?: string
    /** The loaded window of a local model, which sizes the instructions; unknown for a cloud model. */
    window?: number | null
    /** The lean profile's extra `--config` args (codexBudget.ts codexLeanArgs), after the local
     *  model's. When `leanBase` is set the shared instructions ride the base prompt file, so
     *  `developer_instructions` is not sent twice. */
    leanArgs?: string[]
    leanBase?: boolean
    /** Codex's own permission profile denying the vault's hidden files (confinement.ts), in place of
     *  `--sandbox workspace-write`: the two set the same thing, so only one is ever passed. */
    confinementArgs?: string[]
    /** What the model is told of that profile, in place of codex's own words for it. */
    confinementTold?: string
    /** In a vault with hidden files: the `--config` args that wrap or disable every MCP server and
     *  the `notify` program (mcpConfinement.ts). They replace `mcpServers`, which they carry. */
    mcpConfinedArgs?: string[]
}

/** Build `codex exec`'s argv. Flag choice/order mirrors the (now-removed) official SDK's own
 *  arg-builder verbatim — read from its compiled source before this driver stopped depending on
 *  it, so this is real, working, OpenAI-maintained behavior, not a guess: `--sandbox`/`--cd`/
 *  `--skip-git-repo-check`/`--model` as direct flags, reasoning effort + approval policy via
 *  `--config key="value"` (TOML string literals), `resume <id>` AFTER every flag, `--image <path>`
 *  repeated last. The prompt itself is NEVER a positional argv element — Bun.spawn passes argv
 *  directly to execve (no shell involved), so none of this needs quoting; the prompt is written to
 *  the child's stdin instead (see runTurn), matching that same verified SDK behavior (it always
 *  piped stdin, resume or not, rather than ever passing the prompt as a CLI argument). */
export function buildCodexExecArgs(a: CodexExecArgsInput): string[] {
    const args: string[] = ['exec', a.jsonFlag]
    if (a.model) args.push('--model', a.model)
    if (a.confinementArgs) args.push(...a.confinementArgs)
    else args.push('--sandbox', 'workspace-write')
    args.push('--cd', a.cwd)
    args.push('--skip-git-repo-check')
    if (a.localArgs) args.push(...a.localArgs)
    if (a.leanArgs) args.push(...a.leanArgs)
    if (a.mcpConfinedArgs) args.push(...a.mcpConfinedArgs)
    else
        for (const m of a.mcpServers ?? []) {
            const key = `mcp_servers.${m.name}`
            args.push('--config', `${key}.command=${tomlString(m.command)}`)
            args.push('--config', `${key}.args=[${m.args.map(tomlString).join(', ')}]`)
            for (const e of m.env) args.push('--config', `${key}.env.${e.name}=${tomlString(e.value)}`)
        }
    if (a.effort) args.push('--config', `model_reasoning_effort="${a.effort}"`)
    // `codex exec` has no TTY to prompt on anyway (there is no session/request_permission-shaped
    // event in the ThreadEvent union) — explicit for determinism, matching opencode.ts's `--auto`
    // posture (the same effective "never park on an approval this run mode can't answer" stance).
    args.push('--config', 'approval_policy="never"')
    // The instructions every backend shares (chatInstructions.ts), on every call, new and resume:
    // codex exec has no system-prompt flag, and `developer_instructions` is the string key it reads.
    const told = [
        ...(a.leanBase ? [] : [chatInstructions(a.cwd, a.lineRefNote, personalityCharsFor(a.window))]),
        ...(a.confinementTold ? [a.confinementTold] : []),
    ]
    if (told.length > 0) args.push('--config', `developer_instructions=${tomlString(told.join('\n\n'))}`)
    if (a.threadId) args.push('resume', a.threadId)
    for (const p of a.imagePaths) args.push('--image', p)
    return args
}

/** Deletes the prompts in `dir` but `keep` that are over a day old: each holds the personality as it was then, which the
 *  person may have hidden since. Codex reads one as it starts, and one still wanted is written again. */
export function dropOldPrompts(dir: string, keep: string): void {
    for (const name of readdirSync(dir)) {
        const file = join(dir, name)
        const st = lstatSync(file, { throwIfNoEntry: false })
        if (file !== keep && st?.isFile() && Date.now() - st.mtimeMs > 86_400_000) rmSync(file, { force: true })
    }
}

/**
 * The content Codex's AGENTS.md-managed block carries (see ../../agentBackends/agentsMd.ts) —
 * exported so core/test/agentBackends/agentsMd.test.ts can assert on it directly rather than
 * re-deriving it. This managed block is a channel Codex reliably reads, so it repeats the MCP
 * server instructions' lead and guide triggers (mcp/src/instructions.ts): the `bismuth` CLI as the
 * way in, the bases authoring guide and the two Obsidian conversion guides, all read with
 * `bismuth docs read`.
 */
export const CODEX_AGENTS_MD_CONTENT = [
    `${CHAT_BLOCK_START} a personal knowledge base of markdown notes linked with`,
    "[[wikilinks]] and #tags. Treat it as the user's second brain — read existing notes before",
    'creating new ones, and prefer linking to an existing note over duplicating its content.',
    '',
    'The `bismuth` CLI does everything Bismuth does (tasks, bases, search, memory, the running app).',
    'Run it in your shell; `bismuth --help` lists every command and `bismuth docs search <words>`',
    'finds the docs.',
    '',
    '**Every time you create, edit or debug a Bismuth base** (a `.base.jsonl` file whose first line is the `type: base` config; older markdown `type: base` notes still read; or a ```query block),',
    'first run `bismuth docs read bases/authoring.md`, then `bismuth docs read',
    'bases/authoring/<layout>.md` for the layout you are writing.',
    '',
    '**Converting a vault from Obsidian?** Run `bismuth import obsidian <folder>`, then `bismuth docs read guides/converting-obsidian-to-bismuth.md` to handle its report. **Converting a vault to Obsidian?** First run `bismuth docs read guides/converting-bismuth-to-obsidian.md`.',
].join('\n')

/**
 * Best-effort, opt-in refresh of Codex's memory channel (AGENTS.md) + agents-graph hooks. Reads
 * `settings.codex.*` fresh on every session open (so a toggle takes effect on the NEXT new chat,
 * not a live one) and never throws or blocks a turn on failure — mirrors how chat.ts's
 * buildDaemonPersona / bismuthInstall.ts's registerMcp degrade.
 */
async function applyCodexOptIns(cwd: string): Promise<void> {
    try {
        const optIns = await readCodexOptIns(cwd)
        if (optIns.writeAgentsMd) {
            writeAgentsMdBlock(cwd, CODEX_AGENTS_MD_CONTENT)
        } else if (optIns.isRead) removeAgentsMdBlock(cwd)
        if (optIns.installRelayHooks) writeCodexHooksFiles(cwd)
    } catch {
        /* best-effort only — never blocks session open */
    }
}

function createSession(
    chatId: string,
    cwd: string,
    sink: ChatSink,
    resumeId?: string,
): CodexSession | null {
    const bin = whichBinary('codex')
    if (!bin) {
        sink({
            type: 'error',
            code: 'no-binary',
            binary: 'codex',
            message:
                'The `codex` CLI was not found. Install OpenAI Codex (`npm i -g @openai/codex`) and run `codex` once to log in.',
        })
        return null
    }
    const s: CodexSession = {
        id: chatId,
        cwd,
        sink,
        bin,
        threadId: resumeId ?? null,
        jsonFlag: '--json',
        translateState: newCodexTranslateState(resumeId ?? null),
        turnActive: false,
        log: [],
        aborting: false,
        proc: null,
        queue: [],
        history: [],
        turnStart: 0,
        turnTools: [],
        detached: false,
        buffer: [],
        titleSent: false,
        resumed: !!resumeId,
        lastActivityAt: Date.now(),
        private: privateChats.has(chatId),
    }
    sessions.set(chatId, s)
    // A resumed thread's messages seed `history`, so an overflow condenses the whole chat and not
    // only what was typed since the resume. Prepended, and only while this session is still current.
    if (resumeId)
        void codexHistoryFrames(resumeId).then(frames => {
            if (sessions.get(chatId) !== s) return
            const seed: CodexChatLine[] = []
            for (const f of frames) {
                if (f.type === 'user-message') seed.push({ role: 'user', text: f.text })
                else if (f.type === 'assistant-text')
                    seed.push({ role: 'assistant', text: f.text })
            }
            s.history = [...seed, ...s.history]
            s.turnStart += seed.length
        })
    emit(s, { type: 'manifest', manifest: blankManifest(s.model ?? '') })
    // origin "user", always: the daemon's Codex backend (daemon/src/daemon/codexSession.ts) records
    // its OWN thread ids under <vault>/.daemon — a different store in a different id namespace, so a
    // chat-side thread id can never be the daemon's (mirrors opencode.ts/acp's identical reasoning).
    if (s.threadId)
        emit(s, { type: 'session', sessionId: s.threadId, origin: 'user' })
    void applyCodexOptIns(cwd)
    void showLocalModel(s)
    void emitModels(s)
    return s
}

/** With the vault's `localModel` on, name the local model in the header as soon as the chat opens
 *  (a new or reopened chat), instead of only once its first turn starts. Best-effort. */
async function showLocalModel(s: CodexSession): Promise<void> {
    const resolved = await resolveLocalSpawn('codex', s.cwd, s.model).catch(() => null)
    if (resolved?.kind !== 'ready' || s.model || sessions.get(s.id) !== s) return
    emit(s, { type: 'manifest', manifest: blankManifest(resolved.local.model) })
}

/** The header's model picker: `codex debug models`, plus the local or configured model when the
 *  catalog lacks it. Once per session; each model carries the effort levels it lists. */
async function emitModels(s: CodexSession): Promise<void> {
    if (s.modelsSent) return
    s.modelsSent = true
    const catalog = await readCodexModels(s.bin, buildCodexEnv(), s.cwd)
    const resolved = await resolveLocalSpawn('codex', s.cwd, s.model).catch(() => null)
    const extra = resolved?.kind === 'ready' ? resolved.local.model : undefined
    const models = withExtraModel(catalog, extra)
    if (sessions.get(s.id) !== s || models.length === 0) return
    s.models = models
    emit(s, { type: 'models', models })
}

/** Write each image attachment's base64 payload to a temp file — `--image` takes a PATH, not raw
 *  bytes. Cleaned up unconditionally after the turn settles. */
function materializeImages(images: ChatImage[] | undefined): {
    paths: string[]
    cleanup: () => void
} {
    if (!images?.length) return { paths: [], cleanup: () => {} }
    const dir = join(tmpdir(), `bismuth-codex-${randomUUID()}`)
    const paths: string[] = []
    try {
        mkdirSync(dir, { recursive: true })
        images.forEach((img, i) => {
            const ext =
                img.media_type
                    .split('/')[1]
                    ?.replace(/[^a-z0-9]/gi, '')
                    .toLowerCase() || 'png'
            const p = join(dir, `image-${i}.${ext}`)
            writeFileSync(p, Buffer.from(img.data, 'base64'))
            paths.push(p)
        })
    } catch {
        /* best-effort — a failed write just means fewer/no images ride this turn */
    }
    return {
        paths,
        cleanup: () => {
            try {
                rmSync(dir, { recursive: true, force: true })
            } catch {
                /* nothing to clean up, or already gone */
            }
        },
    }
}

function runOrQueue(s: CodexSession, text: string, images?: ChatImage[]): void {
    if (s.turnActive) {
        s.queue.push({ text, images })
        return
    }
    void runTurn(s, text, images)
}

/** Spawn one `codex exec` for this turn and stream its NDJSON stdout as ChatFrames — the
 *  ../opencode.ts run-mode pattern verbatim, adapted for Codex's argv/stdin shape.
 *  `useFallbackFlag` is set ONLY by the internal one-time retry below; callers never pass it. */
async function runTurn(
    s: CodexSession,
    text: string,
    images?: ChatImage[],
    useFallbackFlag = false,
    condensed = false,
): Promise<void> {
    if (!useFallbackFlag && !condensed) {
        s.history.push({ role: 'user', text })
        recordUserMessage(s, text, images)
        s.turnStart = s.history.length
        s.turnTools = []
    }
    s.turnActive = true
    s.lastActivityAt = Date.now()
    // A fresh turn's item ids are not confirmed to be globally unique across a whole thread (see
    // ./protocol.ts's header) — reset per-item tracking before consuming THIS turn's events so a
    // reused id can never diff against stale state from an earlier turn.
    resetCodexTurnState(s.translateState)

    // Local model (docs/chat/local-models.md): read per turn, so a settings change applies on the
    // next turn. Down / nothing loaded ends the turn with an error, never a silent cloud fallback.
    const resolved = await resolveLocalSpawn('codex', s.cwd, s.model)
    if (sessions.get(s.id) !== s) return // closed while the server was being probed
    if (resolved.kind === 'unreachable') {
        emit(s, {
            type: 'error',
            code: 'local-model-unreachable',
            binary: 'codex',
            message: localUnreachableMessage(resolved.url),
        })
        return endTurnEarly(s, true)
    }
    const local = resolved.kind === 'ready' ? resolved.local : undefined
    // A pick the local server does not serve (a catalog model while the local model pins the chat)
    // is refused, not silently run on another model.
    if (local && s.model && s.model.replace(/^local\//, '') !== local.model) {
        emit(s, { type: 'model-refused', model: s.model, current: local.model })
        s.model = undefined
    }
    // Show the model in the header without writing it to s.model: if the setting is later turned off,
    // a remembered local id would be sent to the cloud account.
    if (local && !s.model)
        emit(s, { type: 'manifest', manifest: blankManifest(local.model) })

    // A small loaded window gets the lean opening (codexBudget.ts): features off, a short base prompt
    // written under Bismuth's own home (never ~/.codex) that carries the shared instructions.
    const window = local ? local.windows[local.model] : null
    const lineRefNote = await chatLineRefNoteFor(s.cwd)
    let leanArgs: string[] = []
    const oneTurn = !!local && isTurnFolder(s.cwd)
    const tier = oneTurn ? 'lean' : codexTier(window)
    if (window && tier === 'lean') {
        try {
            const text = codexLeanBasePrompt(chatInstructions(s.cwd, lineRefNote, personalityCharsFor(window)), oneTurn)
            const dir = bismuthHome('codex-lean')
            const file = join(
                dir,
                `${new Bun.CryptoHasher('sha1').update(text).digest('hex').slice(0, 16)}.md`,
            )
            mkdirSync(dir, { recursive: true })
            // content-addressed and written once: a rewrite truncates the file a second codex may be reading
            if (!existsSync(file)) {
                const tmp = `${file}.${process.pid}`
                writeFileSync(tmp, text)
                renameSync(tmp, file)
            }
            // in use again, so no other chat's sweep takes it before codex has read it
            utimesSync(file, new Date(), new Date())
            leanArgs = codexLeanArgs(window, file, tier)
            dropOldPrompts(dir, file)
        } catch {
            /* best-effort: the full profile runs */
        }
    }
    const leanBase = leanArgs.length > 0
    if (oneTurn) leanArgs.push(...CODEX_TURN_ARGS)

    // Re-resolved on every turn, new and resumed, so a file hidden between two turns applies to the
    // second. A refusal ends the turn without a spawn.
    const env = buildCodexEnv(local?.env)
    const confinement = await resolveConfinement('codex', s.cwd, s.bin, env)
    if (sessions.get(s.id) !== s) return // closed while the confinement was checked
    if (confinement.kind === 'refused') {
        emit(s, { type: 'error', code: 'visibility-refused', binary: 'codex', message: confinement.message })
        return endTurnEarly(s, true)
    }

    const mcpServers = oneTurn ? [] : buildMcpServers(s.cwd)
    let mcpConfinedArgs: string[] | undefined
    if (confinement.kind === 'codex' && !confinement.elsewhere) {
        // What codex starts outside its sandbox runs behind the same hidden set, or not at all.
        const extras = await codexConfinedExtras({
            bin: s.bin,
            cwd: s.cwd,
            env,
            profilePath: confinement.profilePath,
            ours: mcpServers,
        })
        if (sessions.get(s.id) !== s) return
        if (!extras.ok) {
            emit(s, { type: 'error', code: 'visibility-refused', binary: 'codex', message: extras.message })
            return endTurnEarly(s, true)
        }
        mcpConfinedArgs = extras.args
    }
    if (oneTurn) {
        // The user's own MCP servers are tools too.
        const listed = await listCodexMcp(s.bin, s.cwd, env)
        if (sessions.get(s.id) !== s) return
        if (!listed) {
            emit(s, { type: 'error', code: 'error', message: "Bismuth couldn't list the MCP servers Codex would start, so nothing was sent." })
            return endTurnEarly(s, true)
        }
        const off = mcpServersOff(listed)
        // Last, so it holds over the wrapped ones a hiding vault runs.
        if (Object.keys(off).length) mcpConfinedArgs = [...(mcpConfinedArgs ?? []), '--config', `mcp_servers=${toml(off)}`]
    }
    // A Stop that arrived while the checks above ran (abortTurn found no process to kill).
    if (s.aborting) {
        return endTurnEarly(s, false)
    }

    const { paths, cleanup } = materializeImages(images)
    const jsonFlag = useFallbackFlag ? fallbackJsonFlag(s.jsonFlag) : s.jsonFlag
    const args = buildCodexExecArgs({
        jsonFlag,
        cwd: s.cwd,
        model: local ? local.model : s.model,
        effort: s.effort,
        threadId: s.threadId,
        imagePaths: paths,
        localArgs: local?.args,
        mcpServers,
        lineRefNote,
        window,
        leanArgs,
        leanBase,
        confinementArgs: confinement.kind === 'codex' ? confinement.args : undefined,
        confinementTold: confinement.kind === 'codex' ? confinement.told : undefined,
        mcpConfinedArgs,
    })

    let proc: ReturnType<typeof Bun.spawn>
    try {
        proc = Bun.spawn(agentSpawn(s.bin, args).cmd, {
            ...agentSpawn(s.bin, args).options,
            cwd: s.cwd,
            stdin: 'pipe',
            stdout: 'pipe',
            stderr: 'pipe',
            // Its own process group, so a failed run's leftover helpers can be stopped with it.
            ...(process.platform === 'win32' ? {} : { detached: true }),
            env,
        })
    } catch (e) {
        cleanup()
        emit(s, { type: 'error', code: 'spawn', message: (e as Error).message })
        return endTurnEarly(s, true)
    }
    s.proc = proc
    // A run that exits non-zero (a rejected flag, a failure, a Stop) takes its group with it: a
    // helper it started would otherwise outlive the run, and one holding stdout open would keep the
    // read below from ending, so the retry would never start. Keyed on this run's own pid, never on
    // `s.proc`, which by then may be the retry's process. On Windows the run has no group of its own
    // and taskkill cannot walk the tree of an exited pid, so there the tree is stopped before the exit
    // is awaited (see stopsTreeBeforeExit).
    void proc.exited
        .catch(() => 1)
        .then(code => {
            if (code !== 0) killProcessTree(proc.pid)
        })

    // The prompt rides stdin, never a positional argv element — matches the verified (now-removed)
    // SDK behavior exactly (see buildCodexExecArgs's comment): `codex exec` reads it and closes on EOF.
    try {
        const stdin = proc.stdin as FileSink
        stdin.write(text)
        await stdin.end()
    } catch {
        /* pipe already gone — the exit handler below reports the outcome */
    }

    const stderrPromise = new Response(proc.stderr as ReadableStream)
        .text()
        .catch(() => '')

    let sawErrorFrame = false
    let parsedAnyLine = false
    // On a local model with a known window, codex's compaction overflow is held back: the turn is
    // retried once in a fresh session (below), so the first failure is never shown.
    let heldOverflow: ChatFrame | null = null
    try {
        const decoder = new TextDecoder()
        let pending = ''
        const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader()
        let reading = true
        // A helper that inherited stdout keeps it open after the run exits, and the turn with it:
        // stop what is left of the run's group, then stop reading. Windows has no group to stop.
        void proc.exited
            .catch(() => 1)
            .then(() => Bun.sleep(STDERR_SETTLE_MS))
            .then(() => {
                if (!reading) return
                if (process.platform !== 'win32') killProcessTree(proc.pid)
                return reader.cancel()
            })
            .catch(() => {})
        for (;;) {
            const { done, value: chunk } = await reader.read()
            if (done) {
                reading = false
                break
            }
            pending += decoder.decode(chunk, { stream: true })
            let nl: number
            while ((nl = pending.indexOf('\n')) >= 0) {
                const line = pending.slice(0, nl).trim()
                pending = pending.slice(nl + 1)
                if (!line) continue
                let ev: unknown
                try {
                    ev = JSON.parse(line)
                } catch {
                    continue // non-JSON noise on stdout — skip the line, never the turn
                }
                parsedAnyLine = true
                for (const frame of translateThreadEvent(
                    ev,
                    s.translateState,
                )) {
                    if (isModelMetadataWarning(frame)) continue
                    if (isSkillsBudgetNotice(frame)) continue
                    if (
                        window &&
                        !condensed &&
                        frame.type === 'error' &&
                        isCodexWindowOverflow(frame.message)
                    ) {
                        heldOverflow = frame
                        continue
                    }
                    if (frame.type === 'error') sawErrorFrame = true
                    if (frame.type === 'tool-use') s.turnTools.push(frame.name)
                    if (frame.type === 'assistant-text') {
                        // deltas of one reply: grow the last assistant entry of this turn
                        const last = s.history.at(-1)
                        if (s.history.length > s.turnStart && last?.role === 'assistant')
                            last.text += frame.text
                        else s.history.push({ role: 'assistant', text: frame.text })
                    }
                    emit(s, frame)
                }
            }
        }
    } catch {
        /* stream torn down mid-read (kill/abort) — the exit handler below reports the outcome */
    }

    // Windows has no group, and taskkill cannot walk the tree of an exited pid: a run that ended with
    // nothing parsed (the first arguments rejected) loses its helpers' parent link the moment it
    // exits, so its tree is stopped here while the run is still alive, before the retry below. It
    // waits briefly for stderr to close first (or the run to exit), so the error the run printed is
    // whole; a helper holding stderr open cannot keep the run waiting past that.
    if (stopsTreeBeforeExit(process.platform, parsedAnyLine, proc.exitCode !== null)) {
        await Promise.race([stderrPromise.catch(() => ''), proc.exited.catch(() => 1), Bun.sleep(STDERR_SETTLE_MS)])
        if (proc.exitCode === null) killProcessTree(proc.pid)
    }
    const exitCode = await proc.exited.catch(() => 1)
    // a helper that inherited the pipe can hold it open after the run exits
    const stderr = await Promise.race([stderrPromise, Bun.sleep(STDERR_SETTLE_MS).then(() => '')])
    cleanup()
    const wasAborting = s.aborting
    s.proc = null

    if (sessions.get(s.id) !== s) return // closed mid-turn (closeChat) — nothing left to report to

    // The durable thread id, the moment it's first learned — translateThreadEvent already set this
    // on translateState as the events were consumed.
    const threadIdNow = s.translateState.threadId
    if (threadIdNow && threadIdNow !== s.threadId) {
        s.threadId = threadIdNow
        emit(s, { type: 'session', sessionId: threadIdNow, origin: 'user' })
    }

    // Codex keeps every earlier user message verbatim through its own compaction, so a few long ones
    // overflow a small window. Start a fresh session seeded with a short summary of the chat, retry
    // the turn once and show one status line; a second overflow is a plain error.
    if (
        window &&
        !condensed &&
        !wasAborting &&
        exitCode !== 0 &&
        s.turnStart > 1 &&
        (heldOverflow || isCodexWindowOverflow(stderr))
    ) {
        // The chat before this turn: the new message rides the prompt itself, and whatever the failed
        // attempt already replied is dropped (the retry says what tools it ran).
        const earlier = s.history.slice(0, s.turnStart - 1)
        s.history.length = s.turnStart // the turn's own message stays for later turns
        s.threadId = null
        s.translateState = newCodexTranslateState()
        s.aborting = false
        emit(s, {
            type: 'retry',
            attempt: 2,
            maxAttempts: 2,
            note: "chat condensed to fit the model's window",
        })
        const ran = s.turnTools.length
            ? `Already run this turn (do not repeat): ${s.turnTools.join(', ')}.`
            : ''
        const seeded = codexSeededPrompt(
            [condenseChat(earlier, codexSummaryBudget(window)), ran]
                .filter(Boolean)
                .join('\n'),
            text,
        )
        return runTurn(s, seeded, images, false, true)
    }
    if (heldOverflow) emit(s, heldOverflow)

    // Defensive fallback for the --json / --experimental-json spelling uncertainty (see file header):
    // zero parseable JSON lines + a non-zero exit is specifically "the flag was never recognized, so
    // nothing ever started" — retry ONCE with the other spelling before reporting a hard failure.
    // Never loops (useFallbackFlag guards it); a real turn failure still gets at least
    // "thread.started" first, so this can't misfire on a genuine model/API error.
    if (!parsedAnyLine && exitCode !== 0 && !wasAborting && !useFallbackFlag) {
        s.aborting = false
        return runTurn(s, text, images, true)
    }
    if (useFallbackFlag && parsedAnyLine) {
        s.jsonFlag = jsonFlag // the fallback spelling worked — stick with it for every later turn
    }

    s.aborting = false
    const failed = exitCode !== 0 && !wasAborting
    if (heldOverflow) sawErrorFrame = true
    if (failed && !sawErrorFrame) {
        const tail = stderr.trim().split('\n').slice(-3).join('\n').trim()
        emit(s, {
            type: 'error',
            code: 'error',
            message: tail || `codex exited with code ${exitCode}`,
        })
    }
    emit(s, {
        type: 'result',
        isError: failed || sawErrorFrame,
        numTurns: 1,
        costUsd: null,
    })
    emit(s, { type: 'done' })
    // The user's own message: a condensed retry's `text` is the seeded prompt.
    emitPromptTitle(s, s.history[s.turnStart - 1]?.text ?? text)
    s.turnActive = false
    s.lastActivityAt = Date.now()

    const next = s.queue.shift()
    if (next) void runTurn(s, next.text, next.images)
}

export function openSession(chatId: string, cwd: string, sink: ChatSink): void {
    if (sessions.has(chatId)) return
    createSession(chatId, cwd, sink)
}

export function sendMessage(
    chatId: string,
    text: string,
    cwd: string,
    sink: ChatSink,
    images?: ChatImage[],
): void {
    let s = sessions.get(chatId)
    if (!s) {
        const created = createSession(chatId, cwd, sink)
        if (!created) return // no-binary already pushed
        s = created
    } else {
        reattachSessionSink(s, sink)
        s.cwd = cwd
    }
    runOrQueue(s, text, images)
}

export function resumeSession(
    chatId: string,
    sessionId: string,
    cwd: string,
    sink: ChatSink,
): void {
    if (sessions.has(chatId)) closeChat(chatId)
    createSession(chatId, cwd, sink, sessionId)
}

/** A thread's messages from its rollout file, for reopening it from history (codexHistory.ts). */
async function sessionHistoryFrames(sessionId: string): Promise<ChatFrame[]> {
    return codexHistoryFrames(sessionId)
}

/** Ends a turn that stopped before any process ran (a refusal, an unreachable local model, a Stop
 *  during the checks, a failed spawn): clears the Stop flag, emits one `done`, then starts the next
 *  queued message. */
function endTurnEarly(s: CodexSession, isError: boolean): void {
    s.aborting = false
    emit(s, { type: 'result', isError, numTurns: 1, costUsd: null })
    emit(s, { type: 'done' })
    s.turnActive = false
    s.lastActivityAt = Date.now()
    const next = s.queue.shift()
    if (next) void runTurn(s, next.text, next.images)
}

export function abortTurn(chatId: string): void {
    const s = sessions.get(chatId)
    if (!s || !s.turnActive) return
    s.aborting = true
    s.queue = []
    // No process yet: runTurn sees the flag before it spawns and ends the turn.
    if (s.proc) stopRun(s.proc)
}

export function setModel(chatId: string, model: string): void {
    const s = sessions.get(chatId)
    if (!s) return
    // No model-list capability (see catalog.ts) — treat as a free-form string, not an enum (OpenAI's
    // model naming churns). Blank clears back to Codex's default.
    const trimmed = model.trim()
    s.model = trimmed || undefined
}

export function setEffort(chatId: string, effort: string): void {
    const s = sessions.get(chatId)
    if (!s) return
    const level = effort.trim()
    // Any level the selected model lists; before the list is read, any plain lowercase word.
    const listed = s.models?.find(m => m.value === s.model)?.effortLevels
    s.effort =
        level && (listed?.length ? listed.includes(level) : /^[a-z]+$/.test(level))
            ? level
            : undefined
}

export function closeChat(chatId: string): void {
    const s = sessions.get(chatId)
    if (!s) return
    sessions.delete(chatId)
    endChatToolWrites(s)
    if (s.closeTimer) clearTimeout(s.closeTimer)
    s.queue = []
    const proc = s.proc
    if (proc) stopRun(proc)
    // A private conversation (setPrivate) keeps Codex's native resume while it runs, then its thread
    // is erased from ~/.codex once the last turn's process has exited.
    if (s.private)
        void (async () => {
            await proc?.exited.catch(() => {})
            if (!s.threadId) return
            await eraseCodexThread({
                sessionId: s.threadId,
                chatId,
                cwd: s.cwd,
                startedAt: 0,
                env: process.env,
            }).catch(() => {})
        })()
}

/** The chat's private toggle: when on at close, the thread is erased from ~/.codex. */
export function setPrivate(chatId: string, on: boolean): void {
    const s = sessions.get(chatId)
    if (s) s.private = on
}

export function scheduleClose(chatId: string, ms: number): void {
    const s = sessions.get(chatId)
    if (!s) return
    scheduleSessionClose(s, ms, () => closeChat(chatId))
}

export function rebindSink(
    chatId: string,
    sink: ChatSink,
    replayed = false,
): boolean {
    const s = sessions.get(chatId)
    if (!s) return false
    rebindSessionSink(s, sink, replayed)
    return true
}

export function detachSink(chatId: string, sink: ChatSink): boolean {
    const s = sessions.get(chatId)
    return s ? detachSessionSink(s, sink) : false
}

/** Stop a run on Stop or close. Windows has no process group, and taskkill cannot walk the tree of
 *  an exited pid, so there the whole tree is stopped while the run is still alive. */
export function stopRun(
    proc: { pid: number; kill(): void },
    platform: NodeJS.Platform = process.platform,
    killTree: (pid: number) => void = killProcessTree,
): void {
    if (platform === 'win32') return killTree(proc.pid)
    try {
        proc.kill()
    } catch {
        /* already exited */
    }
}

/** Whether a run's whole tree is stopped before its exit is awaited: on Windows only, when nothing
 *  was parsed (the retry-with-the-other-flag case) and the process has not exited yet. */
export function stopsTreeBeforeExit(
    platform: NodeJS.Platform,
    parsedAnyLine: boolean,
    exited: boolean,
): boolean {
    return platform === 'win32' && !parsedAnyLine && !exited
}

// Kill any in-flight Codex children on backend shutdown (mirrors chat.ts/opencode.ts/acp/driver.ts).
let shuttingDown = false
function shutdownAll(): void {
    if (shuttingDown) return
    shuttingDown = true
    // Each run is its own process group, which a signal to this process does not reach, and the
    // exit handler in runTurn never runs while the process is exiting: stop each group here, at once.
    const procs = Array.from(sessions.values(), s => s.proc).filter((p): p is NonNullable<typeof p> => p !== null)
    for (const p of procs) killProcessTree(p.pid)
    for (const id of Array.from(sessions.keys())) closeChat(id)
}
process.on('exit', shutdownAll)

export const codexBackend: ChatBackend = {
    id: 'codex',
    hasSession,
    openSession: (c: ChatTurnContext) => openSession(c.chatId, c.cwd, c.sink),
    sendMessage: (c: ChatTurnContext & { text: string }) =>
        sendMessage(c.chatId, c.text, c.cwd, c.sink, c.images),
    resumeSession: (c: ChatTurnContext & { sessionId: string }) =>
        resumeSession(c.chatId, c.sessionId, c.cwd, c.sink),
    sessionHistoryFrames,
    liveSessionId: (chatId: string) =>
        sessions.get(chatId)?.threadId ?? undefined,
    transcriptLog: (chatId: string) => {
        const s = sessions.get(chatId)
        return s ? liveTranscript(s, { model: s.model }) : undefined
    },
    sessionSink: (chatId: string) => sessions.get(chatId),
    seedTranscript: (chatId: string, frames: ChatFrame[]) => {
        const s = sessions.get(chatId)
        if (s) seedLog(s, frames)
    },
    abortTurn,
    setModel,
    closeChat,
    scheduleClose,
    rebindSink,
    detachSink,
    setEffort,
    setPrivate,
    // No respondPermission/respondQuestion/setPermissionMode: codex exec has no live approval-request
    // channel to answer (see catalog.ts's permissionPrompts/permissionModes rationale) — omitting
    // these matches capabilities.permissionModes:false, so the frontend never sends a verb into a void.
}
