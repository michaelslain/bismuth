// core/src/chatProviders/opencode.ts
// The opencode chat provider: drives the user's own `opencode` CLI and speaks the SAME ChatFrame
// wire protocol chat.ts does, so ChatView renders an opencode conversation with zero rendering
// changes. TWO session modes coexist behind one registry/sink/queue (SessionSink from ./sessionSink,
// shared with chat.ts and the ACP driver):
//
//  - SERVER mode (preferred): one persistent `opencode serve` process, owned by
//    ./opencodeServer.ts and shared by every opencode chat this core process hosts (lazily started
//    on the first opencode chat, never one-per-chat). On opencode 1 sessions/turns ride
//    @opencode-ai/sdk's typed HTTP client; on opencode 2 they ride ./opencodeV2Client.ts, whose prompt
//    returns at once and whose turn ends on a `session.execution.*` event (runTurnServerV2); real-time deltas/tool progress/permission asks ride the server's GLOBAL event
//    stream (one subscription for the whole process — see opencodeServer.ts). This closes the
//    degradations the old per-turn subprocess had: real token-level streaming
//    (`message.part.delta`), a genuine permission request/response cycle (`permission.asked` +
//    `postSessionIdPermissionsPermissionId`), image attachments (`FilePartInput` with a `data:` URL),
//    and per-turn memory injection (`session.prompt`'s `system` field, from the recall service).
//  - RUN mode (fallback): the ORIGINAL one `opencode run --format json` subprocess PER TURN,
//    continued with `-s <sessionID>`. Used when `ensureOpencodeServer` reports the installed opencode
//    can't serve (no `serve` subcommand, or the startup banner never appears within its timeout) —
//    kept verbatim so an older opencode install still works, just without the server-mode wins above.
//    stdout is NDJSON (one event per line) → translateOpencodeEvent → ChatFrames; `--auto` auto-
//    approves permissions (no way to park on a prompt in this mode); images are refused with a
//    friendly error (see dispatchTurn).
//
// A session's mode is decided ONCE, at creation (whichever `ensureOpencodeServer` resolves to at that
// moment), and never flips mid-session — a session started before opencode's server support was
// detected (or before the shared server crashed) simply keeps running the mode it started in.
//
// VISIBILITY GATE (docs/vault/visibility.md): opencode has no native per-path deny of its own, so
// the gate is agentBackends/confinement.ts: the process that runs the tools is wrapped by the OS
// read-deny profile for the vault's hidden set. In server mode that process is a `serve` of its
// own per (profile, hidden set) (opencodeServer.ts), so a restricted vault keeps the permission
// prompts, images and streaming of server mode; in run mode, used only where `serve` cannot start, it is the per-turn `run`. The set is
// resolved at session open and again at EVERY turn: a file hidden or shown mid-chat moves the next
// turn to the server for the new set, and the chat goes on in the same opencode session (opencode
// keeps sessions on disk, every server reads them). Where the gate cannot be proved to hold, the
// session or turn is REFUSED outright; nothing falls back to an unwrapped spawn.
// An open vault (nothing hidden) rides the open server and is unaffected.
//
// Both modes share: the Zen free-model rotation (`withZenFreeRotate`/`pickZenFreeModel`, card #90),
// the command registry powering `/` autocomplete (server mode: `GET /command`; run mode: `opencode
// debug config` + built-ins), the auth pill (`opencode auth list` — a plain CLI spawn, safe to run
// alongside a live server: it only reads `~/.local/share/opencode/auth.json`, verified live to not
// contend with the server's own sqlite), "a run that streamed an error still exits 0" rule (run mode
// only — server mode gets its error signal from the awaited HTTP response, not an exit code), and the
// sqlite-cold-start serialization note (run mode's `ensureOpenInfo`/first-turn spawns stay
// sequential — irrelevant once a server is already up and warm).
import { endChatToolWrites } from '../../chat/chatToolWrites'
import type {
    ChatAgentOption,
    ChatFrame,
    ChatImage,
    ChatSink,
} from '../../chat'
import type { ChatSubagent } from '../../chatSubagentTypes'
import { recallServiceFor, recallWithin } from '../../memoryRecall'
import {
    detachSessionSink,
    emit,
    reattachSessionSink,
    liveTranscript,
    rebindSessionSink,
    type LiveTranscript,
    type SessionSink,
    recordUserMessage,
    scheduleSessionClose,
    seedLog,
    settlePrompt,
} from '../sessionSink'
import { agentSpawn, claudeSpawnEnv, whichBinary } from '../../claudeWhich'
import {
    emitPromptTitle,
    titleFromPrompt,
} from '../titleFromPrompt'
import { privateChats } from '../privateErase'
import { chatInstructionParts } from '../../chatInstructions'
import { vaultSkillNote } from './opencodeSkills'
import { resolveDenyPlan } from '../../visibility'
import { installedMcpLaunch } from '../../bismuthInstall'
import { chatLineRefNoteFor } from '../../chatLineRefNote'
import {
    opencodeCliArgs,
    opencodeMajor,
    usesBackgroundService,
} from './opencodeCli'
import {
    ensureOpencodeServer,
    liveOpencodeServer,
    OPENCODE_STREAM_CLOSED,
    opencodeSlotKey,
    registerOpencodeServerListener,
    stopAllOpencodeServers,
    type OpencodeProfile,
    type OpencodeServerHandle,
    serverSpawnEnv,
} from './opencodeServer'
import {
    OpencodeV2Error,
    type OpencodeV2Client,
    type OpencodeV2File,
} from './opencodeV2Client'
import {
    agentEntriesFromV2,
    commandEntriesFromV2,
    defaultModelFromV2,
    modelGroupFor,
    providerInfosFromV2,
    type OpencodeProviderInfo,
    type OpencodeV2TurnState,
    modelEntriesFromV2Models,
    newOpencodeV2TurnState,
    opencodeV2ModelRef,
    opencodeV2RetryGiveUp,
    opencodeV2TurnModel,
    parseOpencodeV2PermissionAsk,
    providerListFromV2,
    translateOpencodeV2Event,
} from './opencodeV2Translate'
import {
    confineArgv,
    confinementKey,
    resolveConfinement,
    type Confinement,
} from '../../agentBackends/confinement'
import { LOCAL_PROVIDER_ID, normalizeUrl } from '../../agentBackends/localModel'
import type { LocalServerKind } from '../../agentBackends/contextWindow'
import {
    detectWindow,
    probeLocalServer,
} from '../../agentBackends/contextWindowProbe'
import {
    opencodeConfigContent,
    turnReplyLimit,
    windowLimit,
    withInjectedConfig,
    type OpencodeConfigInput,
    type OpencodeInjectedServer,
    type OpencodeModelLimit,
} from './opencodeConfig'
import { readOpencodeServers } from './opencodeLocalServers'
import { contextOverflowMessage, isContextOverflow } from './opencodeOverflow'
import {
    estimateTokens,
    leanerTier,
    observedBase,
    OPENCODE_BASE_TOKENS,
    pickTier,
    tierHasBrain,
    tierProfile,
    type InjectTier,
    type TurnBudget,
} from './opencodeBudget'
import {
    localUnreachableMessage,
    resolveLocalSpawn,
    isTurnFolder,
    type ResolvedLocal,
} from '../../agentBackends/localModelProbe'
import type { OpencodeClient } from '@opencode-ai/sdk'
import { isSandboxApplyFailure } from '../../agentBackends/sandboxWrapper'
import {
    agentEntriesFromV1,
    buildOpencodePromptParts,
    commandEntriesFromApi,
    modelEntriesFromProviders,
    newOpencodeServerTurnState,
    reconcileOpencodeFinalParts,
    newOpencodeTurnState,
    opencodeErrorMessage,
    opencodePermissionResponse,
    opencodeTurnCost,
    parseOpencodeAuthList,
    parseOpencodeDebugConfigCommands,
    parseOpencodeModels,
    parseOpencodeModelsVerbose,
    parseOpencodePermissionAsk,
    parseOpencodeRunCommand,
    pickZenFreeModel,
    splitOpencodeModelId,
    translateOpencodeEvent,
    translateOpencodeExport,
    translateOpencodeServerEvent,
    translateOpencodeSessionMessages,
    withOpencodeBuiltinCommands,
    withZenFreeRotate,
    zenFreeModelIds,
    ZEN_FREE_ROTATE_ID,
    type OpencodeCommandEntry,
    type OpencodeModelEntry,
} from './opencodeTranslate'

interface OpencodeSession {
    id: string
    cwd: string
    sink: ChatSink
    /** opencode's durable session id (ses_…), learned from server.session.create()/the first run's
     *  events; preset when resuming. `-s`/the server session id continues it on every later turn. */
    sessionId: string | null
    /** The `provider/model` the user picked in the header (set_model); rides every turn. With the
     *  local model on and no pick, defaults to `local/<model>` (the server ignores the inline
     *  config's `model` key until a turn names one — see backendEnv.ts's opencode note). */
    model?: string
    /** The local-model env this session was opened under (null = off). Server mode carries it on the
     *  shared server; a RUN-mode turn (no `serve`) spawns with it directly. */
    localEnv: Record<string, string> | null
    bin: string
    /** Decided once at session creation — see top-of-file note. */
    mode: 'server' | 'run'
    /** This vault's `.daemon/memory` when the daemon is enabled — gates per-turn memory injection
     *  (server mode only; run mode has no system-prompt override to inject it through). */
    memoryDir?: string
    /** The in-flight turn's child process (run mode only; killed by abortTurn/closeChat). */
    proc: ReturnType<typeof Bun.spawn> | null
    turnActive: boolean
    log: ChatFrame[]
    /** Unanswered permission/question frames (sessionSink.ts). */
    prompts?: Map<string, ChatFrame>
    /** opencode 2 `task` subagents still running in their own child sessions, by child session id.
     *  Stop never ends them: the server runs the child on and, when it finishes, starts a turn on
     *  this session by itself that reports it back (see armFollowUp). */
    bgSubagents: Map<string, ChatSubagent>
    /** Drops the listener that carries that unprompted turn; null while none is armed. */
    followUpOff: (() => void) | null
    /** A child's report was taken during a user's turn: opencode may still run it as a separate
     *  execution, so a listener stays armed for it even with no child left on the roster. */
    reportDue: boolean
    /** Set by abortTurn right before killing/cancelling the turn, so the completion handler reports a
     *  deliberate Stop (isError:false), mirroring ChatSession.aborting. */
    aborting: boolean
    /** Turns staged while one is in flight (the client also queues; this is the backend guard). */
    queue: { text: string; images?: ChatImage[] }[]
    /** Completed-turn count — drives the Zen free-model ROTATION (turn N runs free model N mod roster
     *  size) when the virtual `ZEN_FREE_ROTATE_ID` is the selected model. */
    turnCount: number
    detached: boolean
    buffer: ChatFrame[]
    closeTimer?: ReturnType<typeof setTimeout>
    titleSent?: boolean
    /** Opened by resuming an earlier session: its `title` frame says so. */
    resumed?: boolean
    /** opencode 2: the session was created here without a title, so the first prompt names it first
     *  (opencode otherwise spends a model call generating one before the turn). */
    untitled?: boolean
    lastActivityAt: number
    /** The chat's private toggle (setPrivate): erase the session from opencode's store on close. */
    private?: boolean
    /** The chat's permission mode (setPermissionMode); absent is `default`. It decides which
     *  permission asks the driver answers by itself (opencodeAutoPermission). */
    permissionMode?: string
    /** Permission ids this session has asked about and not yet answered (server mode only) — guards
     *  respondPermission against answering an id twice or one from a stale/foreign session. */
    pendingPermissions: Set<string>
    /** Permission ids the chat's mode already answered (autoAnswered), so a repeated ask is not
     *  answered twice. */
    autoAnswered: Set<string>
    /** opencode 2 only: the model and variant the server session currently runs (`provider/model#
     *  variant`; its model is per session, not per prompt), so a turn switches only on a change. */
    serverModel?: string
    /** The reasoning-effort level the user picked (set_effort). On opencode 2 it rides the turn's
     *  model as its variant when that model lists the level; nothing else reads it. */
    effort?: string
    /** The primary agent the user picked (setAgent); rides the next turn once it differs from
     *  `appliedAgent`. */
    agent?: string
    /** The agent the opencode session currently runs, so a turn switches only on a change. */
    appliedAgent?: string
    /** The confinement the chat's last turn resolved (open when nothing is hidden). Every server call
     *  that belongs to the chat, and the listeners on it, use this one, so a request that can make
     *  the agent act only reaches the server enforcing the vault's hidden set. */
    confinement: Confinement
    /** The server slot the opencode session's model, agent and instructions were last applied on. */
    slot: OpencodeProfile
    /** The server handle the session was last adopted on: a replaced default server re-adopts. */
    slotServer?: OpencodeServerHandle
    /** The profile of the server the in-flight turn runs on (Stop and permission replies go there). */
    turnProfile?: OpencodeProfile
    /** The env a RUN-mode turn spawns with: the injected config (`OPENCODE_CONFIG_CONTENT`), or null. */
    spawnEnv: Record<string, string> | null
    /** The config this session's server was opened with; the compact profile is built from it. */
    configInput: OpencodeConfigInput
    /** The leanest tier this chat has run on (opencodeBudget.ts); later turns never inject more. */
    tier?: InjectTier
    /** A model or agent pick waiting for the lists it is checked against; the next turn waits for it. */
    pendingPick?: Promise<void>
    /** Set from the moment the chat is registered until its opencode session is there (runOpening).
     *  Meanwhile a message waits in `queue` with `turnActive` set, Stop drops what waits, a pick waits
     *  in `earlyPicks`, and closing the chat makes the opening undo itself. */
    opening?: Promise<void>
}

type ServerV1 = Extract<OpencodeServerHandle, { version: 1 }>
type ServerV2 = Extract<OpencodeServerHandle, { version: 2 }>

/** The opencode 2 instructions-entry key Bismuth's per-turn system text rides in. */
const SYSTEM_ENTRY_KEY = 'bismuth-memory'

// Frame buffering + reconnect lifecycle (emit / rebindSessionSink / scheduleSessionClose) is
// transport-agnostic and shared with the Claude provider — see ./sessionSink. OpencodeSession
// satisfies its SessionSink shape structurally.

const sessions = new Map<string, OpencodeSession>()
/** What was picked for a chat before its session was open, one per verb. Each is made again on the
 *  session once it is there, so it is checked as a later pick is. */
const earlyPicks = new Map<string, Map<string, () => void>>()

/** The chat's open session for a pick. Without one the pick is kept for the session to come. */
function sessionForPick(
    chatId: string,
    verb: string,
    again: () => void,
): OpencodeSession | undefined {
    const s = sessions.get(chatId)
    if (!s || s.opening) {
        const kept = earlyPicks.get(chatId) ?? new Map<string, () => void>()
        earlyPicks.set(chatId, kept.set(verb, again))
        return undefined
    }
    return s
}

