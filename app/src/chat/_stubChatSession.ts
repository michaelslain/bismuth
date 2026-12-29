// app/src/chat/_stubChatSession.ts
// Story fixture: a plain object satisfying ChatSession, built from createSignal state with no-op
// actions that RECORD their calls (so a play() can assert on them) instead of touching a socket.
// Call makeStubChatSession() inside a story's render (or its play()'s setup), never at module scope
// — the signals need a live reactive root, and Bun resolves solid-js to its server build outside one.
import type { ChatAsk } from './chatAsk'
import { createFakeHistoryData } from './_chatHistoryState'
import { createSignal } from 'solid-js'
import type { TurnItem } from './chatTranscriptLogic'
import type { ChatAgentOption, ChatManifest } from '../../../core/src/chat'
import type {
    ChatAttachment,
    ChatContextUsage,
    ChatGateRefusal,
    ChatHistoryState,
    ChatModelOption,
    ChatSelectOption,
    ChatSession,
} from './chatSession'
import type { ChatProviderChoice } from './chatProvider'
import type { ChatSearchHit, ChatSessionInfo, ChatScope } from '../api'
import type { ChatSubagent } from '../../../core/src/chatSubagentTypes'
import { applySubagentFrame } from './chatSubagents'
import type { FileCandidate } from '../editor/atMention'

export type StubChatSessionInit = Partial<{
    chatId: string
    isPrivate: boolean
    transcript: TurnItem[]
    draft: string
    attachments: ChatAttachment[]
    streaming: boolean
    awaitingReply: boolean
    manifest: ChatManifest | null
    setupError: ChatProviderChoice | null
    gateRefusal: ChatGateRefusal | null
    turnError: string | null
    retryNote?: string | null
    asks?: readonly ChatAsk[]
    models: ChatModelOption[]
    authProviders: { name: string; kind: string }[] | null
    provider: ChatProviderChoice
    providerAuto: boolean
    permMode: string
    displayModel: string
    displayModelValue: string
    effortOptions: ChatSelectOption[]
    effortValue: string
    /** opencode's primary agents and the one running (the `agents` frame). */
    agents: ChatAgentOption[]
    agentValue: string
    context: ChatContextUsage | null
    mcpConnected: number
    fileCandidates: FileCandidate[]
    slashCommands: string[]
    /** Per-command description and argument hint, keyed by name (the manifest's commandDetails /
     *  commandHints). */
    slashCommandDetails: Record<string, string>
    slashCommandHints: Record<string, string>
    /** Lately-used weight per command name (the real session reads the machine's use store). */
    slashCommandUses: Record<string, number>
    historyEntries: string[]
    persona: string
    historySessions: ChatSessionInfo[]
    historyOpen: boolean
    historyLoading: boolean
    historyScope: ChatScope
    historyQuery: string
    searchHits: ChatSearchHit[]
    searchLoading: boolean
    subagents: ChatSubagent[]
}>

export type StubChatSession = ChatSession & {
    /** Drive the running subagents from a play(). */
    setSubagents: (list: ChatSubagent[]) => void
    /** Feed one backend `subagent` frame through the real session's fold. */
    subagentFrame: (frame: ChatSubagent) => void
    /** Every action call, keyed by method name, for play() assertions. */
    calls: Record<string, unknown[][]>
}

/** Build a story/test double satisfying ChatSession. Every accessor is a real Solid signal (so a
 *  play() can drive it — typing, removing an attachment) and every action records its arguments
 *  under `calls[<name>]` rather than doing anything real. */
