// app/src/chat/chatSession.ts
// One chat's live session, independent of any view. Owns the /chat WebSocket (connect + exponential
// reconnect), the transcript store fed by the frame reducer (chatTranscript.ts), the manifest /
// provider / model / effort / permission-mode state and their first-manifest enforcement, the
// staged-turn queue, image attachments, the draft, and the history panel's data. Extracted from
// ChatView.tsx so the WS, transcript, draft and a streaming turn survive the view unmounting — a view
// renders a session, it no longer IS one. Everything DOM (scroll, refs, drag affordance, selection
// reply, context menu, composer focus) stays in the views; the session only REQUESTS those two
// effects through `onAppend` (scroll) and `onFocusRequest` (composer focus) — it never touches the DOM.
//
// Create sessions through the registry (chatSessions.ts), which gives each its own `createRoot` so
// the effects below have an owner and are torn down on release. The wire contract is
// core/src/chat.ts; the behaviour here is ChatView's, copied rather than redesigned.
import { askOf, type ChatAsk } from './chatAsk'
import type { Accessor } from 'solid-js'
import type {
    ChatAgentOption,
    ChatManifest,
    ChatModelGroup,
} from '../../../core/src/chat'
import type {
    ChatSessionInfo,
    ChatSearchHit,
    ChatScope,
    ChatVisibility,
} from '../api'
import { backoffDelay } from '../debounce'
import { pushFailureToast } from '../ui/toastStore'
import type { TurnItem } from './chatTranscriptLogic'
import { isSpeaking } from './chatSpeaking'
import type { ChatProviderChoice } from './chatProvider'
import type { FileCandidate } from '../editor/atMention'
import {
    createEffect,
    createMemo,
    createSignal,
    getOwner,
    on,
    onCleanup,
} from 'solid-js'
import { createStore, produce } from 'solid-js/store'
import type { ChatFrame } from '../../../core/src/chat'
import type { ChatSubagent } from '../../../core/src/chatSubagentTypes'
import {
    dropBubbles,
    lostMessages,
    reconnectResumeId,
    resumableSessionId,
    sessionGoneAction,
    transcriptAfterHistory,
} from './chatReconnect'
import {
    fetchChats,
    forgetHeldChats,
    heldChats,
    primeChats,
    sameChats,
} from './chatList'
import { applySubagentFrame, subagentsFromHistory } from './chatSubagents'
import { api, socketUrl } from '../api'
import { flushEditorByPath } from '../editorRegistry'
import {
    applyChatFrame,
    markStopped,
    type PermissionPart,
    type QuestionPart,
    type UserItem,
} from './chatTranscriptLogic'
import { getAppSelection } from './appSelection'
import { retryLabel } from './chatRetry'
import {
    getEditorTabs,
    getFlashcard,
    addChatReference,
    getChatInstruction,
    getChatReferences,
    clearChatReferences,
} from './chatContext'
import { buildEditorContextText } from './chatEditorContext'
import { previewPane, previewPanesFor } from '../preview/previewPanes'
import { chatPersonaName } from '../daemon/daemonIdentityLogic'
import { chatTitle, publishChatTitle } from './chatTitles'
import {
    rememberChatSession,
    restoreChatTitles,
    recallChatSession,
    recallChatTitle,
    forgetChatSession,
    forgetChatTitles,
} from './chatSessionStore'
import { publishChatOrigin } from './chatOrigin'
import {
    publishChatBusy,
    publishChatComposing,
    publishChatSpeaking,
    clearChatActivity,
} from './chatActivity'
import { setChatColor, resolveChatColorArg } from './chatColors'
import {
    leadingSlashCommand,
    slashImageRefusal,
    startsWithSlashCommand,
    parseChatSlashCommand,
    CLIENT_SLASH_COMMANDS,
    withClientSlashCommands,
} from './chatSlashCommands'
import { loadFrecency, recordUse, scoreOf, slashKey } from '../frecency'
import {
    resolveInitialModel,
    reconcileManifestModel,
    modelOptionFor,
} from './chatModelResolution'
import {
    providerCan,
    providerPersona,
    resolveChatProvider,
    sanitizeChatProvider,
} from './chatProvider'
import { installedBackendIds, loadAgentAvailability } from './agentAvailability'
import { restoreQueuedComposerState } from './chatQueueRestore'
import { lastChange } from '../serverVersion'
import { vaultTree, refreshVaultTree } from '../treeStore'
import {
    deliveryDone,
    gateDone,
    gateError,
    gateStop,
    settleDelivered,
} from './chatTurnGate'
import {
    reconcilePermissionMode,
    type PermissionMode,
} from './chatPermissionMode'
import { nextAgent, rememberedAgentToPush } from './chatAgents'
import { DEFAULT_EFFORT_DISPLAY, effortOptionsForModel } from './chatEffort'
import {
    basename,
    classifyIntake,
    imageMimeFromName,
    jpegNameFor,
} from '../fileIntake'
import { wikilinkFor, noteNameFromPath } from '../dnd/noteRef'
import { buildHistoryEntries } from './chatHistory'
import { settings } from '../settings'
import type { ChatPreset } from './chatPresets'
import { isMcpConnected } from './mcpWarning'
import {
    CHAT_IMAGE_MIME,
    MAX_IMAGE_BYTES,
    NO_ROOM_MESSAGE,
    attachmentWouldOverflow,
    attachmentsTooLarge,
    imageIntakeDecision,
    readImageFile,
    shrinkImageFile,
    unsupportedImage,
} from './chatImageIntake'
import {
    browserStorage,
    forgetModel,
    readLastAgent,
    readLastEffort,
    readLastMode,
    readLastModel,
    readProviderChoice,
    rememberAgent as persistAgent,
    rememberEffort as persistEffort,
    rememberMode as persistMode,
    rememberModel as persistModel,
    rememberProvider as persistProvider,
} from './chatSessionPrefs'
import { recordError } from '../recordError'

export type ChatAttachment = { name: string; mediaType: string; data: string }

export type ChatModelOption = {
    value: string
    label: string
    description: string
    effortLevels: string[]
    free?: boolean
    group?: ChatModelGroup
}

export type ChatContextUsage = {
    percentage: number
    totalTokens: number
    maxTokens: number
}

export type ChatGateRefusal = { binary: string; message: string }

export type ChatSelectOption = {
    value: string
    label: string
    description?: string
}

export type ChatHistoryState = {
    open: Accessor<boolean>
    loading: Accessor<boolean>
    sessions: Accessor<ChatSessionInfo[]>
    scope: Accessor<ChatScope>
    query: Accessor<string>
    searchHits: Accessor<ChatSearchHit[]>
    searchLoading: Accessor<boolean>
    toggle: () => void
    close: () => void
    setScope: (scope: ChatScope) => void
    setQuery: (q: string) => void
    resume: (sessionId: string) => Promise<void>
    /** The vault-wide level a chat with no level of its own inherits ("hide all" sets this). */
    defaultVisibility: Accessor<ChatVisibility>
    /** Set one chat's own level (`null` clears it so it inherits the default). Refetches the list;
     *  a failure toasts the error. */
    setVisibility: (
        sessionId: string,
        level: ChatVisibility | null,
    ) => Promise<void>
    setDefaultVisibility: (level: ChatVisibility) => Promise<void>
    /** Delete the named chats, or every chat in a scope, at once. Resolves with the ids removed,
     *  which `restoreChats` (the caller's undo toast) puts back. */
    deleteChats: (
        target: { sessionIds: string[] } | { scope: ChatScope },
    ) => Promise<string[]>
    restoreChats: (sessionIds: string[]) => Promise<void>
}