// The session-start brain block, fetched once per session and carried on every turn.
const brainBySession = new WeakMap<OpencodeSession, string>()

/** Where a provider's models are served from, so a model's loaded window can be read again before a
 *  turn: the local model, a saved server, or a loopback provider opencode listed on its own. */
type ProviderSource = {
    url: string
    apiKey: string
    kind: LocalServerKind | null
}
/** What the last open of one vault learned about its providers; each vault's server is built from
 *  its own, so opening another vault never changes this vault's config. */
type VaultKnown = {
    /** `provider -> where it is served` for every provider whose window Bismuth detects. */
    sources: Map<string, ProviderSource>
    /** `provider/model -> the loaded window` last injected or seen. */
    windows: Map<string, number>
    /** Provider ids Bismuth declared, with the name their model group is headed by. */
    names: Record<string, string>
    /** The providers opencode listed at the last open (their loopback flag orders the model groups). */
    infos: OpencodeProviderInfo[]
    /** The limits injected for providers Bismuth did not declare, as of the last open; a reopen
     *  starts from them so an unchanged window keeps the live server. */
    limits: OpencodeModelLimit[]
}
const vaultKnown = new Map<string, VaultKnown>()
const NOTHING_KNOWN: VaultKnown = {
    sources: new Map(),
    windows: new Map(),
    names: {},
    infos: [],
    limits: [],
}
function knownOf(cwd: string): VaultKnown {
    return vaultKnown.get(cwd) ?? NOTHING_KNOWN
}
/** The config each vault's live open default server carries, by vault. */
const liveInputs = new Map<string, OpencodeConfigInput>()
/** Models whose prompt overflowed the loaded window: their later turns start on the compact profile.
 *  Keyed `provider/model|window` (`?` when no window was detected). */
const compactModels = new Set<string>()
/** opencode's own opening tokens per profile, as the last first turn on it reported (learnBase);
 *  absent until one did, when OPENCODE_BASE_TOKENS stands in. */
const observedBases: Partial<Record<OpencodeProfile, number>> = {}

function compactKey(cwd: string, model: string | null | undefined): string {
    return `${model ?? ''}|${knownOf(cwd).windows.get(model ?? '') ?? '?'}`
}

function localInputOf(
    local: ResolvedLocal | null,
): OpencodeConfigInput['local'] {
    return local
        ? {
              lm: local.lm,
              model: local.model,
              models: local.models,
              windows: local.windows,
              vision: local.vision,
          }
        : null
}

/** The env `opencode serve` runs with, for resolving the confinement it runs under. */
function serverConfinementEnv(local: { env: Record<string, string> } | null) {
    return serverSpawnEnv(claudeSpawnEnv(process.env, 'chat') as Record<string, string>, local)
}

function configEnv(
    input: OpencodeConfigInput,
): { env: Record<string, string> } | null {
    const content = opencodeConfigContent(input)
    return content ? { env: { OPENCODE_CONFIG_CONTENT: content } } : null
}

type ServerSetup = {
    server: OpencodeServerHandle | null
    input: OpencodeConfigInput
}

/** Loopback providers opencode lists that Bismuth did not declare (the user's own config, its
 *  discovery): probe each server for the loaded window of every model opencode lists from it, as a
 *  limit to inject. */
async function detectLimits(
    server: ServerV2,
    cwd: string,
    declared: ReadonlySet<string>,
    sources: Map<string, ProviderSource>,
    windows: Map<string, number>,
): Promise<{ limits: OpencodeModelLimit[]; infos: OpencodeProviderInfo[] }> {
    const [rawModels, rawProviders] = await Promise.all([
        server.client.models(cwd),
        server.client.providers(cwd),
    ])
    const infos = providerInfosFromV2(rawProviders)
    const limits: OpencodeModelLimit[] = []
    await Promise.all(
        infos
            .filter(i => i.loopback && i.baseURL && !declared.has(i.id))
            .map(async info => {
                const url = normalizeUrl(info.baseURL as string)
                const probe = await probeLocalServer(url)
                if (!probe) return
                sources.set(info.id, { url, apiKey: '', kind: probe.kind })
                for (const raw of rawModels) {
                    const m = raw as {
                        providerID?: unknown
                        id?: unknown
                        limit?: { output?: unknown }
                    }
                    if (m.providerID !== info.id || typeof m.id !== 'string')
                        continue
                    const w = probe.models.find(x => x.id === m.id)?.window
                    if (!w) continue
                    const known =
                        typeof m.limit?.output === 'number'
                            ? m.limit.output
                            : null
                    limits.push({
                        providerID: info.id,
                        modelID: m.id,
                        context: w,
                        output: windowLimit(w, known).output,
                        baseURL: url,
                    })
                    windows.set(`${info.id}/${m.id}`, w)
                }
            }),
    )
    limits.sort((a, b) =>
        `${a.providerID}/${a.modelID}`.localeCompare(
            `${b.providerID}/${b.modelID}`,
        ),
    )
    return { limits, infos }
}

/** The memory folder of each vault whose chats run with the daemon on, as the last session opened
 *  there said: the server's config is shared, so a call that knows no memory folder reuses it. */
const mcpMemoryDirs = new Map<string, string>()

/** Where the installed MCP launch comes from; a test points it at a stand-in. */
let mcpLaunch: typeof installedMcpLaunch = installedMcpLaunch
export function setOpencodeMcpLaunch(launch: typeof installedMcpLaunch): void {
    mcpLaunch = launch
}

/** The Bismuth MCP for a vault's opencode chats: the installed server with the vault and the `chat`
 *  channel in its env (the same gate acp/driver.ts's buildMcpServers sets), plus the memory folder
 *  when the daemon is on, which turns its memory tools on. Null when the MCP is not installed. */
export function opencodeMcp(
    cwd: string,
    mcp = mcpLaunch(),
): OpencodeConfigInput['mcp'] {
    if (!mcp) return null
    const memoryDir = mcpMemoryDirs.get(cwd)
    return {
        command: mcp.command,
        environment: {
            ...mcp.environment,
            BISMUTH_VAULT: cwd,
            BISMUTH_MCP_CHANNEL: 'chat',
            BISMUTH_AGENT_CHANNEL: 'chat',
            ...(memoryDir ? { BISMUTH_MEMORY_DIR: memoryDir } : {}),
        },
    }
}

/** Open the shared default server for a vault: the local model, its saved servers and the detected
 *  windows ride its injected config. A window that differs from the live server's injected limit
 *  replaces it once; an unchanged reopen keeps it. */
let openChain: Promise<unknown> = Promise.resolve()
function openDefaultServer(
    bin: string,
    cwd: string,
    local: ResolvedLocal | null,
    confinement: Confinement = { kind: 'open' },
): Promise<ServerSetup> {
    const run = openChain.then(() =>
        openDefaultServerOnce(bin, cwd, local, confinement),
    )
    openChain = run.catch(() => {})
    return run
}

async function openDefaultServerOnce(
    bin: string,
    cwd: string,
    local: ResolvedLocal | null,
    confinement: Confinement,
): Promise<ServerSetup> {
    const sources = new Map<string, ProviderSource>()
    const windows = new Map<string, number>()
    const names: Record<string, string> = {}
    if (local) {
        names[LOCAL_PROVIDER_ID] = 'local model'
        sources.set(LOCAL_PROVIDER_ID, {
            url: local.lm.url,
            apiKey: local.lm.apiKey,
            kind: local.kind,
        })
        for (const [m, w] of Object.entries(local.windows))
            windows.set(`${LOCAL_PROVIDER_ID}/${m}`, w)
    }
    const servers: OpencodeInjectedServer[] = []
    const saved = await readOpencodeServers(cwd)
    const probed = await Promise.all(
        saved.map(async sv => ({
            sv,
            probe: await probeLocalServer(sv.url, sv.apiKey),
        })),
    )
    for (const { sv, probe } of probed) {
        if (!probe) continue
        const models = probe.models
            .filter(m => !m.embedding)
            .map(m => ({ id: m.id, window: m.window }))
        servers.push({ ...sv, models })
        names[sv.id] = sv.name
        sources.set(sv.id, { url: sv.url, apiKey: sv.apiKey, kind: probe.kind })
        for (const m of models)
            if (m.window) windows.set(`${sv.id}/${m.id}`, m.window)
    }
    const base: OpencodeConfigInput = {
        local: localInputOf(local),
        servers,
        limits: knownOf(cwd).limits,
        profile: 'default',
        mcp: opencodeMcp(cwd),
        oneTurn: !!local && isTurnFolder(cwd),
        // A file edit asks; the chat's mode answers asks it allows (opencodeAutoPermission). Only
        // opencode 2 reads the `permissions` key, so an opencode 1 server never sees it.
        permissionMode: usesBackgroundService(await opencodeMajor(bin))
            ? 'default'
            : undefined,
    }
    let input = base
    let server = await ensureOpencodeServer(
        bin,
        configEnv(input),
        'default',
        confinement,
        undefined,
        cwd,
    ).catch(() => null)
    let infos = knownOf(cwd).infos
    let limitsFound: OpencodeModelLimit[] | null = null
    if (server?.version === 2) {
        const found = await detectLimits(
            server,
            cwd,
            new Set(Object.keys(names)),
            sources,
            windows,
        ).catch(() => null)
        if (!found) {
            // A concurrent open may have replaced the server: keep the limits learned so far.
            input = { ...base, limits: knownOf(cwd).limits }
        } else {
            infos = found.infos
            if (
                JSON.stringify(found.limits) !==
                JSON.stringify(knownOf(cwd).limits)
            ) {
                limitsFound = found.limits
                input = { ...base, limits: found.limits }
                server = await ensureOpencodeServer(
                    bin,
                    configEnv(input),
                    'default',
                    confinement,
                    undefined,
                    cwd,
                ).catch(() => null)
            }
        }
    }
    vaultKnown.set(cwd, {
        sources,
        windows,
        names,
        infos,
        limits: limitsFound ?? knownOf(cwd).limits,
    })
    // `liveInputs` holds each vault's open server config; a confined server's config stays with its sessions.
    if (confinement.kind === 'open') liveInputs.set(cwd, input)
    return { server, input }
}

/** `model`'s window re-read from its server just before a turn. When it changed since it was
 *  injected the default server is replaced (once the slot is idle) and returned; null otherwise. */
async function recheckWindow(
    s: OpencodeSession,
    model: string,
): Promise<ServerV2 | null> {
    const slash = model.indexOf('/')
    if (slash < 1) return null
    const src = knownOf(s.cwd).sources.get(model.slice(0, slash))
    if (!src) return null
    const w = await detectWindow(src.url, model.slice(slash + 1), src.apiKey)
    if (w === null || w === knownOf(s.cwd).windows.get(model)) return null
    const res = await resolveLocalSpawn('opencode', s.cwd)
    const local = res.kind === 'ready' ? res.local : null
    const setup = await openDefaultServer(s.bin, s.cwd, local, s.confinement)
    knownOf(s.cwd).windows.set(model, w)
    s.spawnEnv = configEnv(setup.input)?.env ?? null
    s.configInput = setup.input
    return setup.server?.version === 2 ? setup.server : null
}

/** The turn error for a prompt the model's window could not hold, else `message` as is. */
function overflowText(
    cwd: string,
    model: string | null | undefined,
    message: string,
): string {
    if (!isContextOverflow(message)) return message
    const entry = (modelsCache ?? []).find(m => m.value === model)
    const provider = model?.split('/')[0] ?? ''
    return contextOverflowMessage({
        model: entry?.label || model || 'The model',
        window: knownOf(cwd).windows.get(model ?? '') ?? null,
        kind: knownOf(cwd).sources.get(provider)?.kind ?? null,
    })
}

/** Undefined while the chat is still opening: its history is not in the log yet, so a resume of the
 *  same conversation has to ask for it rather than be answered from the log. */
export function liveSessionId(chatId: string): string | undefined {
    const s = sessions.get(chatId)
    return s?.opening ? undefined : (s?.sessionId ?? undefined)
}

/** True once the chat's session is open; false when it closed or failed to open. */
export async function whenReady(chatId: string): Promise<boolean> {
    const s = sessions.get(chatId)
    await s?.opening
    return !!s && sessions.get(chatId) === s
}

export function transcriptLog(chatId: string): LiveTranscript | undefined {
    const s = sessions.get(chatId)
    return s ? liveTranscript(s, { model: s.model, agent: s.agent }) : undefined
}

/** The live session's frame sink, for a question that Bismuth itself puts in the chat. */
export function sessionSink(chatId: string): SessionSink | undefined {
    return sessions.get(chatId)
}

export function seedTranscript(chatId: string, frames: ChatFrame[]): void {
    const s = sessions.get(chatId)
    if (s) seedLog(s, frames)
}

export function hasSession(chatId: string): boolean {
    return sessions.has(chatId)
}

export function sessionCount(): number {
    return sessions.size
}

/**
 * `claudeSpawnEnv`'s env, with `PWD` forced to match `cwd`. LIVE-VERIFIED load-bearing fix: Bun's
 * `cwd` spawn option correctly `chdir()`s the child before exec, but does NOT update the inherited
 * `PWD` environment variable — and `opencode run` was found to trust `PWD` over the process's real
 * working directory. Reproduced directly: spawning `opencode run` with `cwd: "/tmp/ocwd-test"` but
 * an inherited `PWD` from a DIFFERENT directory made its own `bash` tool's `pwd`/`cat` operate in
 * the STALE PWD directory, not the one just `chdir()`'d to; forcing `PWD` to match `cwd` (or passing
 * `--dir <cwd>` — this is the cheaper fix, no extra argv) made every tool call resolve correctly.
 * `claudeSpawnEnv` itself just spreads the CALLING process's env (Bismuth's own core server's own
 * launch directory, irrelevant to any vault it serves), so every opencode spawn in this file must
 * override PWD explicitly or a stale one silently redirects the whole turn to the wrong directory.
 * This is exactly why the visibility gate matters here beyond "denies the right paths": the deny
 * list (buildDenyPaths/materializeSandboxProfile, both keyed on `cwd`) and the agent's actual
 * operating directory must be THE SAME directory, or a deny list is enforcement theater — it would
 * faithfully deny paths under a vault the agent was never even operating in.
 */
function opencodeSpawnEnv(
    cwd: string,
    extra?: Record<string, string> | null,
): Record<string, string> {
    return withInjectedConfig(
        {
            ...(claudeSpawnEnv(process.env, 'chat') as Record<string, string>),
            PWD: cwd,
        },
        extra,
    )
}

/** A new session's model under the local setting: the user's pick when there is one, else
 *  `local/<model>`. Pure. */
export function localSessionModel(
    picked: string | undefined,
    local: { model: string } | null,
): string | undefined {
    return picked ?? (local ? `${LOCAL_PROVIDER_ID}/${local.model}` : undefined)
}

