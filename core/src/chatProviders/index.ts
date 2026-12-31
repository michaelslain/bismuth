// core/src/chatProviders/index.ts
// The chat PROVIDER router: one seam that lets each chat session run on any backend in the nine-backend
// registry (./backends.ts: claude, opencode, codex and six ACP agents), all speaking the same
// ChatFrame wire protocol so ChatView renders any of them unchanged. The drivers live in
// core/src/chat.ts (Claude), ./opencode/, ./codex/ and ./acp/.
//
// Routing rule: a chatId that already has a live session anywhere routes to THAT backend
// (conversation continuity beats a stale provider field); otherwise the creation verbs
// (open/send/resume) honor the requested provider.
//
// Interactive verbs (permissions, questions, permission mode, effort) dispatch to the owning
// backend and are simply DROPPED when that backend doesn't implement them — the graceful
// degradation a non-interactive CLI needs, declared as data (`capabilities.permissionModes` /
// `.effort` in agentBackends/catalog.ts).
import type { ChatFrame, ChatImage, ChatSink } from '../chat'
import { CHAT_BACKENDS, CHAT_BACKEND_LIST, type ChatBackend } from './backends'
import {
    DEFAULT_BACKEND,
    resolveBackendId,
    type BackendId,
} from '../agentBackends/catalog'
import { framesForApp } from '../chat/historyFrames'
import { endProcessWrites } from '../chat/chatProcessWrites'
import { answerOutside, dropOutside } from './outsideAsk'
import { privateChats } from './privateErase'
import { togglePrivateMark } from '../privateChatMarks'
import type { SessionSink } from './sessionSink'
import { resolveVisibilityGate } from '../agentBackends/visibilityGate'

/** The backend holding a live session for this chat id, or null. Iterates CHAT_BACKEND_LIST, whose
 *  order preserves the original opencode-then-claude ownership resolution. */
function owningBackend(chatId: string): ChatBackend | null {
    for (const b of CHAT_BACKEND_LIST) if (b.hasSession(chatId)) return b
    return null
}

/** The backend a chat should run on: whoever already owns a live session for it, else the
 *  requested/default one. One lookup, replacing the per-verb if/else chain. */
function target(chatId: string, provider: BackendId): ChatBackend {
    return owningBackend(chatId) ?? CHAT_BACKENDS[resolveBackendId(provider)]
}

/** The backend for a chatId with no live session — where an unowned verb lands. Matches the old
 *  behaviour, where an unowned id fell through to Claude's own no-op-on-unknown-id handling. */
function fallbackBackend(chatId: string): ChatBackend {
    return owningBackend(chatId) ?? CHAT_BACKENDS[DEFAULT_BACKEND]
}

/** Test seam: the gate the router consults. Swapped only by dispatchGate.test.ts. */
export const gate = { resolve: resolveVisibilityGate }

/**
 * THE visibility chokepoint for chat. Every session-CREATING verb passes through here before a
 * backend is spawned, so a backend with no verified enforcement mechanism cannot start against a
 * vault that hides notes — it gets a `visibility-refused` frame instead.
 *
 * This lives in the router, not in the drivers, deliberately. The seven non-Claude drivers were each
 * written separately and not one of them checked visibility; the docs said "refused" while the code
 * would have run ungated. One gate here means a NEW backend is refused by default (its catalog entry
 * starts at "none") rather than silently unprotected until someone remembers.
 *
 * Async by necessity (it reads the vault), while the verbs it guards are fire-and-forget `void`. So
 * it resolves first and dispatches in the continuation: on refusal nothing is ever spawned, and the
 * caller's synchronous contract is unchanged.
 *
 * The id passed in is the backend that will actually RUN (the chat's live owner when it has one),
 * never the raw requested provider: judging one backend and spawning another would let a restricted
 * backend run ungated.
 *
 * The channel is always "chat" here — the daemon's equivalent gate is resolveDaemonBackend
 * (daemon/src/daemon/session.ts), which judges by the stricter daemon tier and sends a run it refuses to Claude.
 */
function withVisibilityGate(
    backendId: BackendId,
    cwd: string,
    sink: ChatSink,
    dispatch: () => void,
    chatId: string,
    verb: 'open' | 'send' | 'resume',
): void {
    const p: PendingDispatch = { verb, sink }
    let set = pendingDispatch.get(chatId)
    if (!set) pendingDispatch.set(chatId, (set = new Set()))
    set.add(p)
    void gate.resolve(backendId, 'chat', cwd).then(verdict => {
        set.delete(p)
        if (!set.size && pendingDispatch.get(chatId) === set)
            pendingDispatch.delete(chatId)
        if (p.cancelled) return
        if (verdict.allowed) {
            dispatch()
            return
        }
        sink({
            type: 'error',
            code: 'visibility-refused',
            binary: backendId,
            message: verdict.message,
        })
    })
}

