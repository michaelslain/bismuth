// core/src/chatProviders/sessionSink.ts
// Transport-agnostic session-frame buffering, shared by every chat backend: core/src/chat.ts's
// Claude sessions, chatProviders/opencode/opencode.ts's opencode sessions, chatProviders/acp/driver.ts's six
// ACP-based sessions (cline/gemini/goose/openclaw/hermes/claude-code-acp/codex-acp), and
// chatProviders/codex/driver.ts's codex sessions — nine backends total, each session type
// satisfying SessionSink structurally. Every provider registers sessions keyed by a client chat id
// and, on an abnormal WS drop, BUFFERS outgoing ChatFrames (capped) instead of firing them into the
// dead socket; on reconnect (or reopen — see reattachSessionSink) it flushes the buffer to the new
// socket and, when between turns, pushes a synthetic `done`. This module is the pure, provider-
// independent slice of that lifecycle — the generic pieces every driver held verbatim —
// parameterized over the session object via structural typing, so each provider keeps its own
// registry + provider-specific teardown (closeChat) at the call site.
import type { ChatFrame, ChatImage, ChatSink } from '../chat'
import { checkProcessWrites, endProcessWrites, rememberProcesses } from '../chat/chatProcessWrites'
import { noteChatToolWrite } from '../chat/chatToolWrites'

/** Cap on frames buffered while detached — enough for any realistic turn's tail. A runaway turn
 *  during a long outage evicts its OLDEST buffered frame first (FIFO) rather than growing
 *  unbounded, so the buffer always holds the most RECENT MAX_BUFFERED_FRAMES: the terminal frames
 *  that matter for UI consistency — result/done/permission — arrive last, so keeping the tail (not
 *  the head) is what lets a reconnect unwedge the client instead of replaying stale text deltas and
 *  still missing the frame that would stop the spinner. */
export const MAX_BUFFERED_FRAMES = 2000

/** The slice of a chat session the buffering helpers touch. Every driver's own session type
 *  (chat.ts's ChatSession, opencode/opencode.ts's OpencodeSession, the ACP driver's session, codex/driver.ts's
 *  session) satisfies it structurally, so each provider passes its own session object. */
export interface SessionSink {
    /** Each write of its file tools is checked before it is made (agentWriteGuard.ts). */
    checksWrites?: true
    sink: ChatSink
    detached: boolean
    buffer: ChatFrame[]
    turnActive: boolean
    closeTimer?: ReturnType<typeof setTimeout>
    /** Whether the grace timer last fired mid-turn: the turn's end then earns a full idle grace. */
    graceSawTurn?: boolean
    /** The conversation's transcript frames, for a reload to replay (see recordFrame). */
    log?: ChatFrame[]
    /** Permission and question frames the user has not answered yet, by frame id. They are not
     *  transcript frames, so a reload re-sends them from here (see transcriptLog). */
    prompts?: Map<string, ChatFrame>
    /** The latest frame of each HEADER_TYPES kind, for a window that opens onto the live session
     *  with nothing in its header (see liveTranscript). */
    header?: Map<ChatFrame['type'], ChatFrame>
}

/** What a live session hands a window that opens onto it: the conversation, whether its turn is
 *  still running, the unanswered prompts, and the header frames. */
export type LiveTranscript = {
    frames: ChatFrame[]
    turnActive: boolean
    prompts: ChatFrame[]
    header: ChatFrame[]
}

/** Route a frame to the session's sink, or into the reconnect buffer while detached. Every frame
 *  producer (drain loop, canUseTool, teardown notices) funnels through this. While detached, the
 *  buffer is FIFO-capped: once full, the OLDEST buffered frame is evicted before the new one is
 *  pushed, so a long outage keeps the most recent tail (where result/done/permission live) instead
 *  of a stale head. */
export function emit(session: SessionSink, frame: ChatFrame): void {
    checkProcessWrites(session, frame)
    // a chat's write while a daemon run records is the user's, not the run's (chat/chatToolWrites.ts)
    noteChatToolWrite(session, (session as { cwd?: string }).cwd, frame)
    if (isTranscriptFrame(frame)) recordFrame(session, frame)
    if (HEADER_TYPES.includes(frame.type)) {
        if (!session.header) session.header = new Map()
        session.header.set(frame.type, frame)
    }
    if (frame.type === 'permission' || frame.type === 'question') {
        if (!session.prompts) session.prompts = new Map()
        session.prompts.set(frame.id, frame)
    }
    if (session.detached) {
        coalescePush(session.buffer, frame)
        if (session.buffer.length > MAX_BUFFERED_FRAMES) session.buffer.shift()
        return
    }
    session.sink(frame)
}