/** Resolve the local-model setting for a session open. `ok:false` means the setting is on but the
 *  server is down / lists nothing — an error frame has already gone to `sink`, and the session must
 *  not open (never a silent fall back to opencode's own account). */
export async function resolveOpencodeLocal(
    cwd: string,
    sink: ChatSink,
): Promise<{ ok: true; local: ResolvedLocal | null } | { ok: false }> {
    const res = await resolveLocalSpawn('opencode', cwd)
    if (res.kind === 'unreachable') {
        sink({
            type: 'error',
            code: 'spawn',
            message: localUnreachableMessage(res.url),
        })
        return { ok: false }
    }
    return { ok: true, local: res.kind === 'ready' ? res.local : null }
}

/** One opencode CLI invocation → stdout text (stderr ignored). Every RUN-mode open-time discovery
 *  (`models`, `debug config`) and the auth pill (`auth list`, BOTH modes) goes through here. The
 *  argv is rewritten for the installed major (opencodeCli.ts); a call with no v2 equivalent yields
 *  '' without spawning. */
async function runCliText(
    bin: string,
    cwd: string,
    args: string[],
): Promise<string> {
    // opencode loads the config and plugins of the directory it runs in, so a vault that hides
    // files gets this process under the same confinement as its chat: a refusal reads nothing.
    const confinement = await resolveConfinement('opencode', cwd, bin, opencodeSpawnEnv(cwd))
    if (confinement.kind === 'refused') return ''
    const argv = opencodeCliArgs(await opencodeMajor(bin), args)
    if (!argv) return ''
    const started = agentSpawn(bin, argv)
    const proc = Bun.spawn(confineArgv(started.cmd, confinement), {
        ...started.options,
        cwd,
        stdout: 'pipe',
        stderr: 'ignore',
        env: opencodeSpawnEnv(cwd),
    })
    const out = await new Response(proc.stdout as ReadableStream).text()
    await proc.exited
    return out
}

// Models + commands are static per opencode config — fetch once per process and reuse for every
// session's open frames. SERVER mode reads them straight off the typed API (`config.providers()` +
// `command.list()` — richer than text-scraping and no extra subprocess per fetch); RUN mode falls
// back to the original CLI-text parse (each call takes ~1.4s; still worth caching per process). The
// two RUN-mode fetches stay SEQUENTIAL in one shared promise: opencode's local sqlite rejects
// concurrent openers at cold start ("database is locked" — observed live), so open-time CLI spawns
// must never race each other (or the first turn — runTurnLegacy awaits this same promise). That
// concern doesn't apply to server mode (the server is already up and warm by the time this runs).
let modelsCache: OpencodeModelEntry[] | null = null
let commandsCache: OpencodeCommandEntry[] | null = null
let openInfoInFlight: Promise<void> | null = null
/** True while `openInfoInFlight` runs: a model pick waits for the list it is checked against. */
let openInfoPending = false
/** The selectable primary agents (opencode's build, plan, …); null in run mode, which has none. */
let agentsCache: ChatAgentOption[] | null = null
/** Settles once the current fetch has written `agentsCache` (opencode 2 only, ahead of the models and
 *  commands), so the `agents` frame goes out as soon as the list is known. */
let agentsInFlight: Promise<void> | null = null
/** Bumped by every new fetch and by `dropOpenInfo`. A fetch writes the caches only while its own
 *  generation is current: a fetch for a replaced server (killed mid-read, so its calls throw) would
 *  otherwise write empty lists over the live server's. */
let openInfoGen = 0

function dropOpenInfo(): void {
    openInfoGen++
    modelsCache = null
    agentsCache = null
    openInfoInFlight = null
    agentsInFlight = null
    openInfoPending = false
}

/** opencode 2 can answer a directory's agent read before it has loaded the agents: a fresh server's
 *  first read is an empty list. Measured live, the read after it, 230-280 ms later, held the list; an
 *  empty answer is read again every `AGENT_REREAD_MS` while the fetch is current, up to `AGENT_READS`
 *  reads, so a server that truly lists none still lets the open finish. */
const AGENT_REREAD_MS = 250
const AGENT_READS = 8
async function readV2Agents(
    client: OpencodeV2Client,
    cwd: string,
    current: () => boolean,
): Promise<unknown[]> {
    let raw = await client.agents(cwd)
    for (let i = 1; i < AGENT_READS && !raw.length && current(); i++) {
        await new Promise(r => setTimeout(r, AGENT_REREAD_MS))
        raw = await client.agents(cwd)
    }
    return raw
}
/** The inline-config key the cached model list was fetched under. A local-model change adds,
 *  removes or renames the `local/*` models, so the cache is dropped when it moves. */
let openInfoKey: string | null = null
/** The server the caches were read from: a restarted server (or a different opencode) may list
 *  other models and commands, so a new one refetches. */
let openInfoServer: OpencodeServerHandle | null = null
function ensureOpenInfo(
    bin: string,
    cwd: string,
    server: OpencodeServerHandle | null,
): Promise<void> {
    if (server !== openInfoServer) {
        openInfoServer = server
        openInfoInFlight = null
        agentsInFlight = null
    }
    if (!openInfoInFlight) {
        openInfoPending = true
        const gen = ++openInfoGen
        const current = () => gen === openInfoGen
        agentsCache = null
        agentsInFlight = null
        const fetching = (async () => {
            if (server?.version === 2) {
                // The three reads run side by side; the agents land first in `agentsCache` so the
                // `agents` frame does not wait on the models.
                const client = server.client
                const agents = readV2Agents(client, cwd, current).then(
                    raw => {
                        if (current()) agentsCache = agentEntriesFromV2(raw)
                    },
                    () => {
                        if (current()) agentsCache = []
                    },
                )
                agentsInFlight = agents
                const [models, commands] = await Promise.all([
                    client
                        .models(cwd)
                        .then(modelEntriesFromV2Models, () => []),
                    client
                        .commands(cwd)
                        .then(commandEntriesFromV2, () => [])
                        .then(withOpencodeBuiltinCommands),
                    agents,
                ])
                if (!current()) return
                modelsCache = models
                commandsCache = commands
                return
            }
            if (server) {
                try {
                    const res = await server.client.config.providers({
                        query: { directory: cwd },
                    })
                    modelsCache = res.data
                        ? modelEntriesFromProviders(res.data.providers)
                        : []
                } catch {
                    modelsCache = []
                }
                try {
                    const res = await server.client.command.list({
                        query: { directory: cwd },
                    })
                    commandsCache = withOpencodeBuiltinCommands(
                        res.data ? commandEntriesFromApi(res.data) : [],
                    )
                } catch {
                    commandsCache = withOpencodeBuiltinCommands([]) // built-ins need no config — always offer them
                }
                try {
                    const res = await server.client.app.agents({
                        query: { directory: cwd },
                    })
                    agentsCache = res.data ? agentEntriesFromV1(res.data) : []
                } catch {
                    agentsCache = []
                }
                return
            }
            try {
                modelsCache = parseOpencodeModelsVerbose(
                    await runCliText(bin, cwd, ['models', '--verbose']),
                )
                if (!modelsCache.length)
                    modelsCache = parseOpencodeModels(
                        await runCliText(bin, cwd, ['models']),
                    )
            } catch {
                modelsCache = []
            }
            // opencode 2's `run` has no command invocation (a `/name` reaches the model as text),
            // so it offers no commands at all rather than ones that cannot run.
            if (usesBackgroundService(await opencodeMajor(bin))) {
                commandsCache = []
                return
            }
            try {
                commandsCache = withOpencodeBuiltinCommands(
                    parseOpencodeDebugConfigCommands(
                        await runCliText(bin, cwd, ['debug', 'config']),
                    ),
                )
            } catch {
                commandsCache = withOpencodeBuiltinCommands([])
            }
        })()
        openInfoInFlight = fetching
        void fetching.finally(() => {
            if (openInfoInFlight === fetching) openInfoPending = false
        })
    }
    return openInfoInFlight
}

/** The manifest frame for an opencode session: the command registry rides `slashCommands` (so the
 *  composer's "/" popover autocompletes opencode commands exactly like Claude's) with per-command
 *  blurbs in `commandDetails`; tools/MCP stay empty (nothing to report — the frontend hides those
 *  pills). permissionMode is the chat's mode (setPermissionMode), which decides the permission asks
 *  the driver answers by itself; the header's picker is gated on the `permissionModes` capability. */
function manifestFrame(s: OpencodeSession): ChatFrame {
    const commands = commandsCache ?? []
    return {
        type: 'manifest',
        manifest: {
            model: s.model ?? '',
            permissionMode: s.permissionMode ?? 'default',
            slashCommands: commands.map(c => c.name),
            tools: [],
            mcpServers: [],
            commandDetails: Object.fromEntries(
                commands
                    .filter(c => c.description)
                    .map(c => [c.name, c.description]),
            ),
        },
    }
}

/** Emit the open-time header frames for a fresh/resumed session: the manifest (re-emitted once the
 *  command registry lands, when the first one went out before the fetch finished), the `models`
 *  frame (with the virtual "Zen Free (rotating)" entry prepended when Zen's free roster is
 *  non-empty), and the `auth` frame (`opencode auth list`, re-fetched per open so logging in via a
 *  terminal shows up on the next chat/new-chat without restarting the app). */
function emitOpenFrames(
    s: OpencodeSession,
    server: OpencodeServerHandle | null,
): void {
    const hadCommands = commandsCache !== null
    emit(s, manifestFrame(s))
    // origin "user", always: the daemon runs on the Claude Code SDK and records ITS session ids in
    // <vault>/.daemon/session-ids. An opencode session id comes from a different store in a different
    // id namespace, so it can never be the daemon's — no membership test to make.
    if (s.sessionId)
        emit(s, { type: 'session', sessionId: s.sessionId, origin: 'user' })
    void emitModelsAndAuth(s, server, hadCommands)
}

/** The `models` + `auth` header frames for one session (the manifest again when the command registry
 *  only just landed). Shared by session open and by a provider connect, which re-emits both to every
 *  live session so a freshly connected provider's models appear without reopening the chat. */
async function emitModelsAndAuth(
    s: OpencodeSession,
    server: OpencodeServerHandle | null,
    hadCommands = true,
): Promise<void> {
    const info = ensureOpenInfo(s.bin, s.cwd, server)
    // The `agents` frame goes out as soon as the agent list is known, ahead of the models: Shift+Tab
    // cycles agents only once the frame has arrived.
    let agentsSent = false
    const sendAgents = () => {
        if (agentsSent || sessions.get(s.id) !== s) return
        if (!server || !agentsCache?.length) return
        agentsSent = true
        const agents = agentsCache
        const current =
            s.agent && agents.some(a => a.value === s.agent)
                ? s.agent
                : agents[0].value
        if (!s.appliedAgent && !s.agent) s.appliedAgent = current
        emit(s, { type: 'agents', agents, current })
    }
    void agentsInFlight?.then(sendAgents)
    await info
    if (sessions.get(s.id) !== s) return
    sendAgents()
    if (!hadCommands && commandsCache?.length) emit(s, manifestFrame(s))
    let models = withZenFreeRotate(modelsCache ?? []).map(m =>
        m.group
            ? m
            : {
                  ...m,
                  group: modelGroupFor(
                      m.value.split('/')[0],
                      knownOf(s.cwd).infos,
                      knownOf(s.cwd).names,
                  ),
              },
    )
    // The local model pins the chat to its own server, so only its models are offered.
    if (s.localEnv)
        models = models.filter(m => m.value.startsWith(`${LOCAL_PROVIDER_ID}/`))
    if (models.length) emit(s, { type: 'models', models })
    // opencode 2's server lists its connections itself; `auth list` would boot a second, private
    // server for every chat open.
    const providers =
        server?.version === 2
            ? await server.client
                  .integrations(s.cwd)
                  .then(list =>
                      providerListFromV2(list).connected.map(c => ({
                          name: c.name,
                          kind: c.kind,
                      })),
                  )
                  .catch(() => [])
            : parseOpencodeAuthList(
                  await runCliText(s.bin, s.cwd, ['auth', 'list']).catch(
                      () => '',
                  ),
              )
    if (sessions.get(s.id) === s) emit(s, { type: 'auth', providers })
}

/** The shared server's client for the provider-connect routes (opencode 1's SDK client or the
 *  opencode 2 client), or null when opencode is not installed or its server will not start. */
export async function opencodeClient(
    vault?: string,
): Promise<OpencodeClient | OpencodeV2Client | null> {
    const bin = whichBinary('opencode')
    if (!bin) return null
    const server = vault
        ? await opencodeServerForVault(bin, vault)
        : await ensureOpencodeServer(bin).catch(() => null)
    return server?.client ?? null
}

/** The server a request that names `vault`'s directory goes to. opencode loads the config and the
 *  plugins of that directory, which code a confined agent can have written, so a vault that hides
 *  files is served by its own confined `serve` (carrying the vault's injected config), and a
 *  refused one by none. An open vault rides its own open server, which carries its Bismuth MCP. */
export async function opencodeServerForVault(
    bin: string,
    vault: string,
): Promise<OpencodeServerHandle | null> {
    const res = await resolveLocalSpawn('opencode', vault).catch(() => null)
    const conf = await resolveConfinement(
        'opencode',
        vault,
        bin,
        serverConfinementEnv(res?.kind === 'ready' ? res.local : null),
    )
    if (conf.kind === 'refused') return null
    // An open vault whose server is already running is reused as is: its config was built when it
    // opened, and a settings change rebuilds it through refreshOpencodeFrames.
    if (conf.kind === 'open' && liveInputs.has(vault)) {
        if (await liveOpencodeServer('default', conf, vault))
            return ensureOpencodeServer(
                bin,
                undefined,
                'default',
                conf,
                undefined,
                vault,
            ).catch(() => null)
    }
    const setup = await openDefaultServer(
        bin,
        vault,
        res?.kind === 'ready' ? res.local : null,
        conf,
    ).catch(() => null)
    return setup?.server ?? null
}

/** Why `opencodeClient` has no client, worded for the provider manager, which shows it in place
 *  of its lists. */
export async function opencodeUnavailableMessage(): Promise<string> {
    return 'opencode is not installed, or its server did not start. Install opencode (opencode.ai) to manage providers.'
}

/** After a provider connect: refetch the model list once and re-emit `models` + `auth` to every live
 *  opencode session. */
export function refreshOpencodeFrames(vault?: string): Promise<void> {
    const run = refreshOpencodeFramesOnce(vault)
    const pending = run.catch(() => {})
    refreshInFlight = pending
    void pending.finally(() => {
        if (refreshInFlight === pending) refreshInFlight = null
    })
    return run
}

/** Set while `refreshOpencodeFrames` rebuilds the default server and refetches the lists. The model
 *  list is empty for that whole span, so a model pick waits for it rather than accepting any id. */
let refreshInFlight: Promise<void> | null = null