export type ChatSession = {
    /** The chat id this session is retained under — the tab's id. */
    readonly chatId: string
    readonly transcript: readonly TurnItem[]
    draft: Accessor<string>
    setDraft: (value: string) => void
    attachments: Accessor<ChatAttachment[]>
    removeAttachment: (index: number) => void
    addImageFiles: (files: File[]) => Promise<void>
    addDroppedFiles: (files: File[]) => Promise<void>
    addDroppedPaths: (paths: string[]) => Promise<void>
    /** A dropped link or run of text (no file behind it) — appended to the draft. */
    addDroppedText: (text: string) => void
    /** A vault path dropped from inside the app — a [[wikilink]] in the draft + a chat reference. */
    addMention: (path: string, noteIds: string[]) => void
    streaming: Accessor<boolean>
    awaitingReply: Accessor<boolean>
    /** The subagents running now, in dispatch order, whichever turn dispatched them: a sent message
     *  keeps them, and each leaves when its own agent ends. Feeds the subagent list over the
     *  composer. */
    subagents: Accessor<ChatSubagent[]>
    /** How many background shells and workflows the agent has running; they end with the chat. */
    backgroundWork: Accessor<number>
    manifest: Accessor<ChatManifest | null>
    setupError: Accessor<ChatProviderChoice | null>
    gateRefusal: Accessor<ChatGateRefusal | null>
    turnError: Accessor<string | null>
    /** The muted "retrying // attempt 2 of 3" line while the backend retries a failed model call;
     *  null once the next text or the result arrives (chatRetry.ts). */
    retryNote: Accessor<string | null>
    /** The questions on a change of a background process that the agent waits for now, the oldest first. */
    asks: Accessor<readonly ChatAsk[]>
    /** Take one of them off without an answer: its card in the transcript still takes one. */
    closeAsk: (id: string) => void
    models: Accessor<ChatModelOption[]>
    authProviders: Accessor<{ name: string; kind: string }[] | null>
    provider: Accessor<ChatProviderChoice>
    /** True when `provider` was picked by `chat.provider: auto` (neither the tab nor the vault named
     *  a backend) — the setup screen then says "none is set up yet" instead of naming one. */
    providerAuto: Accessor<boolean>
    permMode: Accessor<string>
    displayModel: Accessor<string>
    displayModelValue: Accessor<string>
    effortOptions: Accessor<ChatSelectOption[]>
    effortValue: Accessor<string>
    context: Accessor<ChatContextUsage | null>
    mcpConnected: Accessor<number>
    fileCandidates: Accessor<FileCandidate[]>
    slashCommands: Accessor<string[]>
    slashCommandDetail: (name: string) => string | undefined
    /** The command's argument hint (`[deep] [K] <goal>`), from the backend's manifest or the
     *  client command's own. */
    slashCommandHint: (name: string) => string | undefined
    /** How much each command has been used lately, for ranking the `/` popover: one read of the
     *  machine's use store, returned as a scorer (0 for a command never sent). */
    slashCommandUse: () => (name: string) => number
    historyEntries: Accessor<string[]>
    persona: Accessor<string>
    send: () => void
    /** Send a bare string as the user's next message; draft and attachments stay as they are.
     *  Resolves to whether the message went out; false leaves it to the caller to send again. */
    sendText: (text: string) => Promise<boolean>
    stop: () => void
    answerPermission: (
        id: string,
        behavior: 'allow' | 'deny',
        always: boolean,
    ) => void
    answerQuestion: (id: string, answers: Record<string, string> | null) => void
    cancelQueued: (queueId: string) => void
    setPermissionMode: (mode: string) => void
    /** Set this session's permission mode WITHOUT persisting it as the user's default (quick ask). */
    setPermissionModeLocal: (mode: PermissionMode) => void
    switchModel: (model: string) => void
    /** The backend's selectable primary agents in its own order (opencode's build, plan, the user's
     *  own); empty for a backend without the `agents` capability. */
    agents: Accessor<ChatAgentOption[]>
    /** The agent the session runs ('' until the backend names one). */
    agentValue: Accessor<string>
    /** Switch the session's agent; sends `set_agent` and remembers it for the next chat. */
    switchAgent: (name: string) => void
    /** Move to the next agent, wrapping; a no-op under two entries (Shift+Tab). */
    cycleAgent: () => void
    switchEffort: (level: string) => void
    /** The conversation's private toggle: when on as the conversation ends (tab closed, new chat,
     *  another conversation opened), the agent's record of it is erased and it never reaches memory.
     *  Every new conversation starts off. */
    isPrivate: Accessor<boolean>
    setPrivate: (on: boolean) => void
    switchProvider: (provider: string) => void
    /** Re-open the SAME provider after its setup problem was fixed (switchProvider is a no-op on
     *  the same provider). Clears the dead end and starts a fresh socket. */
    retrySetup: () => void
    /** Switch to a saved preset's provider + model + effort (chatPresets.ts). Another connector
     *  starts a new conversation, exactly as switchProvider does; the same one keeps it. */
    applyPreset: (preset: ChatPreset) => void
    startNewChat: () => void
    quoteReply: (text: string) => void
    history: ChatHistoryState
    onAppend: (listener: (force: boolean, history: boolean) => void) => () => void
    onFocusRequest: (listener: () => void) => () => void
    dispose: () => void
}

// Derive the WebSocket base from the SAME runtime-resolved backend api.ts uses (?api= >
// window.__BISMUTH_API__ > VITE_API_BASE > :4321) — never hardcode a host.

// Descriptions for slash commands with no description on the wire: "/mcp" is answered by chat.ts
// locally (BUG #39), and the CLIENT_SLASH_COMMANDS are intercepted here before a turn is sent.
const SLASH_COMMAND_DETAILS: Record<string, string> = {
    mcp: 'Show MCP server status',
    ...Object.fromEntries(CLIENT_SLASH_COMMANDS.map(c => [c.name, c.detail])),
}
const SLASH_COMMAND_HINTS: Record<string, string> = Object.fromEntries(
    CLIENT_SLASH_COMMANDS.map(c => [c.name, c.hint]),
)

// A quoted head this long is plenty to identify what's being replied to without the composer
// drowning in it — long messages truncate with an ellipsis.
const QUOTE_HEAD_MAX = 300

/** Compact `<editor-context>` preamble (active file, open tabs, selection) for the WIRE message only.
 *  `hiddenPaths` drops any file whose resolved AI visibility is "hidden" — see chatEditorContext.ts. */
function buildEditorContext(
    hiddenPaths: ReadonlySet<string>,
    referencedFiles: string[],
    instruction: string | null,
    commentSources: { path: string; markdown: string }[],
): string {
    const sel = getAppSelection()
    const { openFiles, activeFile, activePane, activeLeafId } =
        getEditorTabs()
    return buildEditorContextText({
        activeFile,
        activePane,
        openFiles,
        selection: sel?.text ?? '',
        selectionPath: sel?.path,
        hiddenPaths,
        referencedFiles,
        instruction,
        commentSources,
        flashcard: getFlashcard(activeFile),
        previewPage: activeFile
            ? ((activeLeafId ? previewPane(activeLeafId) : undefined) ??
                  previewPanesFor(activeFile)[0]
              )?.state() ?? null
            : null,
    })
}

// A slow read must not hold the turn back: comments are a bonus on the wire message.
const COMMENT_READ_MS = 800

/** Current text of the active note and the selection's note (`.md` only), flushed from their open
 *  editors first so unsaved typing counts. A slow or failed read yields no sources, never a block. */
async function loadCommentSources(): Promise<
    { path: string; markdown: string }[]
> {
    const paths = new Set<string>()
    const active = getEditorTabs().activeFile
    if (active) paths.add(active)
    const selPath = getAppSelection()?.path
    if (selPath) paths.add(selPath)
    const md = [...paths].filter(p => p.endsWith('.md'))
    if (md.length === 0) return []
    const read = Promise.all(
        md.map(async path => {
            try {
                await flushEditorByPath(path)
                return { path, markdown: await api.read(path) }
            } catch {
                return null
            }
        }),
    ).then(r => r.filter((x): x is { path: string; markdown: string } => !!x))
    const timeout = new Promise<[]>(res =>
        setTimeout(() => res([]), COMMENT_READ_MS),
    )
    return Promise.race([read, timeout]).catch(() => [])
}

type QueuedTurn = {
    id: string
    wire: string
    text: string
    images: ChatAttachment[]
    /** It already went out a second time after a reconnect: not a third. */
    resent?: boolean
    /** Stop was pressed after it went out: if lost, it is not sent again by itself. */
    stopped?: boolean
}

/** The errors that mean no session starts for this backend. */
const SETUP_CODES: readonly string[] = [
    'no-claude',
    'no-opencode',
    'no-binary',
    'visibility-refused',
]

/**
 * Create one chat's session. Call inside a reactive owner (the registry's `createRoot`); the session
 * connects as soon as its provider is known — at once for a tab or vault that names a backend, after
 * the agent-availability read for `auto` (never, for an auto chat with nothing installed) — resuming
 * the conversation this chat id last remembered, else opening a fresh one — so anything that fakes
 * the socket (stories) must be installed BEFORE this runs.
 */