/** A verb waiting on the visibility check: no backend holds the chat yet, so a Stop or a close in
 *  this moment reaches no driver. The router cancels it here instead. */
type PendingDispatch = {
    verb: 'open' | 'send' | 'resume'
    sink: ChatSink
    cancelled?: boolean
}
const pendingDispatch = new Map<string, Set<PendingDispatch>>()

/** Stop while messages wait on the check: none of them is sent, and the message ends once, as a
 *  stopped turn ends on every backend. A turn already running ends through its own backend, which
 *  sends that one end. Opens and resumes start no turn and go on. */
function stopPendingSends(chatId: string, endMessage: boolean): void {
    const set = pendingDispatch.get(chatId)
    if (!set) return
    let sink: ChatSink | undefined
    for (const p of set) {
        if (p.verb !== 'send' || p.cancelled) continue
        p.cancelled = true
        sink = p.sink
    }
    if (!sink || !endMessage) return
    sink({ type: 'result', isError: false, numTurns: 0, costUsd: null })
    sink({ type: 'done' })
}

/** A closed chat starts nothing that was waiting on the check. */
function cancelPending(chatId: string): void {
    for (const p of pendingDispatch.get(chatId) ?? []) p.cancelled = true
    pendingDispatch.delete(chatId)
}

/** The modes a session can be asked to start in: the ones the chat's picker offers. */
const MODES = new Set(['default', 'plan', 'acceptEdits', 'bypassPermissions'])
/** Each chat's last picked mode: what its next session is created in, a resumed one included. */
const chatModes = new Map<string, string>()

/** Keep the mode an `open` or `user` frame names. An unknown value is read as `default`, which asks:
 *  it never starts a session wider than a mode the user could have chosen. */
function keepMode(chatId: string, asked: unknown): void {
    if (asked === undefined) return
    const known = typeof asked === 'string' && MODES.has(asked)
    chatModes.set(chatId, known ? asked : 'default')
}

export function openSession(
    chatId: string,
    cwd: string,
    sink: ChatSink,
    memoryDir: string | undefined,
    provider: BackendId,
    permissionMode?: unknown,
): void {
    const b = target(chatId, provider)
    keepMode(chatId, permissionMode)
    withVisibilityGate(
        b.id,
        cwd,
        sink,
        () => {
            // A window that opens onto a session already running: its header is empty, and the
            // session sent its models and manifest to the window before it.
            for (const f of b.transcriptLog?.(chatId)?.header ?? []) sink(f)
            b.openSession({
                chatId,
                cwd,
                sink,
                memoryDir,
                permissionMode: chatModes.get(chatId),
            })
        },
        chatId,
        'open',
    )
}

/** The chats the person wrote to, the latest last. */
const writtenTo = new Set<string>()

/** The chat to show a question of an agent's own `bismuth` command in: the one the command names, else the one last
 *  written to whose turn is running. Undefined when no window shows it, so nobody would see the question. */
export function chatToAsk(named?: string): { chatId: string; session: SessionSink } | undefined {
    const shown = (chatId: string) => {
        const session = owningBackend(chatId)?.sessionSink?.(chatId)
        return session && !session.detached ? { chatId, session } : undefined
    }
    if (named) return shown(named)
    return [...writtenTo].reverse().map(shown).find(c => c?.session.turnActive)
}

export function sendMessage(
    chatId: string,
    text: string,
    cwd: string,
    sink: ChatSink,
    images: ChatImage[] | undefined,
    memoryDir: string | undefined,
    provider: BackendId,
    messageId?: string,
    permissionMode?: unknown,
): void {
    const b = target(chatId, provider)
    keepMode(chatId, permissionMode)
    writtenTo.delete(chatId)
    writtenTo.add(chatId)
    withVisibilityGate(
        b.id,
        cwd,
        sink,
        () =>
            b.sendMessage({
                chatId,
                text,
                cwd,
                sink,
                images,
                memoryDir,
                messageId,
                permissionMode: chatModes.get(chatId),
            }),
        chatId,
        'send',
    )
}