async function refreshOpencodeFramesOnce(vault?: string): Promise<void> {
    dropOpenInfo()
    if (vault) {
        // A server saved in `.settings` since the last open: rebuild the injected config from the
        // vault's settings and fresh window detection, and put it on the default server.
        const bin = whichBinary('opencode')
        if (bin) {
            const res = await resolveLocalSpawn('opencode', vault).catch(
                () => null,
            )
            const conf = await resolveConfinement(
                'opencode',
                vault,
                bin,
                serverConfinementEnv(res?.kind === 'ready' ? res.local : null),
            )
            const setup =
                conf.kind === 'refused'
                    ? null
                    : await openDefaultServer(
                          bin,
                          vault,
                          res?.kind === 'ready' ? res.local : null,
                          conf,
                      ).catch(() => null)
            if (setup) openInfoKey = opencodeConfigContent(setup.input)
        }
    }
    await Promise.all(
        // A chat still opening sends its own once it is open.
        [...sessions.values()].filter(s => !s.opening).map(async s => {
            const server =
                s.mode === 'server'
                    ? await ensureOpencodeServer(
                          s.bin,
                          undefined,
                          'default',
                          s.confinement,
                          configEnv(s.configInput),
                          s.cwd,
                      ).catch(() => null)
                    : null
            await emitModelsAndAuth(s, server)
        }),
    )
}

/** Register a chat's session and start opening it (or resuming `resume`). The session is in `sessions`
 *  from here on, so every later verb on the chat finds it; `runOpening` finishes it. Null when opencode
 *  is not installed (the error frame is already sent). */
function startSession(
    chatId: string,
    cwd: string,
    sink: ChatSink,
    resume: string | undefined,
    memoryDir: string | undefined,
    permissionMode?: string,
): OpencodeSession | null {
    if (memoryDir) mcpMemoryDirs.set(cwd, memoryDir)
    else mcpMemoryDirs.delete(cwd)
    const bin = whichBinary('opencode')
    if (!bin) {
        sink({
            type: 'error',
            code: 'no-opencode',
            message:
                'The `opencode` CLI was not found. Install opencode (opencode.ai) to use this provider.',
        })
        return null
    }
    const session: OpencodeSession = {
        id: chatId,
        cwd,
        sink,
        sessionId: resume ?? null,
        resumed: !!resume,
        localEnv: null,
        spawnEnv: null,
        configInput: { local: null, servers: [], limits: [], profile: 'default' },
        // Nothing runs for the chat until the opening has resolved the vault's hidden set.
        confinement: { kind: 'refused', message: 'The chat is still opening.' },
        slot: 'default',
        bin,
        mode: 'run',
        memoryDir,
        proc: null,
        turnActive: false,
        log: [],
        bgSubagents: new Map(),
        followUpOff: null,
        reportDue: false,
        aborting: false,
        queue: [],
        turnCount: 0,
        detached: false,
        buffer: [],
        lastActivityAt: Date.now(),
        pendingPermissions: new Set(),
        autoAnswered: new Set(),
        permissionMode: permissionMode === 'default' ? undefined : permissionMode,
        private: privateChats.has(chatId),
    }
    sessions.set(chatId, session)
    session.opening = runOpening(session, resume)
    return session
}

/** Open a registered session, then make the picks and run the messages that waited for it, in order.
 *  A chat closed meanwhile is undone instead: what was made for it is erased, and nothing is sent. */
async function runOpening(
    s: OpencodeSession,
    resume: string | undefined,
): Promise<void> {
    const opened = await openOnServer(s, resume).catch(
        (): Opened => ({ error: openFailed }),
    )
    s.opening = undefined
    if (sessions.get(s.id) !== s) {
        const server = s.slotServer
        if (s.private || !resume)
            await erasePrivateSession(
                s,
                null,
                server ? { server: async () => server } : {},
            )
        return
    }
    const picks = [...(earlyPicks.get(s.id)?.values() ?? [])]
    earlyPicks.delete(s.id)
    if (!opened || 'error' in opened) {
        sessions.delete(s.id)
        if (s.closeTimer) clearTimeout(s.closeTimer)
        if (opened) emit(s, opened.error)
        return
    }
    emitOpenFrames(s, opened.server)
    for (const pick of picks) pick()
    const waiting = s.queue
    s.queue = []
    s.turnActive = false
    for (const m of waiting) dispatchTurn(s, m.text, m.images)
}

const openFailed: ChatFrame = {
    type: 'error',
    code: 'spawn',
    message: 'The opencode server could not start a session.',
}

/** How an opening ended: on a server (null: run mode), with the error to show, or null once the chat
 *  closed. */
type Opened =
    { server: OpencodeServerHandle | null } | { error: ChatFrame } | null

/** Settle what a session runs on, preferring server mode when `opencode serve` is up (or comes up
 *  within its startup timeout) — see ./opencodeServer.ts. A vault that hides files gets a `serve`
 *  wrapped for its hidden set; the wrapped run mode is the fallback when the CLI cannot serve. When
 *  the gate cannot be proved to hold the session is refused. */
async function openOnServer(
    session: OpencodeSession,
    resume: string | undefined,
): Promise<Opened> {
    const { cwd, bin } = session
    const closed = () => sessions.get(session.id) !== session

    // Visibility gate (docs/vault/visibility.md): resolved fresh at every session open and at every
    // turn (runTurn). A refusal is an error frame and no session, never an unconfined chat.
    // Local model (the `localModel` setting): resolved fresh at every open. Server down / nothing
    // loaded -> an error frame and no session, never a silent run on opencode's own account.
    let unreachable: ChatFrame | null = null
    const resolved = await resolveOpencodeLocal(cwd, f => (unreachable = f))
    if (!resolved.ok) return unreachable && { error: unreachable }
    const local = resolved.local

    const confinement = await resolveConfinement(
        'opencode',
        cwd,
        bin,
        serverConfinementEnv(local),
    )
    if (confinement.kind === 'refused')
        return {
            error: {
                type: 'error',
                code: 'visibility-refused',
                binary: 'opencode',
                message: confinement.message,
            },
        }
    if (closed()) return null

    // The local model, the vault's saved servers and the detected windows ride the shared server's
    // spawn env; a different config than the live server's replaces it (after any running turn
    // settles — ensureOpencodeServer waits).
    const setup = await openDefaultServer(bin, cwd, local, confinement)
    const input: OpencodeConfigInput = setup.input
    const content = opencodeConfigContent(input)
    if (content !== openInfoKey) {
        openInfoKey = content
        dropOpenInfo()
    }
    const server = setup.server ?? null
    session.model = localSessionModel(undefined, local)
    session.localEnv = local?.env ?? null
    session.spawnEnv = content ? { OPENCODE_CONFIG_CONTENT: content } : null
    session.configInput = input
    session.confinement = confinement
    session.slotServer = server ?? undefined
    session.mode = server ? 'server' : 'run'
    if (closed()) return null
    if (server?.version === 2 && resume) {
        const agent = await server.client.session(resume).then(
            r => r.agent,
            e => {
                // This server does not hold the session: the first turn adopts it afresh (a new
                // session, announced) rather than sending model and agent switches into a void.
                if (isSessionMissing(e)) session.slotServer = undefined
                return undefined
            },
        )
        if (agent) {
            session.agent = agent
            session.appliedAgent = agent
        }
    }
    if (server?.version === 2 && !resume) {
        // No pick and no local model: opencode's own default model is the session's, so the header
        // names it and its effort variants apply.
        if (!session.model) {
            const fallback = defaultModelFromV2(
                await server.client.defaultModel(cwd).catch(() => null),
            )
            if (fallback) session.model = fallback
        }
        if (closed()) return null
        const ref = session.model ? opencodeV2ModelRef(session.model) : null
        try {
            session.sessionId = await server.client.createSession(cwd, ref)
            session.untitled = true
            if (ref) session.serverModel = `${session.model}#`
        } catch {
            return { error: openFailed }
        }
    } else if (server?.version === 1 && !resume) {
        let created: { data?: { id?: string }; error?: unknown } | null = null
        try {
            created = await server.client.session.create({
                body: {},
                query: { directory: cwd },
            })
        } catch (e) {
            created = { error: e }
        }
        if (!created || created.error || !created.data?.id) {
            return { error: openFailed }
        }
        session.sessionId = created.data.id
    }
    return { server }
}

/** The pieces of a server-mode turn's system text: `head` is how the chat renders the reply
 *  (CHAT_RENDERING_NOTE) and how to cite a note's lines when the editor shows line numbers
 *  (chatLineRefNote.ts); `brain` is the session-start brain block (fetched once per session) and
 *  `recall` the recall for THIS prompt, both only when the vault has a memory dir. The tier
 *  (opencodeBudget.ts) decides whether the brain block rides along: `joinSystem`. opencode 1 sends
 *  the text as the prompt's `system`; opencode 2 stores it in a session instructions entry before
 *  the prompt. */
type SystemParts = {
    head: string[]
    brain: string
    recall: string
    /** The vault's skill names (opencodeSkills.ts): carried on the compact profile only, which
     *  denies opencode's own skill tool. */
    skills?: string
}

function joinSystem(p: SystemParts, tier: InjectTier): string {
    const parts = [
        tierProfile(tier) === 'compact' ? (p.skills ?? '') : '',
        tierHasBrain(tier) ? p.brain : '',
        p.recall,
    ].filter(Boolean)
    return [...p.head, ...parts].join('\n\n')
}

/** What a turn would inject, as the token counts the tier choice weighs. */
function turnBudget(
    cwd: string,
    model: string | null | undefined,
    p: SystemParts,
    text: string,
): TurnBudget {
    return {
        window: knownOf(cwd).windows.get(model ?? '') ?? null,
        base: {
            default: observedBases.default ?? OPENCODE_BASE_TOKENS.default,
            compact: observedBases.compact ?? OPENCODE_BASE_TOKENS.compact,
        },
        always: estimateTokens(joinSystem({ ...p, brain: '' }, 'lean')),
        brain: estimateTokens(p.brain),
        message: estimateTokens(text),
    }
}

/** The tier this turn runs on: the richest one the model's window holds, never richer than the
 *  chat already stepped down to, and `lean` once the model overflowed even so. */
function chooseTier(
    s: OpencodeSession,
    model: string | null | undefined,
    p: SystemParts,
    text: string,
): InjectTier {
    let tier = pickTier(turnBudget(s.cwd, model, p, text))
    if (s.tier) tier = leanerTier(tier, s.tier)
    if (s.configInput.oneTurn || compactModels.has(compactKey(s.cwd, model))) tier = 'lean'
    return tier
}

/** Learn opencode's own share of an opening request from a chat's first turn, which carries no
 *  history: its first step's input less what Bismuth injected and the message. */
function learnBase(
    profile: OpencodeProfile,
    firstTurn: boolean,
    inputTokens: number | null,
    system: string,
    text: string,
): void {
    if (!firstTurn || inputTokens === null) return
    const base = observedBase(
        inputTokens,
        estimateTokens(system),
        estimateTokens(text),
    )
    if (base !== null) observedBases[profile] = base
}

/** The instructions every backend shares (chatInstructions.ts), which lead every tier's system
 *  text. */
export function opencodeInstructionHead(cwd: string, lineRefNote = ''): string[] {
    return chatInstructionParts(cwd, lineRefNote)
}

async function turnSystemParts(
    s: OpencodeSession,
    text: string,
): Promise<SystemParts> {
    // How to cite a note's lines, read from .settings every turn so a toggle applies on the next
    // message (chatLineRefNote.ts; '' with line numbers off).
    const lineRefNote = await chatLineRefNoteFor(s.cwd)
    const head = opencodeInstructionHead(s.cwd, lineRefNote)
    // Named skills are files the agent would read: a hidden one is not named, and a hidden set that
    // cannot be read names none.
    const plan = await resolveDenyPlan(s.cwd, 'chat')
    const skills = vaultSkillNote(s.cwd, plan.determined ? plan.entries : null)
    if (!s.memoryDir) return { head, brain: '', recall: '', skills }
    // `system` is per-call (fresh every turn), so the session ledger would wrongly suppress notes
    // on later turns: reset it before each recall.
    const svc = recallServiceFor(s.cwd, s.memoryDir)
    svc.reset(s.sessionId as string)
    const recalled = await recallWithin(
        svc,
        {
            mode: 'prompt',
            sessionId: s.sessionId as string,
            prompt: text,
        },
        1500,
    ).catch(() => null)
    // `system` is per-call, so EVERY turn carries the session-start brain block (profile, vault
    // map, memory index) ahead of that turn's recall. Fetched once per session and reused; opencode
    // exposes no compact/clear hook to refetch on. Via the recall service so the settings gate
    // applies.
    // Fetched even when the tier drops it, so its size can be weighed against the window.
    let brainText = brainBySession.get(s)
    if (brainText === undefined) {
        const b = await recallWithin(
            svc,
            {
                mode: 'session-start',
                sessionId: s.sessionId as string,
                source: 'startup',
                channel: 'chat',
            },
            3000,
        ).catch(() => null)
        brainText = b?.context ?? ''
        // Cache only a real brain block; a timeout, no-match or a map not ready yet retries next
        // turn.
        if (b?.context && b.context.includes('# Vault map'))
            brainBySession.set(s, b.context)
    }
    return { head, brain: brainText, recall: recalled?.context ?? '', skills }
}

/** opencode 1's `session.prompt` body: the model split into provider and model ids, the agent only
 *  when one was picked (opencode otherwise runs its default), the per-turn system text and the
 *  prompt parts. Pure. */
export function v1TurnBody<P>(
    s: { agent?: string },
    model: string | null | undefined,
    system: string,
    parts: P,
): {
    model?: NonNullable<ReturnType<typeof splitOpencodeModelId>>
    agent?: string
    system: string
    parts: P
} {
    const modelObj = model ? splitOpencodeModelId(model) : null
    return {
        ...(modelObj ? { model: modelObj } : {}),
        ...(s.agent ? { agent: s.agent } : {}),
        system,
        parts,
    }
}

/** Send one turn against the shared opencode SERVER: registers a listener on the server's global
 *  event stream for real-time deltas/tool progress (unregistered once the call settles — see
 *  opencodeServer.ts), then awaits `session.prompt()` (or `session.command()` for a leading
 *  `/known-command`) — that HTTP call blocks until the model's reply is fully generated (verified
 *  live) and its response carries the turn's authoritative cost + any error, so THAT settling, not
 *  any event, is what ends the turn here. A permission ask mid-turn parks as a `permission` frame
 *  answered by respondPermission (POST .../permissions/{id}), which resolves the SAME blocked
 *  session.prompt() call once answered (verified live for both "once" and "reject"). */