export function makeStubChatSession(
    init: StubChatSessionInit = {},
): StubChatSession {
    const calls: Record<string, unknown[][]> = {}
    const log =
        (name: string) =>
        (...args: unknown[]) => {
            ;(calls[name] ??= []).push(args)
        }

    const [draft, setDraftSig] = createSignal(init.draft ?? '')
    const [attachments, setAttachments] = createSignal<ChatAttachment[]>(
        init.attachments ?? [],
    )
    const [streaming] = createSignal(init.streaming ?? false)
    const [isPrivate, setIsPrivate] = createSignal(init.isPrivate ?? false)
    const [awaitingReply] = createSignal(init.awaitingReply ?? false)
    // `mcpConnected: n` marks every server past the first n as `failed`, so the manifest's statuses
    // (what the header's MCP warning reads) agree with the count a story asks for.
    const [manifest] = createSignal<ChatManifest | null>(
        init.manifest && init.mcpConnected !== undefined
            ? {
                  ...init.manifest,
                  mcpServers: init.manifest.mcpServers.map((s, i) => ({
                      ...s,
                      status: i < init.mcpConnected! ? 'connected' : 'failed',
                  })),
              }
            : (init.manifest ?? null),
    )
    const [setupError] = createSignal<ChatProviderChoice | null>(
        init.setupError ?? null,
    )
    const [gateRefusal] = createSignal<ChatGateRefusal | null>(
        init.gateRefusal ?? null,
    )
    const [turnError] = createSignal<string | null>(init.turnError ?? null)
    const [retryNote] = createSignal<string | null>(init.retryNote ?? null)
    const [asks, setAsks] = createSignal<readonly ChatAsk[]>(init.asks ?? [])
    const [models] = createSignal<ChatModelOption[]>(init.models ?? [])
    const [authProviders] = createSignal<
        { name: string; kind: string }[] | null
    >(init.authProviders ?? null)
    const [provider] = createSignal<ChatProviderChoice>(
        init.provider ?? 'claude',
    )
    const [providerAuto] = createSignal(init.providerAuto ?? false)
    const [permMode] = createSignal(init.permMode ?? 'bypassPermissions')
    const [displayModel] = createSignal(init.displayModel ?? '')
    const [displayModelValue] = createSignal(init.displayModelValue ?? '')
    const [effortOptions] = createSignal<ChatSelectOption[]>(
        init.effortOptions ?? [],
    )
    const [effortValue] = createSignal(init.effortValue ?? '')
    const [agents] = createSignal<ChatAgentOption[]>(init.agents ?? [])
    const [agentValue, setAgentValue] = createSignal(init.agentValue ?? '')
    const [context] = createSignal<ChatContextUsage | null>(
        init.context ?? null,
    )
    const [mcpConnected] = createSignal(init.mcpConnected ?? 0)
    const [fileCandidates] = createSignal<FileCandidate[]>(
        init.fileCandidates ?? [],
    )
    const [slashCommands] = createSignal<string[]>(init.slashCommands ?? [])
    const [historyEntries] = createSignal<string[]>(init.historyEntries ?? [])
    const [persona] = createSignal(init.persona ?? 'Claude')
    const [subagents, setSubagents] = createSignal<ChatSubagent[]>(
        init.subagents ?? [],
    )

    const [historyOpen, setHistoryOpen] = createSignal(
        init.historyOpen ?? false,
    )
    const [historyLoading] = createSignal(init.historyLoading ?? false)
    const historyData = createFakeHistoryData({
        sessions: init.historySessions ?? [],
        onWrite: (what, arg) => log(`history.${what}`)(arg),
    })
    const [historyScope, setHistoryScope] = createSignal<ChatScope>(
        init.historyScope ?? 'user',
    )
    const [historyQuery, setHistoryQuery] = createSignal(
        init.historyQuery ?? '',
    )
    const [searchHits] = createSignal<ChatSearchHit[]>(init.searchHits ?? [])
    const [searchLoading] = createSignal(init.searchLoading ?? false)

    const history: ChatHistoryState = {
        open: historyOpen,
        loading: historyLoading,
        sessions: historyData.rows,
        scope: historyScope,
        query: historyQuery,
        searchHits,
        searchLoading,
        toggle: () => {
            setHistoryOpen(v => !v)
            log('history.toggle')()
        },
        close: () => {
            setHistoryOpen(false)
            log('history.close')()
        },
        setScope: scope => {
            setHistoryScope(scope)
            log('history.setScope')(scope)
        },
        setQuery: q => {
            setHistoryQuery(q)
            log('history.setQuery')(q)
        },
        resume: async sessionId => {
            log('history.resume')(sessionId)
        },
        defaultVisibility: historyData.defaultVisibility,
        setVisibility: historyData.setVisibility,
        setDefaultVisibility: historyData.setDefaultVisibility,
        deleteChats: historyData.deleteChats,
        restoreChats: historyData.restoreChats,
    }

    const session: StubChatSession = {
        chatId: init.chatId ?? 'stub-chat',
        transcript: init.transcript ?? [],
        draft,
        setDraft: value => {
            setDraftSig(value)
            log('setDraft')(value)
        },
        attachments,
        removeAttachment: index => {
            setAttachments(a => a.filter((_, i) => i !== index))
            log('removeAttachment')(index)
        },
        addImageFiles: async files => {
            log('addImageFiles')(files)
        },
        addDroppedFiles: async files => {
            log('addDroppedFiles')(files)
        },
        addDroppedPaths: async paths => {
            log('addDroppedPaths')(paths)
        },
        addDroppedText: text => {
            log('addDroppedText')(text)
        },
        addMention: (path, noteIds) => {
            log('addMention')(path, noteIds)
        },
        streaming,
        awaitingReply,
        subagents,
        backgroundWork: () => 0,
        setSubagents,
        subagentFrame: frame =>
            setSubagents(list => applySubagentFrame(list, frame)),
        manifest,
        setupError,
        gateRefusal,
        turnError,
        retryNote,
        asks,
        closeAsk: id => {
            log('closeAsk')(id)
            setAsks(all => all.filter(a => a.id !== id))
        },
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
        slashCommandDetail: (name: string) => init.slashCommandDetails?.[name],
        slashCommandHint: (name: string) => init.slashCommandHints?.[name],
        slashCommandUse: () => (name: string) =>
            init.slashCommandUses?.[name] ?? 0,
        historyEntries,
        persona,
        // Like the real session, a send leaves the running subagents alone.
        send: () => log('send')(),
        sendText: async text => (log('sendText')(text), true),
        stop: () => log('stop')(),
        answerPermission: (id, behavior, always) =>
            log('answerPermission')(id, behavior, always),
        answerQuestion: (id, answers) => log('answerQuestion')(id, answers),
        cancelQueued: queueId => log('cancelQueued')(queueId),
        setPermissionMode: mode => log('setPermissionMode')(mode),
        setPermissionModeLocal: mode => log('setPermissionModeLocal')(mode),
        switchModel: model => log('switchModel')(model),
        agents,
        agentValue,
        switchAgent: name => {
            setAgentValue(name)
            log('switchAgent')(name)
        },
        cycleAgent: () => {
            const list = agents()
            if (list.length < 2) return
            const at = list.findIndex(a => a.value === agentValue())
            const next = list[(at + 1) % list.length].value
            setAgentValue(next)
            log('cycleAgent')()
        },
        switchEffort: level => log('switchEffort')(level),
        isPrivate,
        setPrivate: on => {
            setIsPrivate(on)
            log('setPrivate')(on)
        },
        applyPreset: preset => log('applyPreset')(preset),
        switchProvider: p => log('switchProvider')(p),
        retrySetup: () => log('retrySetup')(),
        startNewChat: () => log('startNewChat')(),
        quoteReply: text => log('quoteReply')(text),
        history,
        onAppend: () => () => {},
        onFocusRequest: () => () => {},
        dispose: () => log('dispose')(),
        calls,
    }
    return session
}