export function resumeSession(
    chatId: string,
    sessionId: string,
    cwd: string,
    sink: ChatSink,
    memoryDir: string | undefined,
    provider: BackendId,
    /** The socket is a page's first, not a reconnect: its header is empty and needs the session's
     *  frames. A reconnecting page still holds its own, which can be newer than the kept ones. */
    fresh = false,
    permissionMode?: unknown,
): void {
    const chosen = CHAT_BACKENDS[resolveBackendId(provider)]
    keepMode(chatId, permissionMode)
    // The chat id's live session already IS this conversation (a reload or reconnect re-sending its
    // remembered resume): keep it, no teardown, so a turn still running keeps running. Rebind its sink
    // and answer with the server's own transcript log, which holds the reply so far.
    if (
        chosen.liveSessionId?.(chatId) === sessionId &&
        chosen.transcriptLog
    ) {
        const log = chosen.transcriptLog(chatId)
        if (log) {
            if (fresh) for (const f of log.header) sink(f)
            // History first: it carries the subagent frames the app rebuilds its strip from, so the
            // rebind drops the buffered copies. It ends with the unanswered prompts, which are not
            // transcript frames: inside it, the app tells them from ones asked just now.
            sink({
                type: 'history',
                frames: [...framesForApp(log.frames), ...log.prompts],
                turnActive: log.turnActive,
            })
            chosen.rebindSink(chatId, sink, true)
            keptTails.delete(`${chatId}:${sessionId}`)
            return
        }
        chosen.rebindSink(chatId, sink)
    }
    // A resume is a deliberate re-bind — the REQUESTED provider wins (the session id belongs to that
    // provider's store). Tear down any OTHER backend's session for this chat id, but only once the
    // gate allows: a refused resume must leave the user's live session untouched. The chosen backend
    // tears down its own (each driver's resumeSession is idempotent).
    withVisibilityGate(
        chosen.id,
        cwd,
        sink,
        () => {
            for (const b of CHAT_BACKEND_LIST) {
                if (b === chosen) continue
                b.cancelOpening?.(chatId)
                if (b.hasSession(chatId)) b.closeChat(chatId)
            }
            // Another conversation starts public: the app resets its toggle with it. The one being
            // left keeps its own flag on its session.
            privateChats.delete(chatId)
            chosen.resumeSession({
                chatId,
                sessionId,
                cwd,
                sink,
                memoryDir,
                permissionMode: chatModes.get(chatId),
            })
            void sendDiskHistory(chosen, chatId, sessionId, cwd, sink)
        },
        chatId,
        'resume',
    )
}

/** The latest resume of each chat whose history is not sent yet. Two can overlap (a reconnect repeats
 *  its resume); only the latest seeds the session and answers, so no history lands twice or in
 *  another conversation. */
const pendingHistory = new Map<string, symbol>()

/** Exactly one `history` frame for a resume that had to start a session: the stored conversation
 *  from disk, seeded into the new session's log so a later reload replays it. Sent only once the
 *  resumed session exists (drivers start it asynchronously), so the session's own frames precede
 *  any new turn; a session that never appears still gets its history so the client is not left
 *  waiting. */
async function sendDiskHistory(
    b: ChatBackend,
    chatId: string,
    sessionId: string,
    cwd: string,
    sink: ChatSink,
): Promise<void> {
    const own = Symbol(sessionId)
    pendingHistory.set(chatId, own)
    let frames: ChatFrame[] = []
    try {
        frames = await b.sessionHistoryFrames(sessionId, cwd)
    } catch {
        /* an unreadable store is an empty history, not a failed resume */
    }
    // A backend with no disk history: the tail kept when its idle session closed is the transcript.
    const kept = keptTails.get(`${chatId}:${sessionId}`)
    if (!frames.length && kept) frames = kept
    if (b.seedTranscript) {
        const deadline = Date.now() + 10_000
        while (!b.hasSession(chatId) && Date.now() < deadline)
            await new Promise(r => setTimeout(r, 25))
        // An ACP agent replays the conversation while loading: wait for setup so the replay is in
        // the log before it is read (a non-replaying agent leaves it empty).
        if (b.whenReady && b.hasSession(chatId)) {
            let t: ReturnType<typeof setTimeout> | undefined
            await Promise.race([
                b.whenReady(chatId),
                new Promise(r => (t = setTimeout(r, 15_000))),
            ])
            clearTimeout(t)
        }
        if (pendingHistory.get(chatId) !== own) return
        pendingHistory.delete(chatId)
        keptTails.delete(`${chatId}:${sessionId}`)
        // The new session may already have logged a user message while history loaded: keep it.
        const cur = b.transcriptLog?.(chatId)
        const merged = [...frames, ...(cur?.frames ?? [])]
        b.seedTranscript(chatId, merged)
        sink({
            type: 'history',
            frames: framesForApp(merged),
            turnActive: cur?.turnActive ?? false,
        })
        return
    }
    if (pendingHistory.get(chatId) !== own) return
    pendingHistory.delete(chatId)
    keptTails.delete(`${chatId}:${sessionId}`)
    sink({ type: 'history', frames: framesForApp(frames), turnActive: false })
}