async function runTurnServer(
    s: OpencodeSession,
    text: string,
    images: ChatImage[] | undefined,
    server: ServerV1,
): Promise<void> {
    s.turnActive = true
    s.lastActivityAt = Date.now()
    const state = newOpencodeServerTurnState()
    const commandNames = (commandsCache ?? []).map(c => c.name)
    const slash = parseOpencodeRunCommand(text, commandNames)
    // The virtual "Zen Free (rotating)" model resolves to a REAL free Zen model per turn — round-robin
    // over the currently-free roster; an empty roster omits `model` (opencode's default).
    const model =
        s.model === ZEN_FREE_ROTATE_ID
            ? pickZenFreeModel(zenFreeModelIds(modelsCache ?? []), s.turnCount)
            : s.model
    s.turnCount += 1

    const unregister = registerOpencodeServerListener(
        s.sessionId as string,
        ev => {
            for (const frame of translateOpencodeServerEvent(ev, state))
                emit(s, frame)
            const asked = parseOpencodePermissionAsk(ev)
            if (asked && autoAnswered(s, asked)) return
            if (asked && !s.pendingPermissions.has(asked.id)) {
                s.pendingPermissions.add(asked.id)
                emit(s, {
                    type: 'permission',
                    id: asked.id,
                    toolName: asked.toolName,
                    input: asked.input,
                })
            }
        },
        'default',
        opencodeSlotKey(s.confinement, s.cwd),
    )

    let isError = false
    let costUsd: number | null = null
    // The authoritative final message parts off the HTTP response. Held here (rather than emitted at
    // the call site) so reconciliation runs AFTER the listener is torn down — no late SSE event can
    // then interleave with it — but BEFORE `result`/`done`, so the text still lands in the right order.
    let finalParts: unknown = null
    try {
        // Per-turn memory injection (RE-FIX: opencode had none before server mode): recall off the
        // CURRENT prompt and ride it as `system` — a genuine per-call override, verified live
        // (SessionPromptData.system), so this is real auto-recall, not a once-per-session digest.
        // opencode 1 runs one profile, so a small window only drops the brain block here.
        const parts = await turnSystemParts(s, text)
        s.tier = chooseTier(s, model, parts, text)
        const system = joinSystem(parts, s.tier)
        if (s.aborting) {
            // Stopped while memory was being recalled: nothing is sent, so nothing runs.
        } else if (slash) {
            const res = await server.client.session.command({
                path: { id: s.sessionId as string },
                query: { directory: s.cwd },
                body: {
                    command: slash.command,
                    arguments: slash.args,
                    ...(model ? { model } : {}),
                    ...(s.agent ? { agent: s.agent } : {}),
                },
            })
            if (res.error) {
                isError = true
                emit(s, {
                    type: 'error',
                    code: 'error',
                    message: overflowText(
                        s.cwd,
                        model,
                        opencodeErrorMessage({ error: res.error }),
                    ),
                })
            } else if (res.data?.info?.error) {
                isError = !s.aborting
                if (!s.aborting)
                    emit(s, {
                        type: 'error',
                        code: 'error',
                        message: overflowText(
                            s.cwd,
                            model,
                            opencodeErrorMessage({
                                error: res.data.info.error,
                            }),
                        ),
                    })
            }
            costUsd = opencodeTurnCost(res.data?.info?.cost)
            finalParts = res.data?.parts ?? null
        } else {
            const parts = buildOpencodePromptParts(text, images)
            const res = await server.client.session.prompt({
                path: { id: s.sessionId as string },
                query: { directory: s.cwd },
                body: v1TurnBody(s, model, system, parts),
            })
            if (res.error) {
                isError = true
                emit(s, {
                    type: 'error',
                    code: 'error',
                    message: overflowText(
                        s.cwd,
                        model,
                        opencodeErrorMessage({ error: res.error }),
                    ),
                })
            } else if (res.data?.info?.error) {
                // A deliberate Stop resolves session.prompt() with info.error.name === "MessageAbortedError"
                // (verified live via session.abort()) — that's a clean cancel, not a turn failure.
                isError = !s.aborting
                if (!s.aborting)
                    emit(s, {
                        type: 'error',
                        code: 'error',
                        message: overflowText(
                            s.cwd,
                            model,
                            opencodeErrorMessage({
                                error: res.data.info.error,
                            }),
                        ),
                    })
            }
            costUsd = opencodeTurnCost(res.data?.info?.cost)
            finalParts = res.data?.parts ?? null
        }
    } catch (e) {
        isError = !s.aborting
        if (!s.aborting)
            emit(s, {
                type: 'error',
                code: 'error',
                message: overflowText(
                    s.cwd,
                    model,
                    e instanceof Error ? e.message : String(e),
                ),
            })
    } finally {
        unregister()
    }

    // Captured BEFORE the reset below: a deliberate Stop must not have the cancelled turn's partial
    // text replayed at it, and `s.aborting` is cleared on the very next line.
    const wasAborted = s.aborting
    s.aborting = false
    // The session may have been closed (closeChat) while this turn ran — nothing left to report to.
    if (sessions.get(s.id) !== s) return

    // Emit anything the event stream never delivered (see reconcileOpencodeFinalParts): the HTTP
    // response is the source of truth for what the model actually said, the stream only makes it
    // appear sooner. A fully-streamed turn reconciles to zero frames.
    if (!wasAborted)
        for (const frame of reconcileOpencodeFinalParts(finalParts, state))
            emit(s, frame)

    endServerTurn(s, text, isError, costUsd)
}

/** The tail every server-mode turn shares: `result` + `done`, the tab title off the first prompt,
 *  then the next queued turn. */
function endServerTurn(
    s: OpencodeSession,
    text: string,
    isError: boolean,
    costUsd: number | null,
    cut = false,
): void {
    emit(s, { type: 'result', isError, numTurns: 1, costUsd, ...(cut ? { cut: true as const } : {}) })
    emit(s, { type: 'done' })
    emitPromptTitle(s, text)
    s.turnActive = false
    s.pendingPermissions.clear()
    s.prompts?.clear()
    s.lastActivityAt = Date.now()
    const next = s.queue.shift()
    if (next) void runTurn(s, next.text, next.images)
}

/** opencode 2's `task` returns at once ("working in the background (sessionID: ses_…)") while the
 *  child session runs on. The roster would mark that row done on the spot, so rows of such calls are
 *  held `running` until the server's own `<subagent … state="completed">` report arrives. */
