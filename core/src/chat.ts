import { endChatToolWrites } from './chat/chatToolWrites'
import { randomUUID } from 'node:crypto'
import { lstatSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import {
    getSessionInfo,
    type Query,
    type SDKMessage,
} from '@anthropic-ai/claude-agent-sdk'
import { whichClaude } from './claudeWhich'
import {
    forgetSessionModel,
    loadSessionModel,
    saveSessionModel,
} from './chatModelStore'
import {
    eraseClaudeSession,
    privateChats,
} from './chatProviders/privateErase'
import { markPrivateChat, togglePrivateMark, unmarkErasedChat } from './privateChatMarks'
import {
    buildDenyPaths,
    withOtherVaults,
    changedElsewhere,
    isDeniedPath,
    isVisibleToChannel,
    noSandboxRefusal,
    resolveFolderVisibility,
    unnamedRefusal,
    type DenyEntry,
    type Visibility,
} from './visibility'
import { readDaemonSessionIds } from './daemon'
import { nameFoldFor } from './diskNames'
import { trashName } from './files'
import { readFolderVisibilitySync } from './folderVisibility'
import {
    localUnreachableMessage,
    resolveLocalSpawn,
} from './agentBackends/localModelProbe'
import { turnHold } from './agentBackends/confinement'
import { retryFrameOf } from './chatProviders/claudeBudget'
import { chatLineRefNoteFor } from './chatLineRefNote'
import {
    detachSessionSink,
    emit,
    reattachSessionSink,
    recordUserMessage,
    seedLog,
    liveTranscript,
    rebindSessionSink,
    type LiveTranscript,
    type SessionSink,
    scheduleSessionClose,
    settlePrompt,
} from './chatProviders/sessionSink'
import { STOP_NOTICE, planStop } from './chatSoftStop'
import {
    fromSubagent,
    newSubagentRoster,
    observeSubagentFrame,
} from './chatSubagentRoster'
import { newBackgroundWork } from './chatBackgroundWork'
import {
    type ChatFrame,
    type ChatManifest,
    type ChatSink,
    type ChatImage,
    buildAskUserQuestionAnswer,
} from './chat/frames'
import {
    makeInputQueue,
    type ChatSession,
    sessions,
    inFlightCreates,
} from './chat/registry'
import {
    sessionModelFromMessages,
    translateSdkMessage,
    unstreamedAssistantFrames,
    isMcpCommand,
    commandMetaFrom,
    withLocalSlashCommands,
    formatMcpStatus,
    streamEventFrame,
} from './chat/translate'
import { readSessionMessages, resolveChatOrigin } from './chat/history'
import { spawnChatQuery } from './chat/spawn'

export { buildChatSandboxOption } from './chat/spawn'
export {
    ASK_USER_QUESTION_TOOL,
    extractAskUserQuestions,
    buildAskUserQuestionAnswer,
    makeUserMessage,
} from './chat/frames'
export type {
    ChatModelGroup,
    ChatAgentOption,
    ChatManifest,
    ChatFrame,
    ChatSink,
    ChatImage,
    ChatQuestionOption,
    ChatQuestion,
    AskUserQuestionAnswer,
} from './chat/frames'
export {
    stripEditorContext,
    sessionModelFromMessages,
    unstreamedAssistantFrames,
    isMcpCommand,
    LOCAL_SLASH_COMMANDS,
    commandMetaFrom,
    withLocalSlashCommands,
    formatMcpStatus,
} from './chat/translate'
export type { CommandMeta, ChatMcpServerSummary } from './chat/translate'
export {
    CHAT_SCOPES,
    DEFAULT_CHAT_SCOPE,
    parseChatScope,
    resolveChatOrigin,
    filterSessionsByScope,
    listChatSessions,
    listChatSessionIdsInScope,
    sessionHistoryFrames,
    chatSnippet,
    matchChatSession,
    searchChatSessions,
    warmChatSearch,
} from './chat/history'
export type {
    ChatOrigin,
    ChatScope,
    ChatSearchHit,
    ChatSearchDoc,
} from './chat/history'
export {
    claudeChatSystemPrompt,
    claudeSmallWindowSystemPrompt,
} from './chat/systemPrompt'
export { extractEditorContextPaths } from './chat/editorContextPaths'

/**
 * Visual Claude Code driver for the in-app chat surface. Each chat is ONE long-lived Agent-SDK
 * query() session that drives the USER'S OWN `claude` binary (whichClaude()) with their
 * machine-login auth — never an API call, because this app has no API key by design.
 *
 * The whole UI is fed by the SDK + each turn's `init` manifest: commands, tools, model, mcp
 * servers, and permission mode all come off the wire, so new Claude Code features show up with
 * zero code changes here — nothing is hardcoded. SDK messages are translated into the ChatFrame
 * union below and pushed to a sink (the chat WebSocket); the client renders them in order and
 * answers permission prompts inline (just like the Claude Code TUI).
 *
 * Lifecycle mirrors core/src/terminal.ts: a registry of sessions keyed by a client chat id, each
 * spawning the user's CLI, all torn down on process exit so headless `claude` runs don't outlive
 * a backend restart.
 */

/** Generate a fresh chat id (used by the server on upgrade). */
export function newChatId(): string {
    return randomUUID()
}


/**
 * Answer "/mcp" LOCALLY from the SDK's own control-plane (Query.mcpServerStatus(), the same call
 * emitInitManifest already makes for the header's connected/total count) instead of forwarding the
 * text into the input queue — see isMcpCommand for why. Between turns it emits the SAME frame shape a
 * normal turn produces (assistant-text, then result, then done) so the client's streaming/turn-end
 * handling (including the mid-turn queued-message dispatch, which fires on `done`) needs no special
 * case. While a turn runs it prints the status only: that turn's own result ends it.
 * Deliberately bypasses the real input queue/session transcript: this is introspection of already-
 * live session state, not a conversational turn, so context-usage/title are left untouched
 * and a replay from the CLI's own store won't show it; the live transcript log does, for a reload.
 */
async function answerMcpCommand(
    session: ChatSession,
    command: string,
    messageId?: string,
): Promise<void> {
    // Its reply is logged like any turn's, so a reload shows the question above it.
    recordUserMessage(session, command, undefined, messageId)
    let text: string
    try {
        const servers = await session.q.mcpServerStatus()
        text = formatMcpStatus(
            servers.map(s => ({
                name: s.name,
                status: s.status,
                toolCount: s.tools?.length,
            })),
        )
    } catch (e) {
        text = `Couldn't read MCP server status: ${(e as Error).message}`
    }
    // Read after the wait: a turn may have started or ended during it.
    const midTurn = session.turnActive
    if (messageId) emit(session, { type: 'delivered', ids: [messageId] })
    // Blank lines keep the status apart from the running reply's text.
    emit(session, {
        type: 'assistant-text',
        text: midTurn ? `\n\n${text}\n\n` : text,
    })
    if (midTurn) return
    emit(session, {
        type: 'result',
        isError: false,
        numTurns: 0,
        costUsd: null,
    })
    emit(session, { type: 'done' })
}

/**
 * Send a user turn. The FIRST call for a chatId creates the session: it builds the input queue and
 * starts a single long-lived query() (the user's `claude`, machine-login auth, partial messages on
 * for live streaming), then spawns a background drain loop. Every call (first and subsequent)
 * pushes `text` into the queue so the CLI runs it as the next turn. If `claude` isn't installed,
 * pushes {error, code:"no-claude"} and returns — NEVER calls any API.
 */
export async function sendMessage(
    chatId: string,
    text: string,
    cwd: string,
    sink: ChatSink,
    images?: ChatImage[],
    memoryDir?: string,
    messageId?: string,
    permissionMode?: string,
): Promise<void> {
    const existing = sessions.get(chatId)
    if (existing) {
        // Existing session: a turn arriving cancels any pending grace-teardown (we reconnected), keeps
        // the sink fresh (a reconnect installs a new socket) AND flushes anything buffered while
        // detached (reattachSessionSink — see sessionSink.ts), then queues the turn.
        reattachSessionSink(existing, sink)
        existing.cwd = cwd
        existing.lastActivityAt = Date.now()
    }
    const session =
        existing ??
        (await getOrCreateSession(
            chatId,
            cwd,
            sink,
            undefined,
            memoryDir,
            permissionMode,
        ))
    if (!session) return // no-claude / spawn error already pushed, or the chat closed meanwhile

    // Visibility settings changed since this session spawned, or while it was being created →
    // respawn query() BEFORE running the turn: managedSettings/sandbox are spawn-fixed, so a stale
    // session would keep reading a since-hidden file. Resumes the same conversation, so history
    // survives. Messages sent while it respawns wait for the new query, in order.
    // The rules of another vault count for what this one links to, and nothing here is told of a change of those.
    // Each message asks after the one before it, so they stay in order.
    const looked = (session.lookedElsewhere ?? Promise.resolve()).then(async () => {
        // the list of a new query is a new one
        await session.respawning?.catch(() => {})
        if (await changedElsewhere(session.deniedEntries)) session.visibilityDirty = true
    })
    // one that fails has this message fail, and the next one ask again
    session.lookedElsewhere = looked.catch(() => {})
    await looked
    while (session.visibilityDirty || session.respawning)
        await respawnSession(session)
    // Closed or ended while it waited: the frame that said so has gone out.
    if (sessions.get(chatId) !== session) return

    // BUG #39: "/mcp" is answered locally instead of forwarded — see isMcpCommand/answerMcpCommand.
    // (images.length guard mirrors ChatView's own "slash commands can't carry images" send-time rule.)
    if (isMcpCommand(text) && !images?.length) {
        await answerMcpCommand(session, text, messageId)
        return
    }

    // The session's drain loop is already running (createSession starts it on spawn), so a first
    // turn goes to the generator parked on the empty input queue.
    pushTurn(session, text, images, messageId)
}

/** Push a user message into the session's input queue. Pushed while a turn runs, the SDK reads it
 *  into that turn at its next step (one `result` for both), else it starts the next turn. Only a
 *  well-formed UUID rides as the SDK message's uuid: the SDK validates it. */
function pushTurn(
    session: ChatSession,
    text: string,
    images: ChatImage[] | undefined,
    messageId: string | undefined,
): void {
    recordUserMessage(session, text, images, messageId)
    const id = messageId && UUID_RE.test(messageId) ? messageId : undefined
    if (id) session.pendingIds.push(id)
    session.turnActive = true
    session.input.push(text, images, id)
}

/** How the CLI opens its answer to a `/model` it accepted. */
const MODEL_ACCEPTED_RE = /^Set model to /

/** Keep the model a typed `/model` named, as a pick is kept: the name as typed, so `opusplan` stays
 *  `opusplan` and `default` stays the default. Otherwise the next respawn or resume would put back
 *  the model picked before. */
function keepTypedModel(session: ChatSession, typed: string): void {
    if (session.local && !session.local.models.includes(typed)) return
    session.model = typed
    session.modelChange = {}
    if (session.sessionId && !session.local)
        saveSessionModel(session.sessionId, typed)
}

const UUID_RE =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Emit `delivered` for `ids` (all pending when omitted) and drop them from the pending list. */
function deliverPending(session: ChatSession, ids?: string[]): void {
    const taken = ids
        ? session.pendingIds.filter(id => ids.includes(id))
        : session.pendingIds
    if (!taken.length) return
    session.pendingIds = session.pendingIds.filter(id => !taken.includes(id))
    emit(session, { type: 'delivered', ids: taken })
}

/** createSession, de-duplicated against a concurrent in-flight call for the same chatId (see
 *  inFlightCreates) — createSession is async (awaits the visibility deny-list build), so two
 *  calls racing before the first registers its session would otherwise both spawn a `claude`
 *  process and the second registration would orphan the first. */
async function getOrCreateSession(
    chatId: string,
    cwd: string,
    sink: ChatSink,
    resume: string | undefined,
    memoryDir: string | undefined,
    permissionMode: string | undefined,
): Promise<ChatSession | null> {
    let creating = inFlightCreates.get(chatId)
    // A later frame's pick replaces the one the creation under way was asked for.
    if (creating && permissionMode) earlyModes.set(chatId, permissionMode)
    if (!creating) {
        // closeChat drops the entry, which cancels the creation.
        const wanted = (): boolean => inFlightCreates.get(chatId) === creating
        creating = createSession(
            chatId,
            cwd,
            sink,
            wanted,
            resume,
            memoryDir,
            permissionMode,
        )
        inFlightCreates.set(chatId, creating)
    }
    try {
        return await creating
    } finally {
        // Only the owner clears its own entry — a stale delete could drop a NEWER in-flight
        // create for the same chatId started after this one finished (unlikely, but cheap to guard).
        if (inFlightCreates.get(chatId) === creating) {
            inFlightCreates.delete(chatId)
            earlyModels.delete(chatId)
            earlyModes.delete(chatId)
        }
    }
}

/**
 * Resume an EXISTING Claude Code session into this chatId — the chat becomes a true window onto the
 * user's real conversation (terminal + in-app share one store). Mirrors the first-call branch of
 * sendMessage but passes `options.resume: sessionId` to query() and pushes NO initial turn: it just
 * opens the input queue and starts draining so the resumed session's `init` manifest streams in. The
 * subsequent sendMessage(chatId, …) continues this resumed session normally.
 *
 * If a session already exists for this chatId, it's torn down first so we cleanly re-bind to the
 * resumed conversation.
 */
export async function resumeSession(
    chatId: string,
    sessionId: string,
    cwd: string,
    sink: ChatSink,
    memoryDir?: string,
    permissionMode?: string,
): Promise<void> {
    // Also cancels a session still being created, which this resume would otherwise join.
    closeChat(chatId)
    // No initial turn — query() resumes the existing session; createSession starts the drain loop on
    // spawn, which streams its init manifest + models frame straight to the header.
    await getOrCreateSession(
        chatId,
        cwd,
        sink,
        sessionId,
        memoryDir,
        permissionMode,
    )
}

/**
 * OPEN a brand-new chat's session eagerly — the session-spawn twin of resumeSession, but for a fresh
 * conversation (no `resume` id, no initial turn). Called when a chat WS connects / a ChatView mounts
 * (server's `{type:"open"}` handler), so the `init` manifest + `models` frame + permission mode
 * stream to the header the INSTANT the chat opens, BEFORE the first message (BUG #14) — createSession
 * starts the drain loop on spawn and the generator parks on the empty input queue until the first
 * sendMessage() pushes a turn.
 *
 * No-op when a session already exists for this chatId (a reconnect already rebound its sink via
 * rebindSink) so an open can't spawn a duplicate; concurrent open/first-turn calls share the same
 * inFlightCreates promise. A null return means no-claude / spawn error — already pushed to the sink.
 */
export async function openSession(
    chatId: string,
    cwd: string,
    sink: ChatSink,
    memoryDir?: string,
    permissionMode?: string,
): Promise<void> {
    if (sessions.has(chatId)) return
    await getOrCreateSession(
        chatId,
        cwd,
        sink,
        undefined,
        memoryDir,
        permissionMode,
    )
}

/** What a session in `cwd` is kept from: this vault's hidden files and those of the other vaults here, or for a turn held to other vaults
 *  (confinement.ts's `holdTurn`) all of theirs. */
async function sessionDenyEntries(cwd: string): Promise<DenyEntry[]> {
    const hold = turnHold(cwd)
    if (!hold) return withOtherVaults(await buildDenyPaths(cwd, 'chat'), cwd, 'chat')
    return (await Promise.all(hold.vaults.map(v => buildDenyPaths(v, hold.channel)))).flat()
}

/**
 * Build + register a chat session (the user's `claude`, machine-login auth, live partial messages),
 * wiring the canUseTool permission flow and the claude_code preset. Returns the registered session,
 * or null after pushing a friendly error frame (no `claude` on PATH, or query() spawn failure).
 *
 * When `resume` is given, query() resumes that existing Claude Code session (keeps its history +
 * session_id) instead of starting fresh — the ONLY difference from a brand-new session.
 *
 * `wanted` turns false when the chat is closed while this runs: nothing is spawned then.
 *
 * Async: it awaits buildDenyPaths(cwd, "chat") (core/src/visibility.ts) to gate every tool call
 * against the vault's visibility settings, RECOMPUTED fresh on every new session (never cached) so
 * a visibility edit takes effect on the very next chat message — see docs/vault/visibility.md.
 */
async function createSession(
    chatId: string,
    cwd: string,
    sink: ChatSink,
    wanted: () => boolean,
    resume?: string,
    memoryDir?: string,
    permissionMode?: string,
): Promise<ChatSession | null> {
    const bin = whichClaude()
    if (!bin) {
        sink({
            type: 'error',
            code: 'no-claude',
            message:
                'The `claude` CLI was not found. Install Claude Code to use chat.',
        })
        return null
    }

    // Visibility gate (core/src/visibility.ts): resolve every note's effective visibility for the
    // "chat" channel and deny the restricted subset. Per-file paths, not folder globs — an explicit
    // file-level override inside a restricted folder is honored automatically (buildDenyPaths never
    // emits a deny for it). A walk that cannot enumerate the vault throws rather than reporting an
    // empty restricted set, so the session is refused instead of spawning with no deny list.
    // A change from here on is not in this walk: the session starts marked for a respawn.
    const generation = visibilityGeneration
    let denyEntries: DenyEntry[]
    try {
        denyEntries = await sessionDenyEntries(cwd)
    } catch (e) {
        sink({
            type: 'error',
            code: 'visibility-refused',
            binary: 'claude',
            message:
                "Bismuth couldn't read this vault's visibility settings, so this chat wasn't started rather " +
                `than risk running without them (${e instanceof Error ? e.message : String(e)}). Check the ` +
                "vault's `.settings` file, then try again.",
        })
        return null
    }
    // A hidden file that no rule can name, or no OS sandbox on this platform (Windows): it could not be kept from the
    // session's shell, so refuse the chat rather than run unprotected. A held turn has no shell (spawn.ts).
    const noSandbox = turnHold(cwd) ? null : (unnamedRefusal(denyEntries) ?? noSandboxRefusal(denyEntries))
    if (noSandbox !== null) {
        sink({
            type: 'error',
            code: 'visibility-refused',
            binary: 'claude',
            message: noSandbox,
        })
        return null
    }

    // Resuming an existing conversation: preload the model IT was last set to (Bug #89 — keyed by the
    // durable SDK session_id, chatModelStore.ts). spawnChatQuery re-applies it via q.setModel() right
    // after the query spawns (belt-and-braces with the CLI's own per-session model restore), and
    // emitInitManifest reports it, so the header shows the session's OWN model the instant a resumed
    // chat opens — never the global/tab fallback. Sessions predating the store fall back to the CLI's
    // own transcript /model records (sessionModelFromMessages). Undefined (fresh session / nothing
    // saved anywhere) keeps the CLI's own resolution.
    let savedModel = resume
        ? (loadSessionModel(resume) ?? undefined)
        : undefined
    if (resume && !savedModel) {
        try {
            savedModel =
                sessionModelFromMessages(
                    await readSessionMessages(resume, cwd),
                ) ?? undefined
        } catch {
            /* unreadable transcript — the CLI's own restore still applies */
        }
    }

    // Local model (docs/chat/local-models.md): when the vault's `localModel` setting is on, this chat
    // runs against that server. A resumed chat's remembered cloud model ("opus") is ignored by the
    // resolver unless the server lists it. Down / nothing loaded is an error, never a silent fallback
    // to the user's cloud account.
    const resolved = await resolveLocalSpawn('claude', cwd, savedModel)
    if (resolved.kind === 'unreachable') {
        sink({
            type: 'error',
            code: 'local-model-unreachable',
            binary: 'claude',
            message: localUnreachableMessage(resolved.url, resolved.needsKey),
        })
        return null
    }
    const local = resolved.kind === 'ready' ? resolved.local : undefined

    const input = makeInputQueue()
    const session: ChatSession = {
        id: chatId,
        checksWrites: true,
        cwd,
        lineRefNote: await chatLineRefNoteFor(cwd),
        input,
        model: local ? local.model : savedModel,
        local,
        // q is assigned by spawnChatQuery below; the canUseTool closure only runs after query()
        // returns, so the forward reference through `session` is safe.
        q: undefined as unknown as Query,
        sink,
        pending: new Map(),
        pendingDialogs: new Map(),
        alwaysAllow: new Set(),
        sessionId: null,
        resumed: !!resume,
        bin,
        deniedEntries: denyEntries,
        apiKeySource: 'none',
        turnActive: false,
        pendingIds: [],
        detached: false,
        buffer: [],
        log: [],
        memoryDir,
        lastActivityAt: Date.now(),
        subagents: newSubagentRoster(),
        background: newBackgroundWork(),
        private: privateChats.has(chatId),
        resumeId: resume,
        visibilityDirty: generation !== visibilityGeneration,
    }

    if (!wanted()) return null
    // Marked before the CLI can write more into the resumed log.
    if (session.private && resume) markPrivateChat(resume, true)
    // Spawned in the chat's mode: a later set_permission_mode would leave the first calls outside it.
    session.permissionMode = earlyModes.get(chatId) ?? permissionMode
    if (!spawnChatQuery(session, denyEntries, resume)) return null // spawn error already pushed
    sessions.set(chatId, session)
    const picked = earlyModels.get(chatId)
    if (picked) setModel(chatId, picked)
    // Populate the header model picker EAGERLY — Query.supportedModels() resolves off the SDK's
    // `initialize` control request, which the SDK fires the instant the `claude` subprocess spawns
    // (NOT gated on the first user turn), so the picker is usable + switchable the moment the chat
    // opens, before any message is sent. The drain loop's `init` handler re-tries as a fallback if
    // this eager fetch couldn't resolve. Fire-and-forget; latched by session.modelsSent.
    emitSupportedModels(session)
    // Populate the header manifest (slash commands + MCP servers) EAGERLY too — the SDK does NOT emit
    // a `system`/`init` MESSAGE for a turn-less fresh session (only the first turn produces one), so
    // without this the header stays bare on open; instead we synthesize it from the SDK's control
    // requests, which resolve off the `initialize` handshake with no user turn (BUG #14).
    emitInitManifest(session)
    // Start draining the SDK generator NOW, on spawn — NOT gated on a user turn (BUG #14). This is
    // what lets a chat OPEN (openSession) bring up a live session whose `init` manifest + `models`
    // frame + permission mode stream to the header BEFORE the first message; the generator simply
    // parks on the empty input queue until sendMessage() pushes the first turn. Started here — exactly
    // once per session creation, de-duped by inFlightCreates + the `sessions.set` above — so no
    // caller (openSession, sendMessage's first turn, resumeSession) can race two concurrent drains
    // over the same generator. (respawnSession respawns its own query() + drain out of band.)
    void drain(session)
    // A resumed conversation already has a summary, and its `init` (which carries the session id)
    // only comes with the next turn: name the tab now, off the id being resumed.
    if (resume) maybeEmitTitle(session, resume)
    return session
}

/** Counts visibility changes, so a session still being created sees one that landed meanwhile. */
let visibilityGeneration = 0

/**
 * Flag every live chat session so its next turn respawns query() with a freshly-built deny list.
 * Called by the server when this vault's visibility settings change (folder-visibility route, or a
 * `visibility:` frontmatter edit). One core server serves one vault, so all sessions share it.
 */
export function invalidateChatVisibility(): void {
    visibilityGeneration++
    for (const s of sessions.values()) s.visibilityDirty = true
}

/**
 * Flags, as {@link invalidateChatVisibility} does, each live session whose list has a hidden note that is not at its place
 * any more: the list has it by that place alone, and not where it is now, such as the trash. So does a note that a folder
 * rule hid and that went to the trash, made since the list was. `paths` are the vault-relative ones that changed, none for
 * a change of unknown extent. An ordinary note flags no session, and no more does a file that a program made for a moment.
 */
export function followHiddenNotes(vault: string, paths: string[]): void {
    const gone = paths.filter(p => entryAt(join(vault, p)) === 'gone')
    // a folder that is there may be another one by the same name
    const places = paths.filter(p => entryAt(join(vault, p)) !== 'other')
    if (paths.length > 0 && places.length === 0) return
    // the list of a session still being created may be from before
    visibilityGeneration++
    const fold = nameFoldFor(vault)
    const isUnder = (rel: string, folder: string) => `${fold(rel)}/`.startsWith(`${fold(folder)}/`)
    const trashed = trashedByRule(vault, gone)
    for (const s of sessions.values()) {
        const isLost = ({ rel, abs, kind }: DenyEntry) => kind !== 'chat' && (paths.length === 0 || places.some(p => isUnder(rel, p))) && entryAt(abs) === 'gone'
        const isOpen = (item: string) => !isDeniedPath(s.deniedEntries, item) && !s.deniedEntries.some(e => isUnder(e.rel, item))
        if (s.deniedEntries.some(isLost) || trashed.some(isOpen)) s.visibilityDirty = true
    }
}

/** What is at `path` itself. One that cannot be looked at is there. */
function entryAt(path: string): 'gone' | 'folder' | 'other' {
    try {
        return lstatSync(path).isDirectory() ? 'folder' : 'other'
    } catch (e) {
        return ['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '') ? 'gone' : 'other'
    }
}

/** What is in the trash by the names of `gone`, of those that a folder rule hides, or that hold a folder one hides. None while
 *  the rules cannot be read: nothing is then known to have changed. */
function trashedByRule(vault: string, gone: string[]): string[] {
    const rules = readFolderVisibilitySync(vault)
    if (gone.length === 0 || !rules.ok) return []
    const fold = nameFoldFor(vault)
    const hides = (level: Visibility) => !isVisibleToChannel(level, 'chat')
    const isRuled = (p: string) => hides(resolveFolderVisibility(p, rules.map, fold)) || Object.entries(rules.map).some(([k, level]) => hides(level) && fold(k).startsWith(`${fold(p)}/`))
    const names = new Set(gone.filter(isRuled).map(p => trashName(basename(p))))
    if (names.size === 0) return []
    try {
        return readdirSync(join(vault, '.trash')).filter(n => names.has(n.replace(/^\d+-/, ''))).map(n => `.trash/${n}`)
    } catch {
        return []
    }
}

/** The `claude` child that ran this session's subagents and background shells is gone, and they with
 *  it: end every row still running as `failed`, so the faces leave and a later Stop takes the plain
 *  interrupt path instead of telling the model dead subagents keep running. */
function endRunningSubagents(session: ChatSession): void {
    for (const sub of session.subagents.running())
        emit(session, { ...sub, status: 'failed' })
    session.subagents = newSubagentRoster()
    for (const f of session.background.end()) emit(session, f)
}

/**
 * Rebuild a session's deny list and respawn query() with fresh managedSettings/sandbox AND the
 * session's current spawn options (model, effort, permission mode), resuming the SAME Claude Code
 * session so the conversation history survives. Serves the pre-turn visibilityDirty flag (a
 * visibility settings change). The conversation continues in the new query(). One respawn runs at a
 * time: a call while it runs joins it. A spawn failure closes the chat, after the spawn error.
 */
function respawnSession(session: ChatSession): Promise<void> {
    session.respawning ??= replaceQuery(session).finally(() => {
        session.respawning = undefined
    })
    return session.respawning
}

async function replaceQuery(session: ChatSession): Promise<void> {
    session.visibilityDirty = false
    // The respawn exists because the vault's visibility changed; if the new state cannot be
    // enumerated, continuing on the session's PREVIOUS deny list would run the next turn against a
    // list that no longer describes the vault. End the session instead.
    let denyEntries: DenyEntry[]
    try {
        denyEntries = await sessionDenyEntries(session.cwd)
    } catch (e) {
        if (sessions.get(session.id) !== session) return
        session.sink({
            type: 'error',
            code: 'visibility-refused',
            binary: 'claude',
            message:
                "Bismuth couldn't re-read this vault's visibility settings, so this chat was stopped rather " +
                `than continue without them (${e instanceof Error ? e.message : String(e)}). Check the ` +
                "vault's `.settings` file, then reopen the chat.",
        })
        closeChat(session.id)
        return
    }
    // Closed or ended while the list was built: nothing to respawn.
    if (sessions.get(session.id) !== session) return
    const unnamed = turnHold(session.cwd) ? null : unnamedRefusal(denyEntries)
    if (unnamed) {
        session.sink({ type: 'error', code: 'visibility-refused', binary: 'claude', message: unnamed })
        closeChat(session.id)
        return
    }
    session.deniedEntries = denyEntries
    // The old query's cards go with it, so none is answered late or replayed on a reload.
    denyAllPending(session)
    // Tear down the old query() (interrupt any in-flight, then close) — NOT closeChat, which would
    // drop the session from the registry. NOTE: no await between the close and
    // spawnChatQuery below — session.q must already point at the NEW query when the old drain loop's
    // finally wakes up, so its respawn guard (drain's `session.q !== q` check) sees the swap and ends
    // silently instead of evicting the session.
    try {
        session.q.interrupt?.()?.catch(() => {})
    } catch {
        /* */
    }
    try {
        session.q.close?.()
    } catch {
        /* */
    }
    // A queue of its own for the new query: the old one may still be waiting on the old queue.
    session.input.close()
    session.input = makeInputQueue()
    endRunningSubagents(session)
    // A turn the old query was running ends with it.
    if (session.turnActive) {
        emit(session, {
            type: 'result',
            isError: false,
            numTurns: 0,
            costUsd: null,
        })
        emit(session, { type: 'done' })
        session.turnActive = false
    }
    // Respawn against the same conversation (resume) with the fresh gate, then re-drain.
    const resume = session.sessionId ?? session.resumeId
    if (spawnChatQuery(session, denyEntries, resume))
        void drain(session)
    else closeChat(session.id)
}

/**
 * Fetch this login's supported models (Query.supportedModels) and emit them as a `models` frame for
 * the header model picker. Called EAGERLY on session spawn (createSession): supportedModels() awaits
 * the SDK's `initialize` control request, which the SDK fires the moment the CLI subprocess starts —
 * NOT gated on a user turn — so the picker is populated and switchable the instant the chat opens,
 * before the first message. The drain loop's `init` handler calls this again as a fallback in case
 * the eager fetch couldn't resolve (e.g. a slow/failed spawn). Latched by session.modelsSent so it
 * emits exactly once per session (the list is static per login); the post-resolve re-check makes the
 * eager-vs-fallback race a no-op instead of a double emit. Fire-and-forget — a failure leaves the
 * fallback to retry, never surfacing as a chat error.
 */
function emitSupportedModels(session: ChatSession): void {
    if (session.modelsSent || !session.q) return
    if (session.local) {
        // The server's own ids — Claude's supportedModels() would list cloud models a local server
        // has never heard of.
        session.modelsSent = true
        emit(session, {
            type: 'models',
            models: session.local.models.map(id => ({
                value: id,
                label: id,
                description: 'local model',
                effortLevels: [],
            })),
        })
        return
    }
    session.q
        .supportedModels()
        .then(ms => {
            if (session.modelsSent) return // eager + fallback raced — whoever resolved first already sent
            session.modelsSent = true
            emit(session, {
                type: 'models',
                // supportedEffortLevels rides along per model (FEATURE #63) so the header's Effort picker
                // tracks the SELECTED model's real levels — the SDK reports it, we never hardcode it.
                models: ms.map(m => ({
                    value: m.value,
                    label: m.displayName,
                    description: m.description,
                    effortLevels: m.supportedEffortLevels ?? [],
                })),
            })
        })
        .catch(() => {})
}

/**
 * Synthesize + emit the header `manifest` EAGERLY on session spawn, from the SDK's control requests
 * (initializationResult → slash commands; mcpServerStatus → MCP servers). These resolve off the
 * `initialize` handshake — NOT gated on a user turn — whereas the SDK does NOT emit a `system`/`init`
 * MESSAGE for a turn-less fresh session (verified: only the FIRST turn produces one). So without this,
 * opening a chat left the header's command list + MCP count empty until the first message (BUG #14).
 *
 * Best-effort + latched by session.manifestSent so a SLOW eager fetch (mcpServerStatus can take
 * seconds while it probes connections) can never clobber a REAL per-turn manifest that already
 * landed: once the drain loop's `init` handler has emitted (setting manifestSent), this no-ops.
 *
 * The active model, tool list, and permission mode aren't exposed as control requests. The model is
 * reported from session.model — the per-session store's choice on a resume (Bug #89), "" for a fresh
 * session (the picker rides its own `models` frame + the client's persisted last-model until the
 * first real init). Tools fill in from the first real per-turn manifest, and permissionMode is
 * reported as the spawn default ("default"): the client's first-manifest handler then pushes the app
 * default (Bypass) because it differs, so Bypass takes effect ON OPEN, before the first turn.
 */
function emitInitManifest(session: ChatSession): void {
    if (!session.q) return
    const q = session.q
    void (async () => {
        const init = await q.initializationResult().catch(() => null)
        if (init?.commands?.length) session.commandMeta = commandMetaFrom(init.commands)
        if (session.manifestSent) {
            // A real per-turn manifest already landed — don't clobber it, but re-send it with the
            // command descriptions + hints it could not carry (init messages list names only).
            if (session.commandMeta && session.lastManifest)
                emitManifest(session, session.lastManifest)
            return
        }
        const mcp = await q.mcpServerStatus().catch(() => [])
        if (session.manifestSent) {
            if (session.commandMeta && session.lastManifest)
                emitManifest(session, session.lastManifest)
            return
        }
        session.manifestSent = true
        emitManifest(session, {
            // The session's KNOWN model when there is one (a resume preloaded it from the per-session
            // store — Bug #89), so a resumed chat's header shows the conversation's own model before
            // any turn. "" for a fresh session (no model info exists pre-turn; the client's persisted
            // last-model fills the header until the first real init reports the resolved id).
            model: session.model ?? '',
            permissionMode: 'default',
            slashCommands: withLocalSlashCommands(session.commandMeta?.names ?? []),
            tools: [],
            mcpServers: (mcp ?? []).map(m => ({
                name: m.name,
                status: m.status,
            })),
        })
    })()
}

/** Send a manifest with the session's command descriptions + argument hints attached, and keep it
 *  as `lastManifest` so a later command-list change can re-send it. Every Claude manifest goes
 *  through here. */
function emitManifest(session: ChatSession, manifest: ChatManifest): void {
    const meta = session.commandMeta
    const full: ChatManifest = meta
        ? { ...manifest, commandDetails: meta.details, commandHints: meta.hints }
        : manifest
    session.lastManifest = full
    emit(session, { type: 'manifest', manifest: full })
    if (full.mcpServers.some(m => m.status === 'pending')) void watchPendingMcp(session)
}

/** The waits between reads while a server is still connecting; the last one repeats. */
const MCP_PENDING_DELAYS_MS = [500, 1000, 2000, 5000]
/** Long past any connect timeout: the CLI has settled a server as connected or failed by then. */
const MCP_PENDING_GIVE_UP_MS = 10 * 60_000

/**
 * A manifest can name a server as `pending`, and nothing tells us when it settles (the next `init`
 * comes with the next turn). Read the status until none is pending, sending each change as an
 * `mcp-status` frame. Not a `manifest` frame: the client reconciles the mode and model on those,
 * and the ones kept here can be older than the session's. Reads `session.q` each time, so a
 * respawn is followed.
 */
async function watchPendingMcp(session: ChatSession): Promise<void> {
    if (session.watchingMcp) return
    session.watchingMcp = true
    const started = Date.now()
    try {
        for (let i = 0; Date.now() - started < MCP_PENDING_GIVE_UP_MS; i++) {
            const ms = MCP_PENDING_DELAYS_MS[Math.min(i, MCP_PENDING_DELAYS_MS.length - 1)]!
            await new Promise<void>(done => setTimeout(done, ms).unref())
            if (sessions.get(session.id) !== session) return
            const q = session.q
            const servers = await q.mcpServerStatus().catch(() => null)
            const last = session.lastManifest
            if (!servers || !last || q !== session.q) continue
            const mcpServers = servers.map(m => ({ name: m.name, status: m.status }))
            if (JSON.stringify(mcpServers) !== JSON.stringify(last.mcpServers)) {
                const manifest = { ...last, mcpServers }
                session.lastManifest = manifest
                // a reloaded window reads its header from the kept manifest
                session.header?.set('manifest', { type: 'manifest', manifest })
                emit(session, { type: 'mcp-status', mcpServers })
            }
            if (!mcpServers.some(m => m.status === 'pending')) return
        }
    } finally {
        session.watchingMcp = false
    }
}

/** Fetch the session's conversation summary once and emit it as a `title` frame. Latches ONLY on
 *  a non-empty summary (turn 1 usually has none yet), so callers retry at each turn-end until the
 *  store has one. Fire-and-forget; failures just retry later. */
function maybeEmitTitle(session: ChatSession, sessionId = session.sessionId): void {
    if (session.titleSent || !sessionId) return
    getSessionInfo(sessionId, { dir: session.cwd })
        .then(info => {
            const title = info?.summary?.trim()
            if (!title || session.titleSent) return
            session.titleSent = true
            session.title = title // also the agents-graph node label
            emit(session, { type: 'title', title, ...(session.resumed ? { resumed: true } : {}) })
        })
        .catch(() => {})
}

/**
 * The drain loop: translate every SDK message for this session into ChatFrames per the taxonomy.
 * Runs until the generator ends (input queue closed or the CLI exited). Wrapped so any throw —
 * including query()'s "Reached maximum number of turns" — surfaces as a friendly error frame
 * instead of crashing the server.
 *
 * De-dupe: assistant text/thinking are emitted LIVE via stream_event deltas; when the final
 * `assistant` message arrives we skip its text/thinking blocks (already streamed) and emit only
 * the tool_use blocks (which have no delta form).
 */
async function drain(session: ChatSession): Promise<void> {
    // The query THIS drain iterates. A respawn (respawnSession: a visibility change or the /chrome
    // toggle) closes it and swaps session.q for a NEW query with its OWN drain — which ends THIS
    // loop. Without pinning it, the finally below would see the session still registered and tear it
    // down (evict + an "exited" error frame) right after every respawn; the guard makes an
    // out-from-under swap end this drain silently instead (the new drain owns the session now).
    const q = session.q
    let drainError: string | null = null
    // Per-message streaming accounting for the assistant-block de-dupe (BUG #19). A NORMAL reply
    // arrives as `stream_event` text/thinking deltas FOLLOWED BY a final assistant message whose
    // text/thinking blocks we skip below (already shown live). But a LOCALLY-executed built-in slash
    // command (/context, /help, /cost, …) delivers its output as a COMPLETE assistant text block with
    // NO deltas at all — so if we streamed nothing for a message, its text/thinking must be emitted
    // here or the command silently shows nothing. Reset after each assistant message so a multi-message
    // tool-loop turn accounts per message.
    let streamedTextLen = 0
    let streamedThinkingLen = 0
    // This turn's `/model`, if it is one, and the last text the CLI answered with.
    let typedModel: string | null = null
    let answer = ''
    // Whether the next text delta opens a new text block (see streamEventFrame).
    const textBlock = { starting: false }
    // The last session_id we told the client about, so we emit a `session` frame only when it's first
    // learned or actually changes (a resume can hand us a new id), not on every message.
    let sentSessionId = session.sessionId
    try {
        for await (const msg of q as AsyncIterable<SDKMessage>) {
            // Capture the session id wherever it appears.
            const anyMsg = msg as { session_id?: string }
            if (typeof anyMsg.session_id === 'string' && anyMsg.session_id) {
                // A private chat's id is marked before anything else is done with it.
                if (session.private && anyMsg.session_id !== session.sessionId)
                    markPrivateChat(anyMsg.session_id, true)
                session.sessionId = anyMsg.session_id
                // Tell the client the durable session_id the moment it's known so it can persist it keyed by
                // the chat TAB (chatSessionStore.ts) — reopening the tab then resumes THIS conversation.
                if (anyMsg.session_id !== sentSessionId) {
                    sentSessionId = anyMsg.session_id
                    // Tag it daemon-vs-user off the durable membership set (session.cwd IS the vault root, the
                    // same dir the daemon writes its set under) so the tab's icon matches the conversation it
                    // is actually bound to — e.g. after resuming a cron chat from History's daemon scope.
                    emit(session, {
                        type: 'session',
                        sessionId: anyMsg.session_id,
                        origin: resolveChatOrigin(
                            anyMsg.session_id,
                            readDaemonSessionIds(session.cwd),
                        ),
                    })
                    // Carry the chosen model onto the (new) durable id (Bug #89): a set_model that landed
                    // before the first id was known persists HERE, and a resume that forks a fresh id keeps
                    // the conversation's model reachable under the id the client will resume by next time.
                    // Not for a local-model session: its ids mean nothing to the cloud login a later
                    // resume may run on.
                    if (session.model && !session.local)
                        saveSessionModel(anyMsg.session_id, session.model)
                }
            }

            if (msg.type === 'system' && msg.subtype === 'init') {
                // A turn starts by taking up everything pushed so far (a slash command never echoes).
                if (session.softStopInit) session.softStopInit = false
                else {
                    // A turn the backend starts by itself (a subagent's report-back) has no client
                    // send behind it: tell the client it is busy so Stop and queueing work.
                    if (!session.turnActive) {
                        session.turnActive = true
                        emit(session, { type: 'delivered', ids: [] })
                    }
                    deliverPending(session)
                }
                typedModel = null
                answer = ''
                // "none" => the user is on a Claude subscription login (no API key), so the reported cost
                // is notional and we hide it. Read from Claude Code's own init — the app doesn't decide this.
                session.apiKeySource =
                    (msg as { apiKeySource?: string }).apiKeySource ??
                    session.apiKeySource
                // The REAL per-turn manifest — the self-updating source of truth. Latch manifestSent so a
                // still-pending eager emitInitManifest fetch (BUG #14) can't overwrite this fuller one.
                session.manifestSent = true
                emitManifest(session, {
                    model: msg.model,
                    permissionMode: msg.permissionMode,
                    slashCommands: withLocalSlashCommands(
                        msg.slash_commands ?? [],
                    ),
                    tools: msg.tools ?? [],
                    mcpServers: (msg.mcp_servers ?? []).map(m => ({
                        name: m.name,
                        status: m.status,
                    })),
                })
                // The models this login can run, for the header model picker. Already fetched EAGERLY on
                // session spawn (createSession → emitSupportedModels) so the picker works before the first
                // turn; this is a FALLBACK for the case where that eager fetch couldn't resolve. No-op once
                // session.modelsSent is latched, so it can't double-emit.
                emitSupportedModels(session)
                // A RESUMED session already has a summary — name the tab right away rather than only
                // after the next turn completes. No-op (and retried at turn-end) for a fresh session.
                maybeEmitTitle(session)
                continue
            }

            if (msg.type === 'system' && msg.subtype === 'commands_changed') {
                // Skills found mid-session (the agent walked into a folder with its own): the SDK
                // pushes the whole new list, and the popover takes it up without waiting for a turn.
                session.commandMeta = commandMetaFrom(msg.commands ?? [])
                if (session.lastManifest)
                    emitManifest(session, {
                        ...session.lastManifest,
                        slashCommands: withLocalSlashCommands(
                            session.commandMeta.names,
                        ),
                    })
                continue
            }

            if (
                msg.type === 'system' &&
                msg.subtype === 'local_command_output'
            ) {
                // A slash command whose output is produced LOCALLY (e.g. /compact, /context, or a custom
                // command that only prints) arrives solely as this system message — it never becomes an
                // assistant turn. Surface its text as assistant prose so the command's output is visible
                // instead of the turn appearing to do nothing.
                const out = msg.content
                if (typeof out === 'string' && out.length)
                    emit(session, { type: 'assistant-text', text: out })
                continue
            }

            // A subagent's own tool calls, results and deltas: the strip above the composer shows the
            // subagent, its work stays out of the main transcript.
            if (fromSubagent(msg)) continue

            if (msg.type === 'stream_event' || msg.type === 'assistant') session.onAnswer?.()
            if (msg.type === 'stream_event') {
                // Live deltas (only present with includePartialMessages). Prefer these for streaming.
                const frame = streamEventFrame(msg.event, textBlock)
                if (frame?.type === 'assistant-text')
                    streamedTextLen += frame.text.length
                else if (frame?.type === 'thinking')
                    streamedThinkingLen += frame.text.length
                if (frame) emit(session, frame)
                continue
            }

            if (msg.type === 'user')
                typedModel = sessionModelFromMessages([msg]) ?? typedModel

            if (msg.type === 'user' && 'isReplay' in msg && msg.isReplay) {
                // The echo of a message the client pushed: delivered. Its bubble came from the client.
                deliverPending(session, msg.uuid ? [msg.uuid] : [])
                continue
            }

            if (msg.type === 'assistant' || msg.type === 'user') {
                // BUG #19: a locally-executed built-in slash command (/context, /help, …) delivers its
                // output as a complete assistant text block with NO preceding deltas. The live=true de-dupe
                // below assumes text/thinking already streamed and emits ONLY tool_use, so that output would
                // be silently dropped. When nothing streamed for THIS assistant message, emit its text /
                // thinking blocks here so the command's result is actually shown.
                if (msg.type === 'assistant') {
                    const [block] = msg.message.content
                    answer = block?.type === 'text' ? block.text : ''
                    for (const frame of unstreamedAssistantFrames(
                        msg,
                        streamedTextLen,
                        streamedThinkingLen,
                    )) {
                        emit(session, frame)
                    }
                    // Reset the per-message delta accounting for the next assistant message in this turn.
                    streamedTextLen = 0
                    streamedThinkingLen = 0
                }
                // assistant → tool_use frames (text/thinking handled above); user → tool_result frames (the
                // user's own prompt came from the client). Shared with history replay via translateSdkMessage.
                for (const frame of translateSdkMessage(msg, { live: true })) {
                    emit(session, frame)
                    for (const sub of observeSubagentFrame(
                        session.subagents,
                        frame,
                    ))
                        emit(session, sub)
                }
                continue
            }

            if (msg.type === 'system')
                for (const f of session.background.observe(msg)) emit(session, f)

            if (msg.type === 'system' && msg.subtype === 'task_started') {
                for (const sub of session.subagents.taskStarted(msg))
                    emit(session, sub)
                continue
            }

            if (msg.type === 'system' && msg.subtype === 'task_notification') {
                for (const sub of session.subagents.taskNotification(msg))
                    emit(session, sub)
                continue
            }

            if (msg.type === 'result') {
                // A result following our OWN interrupt() is a deliberate Stop, not a failure — report it
                // as such regardless of what the SDK's is_error says (see ChatSession.aborting).
                const wasAborting = session.aborting === true
                session.aborting = false
                emit(session, {
                    type: 'result',
                    isError: wasAborting ? false : msg.is_error === true,
                    numTurns:
                        typeof msg.num_turns === 'number' ? msg.num_turns : 0,
                    // Hide cost on a subscription login (notional, not billed); only show it for real
                    // API-key billing. Driven by Claude Code's own apiKeySource, not an app decision.
                    costUsd:
                        session.apiKeySource === 'none' ||
                        typeof msg.total_cost_usd !== 'number'
                            ? null
                            : msg.total_cost_usd,
                })
                emit(session, { type: 'done' })
                session.lastActivityAt = Date.now() // keep the agents-graph node awake through this turn
                // The turn is fully over — a reconnect from here until the next push finds no active
                // turn and gets a synthetic `done` from rebindSink (see ChatSession.turnActive).
                session.turnActive = false
                // Turn-end refreshes: the tab title (retries until a summary exists) and the
                // context-window usage pill. Both fire-and-forget; a failed fetch just waits a turn.
                maybeEmitTitle(session)
                // A typed `/model` ran after this turn's `init` named the model before it. The CLI's
                // answer says whether it took, and the question below which model that made.
                const typed = msg.num_turns === 0 ? typedModel : null
                if (typed && MODEL_ACCEPTED_RE.test(answer))
                    keepTypedModel(session, typed)
                const change = session.modelChange
                session.q
                    .getContextUsage()
                    .then(u => {
                        const last = session.lastManifest
                        // A pick or a newer `/model` since the question went out: this answer is old.
                        if (
                            typed &&
                            u.model &&
                            last &&
                            u.model !== last.model &&
                            session.modelChange === change &&
                            session.q === q
                        )
                            emitManifest(session, {
                                ...last,
                                model: u.model,
                                permissionMode:
                                    session.permissionMode ??
                                    last.permissionMode,
                            })
                        emit(session, {
                            type: 'context',
                            percentage: u.percentage,
                            totalTokens: u.totalTokens,
                            maxTokens: u.maxTokens,
                        })
                    })
                    .catch(() => {})
                continue
            }
            // The CLI leaves Plan itself when a plan is approved: keep that, so a respawn does not put
            // the chat back in Plan.
            if (
                msg.type === 'system' &&
                msg.subtype === 'status' &&
                msg.permissionMode &&
                session.permissionMode === 'plan'
            )
                session.permissionMode = msg.permissionMode
            // The CLI retrying a failed model call: one muted status line until the next output.
            if (msg.type === 'system') {
                const retry = retryFrameOf(
                    msg as Parameters<typeof retryFrameOf>[0],
                )
                if (retry) {
                    emit(session, retry)
                    continue
                }
            }
            // Other message kinds (status/hooks/etc.) carry no UI frame — ignore.
        }
    } catch (e) {
        drainError = (e as Error).message
    } finally {
        // A respawn swapped in a NEW query (and started its own drain) — THIS drain's query was closed
        // deliberately, so ending it here must not read as the session dying. See the pinned `q` above.
        if (session.q !== q) return
        // The `claude` child is done writing, so a private conversation's transcript can go now.
        if (session.private && session.sessionId)
            erasePrivateTranscript(session)
        // If closeChat() tore the session down it was already removed from the registry, so reaching
        // here with the session STILL registered means the drain ended on its OWN — the `claude` child
        // exited (or threw). Evict it (so the next sendMessage re-spawns a fresh session) and tell the
        // client; otherwise a queued turn would push into a dead input queue and the UI would hang
        // forever with no frame. A throw surfaces as `error`; a clean end as `exit`.
        if (sessions.get(session.id) === session) {
            sessions.delete(session.id)
            if (session.closeTimer) clearTimeout(session.closeTimer)
            denyAllPending(session)
            endRunningSubagents(session)
            try {
                session.input.close()
            } catch {
                /* */
            }
            emit(
                session,
                drainError && stoppedFromOutside(drainError)
                    ? {
                          type: 'error',
                          code: 'stopped',
                          ended: true,
                          message:
                              'The chat was stopped outside the app — send another message to start a new one.',
                      }
                    : drainError
                    ? { type: 'error', code: 'error', ended: true, message: drainError }
                    : {
                          type: 'error',
                          code: 'exit',
                          ended: true,
                          message:
                              'The chat ended — send another message to start a new one.',
                      },
            )
        }
    }
}

/** The SDK reports a child killed by SIGTERM or SIGKILL as exit code 143 or 137. When the session is
 *  still registered, closeChat did not send it, so something outside the app did (a shutdown or an
 *  install stopping processes): an ordinary end, not a fault of the chat. */
export function stoppedFromOutside(message: string): boolean {
    return /process exited with code (143|137)\b/.test(message)
}

/**
 * Answer a pending AskUserQuestion "question" frame. `answers` maps each question's TEXT to the
 * user's chosen answer string (the client comma-joins a multi-select, and free-text "Other" rides in
 * as its own answer). A null `answers` = the user closed/skipped the question → the dialog is
 * cancelled and the CLI applies the tool's default. No-op if the id is unknown (already answered /
 * stale / turn torn down).
 */
export function respondQuestion(
    chatId: string,
    id: string,
    answers: Record<string, string> | null,
): void {
    const s = sessions.get(chatId)
    if (!s) return
    const pending = s.pendingDialogs.get(id)
    if (!pending) return
    s.pendingDialogs.delete(id)
    settlePrompt(s, id)
    pending.resolve(buildAskUserQuestionAnswer(pending.toolInput, answers))
}

/** Release every parked permission as a deny, then settle any parked AskUserQuestion dialog, so no
 *  canUseTool promise dangles and a stale still-clickable card can't resolve a moot one. */
function denyAllPending(s: ChatSession): void {
    for (const resolve of s.pending.values()) {
        try {
            resolve({ behavior: 'deny' })
        } catch {
            /* */
        }
    }
    s.pending.clear()
    s.prompts?.clear()
    cancelPendingDialogs(s)
}

/** Cancel every parked AskUserQuestion tool call (deny them so no canUseTool promise dangles) —
 *  shared by teardown (drain end / closeChat) and a deliberate Stop (abortTurn), mirroring how pending
 *  permissions are auto-denied. The turn is ending here, so a deny is right (unlike a user SKIP, which
 *  allows the tool through to produce its own "no answer" result). */
function cancelPendingDialogs(s: ChatSession): void {
    for (const [id, pending] of Array.from(s.pendingDialogs.entries())) {
        s.pendingDialogs.delete(id)
        settlePrompt(s, id)
        try {
            pending.resolve({
                behavior: 'deny',
                message: 'The question was dismissed.',
            })
        } catch {
            /* */
        }
    }
}

/** Answer a pending "permission" frame. No-op if the id is unknown (already answered / stale). */
export function respondPermission(
    chatId: string,
    id: string,
    behavior: 'allow' | 'deny',
    always?: boolean,
): void {
    const s = sessions.get(chatId)
    if (!s) return
    const resolve = s.pending.get(id)
    if (!resolve) return
    s.pending.delete(id)
    settlePrompt(s, id)
    resolve({ behavior, always })
}

/** Switch the permission mode live (default | plan | acceptEdits | bypassPermissions). */
export function setPermissionMode(chatId: string, mode: string): void {
    const s = sessions.get(chatId)
    if (!s) {
        if (inFlightCreates.has(chatId)) earlyModes.set(chatId, mode)
        return
    }
    s.permissionMode = mode
    try {
        s.q
            .setPermissionMode(
                mode as Parameters<Query['setPermissionMode']>[0],
            )
            ?.catch(() => {})
    } catch {
        /* session not ready / already closed */
    }
}

/** Models picked while the chat's session was still being created (a headless turn picks right
 *  after openSession), put on it once it exists. */
const earlyModels = new Map<string, string>()
/** The same for the permission mode. */
const earlyModes = new Map<string, string>()

/** Switch the model live. Wired end-to-end: the header's model picker (populated by the `models`
 *  frame from Query.supportedModels) sends `set_model` → this. */
export function setModel(chatId: string, model: string): void {
    const s = sessions.get(chatId)
    if (!s) {
        if (inFlightCreates.has(chatId)) earlyModels.set(chatId, model)
        return
    }
    if (s.local && !s.local.models.includes(model)) {
        // A cloud id the app re-applied from the last pick for this provider — the local server has
        // never heard of it. Keep the session's local model and re-emit the manifest so the client
        // adopts it instead of showing the cloud pick.
        emitManifest(s, {
            model: s.model ?? '',
            permissionMode: s.permissionMode ?? 'default',
            slashCommands:
                s.lastManifest?.slashCommands ?? withLocalSlashCommands([]),
            tools: s.lastManifest?.tools ?? [],
            mcpServers: s.lastManifest?.mcpServers ?? [],
        })
        return
    }
    s.model = model
    s.modelChange = {}
    // Persist the choice under the conversation's durable id (Bug #89) so resuming it — in any tab,
    // after any restart — comes back on this model. If the session_id isn't known yet (a pre-turn
    // pick on a fresh session), the drain loop saves it the moment the id is learned.
    if (s.sessionId && !s.local) saveSessionModel(s.sessionId, model)
    try {
        s.q.setModel(model)?.catch(() => {})
    } catch {
        /* session not ready / already closed */
    }
}

/** Switch the reasoning-effort level live (FEATURE #63 — "can't select effort in chat"). Mirrors
 *  setModel: the header's Effort picker (options come from the selected model's supportedEffortLevels
 *  in the `models` frame) sends `set_effort` → this. There's no dedicated effort control request, so
 *  it rides Query.applyFlagSettings (the SDK's runtime flag-settings layer — `effortLevel` sits above
 *  user/project config, below managed policy). Also stored on the session so a mid-conversation
 *  visibility respawn re-applies it via spawnChatQuery's `effort` option. */
export function setEffort(chatId: string, effort: string): void {
    const s = sessions.get(chatId)
    if (!s) return
    s.effort = effort
    try {
        // Cast past Settings.effortLevel's narrower type ('low'|'medium'|'high'|'xhigh') — the model may
        // advertise 'max'; the flag layer validates server-side and no-ops an unsupported level, and the
        // stored session.effort still re-applies it through the spawn `effort` option on the next respawn.
        s.q
            .applyFlagSettings({ effortLevel: effort } as Parameters<
                Query['applyFlagSettings']
            >[0])
            ?.catch(() => {})
    } catch {
        /* session not ready / already closed */
    }
}

/** Interrupt the in-flight turn, leaving the session resumable for the next sendMessage. */
export function abortTurn(chatId: string): void {
    const s = sessions.get(chatId)
    if (!s) return
    // Release any parked permission FIRST (mirrors closeChat): interrupt() alone leaves
    // session.pending populated, so the parked canUseTool promise would keep the turn blocked,
    // a stale still-clickable card could later resolve a moot promise, and "always allow" could
    // even get poisoned by a tool the user never really approved on an aborted turn.
    denyAllPending(s)
    // Mark this turn as a deliberate Stop BEFORE interrupting — the drain loop's `result` handler
    // reads this to keep the SDK's error-shaped interrupt result from surfacing as a chat error.
    s.aborting = true
    // interrupt() stops every running subagent, so with any running a Stop is soft: background each
    // in-flight subagent call, then tell the model to end the reply (see chatSoftStop.ts).
    const plan = planStop(s.subagents.running())
    if (plan.kind === 'soft') {
        if (!s.turnActive) {
            // No main turn to end: leave the subagents running and the session quiet.
            s.aborting = false
            return
        }
        for (const id of plan.background) {
            try {
                s.q.backgroundTasks(id)?.catch(() => {})
            } catch {
                /* already background / closed */
            }
        }
        s.softStopInit = true
        s.input.push(STOP_NOTICE, undefined, undefined, { priority: 'now' })
        return
    }
    try {
        s.q.interrupt()?.catch(() => {})
    } catch {
        /* nothing in flight / already closed */
    }
}


/** Mark a chat's conversation private, or not. Whether the log is erased is decided at the moment it
 *  ends (setPrivate can be flipped mid-conversation either way); the mark on disk follows at once. */
export function setPrivate(chatId: string, on: boolean): void {
    const s = sessions.get(chatId)
    if (!s) return
    togglePrivateMark(s.sessionId ?? s.resumeId, s.private, on)
    s.private = on
}

/** Erase a private conversation once its `claude` child has exited: the transcript and subagent
 *  directory under ~/.claude/projects, and the model chatModelStore.ts saved for it. Its mark goes
 *  once the transcript is gone. */
function erasePrivateTranscript(s: ChatSession): void {
    const sessionId = s.sessionId
    if (!sessionId) return
    forgetSessionModel(sessionId)
    void eraseClaudeSession({
        sessionId,
        chatId: s.id,
        cwd: s.cwd,
        startedAt: 0,
        env: process.env,
    })
        .catch(() => {})
        .then(() => unmarkErasedChat(sessionId))
}

/** Drop a session still being created: it is never spawned (see getOrCreateSession's `wanted`). */
export function cancelOpening(chatId: string): void {
    inFlightCreates.delete(chatId)
    earlyModels.delete(chatId)
    earlyModes.delete(chatId)
}

/** Tear a session down entirely: interrupt + close the generator, reject pending prompts, drop it. */
export function closeChat(chatId: string): void {
    cancelOpening(chatId)
    const s = sessions.get(chatId)
    if (!s) return
    if (s.closeTimer) clearTimeout(s.closeTimer)
    sessions.delete(chatId)
    endChatToolWrites(s)
    // Reject every pending permission as a deny so canUseTool promises don't dangle.
    denyAllPending(s)
    // Close the input queue first so the multi-turn stream ends gracefully, then tear the query down.
    // Swallow the control-request rejection close()/interrupt() can raise when a turn is mid-flight
    // ("Query closed before response received") — this is teardown, the error is expected.
    try {
        s.input.close()
    } catch {
        /* */
    }
    try {
        s.q.interrupt?.()?.catch(() => {})
    } catch {
        /* */
    }
    try {
        // close() is synchronous (returns void), unlike interrupt().
        s.q.close?.()
    } catch {
        /* */
    }
}

/**
 * Schedule a session teardown after `ms` of no reconnect. A transient WS drop (a reload, a network
 * blip) should NOT nuke the conversation — the next sendMessage for this chatId cancels the timer
 * and resumes the same `claude` session. Used by the server's WS close handler for abnormal closes;
 * a clean tab-close calls closeChat() directly for an immediate teardown.
 */
export function scheduleClose(chatId: string, ms: number): void {
    const s = sessions.get(chatId)
    if (!s) return
    scheduleSessionClose(s, ms, () => closeChat(chatId))
}

/** Re-point a live session's frame sink at a freshly-reconnected socket (and cancel any pending
 *  grace-period teardown). The server calls this on a chat WS `open` so a reconnect mid-turn resumes
 *  the SAME session and its in-flight frames flow to the new socket — without this, the drain loop
 *  keeps writing to the dead socket and the turn's tail (incl. `done`) is lost, wedging the UI.
 *  Returns true if a session existed for `chatId` (the reconnect rebound it). */
export function rebindSink(
    chatId: string,
    sink: ChatSink,
    replayed = false,
): boolean {
    const s = sessions.get(chatId)
    if (!s) return false
    rebindSessionSink(s, sink, replayed)
    // A reloaded window starts with an empty strip: redraw the subagents still running. Straight to
    // the socket, never through emit: the log already holds them, and a re-record duplicates them.
    if (!replayed)
        for (const sub of s.subagents.running()) {
            try {
                s.sink(sub)
            } catch {
                /* the sink swallows its own write errors */
            }
        }
    // Always, 0 included: what the socket that dropped was told may be out of date.
    try {
        s.sink(s.background.level())
    } catch {
        /* the sink swallows its own write errors */
    }
    return true
}

/** Mark a session's sink detached after an abnormal WS drop: frames buffer for the reconnect
 *  (rebindSink flushes them) instead of being fired into the dead socket and lost. Identity-guarded
 *  and returns whether the detach actually happened — see `ChatBackend.detachSink`'s doc comment
 *  (backends.ts) for the full contract every driver shares, including why the server's close
 *  handler MUST gate `scheduleClose` on this return value. */
export function detachSink(chatId: string, sink: ChatSink): boolean {
    const s = sessions.get(chatId)
    if (!s) return false
    return detachSessionSink(s, sink)
}

export function chatSessionCount(): number {
    return sessions.size
}

/** Whether a live Claude session exists for this chatId — the chat-provider router
 *  (core/src/chatProviders/index.ts) uses it to route verbs to the backend that owns the chat. */
export function hasSession(chatId: string): boolean {
    return sessions.has(chatId)
}

/** The durable `claude` session id for this chat's live session, once the CLI named it. */
export function liveSessionId(chatId: string): string | undefined {
    return sessions.get(chatId)?.sessionId ?? undefined
}

/** The live session's transcript log and whether its turn is still running. */
export function transcriptLog(chatId: string): LiveTranscript | undefined {
    const s = sessions.get(chatId)
    return s ? liveTranscript(s, { model: s.model }) : undefined
}

/** The live session's frame sink, for a question that Bismuth itself puts in the chat. */
export function sessionSink(chatId: string): SessionSink | undefined {
    return sessions.get(chatId)
}

/** Replace the live session's transcript log, e.g. with a resumed conversation's disk history. */
export function seedTranscript(chatId: string, frames: ChatFrame[]): void {
    const s = sessions.get(chatId)
    if (s) seedLog(s, frames)
}

// Tear down every chat session (kills the spawned `claude` children) so headless runs don't outlive
// a backend restart, mirroring terminal.ts. process.on("exit") is synchronous-only and can't await
// the SDK's async teardown, so we ALSO handle the graceful termination signals: there we run the
// teardown and give the SDK a tick to kill its child `claude` processes before exiting, which a
// bare "exit" handler can't do. (A hard SIGKILL is unavoidable — nothing can run then.)
let chatShuttingDown = false
function shutdownAllChats(): void {
    if (chatShuttingDown) return
    chatShuttingDown = true
    inFlightCreates.clear()
    for (const id of Array.from(sessions.keys())) closeChat(id)
}
process.on('exit', shutdownAllChats)
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.once(sig, () => {
        shutdownAllChats()
        setTimeout(() => process.exit(0), 200)
    })
}