/** Replay a past session as ChatFrames — dispatched by the id's PROVIDER (each backend's store is
 *  its own id namespace, and the caller tells us explicitly which one this id came from). */
export async function sessionHistoryFrames(
    sessionId: string,
    cwd: string,
    provider: BackendId,
): Promise<ChatFrame[]> {
    return CHAT_BACKENDS[resolveBackendId(provider)].sessionHistoryFrames(
        sessionId,
        cwd,
    )
}

export function abortTurn(chatId: string): void {
    const owner = owningBackend(chatId)
    dropOutside(chatId, owner?.sessionSink?.(chatId))
    stopPendingSends(chatId, owner?.transcriptLog?.(chatId)?.turnActive !== true)
    fallbackBackend(chatId).abortTurn(chatId)
}

export function setModel(chatId: string, model: string): void {
    fallbackBackend(chatId).setModel(chatId, model)
}

// Interactive verbs: routed to the OWNING backend, dropped when it doesn't implement them. A
// non-interactive backend never raises the frames these answer, so there is nothing to answer.
export function respondPermission(
    chatId: string,
    id: string,
    behavior: 'allow' | 'deny',
    always?: boolean,
): void {
    const session = owningBackend(chatId)?.sessionSink?.(chatId)
    if (answerOutside(chatId, session, id, behavior, always)) return
    fallbackBackend(chatId).respondPermission?.(chatId, id, behavior, always)
}

export function respondQuestion(
    chatId: string,
    id: string,
    answers: Record<string, string> | null,
): void {
    fallbackBackend(chatId).respondQuestion?.(chatId, id, answers)
}

export function setPermissionMode(chatId: string, mode: string): void {
    if (MODES.has(mode)) chatModes.set(chatId, mode)
    fallbackBackend(chatId).setPermissionMode?.(chatId, mode)
}

export function setEffort(chatId: string, effort: string): void {
    fallbackBackend(chatId).setEffort?.(chatId, effort)
}

export function setAgent(chatId: string, agent: string): void {
    fallbackBackend(chatId).setAgent?.(chatId, agent)
}

/** Transcript tails of sessions closed by the idle grace, keyed `${chatId}:${liveSessionId}`: a
 *  backend with no disk history (ACP) answers the next resume from here, so a reply that finished
 *  while the socket was down is not cut where it dropped. Bounded, oldest evicted, deleted on read. */
const keptTails = new Map<string, ChatFrame[]>()
const MAX_KEPT_TAILS = 8

/** `sessionId`: the conversation the tab shows, whose agent may have ended by now. Its mark follows all the same. */
export function setPrivate(chatId: string, on: boolean, sessionId?: string): void {
    togglePrivateMark(sessionId, privateChats.has(chatId), on)
    if (on) privateChats.add(chatId)
    else privateChats.delete(chatId)
    fallbackBackend(chatId).setPrivate(chatId, on)
}

export function closeChat(chatId: string): void {
    privateChats.delete(chatId)
    pendingHistory.delete(chatId)
    cancelPending(chatId)
    chatModes.delete(chatId)
    writtenTo.delete(chatId)
    endProcessWrites(chatId)
    dropOutside(chatId)
    // Every backend that holds this id, not just the first owner: a resume can leave a torn-down
    // session behind, and closing twice is a no-op per driver.
    for (const b of CHAT_BACKEND_LIST) {
        b.cancelOpening?.(chatId)
        if (b.hasSession(chatId)) b.closeChat(chatId)
    }
}

export function scheduleClose(chatId: string, ms: number): void {
    const b = fallbackBackend(chatId)
    // Keep the transcript just before the grace closes the session. This timer is armed first with
    // the same delay, so it fires first; a turn still running re-arms both in step.
    if (b.transcriptLog && b.liveSessionId && !privateChats.has(chatId)) {
        const keep = (): void => {
            const id = b.liveSessionId?.(chatId)
            const log = b.transcriptLog?.(chatId)
            if (!id || !log || privateChats.has(chatId)) return
            if (log.turnActive) {
                setTimeout(keep, ms).unref?.()
                return
            }
            const key = `${chatId}:${id}`
            keptTails.delete(key)
            keptTails.set(key, log.frames.slice())
            while (keptTails.size > MAX_KEPT_TAILS)
                keptTails.delete(keptTails.keys().next().value as string)
        }
        setTimeout(keep, ms).unref?.()
    }
    b.scheduleClose(chatId, ms)
}

export function rebindSink(chatId: string, sink: ChatSink): boolean {
    return fallbackBackend(chatId).rebindSink(chatId, sink)
}

export function detachSink(chatId: string, sink: ChatSink): boolean {
    return fallbackBackend(chatId).detachSink(chatId, sink)
}

export { newChatId } from '../chat'