const V2_BACKGROUND_TASK =
    /working in the background \(sessionID:\s*(ses_[A-Za-z0-9]+)/

/** `frames` with the rows of backgrounded `task` calls kept running; the child session ids are
 *  noted on `s.bgSubagents`. `rows` remembers every subagent row seen, by its tool call id. */
export function keepBackgroundSubagents(
    s: Pick<OpencodeSession, 'bgSubagents'>,
    rows: Map<string, ChatSubagent>,
    frames: ChatFrame[],
): ChatFrame[] {
    const held = new Set<string>()
    for (const f of frames) {
        if (f.type === 'subagent') {
            const { type: _t, ...row } = f
            rows.set(f.id, row)
        }
    }
    for (const f of frames) {
        if (f.type !== 'tool-result' || f.isError) continue
        const child = V2_BACKGROUND_TASK.exec(f.content)?.[1]
        const row = rows.get(f.id)
        if (!child || !row) continue
        held.add(f.id)
        s.bgSubagents.set(child, { ...row, status: 'running' })
    }
    return held.size
        ? frames.filter(
              f =>
                  !(
                      f.type === 'subagent' &&
                      held.has(f.id) &&
                      f.status !== 'running'
                  ),
          )
        : frames
}

/** The child a server `<subagent sessionID="…" state="…">` report names, from a
 *  `session.inbox.enqueued` event; null for any other event. */
export function parseSubagentReport(
    ev: unknown,
): { sessionId: string; state: string } | null {
    const e = ev as {
        type?: unknown
        data?: { item?: { type?: unknown; payload?: { text?: unknown } } }
    }
    if (e?.type !== 'session.inbox.enqueued') return null
    const item = e.data?.item
    const text = item?.type === 'synthetic' ? item.payload?.text : null
    if (typeof text !== 'string') return null
    const m = /^<subagent sessionID="([^"]+)" state="([^"]+)"/.exec(text)
    return m ? { sessionId: m[1], state: m[2] } : null
}

/** After a turn ends with `task` subagents still running, keep listening on the session. A Stop
 *  ends only the parent's turn (measured on opencode 2.3.0: the child keeps running, even while
 *  the parent's own tool is killed), and when the child finishes the server starts a turn on the
 *  parent unprompted to report it. That turn streams to the chat like any other: its rows flip to
 *  done, its text arrives, then `result` + `done`. A message the user sends meanwhile queues behind
 *  it like behind any turn. The listener is dropped when a turn of the user's starts (that turn
 *  owns the session's events) and re-armed when it ends. */
function armFollowUp(s: OpencodeSession, profile: OpencodeProfile): void {
    s.followUpOff?.()
    s.followUpOff = null
    const sessionId = s.sessionId
    if (
        (s.bgSubagents.size === 0 && !s.reportDue) ||
        !sessionId ||
        sessions.get(s.id) !== s
    )
        return
    const rows = new Map<string, ChatSubagent>()
    let state = newOpencodeV2TurnState()
    let active = false
    const finish = (message: string | null) => {
        const wasAborted = s.aborting
        s.aborting = false
        active = false
        let isError = false
        if (message && !wasAborted) {
            isError = true
            emit(s, { type: 'error', code: 'error', message })
        }
        const cost = state.costUsd
        state = newOpencodeV2TurnState()
        endServerTurn(s, '', isError, cost)
        if (s.turnActive) return
        if (s.bgSubagents.size > 0 || s.reportDue) armFollowUp(s, profile)
        else disarm()
    }
    const disarm = () => {
        off()
        if (s.followUpOff === off) s.followUpOff = null
    }
    const handler = (ev: unknown) => {
        if ((ev as { type?: unknown }).type === OPENCODE_STREAM_CLOSED) {
            if (active) finish('Lost connection to the opencode server.')
            else disarm()
            return
        }
        const report = parseSubagentReport(ev)
        const row = report ? s.bgSubagents.get(report.sessionId) : undefined
        if (report && row) {
            s.bgSubagents.delete(report.sessionId)
            s.reportDue = true
            emit(s, {
                type: 'subagent',
                ...row,
                status: report.state === 'completed' ? 'done' : 'failed',
            })
        }
        const type = (ev as { type?: unknown }).type
        if (!active) {
            // Only a turn nobody asked for: while one of the user's runs it owns this listener slot.
            if (type !== 'session.execution.started' || s.turnActive) return
            active = true
            s.reportDue = false
            s.turnActive = true
            emit(s, { type: 'delivered', ids: [] })
            s.lastActivityAt = Date.now()
            state = newOpencodeV2TurnState()
            return
        }
        for (const f of keepBackgroundSubagents(
            s,
            rows,
            translateOpencodeV2Event(ev, state),
        ))
            emit(s, f)
        const outcome = state.outcome
        if (!outcome) return
        finish(
            outcome.kind === 'failed'
                ? outcome.message
                : outcome.kind === 'interrupted' &&
                    !state.declined &&
                    outcome.reason !== 'user'
                  ? `opencode stopped the turn (${outcome.reason || 'interrupted'}).`
                  : null,
        )
    }
    const off = registerOpencodeServerListener(
        sessionId,
        handler,
        profile,
        opencodeSlotKey(s.confinement, s.cwd),
    )
    s.followUpOff = disarm
}

/** A chat image as an opencode 2 prompt file: a `data:` URI the server inlines. Pure. */
export function opencodeV2Files(
    images: ChatImage[] | undefined,
): OpencodeV2File[] {
    return (images ?? []).map((im, i) => ({
        uri: `data:${im.media_type};base64,${im.data}`,
        name: `image-${i + 1}.${im.media_type.split('/')[1] || 'png'}`,
    }))
}

/** One try of a turn on one opencode 2 server slot. */
type V2Attempt = {
    state: OpencodeV2TurnState
    gaveUp: string | null
    streamLost: boolean
    /** The message of a call that threw (not a Stop). */
    thrown: string | null
    /** Whether any frame reached the chat: a retry is invisible only while none has. */
    emitted: boolean
    /** Whether the prompt reached the session, which then holds this attempt's user message. */
    prompted: boolean
}

/** Whether a session lookup failed because the server holds no such session. A server may answer
 *  that with a status other than 404, so the message and tag count too. */
export function isSessionMissing(e: unknown): boolean {
    return (
        e instanceof OpencodeV2Error &&
        (e.status === 404 ||
            /session not found/i.test(e.message) ||
            /notfound/i.test(e.tag ?? ''))
    )
}

/** Make sure the opencode session exists on this server slot. A real opencode keeps sessions in one
 *  store every server reads; a server that does not know the id gets a fresh session, announced so
 *  the chat follows it. */
async function adoptSessionOnSlot(
    s: OpencodeSession,
    server: ServerV2,
    profile: OpencodeProfile,
    model: string | null | undefined,
    text: string,
): Promise<boolean> {
    if (s.slot === profile && s.slotServer === server) return false
    const client = server.client
    const known = await client.session(s.sessionId as string).then(
        () => true,
        e => !isSessionMissing(e),
    )
    let announced = false
    if (!known) {
        const ref = model ? opencodeV2ModelRef(model) : null
        s.sessionId = await client.createSession(
            s.cwd,
            ref,
            s.agent ?? null,
            titleFromPrompt(text) || null,
        )
        s.untitled = false
        emit(s, { type: 'session', sessionId: s.sessionId, origin: 'user' })
        announced = true
    }
    s.slot = profile
    s.slotServer = server
    s.serverModel = undefined
    s.appliedAgent = undefined
    return announced
}

/** How long a prompted turn may go without a single event from the session before it is ended with
 *  an error. Every step, delta and tool event resets it, so a slow but working turn never trips it.
 *  A model that accepts a request and never answers (a local server queued behind other jobs, a
 *  wedged runtime) otherwise leaves the chat waiting forever: opencode itself has no such timer. */
export const OPENCODE_NO_PROGRESS_MS = 120_000
/** The same window for a local model's first turn in a chat: the server may be loading the model
 *  into memory before it emits anything, which takes minutes for a large one. */
export const OPENCODE_NO_PROGRESS_FIRST_LOAD_MS = 600_000

/** The no-progress window for a turn: longer for a local model's first turn. */
export function opencodeNoProgressMs(local: boolean, firstTurn: boolean): number {
    const override = Number(process.env.BISMUTH_OPENCODE_NO_PROGRESS_MS)
    if (Number.isFinite(override) && override > 0) return override
    return local && firstTurn
        ? OPENCODE_NO_PROGRESS_FIRST_LOAD_MS
        : OPENCODE_NO_PROGRESS_MS
}

/** The error a silent model ends its turn with. */
export function opencodeSilentMessage(model: string | null | undefined, ms: number): string {
    const secs = Math.round(ms / 1000)
    return `${model || 'The model'} sent nothing for ${secs} s, so the turn was stopped. Is the local model server busy or still loading?`
}

async function v2Attempt(
    s: OpencodeSession,
    text: string,
    images: ChatImage[] | undefined,
    server: ServerV2,
    profile: OpencodeProfile,
    system: string,
    model: string | null | undefined,
    slash: { command: string; args: string } | null,
    retry = false,
): Promise<V2Attempt> {
    const client = server.client
    s.turnProfile = profile
    const att: V2Attempt = {
        state: newOpencodeV2TurnState(),
        gaveUp: null,
        streamLost: false,
        thrown: null,
        emitted: false,
        prompted: false,
    }
    const out = (frame: ChatFrame) => {
        att.emitted = true
        emit(s, frame)
    }
    try {
        att.emitted = await adoptSessionOnSlot(s, server, profile, model, text)
    } catch (e) {
        att.thrown = e instanceof Error ? e.message : String(e)
        return att
    }
    const sessionId = s.sessionId as string
    const state = att.state
    s.followUpOff?.()
    s.followUpOff = null
    const rows = new Map<string, ChatSubagent>()

    let ended!: () => void
    const whenEnded = new Promise<void>(resolve => (ended = resolve))
    // The no-progress timer runs from the prompt to the turn's end; every event resets it.
    const noProgress = opencodeNoProgressMs(
        knownOf(s.cwd).windows.has(model ?? ''),
        s.turnCount <= 1,
    )
    let silence: ReturnType<typeof setTimeout> | null = null
    const armSilence = () => {
        if (silence) clearTimeout(silence)
        silence = setTimeout(() => {
            if (att.gaveUp || state.outcome) return
            // The turn waits on the user's answer to a permission card or on a running tool, not on
            // the model.
            const toolRunning = [...state.toolsStarted].some(
                id => !state.toolsFinished.has(id),
            )
            if (s.pendingPermissions.size > 0 || toolRunning) {
                armSilence()
                return
            }
            att.gaveUp = opencodeSilentMessage(model, noProgress)
            void client.interrupt(sessionId).catch(() => {})
            ended()
        }, noProgress)
    }
    const unregister = registerOpencodeServerListener(
        sessionId,
        ev => {
            if (silence) armSilence()
            if ((ev as { type?: unknown }).type === OPENCODE_STREAM_CLOSED) {
                att.streamLost = true
                ended()
                return
            }
            const report = parseSubagentReport(ev)
            const done = report ? s.bgSubagents.get(report.sessionId) : undefined
            if (report && done) {
                s.bgSubagents.delete(report.sessionId)
                s.reportDue = true
                out({
                    type: 'subagent',
                    ...done,
                    status: report.state === 'completed' ? 'done' : 'failed',
                })
            }
            for (const frame of keepBackgroundSubagents(
                s,
                rows,
                translateOpencodeV2Event(ev, state),
            ))
                out(frame)
            const asked = parseOpencodeV2PermissionAsk(ev)
            if (asked && autoAnswered(s, asked)) {
                // Answered by the chat's mode: no card.
            } else if (asked && !s.pendingPermissions.has(asked.id)) {
                s.pendingPermissions.add(asked.id)
                out({
                    type: 'permission',
                    id: asked.id,
                    toolName: asked.toolName,
                    input: asked.input,
                })
            }
            const stop = opencodeV2RetryGiveUp(ev)
            if (stop && !att.gaveUp) {
                att.gaveUp = stop
                void client.interrupt(sessionId).catch(() => {})
            }
            if (state.outcome) ended()
        },
        profile,
        opencodeSlotKey(s.confinement, s.cwd),
    )

    try {
        // Best-effort: the entries route is experimental, and a turn without its system text still runs.
        // A retry replaces the entry the failed attempt left, so the lean text is the one in force.
        if (retry)
            await client
                .removeInstruction(sessionId, SYSTEM_ENTRY_KEY)
                .catch(() => {})
        await client
            .putInstruction(sessionId, SYSTEM_ENTRY_KEY, system)
            .catch(() => {})
        const levels =
            (modelsCache ?? []).find(m => m.value === model)?.effortLevels ?? []
        const ref = model ? opencodeV2TurnModel(model, s.effort, levels) : null
        const key = ref ? `${model}#${ref.variant ?? ''}` : undefined
        if (ref && key !== s.serverModel) {
            await client.switchModel(sessionId, ref)
            s.serverModel = key
        }
        if (s.agent && s.agent !== s.appliedAgent) {
            await client.switchAgent(sessionId, s.agent)
            s.appliedAgent = s.agent
        }
        // Stopped while memory or the model was being applied: nothing was sent, so nothing runs.
        if (!s.aborting) {
            const title = s.untitled ? titleFromPrompt(text) : ''
            if (title) {
                // Best-effort: an untitled session still runs, after opencode names it itself.
                await client.setTitle(sessionId, title).catch(() => {})
                s.untitled = false
            }
            if (slash)
                await client.command(sessionId, slash.command, slash.args)
            else
                await client.prompt(sessionId, {
                    text,
                    files: opencodeV2Files(images),
                })
            att.prompted = true
            armSilence()
            await whenEnded
        }
    } catch (e) {
        if (!s.aborting) att.thrown = e instanceof Error ? e.message : String(e)
    } finally {
        if (silence) clearTimeout(silence)
        silence = null
        unregister()
    }
    return att
}

/** Drop a failed attempt from its session: its user message and everything after it (the errored
 *  reply). Every opencode server reads one session store, so the retry on the compact server
 *  continues this same session, and without this it would hold the turn's user message twice.
 *  Earlier turns stay. Best-effort: a turn that answers matters more than a clean history. */
async function dropFailedAttempt(
    server: ServerV2,
    sessionId: string | null,
): Promise<void> {
    if (!sessionId) return
    try {
        const msgs = await server.client.messages(sessionId)
        for (let i = msgs.length - 1; i >= 0; i--) {
            const m = msgs[i] as { type?: unknown; id?: unknown } | null
            if (m?.type !== 'user' || typeof m.id !== 'string') continue
            await server.client.revertFrom(sessionId, m.id)
            return
        }
    } catch {
        /* the retry still runs; the history keeps the failed attempt */
    }
}

/** The overflow text of a failed attempt, or null when it did not fail on the window. */
function v2OverflowOf(att: V2Attempt): string | null {
    const outcome = att.state.outcome
    const candidates = [
        att.thrown,
        att.gaveUp,
        outcome?.kind === 'failed' ? outcome.message : null,
    ]
    return candidates.find(c => c && isContextOverflow(c)) ?? null
}

/** Send one turn to an opencode 2 server. Its prompt call returns at once (the message joins the
 *  session's inbox), so the turn is the span between posting it and the session's
 *  `session.execution.succeeded|failed|interrupted` event; everything in between streams off the
 *  shared event stream (opencodeV2Translate.ts). Model and memory are per session on opencode 2,
 *  so they are applied to the session just before the prompt. A provider that keeps failing is
 *  stopped after OPENCODE_V2_MAX_ATTEMPTS rather than retried forever.
 *
 *  A prompt that overflows the model's loaded window is retried once, invisibly, on the compact
 *  profile (a second server with a small prompt), in the same session with the failed attempt
 *  dropped from it; the model is then remembered, and its later turns start there. A compact turn
 *  that still overflows ends with the overflow error. */
async function runTurnServerV2(
    s: OpencodeSession,
    text: string,
    images: ChatImage[] | undefined,
    server0: ServerV2,
): Promise<void> {
    s.turnActive = true
    s.lastActivityAt = Date.now()
    const slash = parseOpencodeRunCommand(
        text,
        (commandsCache ?? []).map(c => c.name),
    )
    const model =
        s.model === ZEN_FREE_ROTATE_ID
            ? pickZenFreeModel(zenFreeModelIds(modelsCache ?? []), s.turnCount)
            : s.model
    s.turnCount += 1

    let server = server0
    if (model) {
        const fresh = await recheckWindow(s, model).catch(() => null)
        // A window recheck in another chat may have replaced the default server since this turn
        // was queued: the live one carries the turn, never a killed handle.
        const live = fresh
            ? null
            : await ensureOpencodeServer(
                  s.bin,
                  undefined,
                  'default',
                  s.confinement,
                  configEnv(s.configInput),
                  s.cwd,
              ).catch(() => null)
        server = fresh ?? (live?.version === 2 ? live : null) ?? server0
    }
    const compactServer = async (): Promise<ServerV2 | null> => {
        const input = {
            ...(confinementKey(s.confinement) === 'open'
                ? (liveInputs.get(s.cwd) ?? s.configInput)
                : s.configInput),
            profile: 'compact',
        } as const
        const h = await ensureOpencodeServer(
            s.bin,
            configEnv(input),
            'compact',
            s.confinement,
            undefined,
            s.cwd,
        ).catch(() => null)
        return h?.version === 2 ? h : null
    }

    // The tier is chosen from the model's loaded window before anything is sent, so a small window
    // starts lean instead of overflowing and compacting on its first request (opencodeBudget.ts).
    const firstTurn = s.untitled === true
    const parts = await turnSystemParts(s, text)
    let tier = chooseTier(s, model, parts, text)
    let target = server
    if (tierProfile(tier) === 'compact') {
        const c = await compactServer()
        if (c) target = c
        else tier = 'full'
    }
    let profile = tierProfile(tier)
    let system = joinSystem(parts, tier)
    const key = compactKey(s.cwd, model)
    let att = await v2Attempt(
        s,
        text,
        images,
        target,
        profile,
        system,
        model,
        slash,
    )
    if (
        tier !== 'lean' &&
        !att.emitted &&
        !s.aborting &&
        v2OverflowOf(att)
    ) {
        const c = await compactServer()
        if (c) {
            compactModels.add(key)
            tier = 'lean'
            profile = 'compact'
            system = joinSystem(parts, tier)
            // Through the compact server: every server shares the store, and the default one may
            // have been replaced (and killed) while the compact one spawned.
            if (att.prompted) await dropFailedAttempt(c, s.sessionId)
            att = await v2Attempt(
                s,
                text,
                images,
                c,
                profile,
                system,
                model,
                slash,
                true,
            )
        }
    } else if (v2OverflowOf(att)) {
        compactModels.add(key)
    }
    s.tier = tier
    // A one-turn folder opens without tools: its size says nothing of a chat's.
    if (!v2OverflowOf(att) && !s.configInput.oneTurn)
        learnBase(
            profile,
            firstTurn,
            att.state.firstInputTokens,
            system,
            text,
        )

    const wasAborted = s.aborting
    s.aborting = false
    if (sessions.get(s.id) !== s) return
    let message = att.thrown
    if (message === null && !wasAborted) {
        const outcome = att.state.outcome
        message = att.gaveUp
            ? att.gaveUp
            : att.streamLost
              ? 'Lost connection to the opencode server.'
              : outcome?.kind === 'failed'
                ? outcome.message
                : outcome?.kind === 'interrupted' && !att.state.declined
                  ? `opencode stopped the turn (${outcome.reason || 'interrupted'}).`
                  : null
    }
    let isError = false
    if (message) {
        isError = true
        emit(s, {
            type: 'error',
            code: 'error',
            message: overflowText(s.cwd, model, message),
        })
    }
    // opencode names no reason a reply ended, so one as long as its limit was cut there.
    const most = s.configInput.oneTurn ? turnReplyLimit(knownOf(s.cwd).windows.get(model ?? '')) : null
    const cut = most !== null && (att.state.lastOutputTokens ?? 0) >= most
    endServerTurn(s, text, isError, att.state.costUsd, cut)
    if (!s.turnActive) armFollowUp(s, profile)
}

/** Emit a terminal error+result+done for a turn that never ran (a visibility refusal, a lost
 *  server connection, …) and dispatch whatever's queued next — the four-frame tail every
 *  early-refusal path needs. */
function refuseTurn(
    s: OpencodeSession,
    message: string,
    code: 'error' | 'visibility-refused' = 'error',
): void {
    s.turnActive = true
    s.aborting = false
    emit(s, {
        type: 'error',
        code,
        ...(code === 'visibility-refused' ? { binary: 'opencode' } : {}),
        message,
    })
    emit(s, { type: 'result', isError: true, numTurns: 1, costUsd: null })
    emit(s, { type: 'done' })
    s.turnActive = false
    s.pendingPermissions.clear()
    s.prompts?.clear()
    s.lastActivityAt = Date.now()
    const next = s.queue.shift()
    if (next) void runTurn(s, next.text, next.images)
}

/** End a turn the user stopped before anything was sent: a not-error result, one `done`, and the
 *  next queued message runs. The stop flag is spent. */
function endStoppedTurn(s: OpencodeSession): void {
    s.aborting = false
    emit(s, { type: 'result', isError: false, numTurns: 1, costUsd: null })
    emit(s, { type: 'done' })
    s.turnActive = false
    s.lastActivityAt = Date.now()
    const next = s.queue.shift()
    if (next) void runTurn(s, next.text, next.images)
}

/** Spawn one `opencode run --format json` for this turn and stream its events as ChatFrames (RUN
 *  mode — the fallback path for an opencode that cannot `serve`; a vault that hides files gets its own
 *  confined `serve` first — see this file's top-of-file VISIBILITY GATE note). */
async function runTurnLegacy(
    s: OpencodeSession,
    text: string,
    retried = false,
): Promise<void> {
    s.turnActive = true
    s.lastActivityAt = Date.now()

    // Visibility gate, recomputed FRESH every turn — never cached. Run mode's one-subprocess-per-turn
    // shape means a vault edit (a note just marked hidden, or un-marked) takes effect on the very next
    // turn with nothing to invalidate, unlike Claude's spawn-fixed managedSettings (which needs an
    // explicit respawn — see docs/vault/visibility.md's "Mid-session change" table). This also covers
    // a session whose MODE was locked to "run" for an unrelated reason (an old opencode with no
    // `serve` support) at a point when the vault had nothing restricted yet.
    const confinement = await resolveConfinement(
        'opencode',
        s.cwd,
        s.bin,
        opencodeSpawnEnv(s.cwd, s.spawnEnv),
    )
    // A chat closed while the check ran has nobody to report to, and sends nothing.
    if (sessions.get(s.id) !== s) return
    if (confinement.kind === 'refused')
        return refuseTurn(s, confinement.message, 'visibility-refused')
    s.confinement = confinement

    // opencode's local sqlite rejects concurrent openers at cold start ("database is locked" —
    // observed live when a session-open discovery fetch and the first turn's run spawned together).
    // Await the shared open-info chain before spawning so the first turn never races it; afterwards
    // the caches make this a no-op. (Also required here: the command registry below and the Zen
    // free-rotation roster both come off these caches.)
    if (openInfoInFlight) await openInfoInFlight.catch(() => null)
    const state = newOpencodeTurnState()
    // A leading `/name` matching a KNOWN opencode command runs as `--command name <args>` —
    // opencode's non-interactive command invocation (the composer autocompletes these off the
    // manifest; RE-FIX #90). Anything else is an ordinary prompt.
    const slash = parseOpencodeRunCommand(
        text,
        (commandsCache ?? []).map(c => c.name),
    )
    // The virtual "Zen Free (rotating)" model resolves to a REAL free Zen model per turn —
    // round-robin over the currently-free roster; an empty roster omits `-m` (opencode's default).
    const model =
        s.model === ZEN_FREE_ROTATE_ID
            ? pickZenFreeModel(zenFreeModelIds(modelsCache ?? []), s.turnCount)
            : s.model
    if (!retried) s.turnCount += 1
    const sessionBefore = s.sessionId
    // Run mode injects no Bismuth text, so the window decides only the opencode profile.
    s.tier = chooseTier(s, model, { head: [], brain: '', recall: '' }, text)
    const compact = tierProfile(s.tier) === 'compact'
    const major = await opencodeMajor(s.bin)
    if (sessions.get(s.id) !== s) return
    // A wrapped `run` of an opencode 2 needs `--standalone` to keep its tools inside the wrapper;
    // without a known version that cannot be told, so nothing is sent.
    if (confinement.kind === 'wrapped' && major === null)
        return refuseTurn(
            s,
            "Bismuth couldn't tell which opencode is installed, so nothing was sent.",
            'visibility-refused',
        )
    // opencode 2 shell-quotes a message argument that contains whitespace before sending it, so the
    // model would read `"fix the bug"` with literal quotes; stdin reaches it verbatim.
    const viaStdin = usesBackgroundService(major) && !slash
    const cliArgs = opencodeCliArgs(major, [
        'run',
        '--format',
        'json',
        // Non-interactive runs can't answer permission prompts — auto-approve anything not explicitly
        // denied by the user's own opencode config (the same posture as the app's Claude default,
        // bypassPermissions). Their config's explicit denies still win.
        '--auto',
        ...(s.sessionId ? ['-s', s.sessionId] : []),
        ...(model ? ['-m', model] : []),
        ...(s.agent ? ['--agent', s.agent] : []),
        ...(slash
            ? ['--command', slash.command, ...(slash.args ? [slash.args] : [])]
            : viaStdin
              ? []
              : [text]),
    ])
    if (!cliArgs)
        return refuseTurn(
            s,
            'This opencode version cannot run a command from a chat turn.',
            'error',
        )
    // Stop pressed during the awaits above: the turn ends before the process starts.
    if (s.aborting) return endStoppedTurn(s)
    let proc: ReturnType<typeof Bun.spawn>
    try {
        // Inside the try: it refuses a message a Windows shim cannot be handed safely.
        const started = agentSpawn(s.bin, cliArgs)
        // Wrapped only when the vault hides something; an open vault's argv is unchanged.
        const wrappedArgs = confineArgv(started.cmd, confinement)
        proc = Bun.spawn(wrappedArgs, {
            ...started.options,
            cwd: s.cwd,
            stdin: viaStdin ? new Blob([text]) : 'ignore',
            stdout: 'pipe',
            stderr: 'pipe',
            env: opencodeSpawnEnv(
                s.cwd,
                compact
                    ? configEnv({ ...s.configInput, profile: 'compact' })?.env
                    : s.spawnEnv,
            ),
        })
    } catch (e) {
        emit(s, { type: 'error', code: 'spawn', message: (e as Error).message })
        emit(s, { type: 'result', isError: true, numTurns: 1, costUsd: null })
        emit(s, { type: 'done' })
        s.aborting = false
        s.turnActive = false
        s.lastActivityAt = Date.now()
        const next = s.queue.shift()
        if (next) void runTurn(s, next.text, next.images)
        return
    }
    s.proc = proc

    // Collect stderr in parallel (small: progress/banner lines) for the non-zero-exit error message.
    const stderrPromise = new Response(proc.stderr as ReadableStream)
        .text()
        .catch(() => '')

    // NDJSON pump: buffer stdout chunks, translate each complete line's event into frames.
    let sawErrorFrame = false
    // An overflow of the loaded window on the default profile is held back: it is retried once on
    // the compact profile after the process exits, and nothing of the failed attempt shows.
    let heldOverflow = false
    let anyFrame = false
    try {
        const decoder = new TextDecoder()
        let pending = ''
        for await (const chunk of proc.stdout as ReadableStream<Uint8Array>) {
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
                const before = state.sessionId
                for (const frame of translateOpencodeEvent(ev, state)) {
                    if (frame.type === 'error') {
                        if (isContextOverflow(frame.message)) {
                            if (!compact && !anyFrame) {
                                heldOverflow = true
                                continue
                            }
                            sawErrorFrame = true
                            emit(s, {
                                ...frame,
                                message: overflowText(s.cwd, model, frame.message),
                            })
                            continue
                        }
                        sawErrorFrame = true
                    } else anyFrame = true
                    emit(s, frame)
                }
                // The durable opencode session id, the moment it's first learned — the client persists it
                // (chatSessionStore) so a reopened tab resumes THIS conversation.
                if (
                    state.sessionId &&
                    state.sessionId !== before &&
                    state.sessionId !== s.sessionId
                ) {
                    s.sessionId = state.sessionId
                    emit(s, {
                        type: 'session',
                        sessionId: state.sessionId,
                        origin: 'user',
                    }) // never the daemon's — see emitOpenFrames
                }
            }
        }
    } catch {
        /* stream torn down mid-read (kill/abort) — the exit handler below reports the outcome */
    }

    const exitCode = await proc.exited.catch(() => 1)
    const stderr = await stderrPromise
    const wasAborting = s.aborting
    s.aborting = false
    s.proc = null

    // The session may have been closed (closeChat) while this turn ran — nothing left to report to.
    if (sessions.get(s.id) !== s) return

    if (heldOverflow && !wasAborting) {
        compactModels.add(compactKey(s.cwd, model))
        // `run` has no revert, so a retry with `-s` would leave the failed attempt's prompt in the
        // session beside the retry's (two user messages), and its history would push the compact
        // run over its own window. When the failed attempt started the session, the retry starts a
        // new one instead (announced by its `session` frame) and the failed one is deleted.
        if (!sessionBefore && s.sessionId) {
            const failed = s.sessionId
            s.sessionId = null
            await runCliText(s.bin, s.cwd, ['session', 'delete', failed]).catch(
                () => '',
            )
            if (sessions.get(s.id) !== s) return
        }
        return runTurnLegacy(s, text, true)
    }

    // `sandbox_apply` failing (exit 71) means the OS gate never actually engaged for this turn —
    // ALWAYS a refusal to surface plainly, never an ordinary CLI failure to fold into the generic
    // stderr-tail message below (agentBackends/sandboxWrapper.ts's isSandboxApplyFailure/P4). Only
    // meaningful when this turn WAS wrapped.
    const sandboxApplyFailed =
        confinement.kind === 'wrapped' && isSandboxApplyFailure(exitCode)
    const failed = (exitCode !== 0 && !wasAborting) || sandboxApplyFailed
    if (failed && !sawErrorFrame) {
        const message = sandboxApplyFailed
            ? 'This vault hides files from AI sessions, and macOS could not start the sandbox that keeps opencode away from them, so opencode was not started.'
            : stderr.trim().split('\n').slice(-3).join('\n').trim() ||
              `opencode exited with code ${exitCode}`
        emit(
            s,
            sandboxApplyFailed
                ? { type: 'error', code: 'visibility-refused', binary: 'opencode', message }
                : { type: 'error', code: 'error', message },
        )
    }
    // A run that streamed an error event still EXITS 0 (verified live: an API 401 → error event,
    // exit code 0) — the result must report the failure either way or the footer shows a clean turn.
    emit(s, {
        type: 'result',
        isError: failed || sawErrorFrame,
        numTurns: 1,
        costUsd: state.costUsd,
    })
    emit(s, { type: 'done' })
    // Name the tab off the first prompt (opencode's own session titling is async + truncated-prompt
    // based anyway) — latched once, like chat.ts maybeEmitTitle.
    emitPromptTitle(s, text)
    s.turnActive = false
    s.pendingPermissions.clear()
    s.prompts?.clear()
    s.lastActivityAt = Date.now()

    // Dispatch the next staged turn, if any (the exit handler is the serialization point).
    const next = s.queue.shift()
    if (next) void runTurn(s, next.text, next.images)
}