/** The frames that fill the chat's header: most are sent once per session, so a reloaded window gets
 *  them only from here. In sending order: the client pushes its mode, effort and model on the first
 *  manifest and looks that model up in the list, so the manifest goes last. */
const HEADER_TYPES: ChatFrame['type'][] = [
    'models',
    'agents',
    'auth',
    'context',
    'manifest',
]

const TRANSCRIPT_TYPES = new Set<ChatFrame['type']>([
    'user-message',
    'assistant-text',
    'thinking',
    'tool-use',
    'tool-result',
    'subagent',
    'result',
    'error',
])

/** The frames a reload replays: the conversation itself. Manifest, models, context and the other
 *  header frames are kept apart (HEADER_TYPES) and never enter the log. */
export function isTranscriptFrame(f: ChatFrame): boolean {
    return TRANSCRIPT_TYPES.has(f.type)
}

/** Push `f` onto `list`; an assistant-text or thinking delta merges into an immediately preceding
 *  frame of the same type, so a long reply is one frame, not one per token. */
export function coalescePush(list: ChatFrame[], f: ChatFrame): void {
    const last = list[list.length - 1]
    if (
        last &&
        (f.type === 'assistant-text' || f.type === 'thinking') &&
        last.type === f.type
    ) {
        list[list.length - 1] = { type: f.type, text: last.text + f.text }
        return
    }
    list.push(f)
}

/** Re-point a live session's frame sink and flush everything buffered while detached, in order —
 *  the counterpart to `rebindSessionSink` for `sendMessage`'s "existing session" reopen branch
 *  (every driver: chat.ts, opencode/opencode.ts, acp/driver.ts, codex/driver.ts). It also cancels
 *  any pending grace-close timer. No synthetic `done` here (unlike `rebindSessionSink`): a new turn
 *  starts right after this call and its own frames supersede any wedged spinner.
 *
 *  Invariant: every reachable ChatSink swallows its own write errors, so the catch below is
 *  defence-in-depth — on a throw the failed frame and the rest go back on `s.buffer` and the
 *  session stays ATTACHED (re-detaching would leave no grace-close timer armed). */
export function reattachSessionSink(s: SessionSink, sink: ChatSink): void {
    if (s.closeTimer) {
        clearTimeout(s.closeTimer)
        s.closeTimer = undefined
    }
    s.sink = sink
    if (s.buffer.length) {
        const buffered = s.buffer
        s.buffer = []
        for (let i = 0; i < buffered.length; i++) {
            try {
                sink(buffered[i])
            } catch {
                s.buffer = buffered.slice(i).concat(s.buffer)
                break
            }
        }
    }
    s.detached = false
}

/** Re-point a live session's frame sink at a freshly-reconnected socket and flush the buffer (see
 *  `reattachSessionSink`). Additionally, whenever no turn is in flight, pushes a synthetic `done`: the
 *  terminating result/done may have been fired into the dying socket before the close was detected
 *  (nothing buffers that window), which would wedge the client's streaming spinner forever. This is
 *  always attempted when `!turnActive` — even if a frame earlier in this same flush failed — because
 *  that failure proved nothing about THIS write; the write is already inside its own try/catch, so
 *  attempting it against a genuinely dead sink costs nothing, while skipping it recreates the exact
 *  wedge the synthetic `done` exists to prevent. Provider wrappers do the `sessions.get(chatId)`
 *  lookup and return whether a session existed. */
export function rebindSessionSink(
    s: SessionSink,
    sink: ChatSink,
    replayed = false,
): void {
    // A `history` frame just carried the log and the unanswered prompts: flushing their buffered
    // copies too would show every frame produced while away twice.
    if (replayed)
        s.buffer = s.buffer.filter(
            f =>
                !isTranscriptFrame(f) &&
                f.type !== 'permission' &&
                f.type !== 'question',
        )
    reattachSessionSink(s, sink)
    if (!s.turnActive) {
        try {
            sink({ type: 'done', idle: true })
        } catch {
            /* */
        }
    }
}

