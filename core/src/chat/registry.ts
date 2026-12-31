import type { Query, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import type { DenyEntry } from '../visibility'
import type { ResolvedLocal } from '../agentBackends/localModelProbe'
import type { SubagentRoster } from '../chatSubagentRoster'
import type { BackgroundWork } from '../chatBackgroundWork'
import {
    type ChatManifest,
    type ChatFrame,
    type ChatSink,
    type ChatImage,
    makeUserMessage,
} from './frames'
import type { CommandMeta } from './translate'

// --- Permission plumbing --------------------------------------------------------------------

/** How the client answers a "permission" frame; resolves the pending canUseTool promise. */
export type PermissionDecision = {
    behavior: 'allow' | 'deny'
    always?: boolean
}
export type PermissionResolver = (d: PermissionDecision) => void

// The SDK CanUseTool returns this union; we shape it ourselves to avoid coupling to the SDK's
// optional fields. Allow echoes the input back unchanged; deny carries a user-facing message.
export type SdkPermissionResult =
    | { behavior: 'allow'; updatedInput: Record<string, unknown> }
    | { behavior: 'deny'; message: string }

/** A parked AskUserQuestion tool call: `resolve` settles the canUseTool promise once the client
 *  answers/skips (or the turn tears down); `toolInput` is the tool's original input, spread into the
 *  answer's `updatedInput` so the tool sees `{ ...input, answers }`. */
export interface PendingDialog {
    resolve: (result: SdkPermissionResult) => void
    toolInput: Record<string, unknown>
}

// --- The push-input queue ------------------------------------------------------------------

/**
 * An async-iterable mailbox of user turns. query() consumes it as `prompt`; each sendMessage()
 * pushes one SDKUserMessage (a slash command is just text — the CLI runs it). `close()` ends the
 * stream (the session is done). When the consumer is faster than the producer, next() parks on a
 * promise that push()/close() later settles.
 */
export interface InputQueue extends AsyncIterable<SDKUserMessage> {
    push(
        text: string,
        images?: ChatImage[],
        uuid?: string,
        opts?: { priority?: 'now' | 'next' | 'later' },
    ): void
    close(): void
}

export function makeInputQueue(): InputQueue {
    const buffered: SDKUserMessage[] = []
    let waiting: ((r: IteratorResult<SDKUserMessage>) => void) | null = null
    let closed = false

    return {
        push(text, images, uuid, opts) {
            if (closed) return
            const msg = makeUserMessage(text, images, uuid, opts)
            if (waiting) {
                const resolve = waiting
                waiting = null
                resolve({ value: msg, done: false })
            } else {
                buffered.push(msg)
            }
        },
        close() {
            if (closed) return
            closed = true
            if (waiting) {
                const resolve = waiting
                waiting = null
                resolve({
                    value: undefined as unknown as SDKUserMessage,
                    done: true,
                })
            }
        },
        [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
            return {
                next(): Promise<IteratorResult<SDKUserMessage>> {
                    if (buffered.length) {
                        return Promise.resolve({
                            value: buffered.shift()!,
                            done: false,
                        })
                    }
                    if (closed) {
                        return Promise.resolve({
                            value: undefined as unknown as SDKUserMessage,
                            done: true,
                        })
                    }
                    return new Promise(resolve => {
                        waiting = resolve
                    })
                },
            }
        },
    }
}

// --- Session registry ----------------------------------------------------------------------

export interface ChatSession {
    id: string
    /** Its file tools are checked before they write (chatProviders/sessionSink.ts). */
    checksWrites: true
    /** The vault dir; the query()'s cwd so `claude` operates against the user's notes. */
    cwd: string
    /** CHAT_LINE_REF_NOTE when the vault's editor shows line numbers, else '' — read once per
     *  session in createSession (chatLineRefNote.ts), so a toggle reaches the next chat. */
    lineRefNote: string
    /** The push-input mailbox feeding query() as the multi-turn `prompt`. */
    input: InputQueue
    /** The live query() generator + control surface (interrupt/setModel/setPermissionMode/close). */
    q: Query
    /** Where ChatFrames go for this chat (the chat WebSocket). */
    sink: ChatSink
    /** In-flight permission prompts keyed by toolUseID — resolved by respondPermission(). */
    pending: Map<string, PermissionResolver>
    /** In-flight AskUserQuestion tool calls keyed by toolUseID — resolved by respondQuestion(). Kept
     *  separate from `pending` (ordinary allow/deny permissions): these are parked canUseTool promises
     *  whose resolution carries the user's ANSWER in `updatedInput`, not an allow/deny decision. */
    pendingDialogs: Map<string, PendingDialog>
    /** Tool names the user chose to always allow this session (canUseTool short-circuits these). */
    alwaysAllow: Set<string>
    /** The latest Claude Code session id seen on the wire (for diagnostics + a visibility respawn's
     *  `resume`, so refreshing the deny list mid-conversation keeps the history). */
    sessionId: string | null
    /** The resolved `claude` binary — kept so a visibility respawn can rebuild query() without
     *  re-resolving it. */
    bin: string
    /** The reasoning-effort level the user chose in the header (FEATURE #63), applied LIVE via
     *  Query.applyFlagSettings. Also stashed here so a visibility respawn (spawnChatQuery rebuilds
     *  query() from scratch) re-applies it through the spawn `effort` option — otherwise the respawn
     *  would silently reset effort to the model default. Undefined until the user picks one. */
    effort?: string
    /** The model the user selected (Bug #89). Stored here so a visibility respawn (spawnChatQuery
     *  rebuilds query() from scratch) re-applies it — the SDK's query() options don't accept a base
     *  model, so setModel() is called again after the new query is created. Undefined = default.
     *  ALSO persisted per SDK session_id (chatModelStore.ts) so a conversation resumed later — into
     *  any tab, after any restart — comes back on the model it was last set to. */
    model?: string
    /** A new object each time `model` changes, by a pick or a typed `/model`, so an answer about the
     *  model asked for before the change is told from a newer one. */
    modelChange?: object
    /** LIVE chat-visibility deny set (both path forms), read by canUseTool at call time so a
     *  mid-session visibility change takes effect without a stale captured copy. Rebuilt on respawn. */
    /** LIVE restricted entries for this session's channel, checked via isDeniedPath (which
     *  case-folds + matches subpaths). Replaced the exact-match Set, which a differently-cased
     *  path defeated. */
    deniedEntries: DenyEntry[]
    /** Set by invalidateChatVisibility when the vault's visibility settings change: the next
     *  sendMessage tears down + respawns query() with a fresh deny list (managedSettings/sandbox are
     *  spawn-fixed and can't be updated live, so a respawn is the only way to re-gate them). */
    visibilityDirty?: boolean
    /** The last look at what is hidden outside the vault. A message goes on once it is done. */
    lookedElsewhere?: Promise<void>
    /** The respawn in progress: a message sent meanwhile waits for it, so none reaches the old query. */
    respawning?: Promise<void>
    /** The conversation this session was opened on: what a respawn resumes before the CLI names it. */
    resumeId?: string
    /** Set when the vault's `localModel` setting was on at spawn: the local-server env this session's
     *  `claude` runs with (kept so a visibility respawn rebuilds the same env) and the model ids the
     *  server listed (the header picker shows these instead of Claude's own list). */
    local?: ResolvedLocal
    /** The permission mode the chat is on (set by the user, or left by an approved plan): a respawn
     *  starts the new query in it. Undefined until one is set. */
    permissionMode?: string
    /** From init: "none" when the user is on a Claude subscription login (no API key) — in that case
     *  the SDK's total_cost_usd is a notional API-equivalent figure the user does NOT pay, so we hide
     *  it. Any other value means real API-key billing, where the cost is meaningful. */
    apiKeySource: string
    /** A pending grace-period teardown (set on an abnormal WS drop, cleared on reconnect). */
    closeTimer?: ReturnType<typeof setTimeout>
    /** True while a user turn is in flight (set on push, cleared after result+done / drain end).
     *  Read by rebindSink: a reconnect that finds NO active turn pushes a synthetic `done` so a
     *  terminating frame lost to a dead socket can't wedge the client's streaming state forever. */
    turnActive: boolean
    /** Set by a soft Stop: the next `system/init` is the stop-notice turn, which must not deliver
     *  the queued messages (the CLI reads them in a later turn; their echo delivers them). */
    softStopInit?: boolean
    /** Client message ids pushed into the input queue that the SDK has not taken up yet. Each leaves
     *  as a `delivered` frame — on its replay echo, or when the next turn starts. */
    pendingIds: string[]
    /** Set by detachSink on an abnormal WS drop: frames buffer here (capped) instead of being
     *  fired into a dead socket, and rebindSink flushes them to the reconnected one — the chat
     *  analogue of terminal.ts's PTY detach/attach output buffering. */
    detached: boolean
    buffer: ChatFrame[]
    /** The conversation's transcript frames, for a reload to replay (sessionSink.ts recordFrame). */
    log: ChatFrame[]
    /** Unanswered permission/question frames (sessionSink.ts). */
    prompts?: Map<string, ChatFrame>
    /** The kept header frames (sessionSink.ts), which a reloaded window opens from. */
    header?: Map<ChatFrame['type'], ChatFrame>
    /** Once-per-session latches: the supported-models list is static per login (fetched EAGERLY on
     *  spawn, so the picker is usable before the first turn — see emitSupportedModels); the title
     *  latches only when a NON-EMPTY summary exists (a brand-new session has none on turn 1, so the
     *  drain retries at each turn-end until one appears). */
    modelsSent?: boolean
    titleSent?: boolean
    /** Opened by resuming an earlier conversation: its `title` frame says so. */
    resumed?: boolean
    /** Latch for the EAGER synthetic manifest (emitInitManifest): true once ANY manifest — the
     *  spawn-time synthetic one OR a real per-turn `system/init` — has been emitted, so a slow eager
     *  control-request fetch can never clobber a real per-turn manifest that raced ahead (BUG #14). */
    manifestSent?: boolean
    /** Descriptions + argument hints of the session's commands (commandMetaFrom), from the SDK's
     *  full command list; attached to every manifest by emitManifest. */
    commandMeta?: CommandMeta
    /** The last manifest sent, so a late command list (or a `commands_changed`) re-sends it with the
     *  new descriptions and hints instead of waiting for the next turn. */
    lastManifest?: ChatManifest
    /** True while chat.ts reads the status of an MCP server that is still connecting. */
    watchingMcp?: boolean
    /** The vault's 3rd-brain dir when the daemon is enabled — a finished chat's conversation is
     *  captured there as an auto note (like the relay SessionEnd hook does for terminals), so
     *  the dream cron consolidates in-app chats too. Undefined = daemon off = no capture. */
    memoryDir?: string
    /** Called when the model's answer starts: what the prompt's hooks added has reached it (spawn.ts). */
    onAnswer?: () => void
    /** Completed turns this session — a conversation with none isn't worth a memory note. */
    turnCount: number
    /** The conversation summary once known (maybeEmitTitle) — the agents-graph node label. Falls back
     *  to the cwd basename in the snapshot until a summary exists. */
    title?: string
    /** ms epoch of the last turn activity (set on spawn, bumped on each push + turn-end). Drives the
     *  chat node's awake/idle state in the agents graph, like a relay session's lastSeen. */
    lastActivityAt: number
    /** The subagents this chat dispatched, fed live by the drain loop; each change becomes a
     *  `subagent` frame (chatSubagentRoster.ts). */
    subagents: SubagentRoster
    /** Its background shells and workflows still running (chatBackgroundWork.ts). */
    background: BackgroundWork
    /** Latch so a grace-timeout close after an explicit close can't write the note twice. */
    captured?: boolean
    /** The chat's private toggle (setPrivate): when the conversation ends its transcript and saved
     *  model are erased, and it is never captured to memory. */
    private?: boolean
    /** Set by abortTurn() right before interrupt(), cleared when the NEXT `result` message is
     *  handled. The SDK reports a user-interrupted turn as an error result (is_error: true,
     *  subtype "error_during_execution") — indistinguishable on the wire from a real failure — so
     *  without this a deliberate Escape/Stop surfaces as "The turn ended with an error." in the UI.
     *  This flag lets the drain loop recognize "we asked for this" and report isError: false. */
    aborting?: boolean
}

// Frame buffering + reconnect lifecycle (MAX_BUFFERED_FRAMES / emit / rebindSessionSink /
// scheduleSessionClose) is transport-agnostic and shared with the opencode provider — see
// chatProviders/sessionSink.ts. ChatSession satisfies its SessionSink shape structurally.

export const sessions = new Map<string, ChatSession>()
// createSession is async (it awaits the visibility deny-list build), so a chatId with no
// session yet needs a guard against two concurrent sendMessage/resumeSession calls both
// racing to create one (the second would silently orphan the first's process). Callers
// share the SAME in-flight promise instead of starting a second creation.
export const inFlightCreates = new Map<string, Promise<ChatSession | null>>()