/** Dispatch one turn on whichever mode this session settled on at creation. A SERVER-mode session
 *  whose shared server has since crashed (rare — see opencodeServer.ts's watchExit) reports a clean
 *  error rather than silently spawning a run-mode subprocess mid-session (the two modes have
 *  different opencode session-id semantics; switching underneath a live chat would be surprising).
 *
 *  The vault's confinement is resolved again here, so a note hidden or shown since the last turn
 *  moves the turn onto the server that enforces the new set. */
async function runTurn(
    s: OpencodeSession,
    text: string,
    images?: ChatImage[],
): Promise<void> {
    recordUserMessage(s, text, images)
    // The turn is active from here: the awaits below (the model pick, the hidden-set check, a server
    // start) can take seconds, and a message sent or a Stop pressed in that time must find a turn.
    s.turnActive = true
    s.lastActivityAt = Date.now()
    while (s.pendingPick) await s.pendingPick
    if (s.mode === 'run') return runTurnLegacy(s, text)

    // The hidden set is read again every turn: a file hidden or shown since the last one is a new
    // confinement key, so the turn goes to (and, if need be, starts) the server enforcing it.
    const confinement = await resolveConfinement(
        'opencode',
        s.cwd,
        s.bin,
        serverConfinementEnv(configEnv(s.configInput)),
    )
    if (sessions.get(s.id) !== s) return
    if (confinement.kind === 'refused')
        return refuseTurn(s, confinement.message, 'visibility-refused')
    // Work the old server still runs for this session (a background subagent) would otherwise go
    // on under the old hidden set, able to read what the new one hides.
    if (confinementKey(confinement) !== confinementKey(s.confinement))
        await stopWorkOnOldServer(s)
    if (sessions.get(s.id) !== s) return
    s.confinement = confinement

    const server = await ensureOpencodeServer(
        s.bin,
        undefined,
        'default',
        confinement,
        configEnv(s.configInput),
        s.cwd,
    ).catch(() => null)
    if (sessions.get(s.id) !== s) return
    if (!server) return refuseTurn(s, 'Lost connection to the opencode server.')
    // Stop pressed while the server was starting: the turn ends before anything is sent.
    if (s.aborting) return endStoppedTurn(s)
    return server.version === 2
        ? runTurnServerV2(s, text, images, server)
        : runTurnServer(s, text, images, server)
}

/** Interrupt this session and its background subagents on the server of its previous hidden set (both
 *  profiles), and mark their rows failed. A slot that is gone has nothing left to stop. */
export async function stopWorkOnOldServer(
    s: Pick<
        OpencodeSession,
        | 'sessionId'
        | 'bgSubagents'
        | 'followUpOff'
        | 'confinement'
        | 'cwd'
        | 'reportDue'
        | 'sink'
        | 'log'
        | 'buffer'
        | 'detached'
        | 'turnActive'
    >,
): Promise<void> {
    const ids = [s.sessionId, ...s.bgSubagents.keys()].filter(
        (id): id is string => !!id,
    )
    s.followUpOff?.()
    s.followUpOff = null
    for (const profile of ['default', 'compact'] as const) {
        const old = await liveOpencodeServer(profile, s.confinement, s.cwd)
        if (!old) continue
        await Promise.all(
            ids.map(id =>
                (old.version === 2
                    ? old.client.interrupt(id)
                    : old.client.session.abort({
                          path: { id },
                          query: { directory: s.cwd },
                      })
                ).catch(() => {}),
            ),
        )
    }
    for (const row of s.bgSubagents.values())
        emit(s, { type: 'subagent', ...row, status: 'failed' })
    s.bgSubagents.clear()
    s.reportDue = false
}

/** Queue-or-run gate: a message waits while the session opens and while a turn runs. */
function dispatchTurn(
    s: OpencodeSession,
    text: string,
    images?: ChatImage[],
): void {
    // How the session runs is not settled yet: runOpening comes back here with what waited.
    if (s.opening) {
        s.turnActive = true
        s.queue.push({ text, images })
        return
    }
    if (images?.length && s.mode !== 'server') {
        emit(s, {
            type: 'error',
            code: 'error',
            message:
                "Image attachments need the opencode server mode, which isn't available for this session — remove the image or switch the provider to Claude Code.",
        })
        return
    }
    if (s.turnActive) {
        s.queue.push({ text, images })
        return
    }
    void runTurn(s, text, images)
}

/** Send a user turn — creates the session on first use (mirrors chat.ts sendMessage). Images ride
 *  `FilePartInput` parts in server mode; run mode still has no attachment flag (see dispatchTurn). */
export function sendMessage(
    chatId: string,
    text: string,
    cwd: string,
    sink: ChatSink,
    images?: ChatImage[],
    memoryDir?: string,
    _messageId?: string,
    permissionMode?: string,
): void {
    const s =
        sessions.get(chatId) ??
        startSession(chatId, cwd, sink, undefined, memoryDir, permissionMode)
    if (!s) return // the no-opencode error is already sent
    reattachSessionSink(s, sink)
    s.cwd = cwd
    dispatchTurn(s, text, images)
}

/** Eagerly open a session (chat WS `open`) so the header's manifest + models land before the
 *  first message — the opencode twin of chat.ts openSession. An open that finds the chat still
 *  opening joins it, and the frames go to the newer sink. */
export function openSession(
    chatId: string,
    cwd: string,
    sink: ChatSink,
    memoryDir?: string,
    permissionMode?: string,
): void {
    const s = sessions.get(chatId)
    if (!s)
        startSession(chatId, cwd, sink, undefined, memoryDir, permissionMode)
    else if (s.opening) reattachSessionSink(s, sink)
}

/** Bind this chat to an EXISTING opencode session (ses_…): the next turn continues it with full
 *  context. History replay is served separately over HTTP (sessionHistoryFrames below), mirroring
 *  the Claude resume flow. A reconnect repeats the resume of the conversation being opened, so that
 *  one joins it; any other resume is the user moving the chat to another conversation, so it closes
 *  what the chat had, a session still opening and its waiting messages included. */
export function resumeSession(
    chatId: string,
    sessionId: string,
    cwd: string,
    sink: ChatSink,
    memoryDir?: string,
    permissionMode?: string,
): void {
    const s = sessions.get(chatId)
    if (s?.opening && s.sessionId === sessionId)
        return reattachSessionSink(s, sink)
    if (s) closeChat(chatId)
    startSession(chatId, cwd, sink, sessionId, memoryDir, permissionMode)
}

/** Replay a past opencode session as ChatFrames. Prefers the shared server's typed
 *  `GET /session/{id}/message` (verified live to carry the same per-message `{info:{role},parts}`
 *  shape `opencode export`'s JSON does); falls back to `opencode export` (stdout JSON) when no
 *  server is available — both read the SAME on-disk session store, so a session created under one
 *  mode replays fine under the other. Tolerant: any failure yields []. */