export function createChatSession(
    chatId: string,
): ChatSession {
    const storage = browserStorage()
    const [transcript, setTranscript] = createStore<TurnItem[]>([])
    const [draft, setDraft] = createSignal('')
    const [subagents, setSubagents] = createSignal<ChatSubagent[]>([])
    const [backgroundWork, setBackgroundWork] = createSignal(0)
    const [attachments, setAttachments] = createSignal<ChatAttachment[]>([])
    const [streaming, setStreaming] = createSignal(false)
    const [manifest, setManifest] = createSignal<ChatManifest | null>(null)
    // Seeded to the LAST-CHOSEN mode (Bypass on a first run) so the header reflects the user's real
    // preference before any session exists (BUG #14 + FEATURE #35); pushed down on the first manifest.
    const [permMode, setPermMode] = createSignal<string>(readLastMode(storage))
    const [setupError, setSetupError] = createSignal<ChatProviderChoice | null>(
        null,
    )
    const [gateRefusal, setGateRefusal] = createSignal<ChatGateRefusal | null>(
        null,
    )
    const [turnError, setTurnError] = createSignal<string | null>(null)
    const [retryNote, setRetryNote] = createSignal<string | null>(null)
    const [asks, setAsks] = createSignal<readonly ChatAsk[]>([])
    /** Taken off without an answer: nothing brings these back in the same turn, so an agent that tries again does not
     *  open what the person closed. */
    const closedAsks = new Set<string>()
    const dropAsk = (id: string) => setAsks(all => all.filter(a => a.id !== id))
    const closeAsk = (id: string) => {
        closedAsks.add(id)
        dropAsk(id)
    }
    /** The turn is over: nothing waits. */
    const endAsks = () => {
        closedAsks.clear()
        setAsks([])
    }
    const [models, setModels] = createSignal<ChatModelOption[]>([])
    const [authProviders, setAuthProviders] = createSignal<
        { name: string; kind: string }[] | null
    >(null)
    // "" = never chosen → leave the model default alone (FEATURE #63).
    const [effort, setEffort] = createSignal<string>(readLastEffort(storage))
    const rememberEffort = (level: string) => {
        if (!level) return
        setEffort(level)
        persistEffort(storage, level)
    }
    // This TAB's explicit provider choice, else the vault's `chat.provider` setting (card #90), else
    // (`auto`, the default) the first INSTALLED agent per the shared availability store. The first
    // spawned session latches the choice so backend and header can never drift apart.
    const [providerChoice, setProviderChoice] =
        createSignal<ChatProviderChoice | null>(
            readProviderChoice(storage, chatId),
        )
    void loadAgentAvailability()
    const providerResolution = createMemo(
        () =>
            resolveChatProvider(
                providerChoice(),
                settings.chat.provider,
                installedBackendIds(),
            ),
        undefined,
        {
            equals: (a, b) =>
                a.provider === b.provider &&
                a.auto === b.auto &&
                a.pending === b.pending &&
                a.none === b.none,
        },
    )
    const provider = createMemo<ChatProviderChoice>(
        () => providerResolution().provider,
    )
    const providerAuto = createMemo(() => providerResolution().auto)
    // Whether this session has opened (or been told to open) a socket. An `auto` chat stays unstarted
    // while availability is pending, and for good when nothing is installed (the setup screen).
    let started = false
    const rememberProvider = (p: ChatProviderChoice) => {
        setProviderChoice(p)
        persistProvider(storage, chatId, p)
    }
    // The last model used in THIS chat (per-chat, provider-scoped) — the header's warm-up value and
    // the default a FRESH session is enforced to. A resumed conversation's model is adopted instead.
    const [agents, setAgents] = createSignal<ChatAgentOption[]>([])
    const [agentValue, setAgentValue] = createSignal('')
    const [lastAgent, setLastAgent] = createSignal(readLastAgent(storage))
    const [lastModel, setLastModel] = createSignal(
        readLastModel(storage, provider(), chatId),
    )
    const rememberModel = (model: string, opts?: { global?: boolean }) => {
        if (!model) return
        setLastModel(model)
        persistModel(storage, provider(), chatId, model, opts)
    }
    const [context, setContext] = createSignal<ChatContextUsage | null>(null)
    // Turns staged while a turn is streaming (TUI parity), dispatched one at a time from `done`.
    // `text` is the raw typed text so Stop can restore it; `wire` is what the model gets.
    const [queuedTurns, setQueuedTurns] = createSignal<QueuedTurn[]>([])
    // The backend chat id the WS is bound to. Seeded from the tab's id but swapped by New / provider
    // switch, so a reconnect resumes the right backend session without touching the tab.
    const [activeChatId, setActiveChatId] = createSignal(
        chatId,
    )

    // Busy/composing signals for any surface animating on this chat's liveness (the daemon crystal).
    createEffect(() => publishChatBusy(chatId, streaming()))
    createEffect(() => publishChatComposing(chatId, draft().trim().length > 0))
    // Speaking = busy AND the trailing part of the last assistant turn is actual streamed text —
    // distinguishes `thinking` (a reply is pending, nothing written yet) from `talking` (text is
    // flowing) for the daemon crystal's mood. `isSpeaking` (chatSpeaking.ts) walks back past a
    // queued follow-up bubble first, so staging another message mid-reply doesn't make the crystal
    // stop talking.
    createEffect(() => {
        publishChatSpeaking(chatId, isSpeaking(transcript, streaming()))
    })

    // ── onAppend: the one scroll seam ─────────────────────────────────────────────────────────
    const appendListeners = new Set<(force: boolean, history: boolean) => void>()
    // `history`: the append is the server's whole transcript on a resume, not new text; a reader
    // the transcript put back up in the chat stays there.
    const emitAppend = (force = false, history = false) => {
        for (const listener of [...appendListeners]) listener(force, history)
    }
    const onAppend = (
        listener: (force: boolean, history: boolean) => void,
    ) => {
        appendListeners.add(listener)
        return () => void appendListeners.delete(listener)
    }

    // ── onFocusRequest: fires whenever an action should return focus to the composer ─────────────
    // (New chat, provider switch, a history resume, Stop restoring queued text, a quote reply, and a
    // drop/mention insertion) — chat/createComposerFocus.ts owns the ref and does the actual
    // focus() + scrollIntoView(), subscribed by whichever view (ChatSessionBody) is mounted.
    const focusListeners = new Set<() => void>()
    const emitFocusRequest = () => {
        for (const listener of [...focusListeners]) listener()
    }
    const onFocusRequest = (listener: () => void) => {
        focusListeners.add(listener)
        return () => void focusListeners.delete(listener)
    }

    // ── Hidden paths + @file candidates, refreshed on every vault change ───────────────────────
    const hiddenPaths = createMemo<ReadonlySet<string>>(
        () =>
            new Set(
                vaultTree()
                    .filter(e => e.visibility === 'hidden')
                    .map(e => e.path),
            ),
    )
    // Files first, then folders (`Work/`), so a name shared by a note and its folder lists the note
    // first; a folder pick references the whole folder.
    const fileCandidates = createMemo<FileCandidate[]>(() => {
        const visible = vaultTree().filter(e => e.visibility !== 'hidden')
        const top = (path: string) =>
            path.includes('/') ? path.split('/')[0] : undefined
        return [
            ...visible
                .filter(e => e.kind === 'file')
                .map(e => ({
                    label: noteNameFromPath(e.path),
                    path: e.path,
                    folder: top(e.path),
                })),
            ...visible
                .filter(e => e.kind === 'dir')
                .map(e => ({
                    label: `${e.path.slice(e.path.lastIndexOf('/') + 1)}/`,
                    path: e.path,
                    folder: top(e.path),
                    dir: true,
                })),
        ]
    })
    // One shared, in-flight-deduped fetch for every session; the memos above follow the cache.
    createEffect(() => {
        lastChange()
        refreshVaultTree().catch(() => {
            // Keep the last-known tree — better a stale filter than none.
        })
    })

    // ── History panel data ────────────────────────────────────────────────────────────────────
    const [historyOpen, setHistoryOpen] = createSignal(false)
    const [historyLoading, setHistoryLoading] = createSignal(false)
    const [sessions, setSessions] = createSignal<ChatSessionInfo[]>([])
    const [historyScope, setHistoryScope] = createSignal<ChatScope>('user')
    const [historyQuery, setHistoryQuery] = createSignal('')
    const [searchHits, setSearchHits] = createSignal<ChatSearchHit[]>([])
    const [searchLoading, setSearchLoading] = createSignal(false)
    const [defaultVisibility, setDefaultVisibilityLevel] =
        createSignal<ChatVisibility>('all')
    // Bumped after a visibility change or delete so an active content search re-runs: its hits carry
    // the badge level and must not outlive a chat that was just deleted.
    const [searchTick, setSearchTick] = createSignal(0)
    // Debounced content search while the panel is open; clears when the query empties or it closes.
    let searchTimer: ReturnType<typeof setTimeout> | undefined
    // The newest search and list request: an older response that arrives late is dropped.
    let searchSeq = 0
    let loadSeq = 0
    createEffect(() => {
        const seq = ++searchSeq
        const open = historyOpen()
        const q = historyQuery().trim()
        const scope = historyScope() // tracked: flipping the filter re-searches within the new scope
        searchTick() // tracked: a visibility change or delete re-runs the search
        clearTimeout(searchTimer)
        if (!open || !q) {
            setSearchHits([])
            setSearchLoading(false)
            return
        }
        setSearchLoading(true)
        searchTimer = setTimeout(() => {
            void (async () => {
                try {
                    const hits = await api.chatSearch(q, scope)
                    if (seq === searchSeq) setSearchHits(hits)
                } catch {
                    if (seq === searchSeq) setSearchHits([])
                } finally {
                    if (seq === searchSeq) setSearchLoading(false)
                }
            })()
        }, 200)
    })

    // ── Socket state ──────────────────────────────────────────────────────────────────────────
    let ws: WebSocket | undefined
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined
    let reconnectAttempt = 0
    let disposed = false
    // Stopped turns whose `done` has not arrived yet (chatTurnGate.ts).
    let staleDones = 0
    // Ids of messages sent to a mid-turn backend that it has not taken up yet (chatTurnGate.ts).
    let undelivered: string[] = []
    // Claude Code reads a message sent mid-turn into the running turn; other backends get it held
    // here until their turn ends.
    const midTurn = () => providerCan(provider(), 'midTurnMessages')
    // Bumped on every rebind; an async resume replay bails when it no longer holds the latest.
    let bindGen = 0
    // Latched false at each new/resumed session: the desired mode/effort/model are pushed on the
    // session's FIRST manifest; later manifests are reconciled instead (BUG #14).
    let modeEnforced = false
    // The remembered agent is pushed once per session, when both the first manifest and the agent
    // list have arrived (either can come first).
    let agentEnforced = false
    // True while the current binding RESUMES a conversation: the `agents` frame's `current` is that
    // conversation's own agent and is kept, never replaced by the last-picked one.
    let agentResumed = false
    const enforceRememberedAgent = () => {
        if (agentEnforced || !modeEnforced) return
        const list = agents()
        if (!list.length) return
        agentEnforced = true
        const want = rememberedAgentToPush({
            resumed: agentResumed,
            can: providerCan(provider(), 'agents'),
            list,
            want: lastAgent(),
            current: agentValue(),
        })
        if (want) {
            sendJson({ type: 'set_agent', agent: want })
            setAgentValue(want)
        }
    }
    // A resume requested before the socket was OPEN — flushed on the next onopen.
    // onopen sent a `resume` for this reconnect; a session-gone that follows needs no second one
    let resumeSentOnOpen = false
    /** A resume is out and its `history` has not landed yet. */
    let awaitingHistory = false
    /** An error arrived while waiting for that history (a failed spawn): the history must not wipe it. */
    let errorBeforeHistory = false
    let pendingResume: string | null = null
    // True while the current binding RESUMES a conversation: its first manifest's model is adopted,
    // never overridden by the tab/global fallback (Bug #89).
    let resumedSession = false
    // Answers clicked while the socket was down — flushed on the next onopen; the backend's parked
    // prompts survive the grace window, so they still resolve.
    let pendingPermissions: {
        id: string
        behavior: 'allow' | 'deny'
        always: boolean
    }[] = []
    let pendingQuestionResponses: {
        id: string
        answers: Record<string, string> | null
    }[] = []

    const sendJson = (msg: unknown): boolean => {
        if (!ws || ws.readyState !== WebSocket.OPEN) return false
        ws.send(JSON.stringify(msg))
        return true
    }

    // Sent, and no frame has shown the server has it: a socket that died in a sleep takes what is
    // written to it and says nothing.
    let unconfirmed: QueuedTurn[] = []
    // Those sent before a reconnect that asks for no history: the server's `received` and
    // `session-gone` say what became of them.
    let inDoubt: string[] = []
    const sendUser = (turn: QueuedTurn): boolean => {
        if (
            !sendJson({
                type: 'user',
                id: turn.id,
                text: turn.wire,
                provider: provider(),
                permissionMode: permMode(),
                ...(turn.images.length
                    ? {
                          images: turn.images.map(a => ({
                              media_type: a.mediaType,
                              data: a.data,
                          })),
                      }
                    : {}),
            })
        )
            return false
        unconfirmed.push(turn)
        if (midTurn()) undelivered = [...undelivered, turn.id]
        return true
    }
    /** A session this socket asks for starts in the picked mode, so no turn runs in a wider one. */
    const sendOpen = () =>
        sendJson({
            type: 'open',
            provider: provider(),
            permissionMode: permMode(),
        })
    const sendResume = (sessionId: string | null) =>
        sendJson({
            type: 'resume',
            sessionId,
            provider: provider(),
            permissionMode: permMode(),
        })

    const pushUserBubble = (
        text: string,
        atts: readonly ChatAttachment[],
        extra: Partial<UserItem> = {},
    ) =>
        setTranscript(
            produce(
                m =>
                    void m.push({
                        role: 'user',
                        text,
                        sentAt: Date.now(),
                        images: atts.length
                            ? atts.map(
                                  a => `data:${a.mediaType};base64,${a.data}`,
                              )
                            : undefined,
                        ...extra,
                    }),
            ),
        )

    // Every streamed token lands here. `setTranscript(produce(fn))` hands Solid back the RAW array,
    // and setStore deep-unwraps whatever it is given — a walk over every turn and part of the chat,
    // per token. Returning the store proxy instead ends that walk at once (it unwraps to the very
    // array being updated), while produce still writes through Solid's setters so every read updates.
    const applyFrameToTranscript = (frame: ChatFrame) => {
        let touched = false
        setTranscript(raw => {
            produce<TurnItem[]>(m => void (touched = applyChatFrame(m, frame)))(
                raw,
            )
            return transcript as TurnItem[]
        })
        if (touched) emitAppend()
    }

    /** A frame only a turn can cause. A backend that echoes no ids has one message out at a time, so
     *  it shows the server has it. */
    const confirmsSend = (frame: ChatFrame) =>
        (frame.type === 'done' && !frame.idle) ||
        [
            'assistant-text',
            'thinking',
            'tool-use',
            'tool-result',
            'permission',
            'question',
            'result',
        ].includes(frame.type)

    /** Put messages back in the composer, text and images. */
    const toComposer = (turns: readonly QueuedTurn[]) => {
        if (!turns.length) return
        const restored = restoreQueuedComposerState(turns, {
            text: draft(),
            images: attachments(),
        })
        setDraft(restored.text)
        setAttachments(restored.images)
    }

    /** What the server does not have, or cannot be checked against a history: give it back. */
    const giveBackUnconfirmed = (
        lost: (turn: QueuedTurn) => boolean = () => true,
    ) => {
        const turns = unconfirmed.filter(lost)
        if (!turns.length) return
        unconfirmed = unconfirmed.filter(t => !turns.includes(t))
        undelivered = undelivered.filter(id => !turns.some(t => t.id === id))
        setTranscript(produce(m => dropBubbles(m, turns)))
        toComposer(turns)
    }

    const onFrame = (frame: ChatFrame) => {
        // While a history is on its way it alone says what the server holds.
        if (!awaitingHistory && !midTurn() && confirmsSend(frame))
            unconfirmed = []
        switch (frame.type) {
            case 'manifest': {
                setManifest(frame.manifest)
                primeChats()
                if (!modeEnforced) {
                    // First manifest: push the header's desired mode + effort down (Claude-only
                    // capabilities), then resolve the model — enforce a fresh session's persisted
                    // choice, adopt a resumed session's own (Bug #89).
                    modeEnforced = true
                    enforceRememberedAgent()
                    if (
                        providerCan(provider(), 'permissionModes') &&
                        frame.manifest.permissionMode !== permMode()
                    ) {
                        sendJson({
                            type: 'set_permission_mode',
                            mode: permMode(),
                        })
                    }
                    if (providerCan(provider(), 'effort') && effort())
                        sendJson({ type: 'set_effort', effort: effort() })
                    // Toggled before the backend session existed: tell it now.
                    if (isPrivate()) sendPrivate()
                    const wasResume = resumedSession
                    resumedSession = false // consumed — later manifests reconcile instead
                    const modelDecision = resolveInitialModel(
                        lastModel(),
                        frame.manifest.model,
                        wasResume,
                    )
                    if (modelDecision && 'enforce' in modelDecision) {
                        sendJson({
                            type: 'set_model',
                            model: modelDecision.enforce,
                        })
                        // setModel triggers no manifest — reflect the override optimistically.
                        setManifest({
                            ...frame.manifest,
                            model: modelDecision.enforce,
                        })
                    } else if (modelDecision && 'adopt' in modelDecision) {
                        const adopted =
                            modelOptionFor(modelDecision.adopt, models()) ??
                            modelDecision.adopt
                        rememberModel(adopted, { global: !wasResume })
                    }
                } else {
                    // Later manifests: adopt a genuine plan-mode exit, re-enforce any other drift
                    // (FEATURE #35); adopt only a genuinely different model, per-tab (Bug #89).
                    const decision = reconcilePermissionMode(
                        permMode(),
                        frame.manifest.permissionMode,
                    )
                    if (decision && 'adopt' in decision)
                        setPermMode(decision.adopt)
                    else if (decision && 'enforce' in decision)
                        sendJson({
                            type: 'set_permission_mode',
                            mode: decision.enforce,
                        })
                    const modelDrift = reconcileManifestModel(
                        lastModel(),
                        frame.manifest.model,
                        models(),
                    )
                    if (modelDrift)
                        rememberModel(modelDrift.adopt, { global: false })
                }
                break
            }
            case 'mcp-status':
                setManifest(m => m && { ...m, mcpServers: frame.mcpServers })
                break
            case 'retry':
                setRetryNote(retryLabel(frame))
                break
            case 'user-message':
            case 'assistant-text':
            case 'thinking':
            case 'tool-use':
            case 'tool-result':
            case 'permission':
            case 'question':
                // Any model output means the retry succeeded.
                setRetryNote(null)
                applyFrameToTranscript(frame)
                const ask = askOf(frame)
                if (ask && !closedAsks.has(ask.id)) setAsks(all => [...all.filter(a => a.id !== ask.id), ask])
                break
            case 'subagent':
                setSubagents(list => applySubagentFrame(list, frame))
                break
            case 'background':
                setBackgroundWork(frame.running)
                break
            case 'result':
                // Don't clobber the specific message an earlier `error` frame already set.
                setRetryNote(null)
                if (frame.isError && !turnError())
                    setTurnError('The turn ended with an error.')
                applyFrameToTranscript(frame)
                break
            case 'done': {
                if (midTurn()) {
                    const d = deliveryDone(undelivered, frame.idle)
                    if (!d.pending.length && undelivered.length)
                        releaseUndelivered()
                    undelivered = d.pending
                    if (d.finished) {
                        setStreaming(false)
                        endAsks()
                    }
                    break
                }
                const gate = gateDone(staleDones, frame.idle)
                staleDones = gate.stale
                if (!gate.finished) {
                    // the stopped turn's done — a newer turn may be running
                    if (!streaming()) endAsks()
                    break
                }
                // nothing waits any more, and a yes to the card counts for the next time
                endAsks()
                setRetryNote(null)
                setStreaming(false)
                // The history a reconnect asked for would wipe a bubble sent now; it sends it.
                if (!awaitingHistory) dispatchQueued()
                break
            }
            case 'received':
                // A session still alive keeps what reached it: the bubble stays for its answer.
                giveBackUnconfirmed(
                    t => inDoubt.includes(t.id) && !frame.ids.includes(t.id),
                )
                break
            case 'delivered':
                unconfirmed = unconfirmed.filter(t => !frame.ids.includes(t.id))
                undelivered = settleDelivered(undelivered, frame.ids)
                applyFrameToTranscript(frame)
                // A turn now runs on it — after a Stop, the message sent mid-turn still gets its answer.
                setStreaming(true)
                break
            case 'models':
                setModels(frame.models)
                break
            case 'agents':
                setAgents(frame.agents)
                setAgentValue(frame.current)
                enforceRememberedAgent()
                break
            case 'model-refused':
                // The backend would not run `model`: show what it kept and stop sending the id.
                forgetModel(storage, provider(), chatId, frame.model)
                setLastModel(frame.current)
                {
                    const m = manifest()
                    if (m) setManifest({ ...m, model: frame.current })
                }
                break
            case 'auth':
                setAuthProviders(frame.providers)
                break
            case 'title':
                // Names this TAB (chatId), independent of the internal id New swaps to. A resumed
                // conversation keeps the name it has: a backend that titles a chat off a prompt
                // would otherwise rename it after its next message.
                if (!frame.resumed || !chatTitle(chatId))
                    publishChatTitle(chatId, frame.title)
                rememberSession()
                break
            case 'session':
                // Keyed by the durable tab id so reopening the tab resumes THIS conversation — unless
                // it is private, since it will be erased when it ends.
                // The message after an ended conversation started another one: the old name is not its.
                if (conversationOver && frame.sessionId !== lastSessionId)
                    publishChatTitle(chatId, '')
                conversationOver = false
                lastSessionId = frame.sessionId
                rememberSession()
                publishChatOrigin(chatId, frame.origin)
                break
            case 'context':
                setContext({
                    percentage: frame.percentage,
                    totalTokens: frame.totalTokens,
                    maxTokens: frame.maxTokens,
                })
                break
            case 'history': {
                resumeSentOnOpen = false // the answer to onopen's reconnect resume has landed
                // The server's answer to `resume`: the whole conversation so far. It supersedes
                // anything already streamed to this socket, so the transcript is rebuilt from it (an empty history keeps a held transcript)
                // (manifest, model, mode and provider stay), through the same applier live frames use.
                // What was sent into a dead socket goes out once more, unless it did already or Stop
                // was pressed since: then it goes back to the composer.
                const lost = lostMessages(unconfirmed, transcript, frame.frames)
                unconfirmed = []
                const again = lost.filter(t => !t.resent && !t.stopped)
                toComposer(lost.filter(t => t.resent || t.stopped))
                setTranscript(prev =>
                    transcriptAfterHistory(prev, frame.frames),
                )
                // A kept transcript still shows them as sent.
                if (!frame.frames.length)
                    setTranscript(produce(m => dropBubbles(m, lost)))
                setQueuedTurns(q => [
                    ...again.map(t => ({ ...t, resent: true })),
                    ...q,
                ])
                // The strip is rebuilt from the subagent frames the history carries.
                setSubagents(subagentsFromHistory(frame.frames))
                // A session still alive says its own count right after.
                setBackgroundWork(0)
                // A turn held here never reached the server, so no history carries it.
                for (const t of queuedTurns()) {
                    if (
                        !transcript.some(
                            i => i.role === 'user' && i.queueId === t.id,
                        )
                    )
                        pushUserBubble(t.text, t.images, {
                            queued: true,
                            queueId: t.id,
                        })
                }
                if (!errorBeforeHistory) setTurnError(null)
                errorBeforeHistory = awaitingHistory = false
                hasTurn = true
                staleDones = gateError() // the history replaces the transcript: no stale `done` can still arrive
                undelivered = []
                setRetryNote(null)
                setStreaming(frame.turnActive)
                // The history ends with what still waits for an answer.
                setAsks(held =>
                    frame.turnActive
                        ? frame.frames
                              .flatMap(f => askOf(f) ?? [])
                              .filter(a => !closedAsks.has(a.id))
                              .map(a => held.find(h => h.id === a.id) ?? a)
                        : [],
                )
                if (!frame.turnActive || midTurn()) flushQueued()
                emitAppend(true, true)
                break
            }
            case 'error':
                setRetryNote(null)
                staleDones = gateError() // an error ends the turn with no `done`; nothing stale can still arrive
                releaseUndelivered()
                setStreaming(false)
                endAsks()
                // A session that cannot start sends no history to check against. Any other error,
                // bar a gone session, is the server answering about what it was sent.
                if (awaitingHistory && SETUP_CODES.includes(frame.code!))
                    giveBackUnconfirmed()
                else if (frame.code === 'session-gone')
                    // The session took what it had with it.
                    giveBackUnconfirmed(t => inDoubt.includes(t.id))
                else if (!awaitingHistory) unconfirmed = []
                if (frame.ended || frame.code === 'session-gone') {
                    // The next session is a fresh one: it needs mode, effort, agent and the private
                    // flag pushed again by its first manifest.
                    modeEnforced = false
                    agentEnforced = false
                }
                if (frame.ended) {
                    conversationOver = true
                    resumedSession = agentResumed = false
                }
                if (frame.code === 'session-gone') {
                    // The chat ended while the app was disconnected: carry on silently where possible.
                    const action = sessionGoneAction({
                        lastSessionId: resumableSessionId(
                            lastSessionId,
                            hasTurn,
                        ),
                        isPrivate: isPrivate(),
                    })
                    resumedSession = agentResumed = action.kind === 'resume'
                    // onopen already sent this resume for the reconnect; the server answers it from disk
                    const alreadyResumed = resumeSentOnOpen
                    resumeSentOnOpen = false
                    if (action.kind === 'resume') {
                        if (!alreadyResumed) {
                            awaitingHistory = true
                            sendResume(action.sessionId)
                        }
                    } else if (action.kind === 'open') sendOpen()
                    else setTurnError(action.message)
                } else if (frame.code === 'no-claude') setSetupError('claude')
                else if (frame.code === 'no-opencode') setSetupError('opencode')
                // codex + the ACP drivers: the active backend's CLI is missing → the setup screen
                else if (frame.code === 'no-binary') setSetupError(provider())
                else if (frame.code === 'visibility-refused')
                    setGateRefusal({
                        binary: frame.binary ?? '',
                        message: frame.message,
                    })
                else {
                    // Stopped from outside the app (a shutdown, an install): shown, not saved as an app error
                    if (frame.code !== 'stopped')
                        recordError(
                            `chat: ${provider()} turn`,
                            frame.message || 'Something went wrong.',
                        )
                    setTurnError(frame.message || 'Something went wrong.')
                    if (awaitingHistory) errorBeforeHistory = true
                    // The session ended — a queued follow-up still gets dispatched on a fresh one.
                    dispatchQueued()
                }
                // An ended private conversation is erased, so nothing here may still name or resume it.
                if (isPrivate() && (frame.ended || frame.code === 'session-gone')) {
                    publishChatTitle(chatId, '')
                    lastSessionId = null
                    hasTurn = false
                }
                break
        }
    }

    /** Send the front queued turn, if any: un-dim its bubble and flip back to streaming. If the socket
     *  is down the turn stays queued for the next turn-end (or the user's cancel). True = sent. */
    const dispatchQueued = (): boolean => {
        const q = queuedTurns()
        if (!q.length) return false
        const next = q[0]
        if (!sendUser(next)) return false
        setQueuedTurns(q.slice(1))
        setTranscript(
            produce(m => {
                for (const item of m) {
                    if (item.role === 'user' && item.queueId === next.id) {
                        item.queued = false
                        item.queueId = undefined
                        return
                    }
                }
            }),
        )
        setStreaming(true)
        return true
    }

    /** Send what is queued with no turn running: a backend that reads mid-turn takes it all, others
     *  one per turn. */
    const flushQueued = () => {
        while (dispatchQueued() && midTurn()) {}
    }

    /** Messages the backend will never take up (the turn errored, or a reconnect found it idle) stop
     *  showing as queued: they stay in the transcript as sent. */
    const releaseUndelivered = () => {
        if (!undelivered.length) return
        const ids = undelivered
        undelivered = []
        applyFrameToTranscript({ type: 'delivered', ids })
    }

    const cancelQueued = (queueId: string) => {
        setQueuedTurns(q => q.filter(t => t.id !== queueId))
        setTranscript(
            produce(m => {
                const i = m.findIndex(
                    item => item.role === 'user' && item.queueId === queueId,
                )
                if (i >= 0) m.splice(i, 1)
            }),
        )
    }

    const connect = () => {
        // Pin the active chat id so a reconnect resumes the same backend session; `rebind=1` marks a
        // RECONNECT so the server says explicitly when the expected session was already torn down.
        const isReconnect = reconnectAttempt > 0
        const rebind = isReconnect ? '&rebind=1' : ''
        ws = new WebSocket(
            socketUrl(
                `/chat?chatId=${encodeURIComponent(activeChatId())}${rebind}`,
            ),
        )
        ws.onopen = () => {
            reconnectAttempt = 0
            resumeSentOnOpen = false
            awaitingHistory = errorBeforeHistory = false
            inDoubt = []
            setTurnError(null)
            // A socket that died in a sleep may have swallowed it, so a private chat says so again.
            if (isReconnect && (isPrivate() || privateUnsent))
                privateUnsent = !sendPrivate()
            // Answers first: what a resume brings back is what is still unanswered.
            if (pendingPermissions.length) {
                const queued = pendingPermissions
                pendingPermissions = []
                for (const p of queued)
                    sendJson({ type: 'permission_response', ...p })
            }
            if (pendingQuestionResponses.length) {
                const queued = pendingQuestionResponses
                pendingQuestionResponses = []
                for (const q of queued)
                    sendJson({
                        type: 'question_response',
                        id: q.id,
                        ...(q.answers
                            ? { answers: q.answers }
                            : { cancelled: true }),
                    })
            }
            if (pendingResume) {
                const sid = pendingResume
                pendingResume = null
                rememberProvider(provider())
                awaitingHistory = true
                sendResume(sid)
            } else if (
                isReconnect &&
                reconnectResumeId({
                    hasTurn,
                    lastSessionId,
                    isPrivate: isPrivate(),
                })
            ) {
                // A sleep leaves the old socket half-open, so frames sent into it are lost: replay
                // the whole conversation from the server (its `history` replaces the transcript).
                resumeSentOnOpen = true
                awaitingHistory = true
                sendResume(lastSessionId)
            } else if (!isReconnect) {
                // First open: eagerly spawn so manifest/models/mode land before the first message.
                rememberProvider(provider())
                sendOpen()
            } else inDoubt = unconfirmed.map(t => t.id)
        }
        ws.onmessage = ev => {
            try {
                onFrame(JSON.parse(ev.data as string) as ChatFrame)
            } catch {
                /* ignore unparseable frames */
            }
        }
        ws.onclose = () => {
            if (disposed) return
            if (streaming()) setTurnError('Connection lost — reconnecting…')
            const delay = backoffDelay(reconnectAttempt)
            reconnectAttempt++
            reconnectTimer = setTimeout(() => {
                if (!disposed) connect()
            }, delay)
        }
        ws.onerror = () => {
            /* surfaced via onclose → reconnect */
        }
    }

    // ── Draft + attachments ───────────────────────────────────────────────────────────────────
    /** Append `token` to the draft, first adding `sep` when the draft ends in a non-space. */
    const appendToDraft = (token: string, sep: string) =>
        setDraft(cur =>
            cur.length && !/\s$/.test(cur)
                ? `${cur}${sep}${token}`
                : `${cur}${token}`,
        )

    /** Stage each accepted image File as a base64 attachment, in order; refusals set an inline notice. */
    const addImageFiles = async (files: File[]) => {
        for (const f of files) {
            const decision = imageIntakeDecision(f)
            if (!decision.ok) {
                setTurnError(decision.message)
                continue
            }
            // Shrunk first, so a screenshot weighs what the model reads and several fit one message.
            const att = await readImageFile(await shrinkImageFile(f))
            if (!att) {
                setTurnError(unsupportedImage(f.type).message)
                continue
            }
            if (attachmentWouldOverflow(attachments(), att)) {
                setTurnError(NO_ROOM_MESSAGE)
                continue
            }
            setAttachments(a => [...a, att])
        }
    }

    /** Append absolute paths to the draft, one per line (whitespace-safe). */
    const appendPathsToDraft = (paths: string[]) => {
        if (!paths.length) return
        appendToDraft(`${paths.join('\n')}\n`, '\n')
    }

    /** HEIC/HEIF → a JPEG File via the backend (POST /convert/heic); null when undecodable. */
    const heicToJpegFile = async (
        bytes: ArrayBuffer,
        name: string,
    ): Promise<File | null> => {
        try {
            const jpeg = await api.convertHeic(bytes)
            return new File([jpeg], basename(jpegNameFor(name)), {
                type: 'image/jpeg',
            })
        } catch (e) {
            console.error('heic conversion failed', e)
            recordError('heic conversion failed', e)
            return null
        }
    }

    /** Intake for REAL filesystem paths (native drop, Finder paste): images attach, everything else is
     *  referenced in place. Nothing is silently discarded. */
    const addDroppedPaths = async (paths: string[]) => {
        if (!paths.length) return
        const refs: string[] = []
        let readFile: ((p: string) => Promise<Uint8Array>) | null = null
        if (paths.some(p => classifyIntake(p) !== 'other')) {
            try {
                ;({ readFile } = await import('@tauri-apps/plugin-fs'))
            } catch (e) {
                console.error('fs plugin import failed', e)
                recordError('fs plugin import failed', e)
            }
        }
        for (const p of paths) {
            const kind = classifyIntake(p)
            if (kind === 'other' || !readFile) {
                refs.push(p)
                continue
            }
            let bytes: Uint8Array
            try {
                bytes = await readFile(p)
            } catch (e) {
                console.error('native drop read failed', e)
                recordError('native drop read failed', e)
                refs.push(p) // unreadable HERE, but the agent may still be able to open it
                continue
            }
            // Too big to inline → referenced instead of refused.
            if (bytes.byteLength > MAX_IMAGE_BYTES) {
                refs.push(p)
                continue
            }
            const mime = imageMimeFromName(p)
            if (kind === 'image' && mime) {
                await addImageFiles([
                    new File([bytes as BlobPart], basename(p), { type: mime }),
                ])
                continue
            }
            const jpeg = await heicToJpegFile(
                bytes.buffer.slice(
                    bytes.byteOffset,
                    bytes.byteOffset + bytes.byteLength,
                ) as ArrayBuffer,
                p,
            )
            if (jpeg) await addImageFiles([jpeg])
            else refs.push(p) // couldn't transcode — hand the agent the original path
        }
        appendPathsToDraft(refs)
        emitFocusRequest()
    }

    /** Intake for BYTES with no path (paste, browser drop): images attach, everything else is staged to
     *  the scratch dir (POST /tmp-file) so it HAS a path to reference. */
    const addDroppedFiles = async (files: File[]) => {
        if (!files.length) return
        const refs: string[] = []
        for (const f of files) {
            // A real MIME rescues an extension-less clipboard blob (a pasted screenshot).
            const byName = classifyIntake(f.name)
            const kind =
                byName === 'other' && CHAT_IMAGE_MIME.has(f.type)
                    ? 'image'
                    : byName
            if (kind === 'image' && f.size <= MAX_IMAGE_BYTES) {
                // Re-stamp the MIME from the extension: OS drags often hand over an empty/wrong type.
                const mime = imageMimeFromName(f.name) ?? f.type
                await addImageFiles([
                    f.type === mime ? f : new File([f], f.name, { type: mime }),
                ])
                continue
            }
            if (kind === 'heic' && f.size <= MAX_IMAGE_BYTES) {
                const jpeg = await heicToJpegFile(await f.arrayBuffer(), f.name)
                if (jpeg) {
                    await addImageFiles([jpeg])
                    continue
                }
                // fall through — stage the original so the drop still produces something usable
            }
            try {
                refs.push(
                    await api.stageTmpFile(
                        f.name || 'pasted-file',
                        await f.arrayBuffer(),
                    ),
                )
            } catch (e) {
                setTurnError(
                    `Couldn't stage "${f.name || 'pasted file'}" — see console.`,
                )
                console.error('tmp staging failed', e)
                recordError('tmp staging failed', e)
            }
        }
        appendPathsToDraft(refs)
        emitFocusRequest()
    }

    const removeAttachment = (index: number) =>
        setAttachments(a => a.filter((_, idx) => idx !== index))

    /** Apply a CLIENT-SIDE slash command (`/rename`, `/color`). True = consumed (clear the
     *  draft); false = refused with an inline error, draft kept for correction. */
    const applyLocalCommand = (
        cmd: ReturnType<typeof parseChatSlashCommand>,
    ): boolean => {
        if (!cmd) return false
        if (cmd.kind === 'new') {
            startNewChat()
            setDraft(cmd.rest)
            return true
        }
        if (cmd.kind === 'rename') {
            window.dispatchEvent(
                new CustomEvent('bismuth-chat-rename', {
                    detail: { chatId, name: cmd.name },
                }),
            )
            setTurnError(null)
            return true
        }
        const resolved = resolveChatColorArg(cmd.arg)
        if (resolved === undefined) {
            setTurnError(
                `Unknown color "${cmd.arg}" — use a swatch name (e.g. blue) or a hex like #ffcc00.`,
            )
            return false
        }
        setChatColor(chatId, resolved)
        setTurnError(null)
        return true
    }

    // ── Sending ───────────────────────────────────────────────────────────────────────────────
    // Set while a send waits on its comment read, so a second Enter cannot send the draft twice.
    let sending = false
    // Comment text read just before a deliver call, which takes it synchronously (deliver itself
    // cannot wait on a read, and its callers pin its signature).
    let pendingComments: { path: string; markdown: string }[] = []
    const takeCommentSources = () => {
        const cs = pendingComments
        pendingComments = []
        return cs
    }
    const send = () => {
        const text = draft().trim()
        const atts = attachments()
        if ((!text && atts.length === 0) || setupError() || gateRefusal())
            return
        if (startsWithSlashCommand(text)) {
            const cmd = parseChatSlashCommand(text)
            if (cmd) {
                if (applyLocalCommand(cmd)) {
                    countCommandUse(text)
                    if (cmd.kind !== 'new') setDraft('')
                }
                return
            }
        }
        const slashRefusal = slashImageRefusal(text, atts.length)
        if (slashRefusal) {
            setTurnError(slashRefusal)
            return
        }
        if (attachmentsTooLarge(atts)) {
            setTurnError(
                'Those images are too large to send together — remove one or attach a smaller image.',
            )
            return
        }
        if (sending) return
        sending = true
        void (async () => {
            try {
                const cs = startsWithSlashCommand(text) ? [] : await loadCommentSources()
                pendingComments = cs
                try {
                    if (deliver(text, atts)) {
                        countCommandUse(text)
                        // The comment read awaits: clear only what was sent, so text typed or an
                        // image pasted meanwhile survives.
                        const d = draft()
                        if (d.trim() === text) setDraft('')
                        else if (d.trimStart().startsWith(text))
                            setDraft(d.trimStart().slice(text.length).trimStart())
                        setAttachments(a => a.filter(x => !atts.includes(x)))
                    }
                } finally {
                    pendingComments = []
                }
            } finally {
                sending = false
            }
        })()
    }

    /** A sent message that leads with a known command counts one use of it, which ranks the `/`
     *  popover (a pasted `/Users/…` path is not a command and counts nothing). */
    const countCommandUse = (text: string) => {
        const name = leadingSlashCommand(text)
        if (name && slashCommands().includes(name)) recordUse(slashKey(name))
    }

    /** Put `text` on the wire as a user message — editor context preamble, queued while a reply
     *  streams. Shared by `send` (draft + attachments) and `sendText` (a bare string). False = the
     *  socket is down; the caller keeps whatever it was sending. */
    const deliver = (text: string, atts: ChatAttachment[]): boolean => {
        hasTurn = true
        rememberSession()
        // Editor context rides the WIRE only; skipped for slash commands (a preamble breaks them).
        const preamble = startsWithSlashCommand(text)
            ? ''
            : buildEditorContext(
                  hiddenPaths(),
                  getChatReferences(chatId),
                  getChatInstruction(chatId),
                  takeCommentSources(),
              )
        const wire = preamble ? `${preamble}\n\n${text}` : text
        // A mid-turn backend echoes the id in `delivered` once it takes the message up.
        const turn = { id: crypto.randomUUID(), wire, text, images: atts }
        const notSent = () => {
            // Draft preserved so the user can retry.
            setTurnError(
                'Not connected to the backend — message not sent. Reconnecting…',
            )
            return false
        }
        if (streaming()) {
            if (midTurn()) {
                // A backend that reads mid-turn: send now, shown queued until it is taken up.
                if (!sendUser(turn)) return notSent()
                pushUserBubble(text, atts, { queued: true, deliveryId: turn.id })
            } else {
                // STAGE the message with its context captured now; `done` sends it.
                setQueuedTurns(q => [...q, turn])
                pushUserBubble(text, atts, { queued: true, queueId: turn.id })
            }
        } else {
            if (!sendUser(turn)) return notSent()
            setTurnError(null)
            pushUserBubble(text, atts)
            setStreaming(true)
        }
        clearChatReferences(chatId)
        emitAppend(true) // sending always re-pins to the bottom
        return true
    }

    // Texts whose `sendText` waits on its comment read, so a second press cannot send one twice.
    const sendingTexts = new Set<string>()
    /** Send `text` as the user's next message without touching the draft or attachments (a chat
     *  button's `send`). Same gates as `send`; a slash command is not interpreted. */
    const sendText = async (text: string): Promise<boolean> => {
        const t = text.trim()
        if (!t || setupError() || gateRefusal() || sendingTexts.has(t)) return false
        sendingTexts.add(t)
        return loadCommentSources()
            .then(cs => {
                pendingComments = cs
                try {
                    return deliver(t, [])
                } finally {
                    pendingComments = []
                }
            })
            .finally(() => sendingTexts.delete(t))
    }

    /** Give the queued turns back to the composer, text and images, and drop their bubbles. */
    const restoreQueued = () => {
        const queued = queuedTurns()
        if (!queued.length) return
        toComposer(queued)
        emitFocusRequest()
        setQueuedTurns([])
        setTranscript(produce(m => dropBubbles(m, queued)))
    }

    const stop = () => {
        // Socket down: the stop can't reach the backend — don't flip to idle while the turn runs on.
        if (!sendJson({ type: 'stop' })) {
            setTurnError(
                "Not connected to the backend — couldn't stop. Reconnecting…",
            )
            return
        }
        const wasRunning = streaming()
        staleDones = gateStop(staleDones, wasRunning)
        unconfirmed = unconfirmed.map(t => ({ ...t, stopped: true }))
        setRetryNote(null)
        setStreaming(false)
        endAsks()
        // Stop cancels the queue too; a message already sent mid-turn stays: it gets its answer.
        restoreQueued()
        setTranscript(
            produce(m => {
                if (wasRunning) markStopped(m)
                // The aborted turn's unanswered prompts are moot — mark them cancelled.
                for (const item of m) {
                    if (item.role !== 'assistant') continue
                    for (const part of item.parts) {
                        if (
                            (part.kind === 'permission' ||
                                part.kind === 'question') &&
                            !part.answered &&
                            !part.cancelled
                        )
                            part.cancelled = true
                    }
                }
            }),
        )
    }

    const answerPermission = (
        id: string,
        behavior: 'allow' | 'deny',
        always: boolean,
    ) => {
        if (!sendJson({ type: 'permission_response', id, behavior, always })) {
            pendingPermissions.push({ id, behavior, always })
        }
        dropAsk(id)
        setTranscript(
            produce(m => {
                for (const item of m) {
                    if (item.role !== 'assistant') continue
                    const part = item.parts.find(
                        p => p.kind === 'permission' && p.id === id,
                    ) as PermissionPart | undefined
                    if (part) {
                        part.answered = { behavior, always }
                        return
                    }
                }
            }),
        )
    }

    const answerQuestion = (
        id: string,
        answers: Record<string, string> | null,
    ) => {
        if (
            !sendJson({
                type: 'question_response',
                id,
                ...(answers ? { answers } : { cancelled: true }),
            })
        ) {
            pendingQuestionResponses.push({ id, answers })
        }
        setTranscript(
            produce(m => {
                for (const item of m) {
                    if (item.role !== 'assistant') continue
                    const part = item.parts.find(
                        p => p.kind === 'question' && p.id === id,
                    ) as QuestionPart | undefined
                    if (part) {
                        if (answers) part.answered = answers
                        else part.cancelled = true
                        return
                    }
                }
            }),
        )
    }

    const setPermissionMode = (mode: string) => {
        setPermMode(mode)
        persistMode(storage, mode)
        sendJson({ type: 'set_permission_mode', mode })
    }
    // Session-local: sets the signal (which the first-manifest push and every later reconcile read, so
    // it holds for this session) and tells the server, but never touches the persisted last mode.
    const setPermissionModeLocal = (mode: PermissionMode) => {
        setPermMode(mode)
        sendJson({ type: 'set_permission_mode', mode })
    }

    const switchModel = (model: string) => {
        sendJson({ type: 'set_model', model })
        rememberModel(model)
        const m = manifest()
        if (m) setManifest({ ...m, model })
    }

    const switchAgent = (name: string) => {
        if (!name) return
        sendJson({ type: 'set_agent', agent: name })
        setAgentValue(name)
        setLastAgent(name)
        persistAgent(storage, name)
    }
    const cycleAgent = () => {
        const next = nextAgent(agents(), agentValue())
        if (next) switchAgent(next)
    }

    const switchEffort = (level: string) => {
        rememberEffort(level)
        sendJson({ type: 'set_effort', effort: level })
    }

    // The private toggle. The backend decides at the moment the conversation ends, so flipping it
    // either way mid-conversation just moves that decision; the tab only remembers a conversation it
    // will be able to resume.
    const [isPrivate, setIsPrivate] = createSignal(false)
    let lastSessionId: string | null = null
    // True once this conversation has a turn (one sent here, or a resumed history). A backend can
    // name its session before any turn (Claude's eager start), when nothing is on disk to resume
    // yet: remembering that id makes a reopened, never-used chat fail with "No conversation found".
    let hasTurn = false
    // The backend said this conversation is over; a `session` frame with another id starts the next.
    let conversationOver = false
    const rememberSession = () => {
        if (hasTurn && lastSessionId && !isPrivate())
            rememberChatSession(chatId, lastSessionId, chatTitle(chatId))
    }
    // The toggle was turned while the socket was down: told on the next onopen.
    let privateUnsent = false
    const sendPrivate = () =>
        sendJson({
            type: 'set_private',
            private: isPrivate(),
            ...(lastSessionId ? { sessionId: lastSessionId } : {}),
        })
    const setPrivate = (on: boolean) => {
        setIsPrivate(on)
        privateUnsent = !sendPrivate()
        if (on) forgetChatSession(chatId)
        else rememberSession()
    }

    // ── New chat / resume / provider switch ───────────────────────────────────────────────────
    /** Wipe the transcript + transient turn state back to empty (shared by New, resume, provider). */
    const resetTranscript = () => {
        bindGen++
        staleDones = 0
        undelivered = []
        setTranscript([])
        endAsks()
        setSubagents([])
        setBackgroundWork(0)
        setStreaming(false)
        setTurnError(null)
        setRetryNote(null)
        setManifest(null)
        setPermMode(readLastMode(storage))
        setEffort(readLastEffort(storage))
        setQueuedTurns([])
        unconfirmed = []
        setContext(null)
        clearChatReferences(chatId)
        publishChatTitle(chatId, '')
        publishChatOrigin(chatId, null)
        // A new conversation starts public; the one just left already carries its own flag.
        setIsPrivate(false)
        lastSessionId = null
        hasTurn = false
        conversationOver = false
    }

    /** Detach a socket's handlers, then close it — its async close must not schedule a reconnect. */
    const closeSocket = (sock: WebSocket | undefined, reason: string) => {
        if (!sock) return
        sock.onclose = null
        sock.onmessage = null
        sock.onerror = null
        try {
            sock.close(1000, reason)
        } catch {
            /* ignore */
        }
    }

    /** Tear the current WS down cleanly and reconnect on `id`. */
    const reconnectOn = (id: string) => {
        started = true
        bindGen++
        staleDones = 0
        undelivered = []
        unconfirmed = []
        clearTimeout(reconnectTimer)
        reconnectAttempt = 0
        modeEnforced = false
        agentEnforced = false
        agentResumed = false
        setAgents([])
        setAgentValue('')
        pendingResume = null
        pendingPermissions = []
        pendingQuestionResponses = []
        // Detach the OLD socket's handlers before closing, or its async close would schedule a stray
        // reconnect that opens a second socket on the new id.
        closeSocket(ws, 'switch')
        setActiveChatId(id)
        connect()
    }

    /** Move this chat to another backend: its pick, models, sign-ins and setup screens. */
    const adoptProvider = (next: ChatProviderChoice) => {
        // Set BEFORE rememberProvider: the latch flips the resolution, and the start effect below
        // must not open a socket that reconnectOn is about to replace.
        started = true
        rememberProvider(next)
        setModels([])
        setAuthProviders(null)
        setLastModel(readLastModel(storage, next, chatId))
        // The old provider's conversation can't be resumed by the new one.
        forgetChatSession(chatId)
        setSetupError(null)
        setGateRefusal(null)
    }

    const switchProvider = (p: string) => {
        const next = sanitizeChatProvider(p, provider())
        // An unstarted chat's provider is only a placeholder, so naming it still opens a session.
        if (next === provider() && started) return
        adoptProvider(next)
        setHistoryOpen(false)
        resetTranscript()
        reconnectOn(crypto.randomUUID())
        emitFocusRequest()
    }

    const retrySetup = () => {
        setSetupError(null)
        setGateRefusal(null)
        setLastModel(readLastModel(storage, provider(), chatId))
        reconnectOn(crypto.randomUUID())
    }

    const applyPreset = (preset: ChatPreset) => {
        const next = sanitizeChatProvider(preset.provider, provider())
        if (next !== provider()) {
            // Seed the new connector's model + effort where a fresh session reads them, then switch:
            // the first manifest enforces both (onFrame's `modeEnforced` branch), so no frame is
            // sent to a socket that is about to close.
            if (preset.model) persistModel(storage, next, chatId, preset.model)
            if (preset.effort) persistEffort(storage, preset.effort)
            switchProvider(next)
            return
        }
        if (preset.model && preset.model !== displayModelValue())
            switchModel(preset.model)
        // effortOptions() already tracks the model just switched to (displayModelValue reads the
        // optimistic manifest), so a level that model does not offer is skipped, not sent.
        const levels = effortOptions()
        if (
            preset.effort &&
            providerCan(next, 'effort') &&
            preset.effort !== effort() &&
            (levels.length === 0 || levels.some(o => o.value === preset.effort))
        )
            switchEffort(preset.effort)
    }

    const startNewChat = () => {
        setHistoryOpen(false)
        resetTranscript()
        resumedSession = false
        reconnectOn(crypto.randomUUID())
        emitFocusRequest()
    }

    /** Opens on the rows last read for the scope and refreshes them; "Loading…" shows only when there
     *  are none. `quiet` keeps the current rows on screen while refetching (after an edit). */
    const loadSessions = async (quiet = false) => {
        const seq = ++loadSeq
        const scope = historyScope()
        const show = (list: ChatSessionInfo[]) => {
            if (seq !== loadSeq) return
            if (!sameChats(list, sessions())) setSessions(list)
            setHistoryLoading(false)
        }
        if (!quiet) {
            const kept = heldChats(scope)
            if (kept) show(kept)
            else setHistoryLoading(true)
        }
        try {
            const [list, def] = await Promise.all([
                fetchChats(scope, quiet ? undefined : show),
                api.chatVisibilityDefault().catch(() => defaultVisibility()),
            ])
            if (seq !== loadSeq) return
            show(list)
            setDefaultVisibilityLevel(def)
        } catch {
            // Rows already on screen stay: they are the last ones known.
            if (seq === loadSeq && historyLoading()) setSessions([])
        } finally {
            if (seq === loadSeq) setHistoryLoading(false)
        }
    }

    /** Run a visibility/delete write, then refetch so badges and rows match the server. The list
     *  refetch happens even when the write fails — the server state is the truth either way. */
    const mutateHistory = async (write: () => Promise<unknown>) => {
        try {
            await write()
        } catch (e) {
            pushFailureToast(`Chat change failed: ${(e as Error).message}`, e)
        }
        forgetHeldChats()
        const listed = loadSessions(true)
        setSearchTick(n => n + 1)
        await listed
    }

    const selectHistoryScope = (scope: ChatScope) => {
        if (scope === historyScope()) return
        setHistoryScope(scope)
        setSessions([]) // drop the old scope's rows so they can't flash under the new filter
        void loadSessions()
    }

    const openHistory = async () => {
        const next = !historyOpen()
        setHistoryOpen(next)
        if (!next) return
        setHistoryQuery('')
        setHistoryScope('user')
        await loadSessions()
    }

    /** Resume a past session: clean reconnect FIRST (so no stray frame from the abandoned turn lands),
     *  the new socket's onopen sends the resume and the server's `history` frame fills the transcript. */
    const resumeSession = async (sessionId: string) => {
        // Read by session id: the live title may belong to another conversation, or predate a save
        // another window made.
        const title = recallChatTitle(chatId, sessionId)
        // A chat from another backend's store resumes on that backend: switch first, so the resume
        // and the replay below go to the store that holds it.
        const owner =
            sessions().find(s => s.sessionId === sessionId)?.provider ??
            searchHits().find(h => h.sessionId === sessionId)?.provider
        if (owner && owner !== provider())
            adoptProvider(sanitizeChatProvider(owner, provider()))
        setHistoryOpen(false)
        resetTranscript()
        if (title) publishChatTitle(chatId, title)
        hasTurn = true // a resumed conversation already has turns on disk
        lastSessionId = sessionId // the conversation this tab is bound to; session-gone resumes it
        emitFocusRequest()
        reconnectOn(activeChatId())
        pendingResume = sessionId // set AFTER reconnectOn — the new socket's onopen flushes it
        resumedSession = true
        agentResumed = true
        // The socket's `history` frame answers the resume and fills the transcript.
    }

    /** Quote `text` as a markdown blockquote prefixed onto the draft (ChatView replyToMessage). */
    const quoteReply = (text: string) => {
        const trimmed = text.trim()
        if (!trimmed) return
        const head =
            trimmed.length > QUOTE_HEAD_MAX
                ? `${trimmed.slice(0, QUOTE_HEAD_MAX).trimEnd()}…`
                : trimmed
        const quote = head
            .split('\n')
            .map(line => `> ${line}`)
            .join('\n')
        setDraft(d => `${quote}\n\n${d}`)
        emitFocusRequest()
    }

    const addMention = (path: string, noteIds: string[]) => {
        const ref = wikilinkFor(path, noteIds)
        appendToDraft(`${ref} `, ' ')
        addChatReference(chatId, path)
        emitFocusRequest()
    }

    const addDroppedText = (text: string) => {
        const t = text.trim()
        if (!t) return
        appendToDraft(`${t} `, ' ')
        emitFocusRequest()
    }

    // Drop-to-mention (Row 74a): App resolves a note dragged onto this chat and dispatches
    // `bismuth-chat-mention`; append a [[wikilink]] and register the file as a chat reference.
    const onMention = (e: Event) => {
        const d = (
            e as CustomEvent<{
                chatId?: string
                path?: string
                noteIds?: string[]
            }>
        ).detail
        if (!d || d.chatId !== chatId || !d.path) return
        addMention(d.path, d.noteIds ?? [])
    }
    window.addEventListener('bismuth-chat-mention', onMention)

    // ── Derived readouts ──────────────────────────────────────────────────────────────────────
    const historyEntries = createMemo(() =>
        buildHistoryEntries(
            transcript
                .filter(
                    (it): it is UserItem => it.role === 'user' && !it.queued,
                )
                .map(it => it.text),
        ),
    )
    const mcpConnected = () =>
        (manifest()?.mcpServers ?? []).filter(s => isMcpConnected(s.status)).length
    const displayModel = () => manifest()?.model || lastModel()
    // Picker-space form of displayModel (Bug #89): the manifest's resolved id → the picker alias.
    const displayModelValue = createMemo(() => {
        const raw = displayModel()
        return modelOptionFor(raw, models()) ?? raw
    })
    // Effort levels of the displayed model; before a manifest names one, the login's first model.
    const effortOptions = createMemo<ChatSelectOption[]>(() => {
        const ms = models()
        const cur = displayModelValue()
        const target = ms.some(m => m.value === cur)
            ? cur
            : (ms[0]?.value ?? '')
        return effortOptionsForModel(target, ms)
    })
    const effortValue = () => {
        const opts = effortOptions()
        const cur = effort()
        if (cur && opts.some(o => o.value === cur)) return cur
        // opencode has no documented default level: nothing is lit until the user picks one.
        if (provider() === 'opencode') return ''
        if (opts.some(o => o.value === DEFAULT_EFFORT_DISPLAY))
            return DEFAULT_EFFORT_DISPLAY
        return opts[0]?.value ?? ''
    }
    // Streaming with no assistant output for the CURRENT turn yet; queued bubbles are future turns.
    const awaitingReply = () => {
        if (!streaming()) return false
        for (let i = transcript.length - 1; i >= 0; i--) {
            const it = transcript[i]
            if (it.role === 'user' && it.queued) continue
            return it.role === 'user'
        }
        return true
    }
    const persona = () => chatPersonaName() ?? providerPersona(provider())
    // The manifest's commands + the client-side ones (deduped).
    const slashCommands = createMemo(() =>
        withClientSlashCommands(manifest()?.slashCommands ?? []),
    )
    // A client command's own words win over a same-named backend command's (`/clear` is answered here).
    const isClient = (name: string) =>
        CLIENT_SLASH_COMMANDS.some(c => c.name === name)
    const slashCommandDetail = (name: string) =>
        isClient(name)
            ? SLASH_COMMAND_DETAILS[name]
            : (manifest()?.commandDetails?.[name] ?? SLASH_COMMAND_DETAILS[name])
    const slashCommandHint = (name: string) =>
        isClient(name)
            ? SLASH_COMMAND_HINTS[name] || undefined
            : (manifest()?.commandHints?.[name] ?? SLASH_COMMAND_HINTS[name])

    const slashCommandUse = () => {
        const store = loadFrecency()
        const now = Date.now()
        return (name: string) => scoreOf(store[slashKey(name)], now)
    }

    const dispose = () => {
        if (disposed) return
        disposed = true
        clearTimeout(reconnectTimer)
        clearTimeout(searchTimer)
        window.removeEventListener('bismuth-chat-mention', onMention)
        appendListeners.clear()
        focusListeners.clear()
        closeSocket(ws, 'dispose')
        clearChatActivity(chatId)
    }
    if (getOwner()) onCleanup(dispose)

    // Resume the conversation this chat id last remembered (a reopened tab comes back on the SAME
    // conversation); a brand-new chat takes the plain eager open.
    const start = () => {
        started = true
        const resumeId = recallChatSession(chatId)
        if (resumeId) void resumeSession(resumeId)
        else {
            publishChatTitle(chatId, '') // a fresh conversation on a reused id
            connect()
        }
    }
    // An `auto` chat waits for availability (never spawn a placeholder backend), and with nothing
    // installed shows the setup screen instead of spawning at all. When availability then resolves —
    // first load, or the free agent's fresh status after an install — the parked session starts on
    // the resolved backend here, ONCE; freeAgentClient's session step sees it already running.
    createEffect(
        on(providerResolution, r => {
            if (r.pending || started) return
            if (r.auto && r.none) {
                setSetupError(r.provider)
                return
            }
            setSetupError(null)
            setLastModel(readLastModel(storage, r.provider, chatId))
            start()
        }),
    )

    return {
        chatId,
        transcript,
        draft,
        setDraft,
        attachments,
        removeAttachment,
        addImageFiles,
        addDroppedFiles,
        addDroppedPaths,
        addDroppedText,
        addMention,
        streaming,
        awaitingReply,
        subagents,
        backgroundWork,
        manifest,
        setupError,
        gateRefusal,
        turnError,
        retryNote,
        asks,
        closeAsk,
        models,
        authProviders,
        provider,
        providerAuto,
        permMode,
        displayModel,
        displayModelValue,
        effortOptions,
        effortValue,
        context,
        mcpConnected,
        fileCandidates,
        slashCommands,
        slashCommandDetail,
        slashCommandHint,
        slashCommandUse,
        historyEntries,
        persona,
        send,
        sendText,
        stop,
        answerPermission,
        answerQuestion,
        cancelQueued,
        setPermissionMode,
        setPermissionModeLocal,
        switchModel,
        agents,
        agentValue,
        switchAgent,
        cycleAgent,
        switchEffort,
        isPrivate,
        setPrivate,
        switchProvider,
        retrySetup,
        applyPreset,
        startNewChat,
        quoteReply,
        history: {
            open: historyOpen,
            loading: historyLoading,
            sessions,
            scope: historyScope,
            query: historyQuery,
            searchHits,
            searchLoading,
            toggle: () => void openHistory(),
            close: () => setHistoryOpen(false),
            setScope: selectHistoryScope,
            setQuery: setHistoryQuery,
            resume: resumeSession,
            defaultVisibility,
            setVisibility: (sessionId, level) =>
                mutateHistory(() => api.setChatVisibility(sessionId, level)),
            setDefaultVisibility: level =>
                mutateHistory(() => api.setChatDefaultVisibility(level)),
            deleteChats: target =>
                // Answers once the chats are gone, not once the list is read again: that read can
                // wait seconds for a backend to start, and the undo is offered from here.
                new Promise<string[]>(gone => {
                    void mutateHistory(async () => {
                        let ids: string[] = []
                        try {
                            ids = await api.deleteChats(target)
                            forgetChatTitles(ids)
                            setSessions(rows =>
                                rows.filter(r => !ids.includes(r.sessionId)),
                            )
                        } finally {
                            gone(ids)
                        }
                    })
                }),
            restoreChats: ids =>
                mutateHistory(async () => {
                    await api.restoreChats(ids)
                    restoreChatTitles(ids)
                }),
        },
        onAppend,
        onFocusRequest,
        dispose,
    }
}