/** Mark a session detached — the counterpart to rebindSessionSink/reattachSessionSink, called from
 *  server.ts's WS close handler for an ABNORMAL close (a clean tab-close calls the provider's own
 *  closeChat() instead — no detach involved). IDENTITY-GUARDED, mirroring uiControl.ts's
 *  unregisterWindow: on a half-open drop (lid close, wifi loss, NAT timeout) the client's NEW socket
 *  can open and rebind the session to a different sink BEFORE the OLD socket's close event lands —
 *  without the guard, that stale close would re-detach a session that's live under someone else's
 *  (newer) sink: a chat the user is actively watching would silently start buffering into the void.
 *  Returns whether the detach actually happened (`false` on a rejected guard). The caller MUST use
 *  this to gate whatever teardown timer it was about to arm (scheduleSessionClose) — a rejected
 *  detach means the session is live under a newer sink that will arm its OWN timer on its own close;
 *  arming one here anyway would silently kill that live, newer connection 30s later with no frame
 *  sent, even though the guard just correctly said "leave this session alone". */
export function detachSessionSink(s: SessionSink, sink: ChatSink): boolean {
    if (s.sink !== sink) return false
    s.detached = true
    return true
}

/** Cancel any pending grace-close timer and arm a fresh one that runs `close` after `ms` of no
 *  reconnect. `close` is the provider's own session teardown (its closeChat bound to the chat id),
 *  kept at the call site because each provider tears its child process down differently. */
export function scheduleSessionClose(
    s: SessionSink,
    ms: number,
    close: () => void,
): void {
    if (s.closeTimer) clearTimeout(s.closeTimer)
    s.graceSawTurn = false
    s.closeTimer = setTimeout(() => {
        // A turn outlives its socket: close only once detached AND idle for a full grace. A timer
        // that fired mid-turn re-arms once more after the turn ends, so the idle span is a full grace.
        if (s.turnActive || s.graceSawTurn) {
            const sawTurn = s.turnActive
            scheduleSessionClose(s, ms, close)
            s.graceSawTurn = sawTurn
            return
        }
        s.closeTimer = undefined
        endProcessWrites((s as { id?: string }).id)
        close()
    }, ms)
}

/** The live session as a reloaded window needs it. `picked` is the model and agent the session runs
 *  now: a pick sends no frame of its own, so the kept ones can name the previous choice. */
export function liveTranscript(
    s: SessionSink,
    picked: { model?: string | null; agent?: string } = {},
): LiveTranscript {
    const header = HEADER_TYPES.flatMap((type): ChatFrame[] => {
        const f = s.header?.get(type)
        if (!f) return []
        if (f.type === 'manifest' && picked.model)
            return [{ ...f, manifest: { ...f.manifest, model: picked.model } }]
        if (f.type === 'agents' && picked.agent)
            return [{ ...f, current: picked.agent }]
        return [f]
    })
    return {
        frames: s.log ?? [],
        turnActive: s.turnActive,
        prompts: Array.from(s.prompts?.values() ?? []),
        header,
    }
}

/** Drop an answered or denied prompt from the session's unanswered set. */
export function settlePrompt(s: SessionSink, id: string): void {
    s.prompts?.delete(id)
}

/** Append a frame to the session's transcript log without sending it (the user's own live message,
 *  which the client already shows). */
export function recordFrame(s: SessionSink, frame: ChatFrame): void {
    if (!s.log) s.log = []
    coalescePush(s.log, frame)
}

/** Replace the session's transcript log with `frames` (a resumed conversation's disk history). */
export function seedLog(s: SessionSink, frames: ChatFrame[]): void {
    const log: ChatFrame[] = []
    for (const f of frames) coalescePush(log, f)
    s.log = log
}

/** Log the user's own message (the client already shows it live), images as data URLs, under the id
 *  the client sent it with. */
export function recordUserMessage(
    s: SessionSink,
    text: string,
    images?: ChatImage[],
    id?: string,
): void {
    rememberProcesses(s)
    recordFrame(s, {
        type: 'user-message',
        text,
        ...(id ? { id } : {}),
        ...(images?.length
            ? { images: images.map(im => `data:${im.media_type};base64,${im.data}`) }
            : {}),
    })
}