export async function sessionHistoryFrames(
    sessionId: string,
    cwd: string,
): Promise<ChatFrame[]> {
    const bin = whichBinary('opencode')
    if (!bin || !/^[\w-]+$/.test(sessionId)) return []
    const server = await opencodeServerForVault(bin, cwd)
    if (server?.version === 2) {
        try {
            return translateOpencodeSessionMessages(
                await server.client.messages(sessionId),
            )
        } catch {
            /* fall through to the CLI export fallback below */
        }
    } else if (server) {
        try {
            const res = await server.client.session.messages({
                path: { id: sessionId },
                query: { directory: cwd },
            })
            if (res.data) return translateOpencodeSessionMessages(res.data)
        } catch {
            /* fall through to the CLI export fallback below */
        }
    }
    try {
        const confinement = await resolveConfinement('opencode', cwd, bin, opencodeSpawnEnv(cwd))
        if (confinement.kind === 'refused') return []
        const argv = opencodeCliArgs(await opencodeMajor(bin), [
            'export',
            sessionId,
        ])
        if (!argv) return []
        const started = agentSpawn(bin, argv)
        const proc = Bun.spawn(confineArgv(started.cmd, confinement), {
            ...started.options,
            cwd,
            stdout: 'pipe',
            stderr: 'ignore',
            env: opencodeSpawnEnv(cwd),
        })
        const out = await new Response(proc.stdout as ReadableStream).text()
        await proc.exited
        const json = JSON.parse(out) as unknown
        return translateOpencodeExport(json).frames
    } catch {
        return []
    }
}

/** Interrupt the in-flight turn. Run mode kills the child; server mode calls the server's own
 *  `session.abort()` (verified live: the blocked `session.prompt()` call then resolves with
 *  `info.error.name === "MessageAbortedError"` rather than hanging or rejecting). */
export function abortTurn(chatId: string): void {
    const s = sessions.get(chatId)
    if (!s) return
    if (s.opening) {
        // The turn is a message waiting for the session: it ends here, and the opening goes on.
        const waiting = s.queue[0]
        if (!waiting) return
        s.queue = []
        recordUserMessage(s, waiting.text, waiting.images)
        return endStoppedTurn(s)
    }
    if (s.mode === 'run') {
        if (!s.proc) {
            // No process yet (the check or the version lookup is still running): the turn stops
            // before it spawns.
            if (s.turnActive) {
                s.aborting = true
                s.queue = []
            }
            return
        }
        s.aborting = true
        s.queue = []
        try {
            s.proc.kill()
        } catch {
            /* already exited */
        }
        return
    }
    if (!s.turnActive || !s.sessionId) return
    s.aborting = true
    s.queue = []
    // A card left open by the stopped turn must not hold the next turn's silence timer.
    s.pendingPermissions.clear()
    s.prompts?.clear()
    void ensureOpencodeServer(
        s.bin,
        undefined,
        s.turnProfile ?? 'default',
        s.confinement,
        undefined,
        s.cwd,
    )
        .then(async server => {
            if (server?.version === 2)
                await server.client.interrupt(s.sessionId as string)
            else
                await server?.client.session.abort({
                    path: { id: s.sessionId as string },
                    query: { directory: s.cwd },
                })
        })
        .catch(() => {
            /* best-effort — a turn that never settles is still reported by the awaited call's own catch */
        })
}

/** Answer a `permission` frame (server mode only — run mode never raises one). Maps allow/deny/always
 *  onto the server's own once/reject/always response, verified live for both allow ("once") and
 *  deny ("reject"). */
export function respondPermission(
    chatId: string,
    id: string,
    behavior: 'allow' | 'deny',
    always?: boolean,
): void {
    const s = sessions.get(chatId)
    if (
        !s ||
        s.mode !== 'server' ||
        !s.sessionId ||
        !s.pendingPermissions.has(id)
    )
        return
    s.pendingPermissions.delete(id)
    settlePrompt(s, id)
    sendPermissionReply(s, id, opencodePermissionResponse(behavior, always))
}

/** The permission modes a chat can be in (ChatManifest.permissionMode). */
const PERMISSION_MODES = new Set([
    'default',
    'plan',
    'acceptEdits',
    'bypassPermissions',
])

/** The tools opencode asks about before it changes a file. */
const EDIT_TOOLS = new Set(['edit', 'write', 'patch', 'apply_patch', 'multiedit'])

/** How a chat in `mode` answers an opencode permission ask by itself: `bypassPermissions` allows
 *  every ask, `acceptEdits` allows file edits. Null (every other mode and tool) shows the ask as a
 *  card. The shared server's config asks before every edit, so the mode is applied here per chat
 *  rather than by replacing the server every chat shares. */
export function opencodeAutoPermission(
    mode: string | undefined,
    toolName: string,
): 'once' | null {
    if (mode === 'bypassPermissions') return 'once'
    if (mode === 'acceptEdits' && EDIT_TOOLS.has(toolName.toLowerCase()))
        return 'once'
    return null
}

/** The chat's permission mode for future asks; an unknown mode is ignored. */
export function setPermissionMode(chatId: string, mode: string): void {
    const s = sessionForPick(chatId, 'mode', () => setPermissionMode(chatId, mode))
    if (!s || !PERMISSION_MODES.has(mode)) return
    s.permissionMode = mode === 'default' ? undefined : mode
    emit(s, manifestFrame(s))
}

/** Answer an ask the chat's mode allows, once per id. True when it was answered here. */
function autoAnswered(
    s: OpencodeSession,
    asked: { id: string; toolName: string },
): boolean {
    const response = opencodeAutoPermission(s.permissionMode, asked.toolName)
    if (!response) return false
    if (!s.autoAnswered.has(asked.id)) {
        s.autoAnswered.add(asked.id)
        sendPermissionReply(s, asked.id, response)
    }
    return true
}

/** Send a permission answer to the server the turn runs on. */
function sendPermissionReply(
    s: OpencodeSession,
    id: string,
    response: 'once' | 'always' | 'reject',
): void {
    void ensureOpencodeServer(
        s.bin,
        undefined,
        s.turnProfile ?? 'default',
        s.confinement,
        undefined,
        s.cwd,
    )
        .then(async server => {
            if (server?.version === 2)
                await server.client.replyPermission(
                    s.sessionId as string,
                    id,
                    response,
                )
            else
                await server?.client.postSessionIdPermissionsPermissionId({
                    path: { id: s.sessionId as string, permissionID: id },
                    query: { directory: s.cwd },
                    body: { response },
                })
        })
        .catch(() => {
            /* best-effort — the pending ask just stays parked client-side if this fails */
        })
}

/** Switch the model for FUTURE turns (each run passes it along). opencode model ids are
 *  `provider/model`; anything else (e.g. a Claude model id from a stale localStorage key) is
 *  ignored rather than poisoning the next run. The virtual `ZEN_FREE_ROTATE_ID`
 *  (`bismuth/zen-free-rotate`) shares the shape, passes here, and is resolved to a real free Zen
 *  model per turn in runTurnServer/runTurnLegacy — it never reaches the CLI/server as-is. */
/** The reasoning-effort level for FUTURE turns. Only opencode 2 models list levels (as variants),
 *  and a level the turn's model does not list is left out (opencodeV2TurnModel), so a stale or
 *  foreign value never reaches opencode. */
export function setEffort(chatId: string, effort: string): void {
    const s = sessionForPick(chatId, 'effort', () => setEffort(chatId, effort))
    if (!s) return
    s.effort = /^[\w-]{1,32}$/.test(effort) ? effort : undefined
}

/** Run `apply` once the model and agent lists are known: now, or when the fetch in flight settles, after
 *  a pick that already waits. */
function whenListed(s: OpencodeSession, apply: () => void): void {
    const loading = refreshInFlight ?? (openInfoPending ? openInfoInFlight : null)
    if (!loading && !s.pendingPick) return apply()
    const before = s.pendingPick
    const pick = Promise.resolve(loading)
        .catch(() => {})
        .then(() => (openInfoPending ? openInfoInFlight : null))
        .catch(() => {})
        .then(() => before)
        .then(() => {
            if (s.pendingPick === pick) s.pendingPick = undefined
            if (sessions.get(s.id) === s) apply()
        })
    s.pendingPick = pick
}

/** Select the chat's model. A pick the chat cannot run (an id the model list lacks, or a cloud id
 *  while the local model pins the chat) is refused with a `model-refused` frame naming the model the
 *  session keeps. A pick that arrives while the model list is still loading waits for it. */
export function setModel(chatId: string, model: string): void {
    const s = sessionForPick(chatId, 'model', () => setModel(chatId, model))
    if (!s) return
    whenListed(s, () => {
        const listed = modelsCache ?? []
        const known =
            model === ZEN_FREE_ROTATE_ID ||
            listed.length === 0 ||
            listed.some(m => m.value === model)
        if (known && acceptsModelPick(s.localEnv, model)) s.model = model
        else emit(s, { type: 'model-refused', model, current: s.model ?? '' })
    })
}

/** Select the chat's primary agent (opencode's build, plan, or the user's own). A name the server
 *  does not list as a primary is ignored; the session switches before its next turn, and only when
 *  the agent changed. */
export function setAgent(chatId: string, agent: string): void {
    const s = sessionForPick(chatId, 'agent', () => setAgent(chatId, agent))
    if (!s || !/^[\w.:-]{1,64}$/.test(agent)) return
    const listed = () =>
        s.mode !== 'server' || !!agentsCache?.some(a => a.value === agent)
    // The agents are known before the models, and a pick of one needs no more than that.
    if (listed() && !s.pendingPick) s.agent = agent
    else
        whenListed(s, () => {
            if (listed()) s.agent = agent
        })
}

/** Whether `setModel` takes `model`. The id is `provider/model`, and the model part may itself hold
 *  `/` (LM Studio's `local/qwen/qwen3-coder-30b`) — the first `/` is the provider split. While the
 *  vault's local model is on (`localEnv` set) the chat is PINNED to the local server: the app re-applies
 *  the last pick on a fresh chat, and a remembered cloud id would otherwise run it on the cloud account. */
export function acceptsModelPick(
    localEnv: Record<string, string> | null,
    model: string,
): boolean {
    if (!/^[\w.-]+\/[\w.:/@-]+$/.test(model)) return false
    if (localEnv && !model.startsWith(`${LOCAL_PROVIDER_ID}/`)) return false
    return true
}

export function closeChat(chatId: string): void {
    earlyPicks.delete(chatId)
    const s = sessions.get(chatId)
    if (!s) return
    sessions.delete(chatId)
    endChatToolWrites(s)
    if (s.closeTimer) clearTimeout(s.closeTimer)
    s.followUpOff?.()
    s.followUpOff = null
    s.queue = []
    s.pendingPermissions.clear()
    s.prompts?.clear()
    const proc = s.proc
    if (proc) {
        try {
            proc.kill()
        } catch {
            /* already exited */
        }
    }
    // Server-mode sessions have no local process to kill — the shared server outlives every chat.
    // A closed chat keeps its opencode session so it stays resumable (opencode export /
    // GET /session/{id}/message both still work after this call) — except a private
    // conversation, which is erased from opencode's store (setPrivate). One still opening is undone
    // by runOpening, once it knows what it made.
    if (s.private && !s.opening) void erasePrivateSession(s, proc)
}

/** The chat's private toggle: when on at close, the session is erased from opencode's store. */
export function setPrivate(chatId: string, on: boolean): void {
    const s = sessions.get(chatId)
    if (s) s.private = on
}

/** Delete a private chat's session from opencode's store: through the shared server in server mode,
 *  else `opencode session delete`. A run-mode child is awaited first so it cannot write after the
 *  delete. Best-effort and silent, like every teardown step. */
export async function erasePrivateSession(
    s: Pick<OpencodeSession, 'sessionId' | 'mode' | 'bin' | 'cwd'> &
        Partial<Pick<OpencodeSession, 'confinement' | 'configInput'>>,
    proc: { exited: Promise<unknown> } | null,
    deps: {
        server?: () => Promise<
            | OpencodeServerHandle
            | {
                  version?: 1
                  client: {
                      session: { delete: (o: unknown) => Promise<unknown> }
                  }
              }
            | {
                  version: 2
                  client: { deleteSession: (id: string) => Promise<void> }
              }
            | null
        >
        cli?: (bin: string, cwd: string, args: string[]) => Promise<unknown>
    } = {},
): Promise<void> {
    await proc?.exited.catch(() => {})
    const id = s.sessionId
    if (!id) return
    if (s.mode === 'server') {
        const server = await (
            deps.server ??
            (() =>
                ensureOpencodeServer(
                    s.bin,
                    undefined,
                    'default',
                    s.confinement,
                    s.configInput ? configEnv(s.configInput) : undefined,
                    s.cwd,
                ))
        )().catch(() => null)
        if (server) {
            try {
                if (server.version === 2) await server.client.deleteSession(id)
                else
                    await server.client.session.delete({
                        path: { id },
                        query: { directory: s.cwd },
                    })
                return
            } catch {
                /* fall through to the CLI */
            }
        }
    }
    await (deps.cli ?? runCliText)(s.bin, s.cwd, [
        'session',
        'delete',
        id,
    ]).catch(() => {})
}

export function scheduleClose(chatId: string, ms: number): void {
    const s = sessions.get(chatId)
    if (!s) return
    scheduleSessionClose(s, ms, () => closeChat(chatId))
}

/** Re-point a live session's sink at a reconnected socket, flushing frames buffered while
 *  detached; a between-turns rebind pushes a synthetic `done` so a terminating frame lost to the
 *  dead socket can't wedge the streaming state. Mirrors chat.ts. */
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
    if (!s) return false
    return detachSessionSink(s, sink)
}

// Kill any in-flight RUN-mode opencode children on backend shutdown (mirrors chat.ts/terminal.ts).
// The shared SERVER process's own teardown lives in ./opencodeServer.ts (its own process.on("exit")
// hook) — kept separate since the server outlives any single chat/session this file manages.
let shuttingDown = false
function shutdownAll(): void {
    if (shuttingDown) return
    shuttingDown = true
    for (const id of Array.from(sessions.keys())) closeChat(id)
}
process.on('exit', shutdownAll)

/** Close every chat, stop every `opencode serve` and forget all learned state (limits, windows,
 *  model and agent lists, compact picks), so the next open starts as a fresh process would. Tests
 *  that run several opencode files in one `bun test` process call it in `afterAll`. */
export function resetOpencode(): void {
    for (const id of Array.from(sessions.keys())) closeChat(id)
    sessions.clear()
    earlyPicks.clear()
    stopAllOpencodeServers()
    dropOpenInfo()
    commandsCache = null
    openInfoKey = null
    openInfoServer = null
    refreshInFlight = null
    openChain = Promise.resolve()
    mcpMemoryDirs.clear()
    vaultKnown.clear()
    liveInputs.clear()
    mcpLaunch = installedMcpLaunch
    compactModels.clear()
    delete observedBases.default
    delete observedBases.compact
}
