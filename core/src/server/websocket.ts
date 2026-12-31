// core/src/server/websocket.ts

import { claimedChannel } from '../ownerToken'
import {
    createTerminalSession,
    killSession,
    resizeSession,
    getSession,
    getSessionByTermId,
    scheduleSessionKill,
    cancelSessionKill,
    claimPooledSession,
    attachSink,
    detachSink,
    startProvider,
} from '../terminal'
import {
    sendMessage as chatSend,
    abortTurn as chatAbort,
    closeChat,
    scheduleClose as scheduleChatClose,
    rebindSink as chatRebindSink,
    detachSink as chatDetachSink,
    newChatId,
    respondPermission as chatRespondPermission,
    respondQuestion as chatRespondQuestion,
    setPermissionMode as chatSetPermissionMode,
    setModel as chatSetModel,
    setEffort as chatSetEffort,
    setAgent as chatSetAgent,
    setPrivate as chatSetPrivate,
    resumeSession as chatResume,
    openSession as chatOpen,
} from '../chatProviders'
import { BACKEND_LIST, resolveBackendId } from '../agentBackends/catalog'
import { installedBackendIds } from '../freeAgent'
import {
    registerWindow,
    unregisterWindow,
    updateTabs,
    resolveReply,
    type UiTabsSnapshot,
} from '../uiControl'
import type { AppConfig } from '../settings'
import { error, withCors } from '../routes/context'
import type { Server, WebSocketHandler } from 'bun'
import type { CoreConfig } from '../server'

const enc = new TextEncoder()
const dec = new TextDecoder()

// How long a terminal PTY survives an ABNORMAL websocket close (reload, network
// drop) before being killed — the window in which a reconnecting client can
// reattach by termId and keep its running shell. Clean closes (code 1000) kill
// immediately, so this never delays teardown of a deliberately-closed tab.
// Overridable via BISMUTH_TERMINAL_GRACE_MS (tests use a short window).
const reattachGraceMs = (): number =>
    Number(process.env.BISMUTH_TERMINAL_GRACE_MS) || 30_000

// How long a CHAT session survives an ABNORMAL websocket close (reload, network drop) before being
// torn down — the window in which a reconnecting client can rebind by chatId and keep its
// conversation, mid-turn frames and all. Clean closes (code 1000) tear down immediately, so this
// never delays teardown of a deliberately-closed chat tab. The grace counts only while the session
// is idle: a turn still running keeps its session alive past it, and the timer re-arms until the turn
// ends.
//
// Overridable via BISMUTH_CHAT_GRACE_MS, exactly as reattachGraceMs() is for terminals above and
// for the same reason: the close path's behaviour — "was a teardown armed, or correctly NOT armed?"
// — is only observable by waiting it out, and 30s is not a wait any test can make. Read fresh on
// every call (not captured at boot) so a test can set it around a single createServer().
const chatGraceMs = (): number =>
    Number(process.env.BISMUTH_CHAT_GRACE_MS) || 30_000

// How many `user` frame ids are kept per chat, and for how many chats (oldest dropped first).
const MAX_RECEIVED_IDS = 32
const MAX_RECEIVED_CHATS = 64

// The WS payload is discriminated by `kind`: terminal sockets pipe a PTY, chat sockets
// drive the headless Claude Code chat driver (core/src/chat.ts).
type TermWsData = {
    kind: 'terminal'
    sessionId: string
    dataSub?: { dispose(): void }
    exitSub?: { dispose(): void }
}
// `sink` is the ONE frame-sender for this socket's whole lifetime, bound in `open` and reused by
// every `message` (not a fresh closure per message) so it has a stable identity `close` can hand
// to chatDetachSink for its identity guard (a stale close from an OLD socket, arriving after a
// reconnect already rebound the session to a NEWER sink, must not re-detach a live session — see
// sessionSink.ts's detachSessionSink).
type ChatWsData = {
    kind: 'chat'
    chatId: string
    rebind: boolean
    sink?: (frame: unknown) => void
}
// The per-window control socket (core/src/uiControl.ts). `send` is the JSON-frame sender bound in
// `open`, kept so `close` can identity-guard unregister (a stale close must not drop a reconnected
// window that already re-registered under the same windowId).
type UiWsData = {
    kind: 'ui'
    windowId: string
    send?: (frame: unknown) => void
}
export type WsData = TermWsData | ChatWsData | UiWsData

export type WsDeps = {
    cfg: CoreConfig
    appConfig(): AppConfig
    effectiveMemoryDir(): string | undefined
}

const SOCKETS: ReadonlySet<string> = new Set(['/terminal', '/chat', '/ui'])

/** Handles the terminal, chat and ui WebSocket upgrade requests; undefined for any other request.
 *  The access gate (access.ts) has already checked the credential, host and origin. */
export function handleUpgrade(
    req: Request,
    url: URL,
    server: Server<WsData>,
    deps: WsDeps,
): Response | undefined {
    const { cfg, effectiveMemoryDir } = deps
    // The sockets are the person's alone: a shell, a chat and a window (agentRoutes.ts lists them as owner).
    if (SOCKETS.has(url.pathname) && claimedChannel(req.headers, req.method, url.pathname) !== 'owner')
        return withCors(error('forbidden', 403), req)
    // Terminal WebSocket upgrade.
    if (req.method === 'GET' && url.pathname === '/terminal') {
        const cols = Number(url.searchParams.get('cols'))
        const rows = Number(url.searchParams.get('rows'))
        if (
            !Number.isInteger(cols) ||
            !Number.isInteger(rows) ||
            cols < 1 ||
            cols > 500 ||
            rows < 1 ||
            rows > 500
        ) {
            return withCors(error('bad cols/rows', 400), req)
        }
        // Reattach: a reconnecting/reloading client passes its stable term id. If
        // its PTY is still alive (within the post-disconnect grace window), pipe to
        // the SAME shell — preserving the running process, cwd, and env — instead of
        // silently spawning a fresh one. Otherwise create a new session keyed by it.
        const termId = url.searchParams.get('termId') ?? undefined
        const existing = termId ? getSessionByTermId(termId) : undefined
        let createdNew = false
        let session
        if (existing) {
            cancelSessionKill(existing.id) // we're reattaching — don't kill it
            resizeSession(existing.id, cols, rows)
            session = existing
        } else {
            // Prefer a pre-warmed shell from the pool: its prompt is already rendered, so
            // the tab paints instantly instead of waiting on a cold login-shell rc load.
            // Falls back to a fresh spawn when the pool is empty. Tabs report to THIS
            // server's port so the in-tab Claude sessions' relay hooks reach the right
            // core (multiple windows = multiple backends).
            session =
                claimPooledSession({ termId, cols, rows }) ??
                createTerminalSession({
                    cwd: cfg.vault,
                    cols,
                    rows,
                    relayPort: server.port,
                    termId,
                    memoryDir: effectiveMemoryDir(),
                })
            createdNew = true
        }
        const upgraded = server.upgrade(req, {
            data: {
                kind: 'terminal',
                sessionId: session.id,
            } as TermWsData,
        })
        if (!upgraded) {
            // Never hard-kill a reattached live shell on a failed upgrade; just let its
            // grace timer reclaim it if no socket reconnects.
            if (createdNew) killSession(session.id)
            else scheduleSessionKill(session.id, reattachGraceMs())
            return withCors(error('upgrade failed', 400), req)
        }
        // `start=<provider id>`: the tab was opened to run that provider.
        const start = BACKEND_LIST.find(b => !b.hidden && b.id === url.searchParams.get('start'))
        if (createdNew && start) startProvider(session.id, start.id)
        return new Response(null, { status: 101 }) // upgrade response is sent by Bun
    }

    // Chat WebSocket upgrade — drives the headless Claude Code chat driver. Read-path (not a vault
    // mutation): the client may pass a stable `chatId` to resume conversation continuity across
    // reconnects; otherwise one is generated.
    if (req.method === 'GET' && url.pathname === '/chat') {
        const chatId = url.searchParams.get('chatId') || newChatId()
        // `rebind=1` marks a RECONNECT (the client had this chat open and lost the socket) as
        // opposed to a first open — it lets the open handler tell the client when the session
        // it expects is already gone (grace window expired) instead of silently starting fresh.
        const rebind = url.searchParams.get('rebind') === '1'
        const upgraded = server.upgrade(req, {
            data: { kind: 'chat', chatId, rebind } as ChatWsData,
        })
        if (!upgraded) return withCors(error('upgrade failed', 400), req)
        return new Response(null, { status: 101 })
    }

    // UI-control WebSocket — the core→frontend command channel (core/src/uiControl.ts). `?w=<id>`
    // is the window's stable id (windowId.ts); absent → "main" (the primary window). Registered on
    // open, keyed by that id.
    if (req.method === 'GET' && url.pathname === '/ui') {
        const windowId = url.searchParams.get('w') || 'main'
        const upgraded = server.upgrade(req, {
            data: { kind: 'ui', windowId } as UiWsData,
        })
        if (!upgraded) return withCors(error('upgrade failed', 400), req)
        return new Response(null, { status: 101 })
    }
    return undefined
}

/** The Bun websocket handlers for the three socket kinds. */
export function createWebsocketHandlers(
    deps: WsDeps,
): WebSocketHandler<WsData> {
    const { cfg, effectiveMemoryDir } = deps
    // The ids of the `user` frames taken from each chat: a reconnecting client asks which of its
    // messages arrived.
    const received = new Map<string, string[]>()
    const noteReceived = (chatId: string, id: string) => {
        const ids = [...(received.get(chatId) ?? []), id]
        received.delete(chatId)
        received.set(chatId, ids.slice(-MAX_RECEIVED_IDS))
        if (received.size > MAX_RECEIVED_CHATS)
            received.delete(received.keys().next().value!)
    }
    return {
        open(ws) {
            if (ws.data.kind === 'ui') {
                // Register this window's control socket. `send` pushes JSON command frames; it's stashed on
                // ws.data so `close` can identity-guard the unregister.
                const send = (frame: unknown) => {
                    try {
                        ws.send(JSON.stringify(frame))
                    } catch {
                        /* socket closed */
                    }
                }
                ws.data.send = send
                registerWindow(ws.data.windowId, send)
                return
            }
            if (ws.data.kind === 'chat') {
                // A reconnect (same chatId) mid-turn: re-point the live session's sink at THIS new socket
                // and cancel its grace-period teardown, so in-flight drain frames (incl. the turn's tail
                // and `done`) flow here instead of the dead socket — rebindSink also flushes any frames
                // buffered while detached. A brand-new chat has no session yet — rebind is a no-op and
                // the first {type:"user"} binds the sink via sendMessage. The sink closure is created ONCE
                // here and stashed on ws.data (see ChatWsData's own comment) — every `message` below reuses
                // it, and `close` hands it back to chatDetachSink for the identity guard.
                const { chatId, rebind } = ws.data
                const sink = (frame: unknown) => {
                    try {
                        ws.send(JSON.stringify(frame))
                    } catch {
                        /* socket closed mid-turn */
                    }
                }
                ws.data.sink = sink
                // Before the rebind flushes what was buffered: the client settles what never
                // arrived before any of it lands.
                if (rebind)
                    sink({ type: 'received', ids: received.get(chatId) ?? [] })
                const rebound = chatRebindSink(chatId, sink)
                // The client RECONNECTED expecting its session, but the 30s grace already tore it down
                // (closeChat sends no frame) — tell it explicitly so a wedged mid-turn UI clears and the
                // user learns the conversation ended, instead of the next send silently starting fresh.
                if (!rebound && rebind) {
                    const frame = {
                        type: 'error',
                        code: 'session-gone',
                        message:
                            'The chat ended while the app was disconnected.',
                    }
                    try {
                        ws.send(JSON.stringify(frame))
                    } catch {
                        /* */
                    }
                }
                return
            }
            const data = ws.data
            const s = getSession(data.sessionId)
            if (!s) {
                ws.close()
                return
            }
            // Pipe PTY -> ws via the session's switchable sink. attachSink first flushes any
            // buffered output (a pre-warmed pool prompt, or output produced during a brief
            // disconnect) so the prompt shows immediately, then streams live bytes.
            attachSink(s.id, (d: string) => {
                ws.send(enc.encode(d))
            })
            // Shell exited: close with code 1000 so the client treats it as a real exit
            // (close the tab) rather than a dropped connection to reconnect/reattach.
            data.exitSub = s.pty.onExit(() => {
                try {
                    ws.close(1000, 'exited')
                } catch {
                    /* */
                }
            })
        },
        message(ws, msg) {
            if (ws.data.kind === 'ui') {
                // Two client→core frames on the control socket:
                //   {type:"tabs", snapshot}                 → the tab-layout heartbeat (powers /ui/windows)
                //   {type:"reply", reqId, ok, result, error} → answer to a command core sent
                const text =
                    msg instanceof ArrayBuffer || msg instanceof Uint8Array
                        ? dec.decode(msg)
                        : (msg as string)
                let parsed: {
                    type?: string
                    snapshot?: UiTabsSnapshot
                    reqId?: string
                    ok?: boolean
                    result?: unknown
                    error?: string
                }
                try {
                    parsed = JSON.parse(text)
                } catch {
                    return
                }
                if (parsed.type === 'tabs' && parsed.snapshot) {
                    updateTabs(ws.data.windowId, parsed.snapshot)
                } else if (
                    parsed.type === 'reply' &&
                    typeof parsed.reqId === 'string'
                ) {
                    resolveReply(parsed.reqId, {
                        ok: parsed.ok === true,
                        result: parsed.result,
                        error:
                            typeof parsed.error === 'string'
                                ? parsed.error
                                : undefined,
                    })
                }
                return
            }
            if (ws.data.kind === 'chat') {
                // Chat protocol is text JSON, driving the visual Claude Code session (core/src/chat.ts):
                //   {type:"open"}                                   → spawn the session eagerly (no turn) so
                //                                                     the header's manifest + models frame land
                //                                                     before the first message (BUG #14)
                //   {type:"user",text,images?}                      → run a turn (slash commands are just text;
                //                                                     images = base64 blocks the user attached)
                //   {type:"resume",sessionId}                       → bind this chat to an existing session
                //   {type:"permission_response",id,behavior,always?} → answer a "permission" frame
                //   {type:"question_response",id,answers?,cancelled?} → answer an AskUserQuestion "question"
                //   {type:"set_permission_mode",mode}               → switch permission mode live
                //   {type:"set_model",model}                        → switch model live
                //   {type:"stop"}                                   → interrupt the in-flight turn
                // ChatFrames stream back via the sink. `open`/`user`/`resume` may carry `provider`
                // ("claude" | "opencode") — resolved against the vault's chat.provider default and
                // routed by core/src/chatProviders; a chatId with a live session stays on its backend.
                const { chatId } = ws.data
                const text =
                    msg instanceof ArrayBuffer || msg instanceof Uint8Array
                        ? dec.decode(msg)
                        : (msg as string)
                let parsed: {
                    type?: string
                    text?: string
                    images?: { media_type?: unknown; data?: unknown }[]
                    sessionId?: string
                    id?: string
                    behavior?: 'allow' | 'deny'
                    always?: boolean
                    mode?: string
                    model?: string
                    effort?: string
                    agent?: string
                    private?: unknown
                    answers?: Record<string, unknown>
                    cancelled?: boolean
                    provider?: string
                    permissionMode?: unknown
                }
                try {
                    parsed = JSON.parse(text)
                } catch {
                    return
                }
                // The SAME closure `open` bound to ws.data.sink — reused, not re-created, so its identity
                // stays stable for the whole socket's lifetime (see ChatWsData's comment + `close` below).
                // Always defined: `open` fires before any `message` for a given socket.
                const chatSink = ws.data.sink!
                const provider = resolveBackendId(
                    parsed.provider,
                    (
                        deps.appConfig().chat as
                            Record<string, unknown> | undefined
                    )?.provider,
                    installedBackendIds,
                )
                if (parsed.type === 'open') {
                    // Chat OPEN (the ChatView just mounted / reconnected on a fresh id): spawn the session
                    // eagerly so its `init` manifest + `models` frame + permission mode stream to the header
                    // BEFORE the first message (BUG #14). No-op if a session already exists for this chatId
                    // (a mid-turn reconnect already rebound the sink on WS open) — never spawns a duplicate.
                    chatOpen(
                        chatId,
                        cfg.vault,
                        chatSink,
                        effectiveMemoryDir(),
                        provider,
                        parsed.permissionMode,
                    )
                } else if (
                    parsed.type === 'user' &&
                    typeof parsed.text === 'string'
                ) {
                    // Accept optional base64 image attachments; keep only well-formed {media_type,data}
                    // pairs whose media_type is an SDK-accepted image MIME (the frontend whitelist is not the
                    // only client — a rogue local client could send anything), so a malformed or
                    // unsupported attachment can never reach makeUserMessage / the SDK image block.
                    const images = Array.isArray(parsed.images)
                        ? parsed.images.filter(
                              (
                                  im,
                              ): im is {
                                  media_type: string
                                  data: string
                              } =>
                                  !!im &&
                                  typeof im === 'object' &&
                                  typeof (im as { media_type?: unknown })
                                      .media_type === 'string' &&
                                  [
                                      'image/png',
                                      'image/jpeg',
                                      'image/gif',
                                      'image/webp',
                                  ].includes(
                                      (im as { media_type: string }).media_type,
                                  ) &&
                                  typeof (im as { data?: unknown }).data ===
                                      'string' &&
                                  (im as { data: string }).data.length > 0,
                          )
                        : []
                    if (typeof parsed.id === 'string')
                        noteReceived(chatId, parsed.id)
                    chatSend(
                        chatId,
                        parsed.text,
                        cfg.vault,
                        chatSink,
                        images.length ? images : undefined,
                        effectiveMemoryDir(),
                        provider,
                        typeof parsed.id === 'string' ? parsed.id : undefined,
                        parsed.permissionMode,
                    )
                } else if (
                    parsed.type === 'resume' &&
                    typeof parsed.sessionId === 'string'
                ) {
                    // Bind this chat socket to an existing session (Claude Code or opencode, per
                    // `provider`) — its init manifest streams back, and the next {type:"user"} continues
                    // the resumed conversation.
                    chatResume(
                        chatId,
                        parsed.sessionId,
                        cfg.vault,
                        chatSink,
                        effectiveMemoryDir(),
                        provider,
                        !ws.data.rebind,
                        parsed.permissionMode,
                    )
                } else if (
                    parsed.type === 'permission_response' &&
                    typeof parsed.id === 'string' &&
                    (parsed.behavior === 'allow' || parsed.behavior === 'deny')
                ) {
                    chatRespondPermission(
                        chatId,
                        parsed.id,
                        parsed.behavior,
                        parsed.always === true,
                    )
                } else if (
                    parsed.type === 'question_response' &&
                    typeof parsed.id === 'string'
                ) {
                    // Answer an AskUserQuestion "question" frame. `cancelled` (or no answers) skips it; an
                    // `answers` object maps each question's TEXT → the chosen answer string. A rogue client
                    // isn't the only caller, so keep ONLY string→string entries before forwarding to the SDK.
                    let answers: Record<string, string> | null = null
                    if (
                        !parsed.cancelled &&
                        parsed.answers &&
                        typeof parsed.answers === 'object'
                    ) {
                        const clean: Record<string, string> = {}
                        for (const [k, v] of Object.entries(parsed.answers)) {
                            if (typeof v === 'string') clean[k] = v
                        }
                        if (Object.keys(clean).length) answers = clean
                    }
                    chatRespondQuestion(chatId, parsed.id, answers)
                } else if (
                    parsed.type === 'set_permission_mode' &&
                    typeof parsed.mode === 'string'
                ) {
                    chatSetPermissionMode(chatId, parsed.mode)
                } else if (
                    parsed.type === 'set_model' &&
                    typeof parsed.model === 'string'
                ) {
                    chatSetModel(chatId, parsed.model)
                } else if (
                    parsed.type === 'set_effort' &&
                    typeof parsed.effort === 'string'
                ) {
                    // Switch the reasoning-effort level live (FEATURE #63) — mirrors set_model.
                    chatSetEffort(chatId, parsed.effort)
                } else if (
                    parsed.type === 'set_agent' &&
                    typeof parsed.agent === 'string'
                ) {
                    // Switch the session's primary agent live (opencode's build/plan).
                    chatSetAgent(chatId, parsed.agent)
                } else if (
                    parsed.type === 'set_private' &&
                    typeof parsed.private === 'boolean'
                ) {
                    // The chat's private toggle: the conversation is erased when it ends.
                    chatSetPrivate(chatId, parsed.private, typeof parsed.sessionId === 'string' ? parsed.sessionId : undefined)
                } else if (parsed.type === 'stop') {
                    chatAbort(chatId)
                }
                return
            }
            const { sessionId } = ws.data
            const s = getSession(sessionId)
            if (!s) return
            const bytes =
                msg instanceof ArrayBuffer
                    ? new Uint8Array(msg)
                    : msg instanceof Uint8Array
                      ? msg
                      : enc.encode(msg as string)
            if (bytes.length === 0) return
            const tag = bytes[0]
            if (tag === 0x00) {
                s.pty.write(dec.decode(bytes.subarray(1)))
            } else if (tag === 0x01 && bytes.length >= 5) {
                const view = new DataView(bytes.buffer, bytes.byteOffset + 1, 4)
                const cols = view.getUint16(0, true)
                const rows = view.getUint16(2, true)
                resizeSession(sessionId, cols, rows)
            }
        },
        close(ws, code) {
            if (ws.data.kind === 'ui') {
                // Identity-guarded (uiControl.ts): a stale close after a reconnect re-registered a new
                // socket under this windowId is a no-op, so the live window isn't dropped.
                unregisterWindow(ws.data.windowId, ws.data.send)
                return
            }
            if (ws.data.kind === 'chat') {
                // A CLEAN close (1000) is an intentional tab-close → tear the session down now. An
                // ABNORMAL close (reload 1001, network drop 1006) → detach the sink (frames buffer for
                // the reconnect's rebindSink flush instead of vanishing into the dead socket) and keep
                // the session alive for a short grace window so a reconnect (the client retries with
                // the same chatId) resumes the same conversation instead of spawning a fresh one. The next
                // sendMessage/rebind cancels the timer. IDENTITY-GUARDED (ws.data.sink, same as
                // uiControl.ts's unregisterWindow): on a half-open drop (lid close, wifi loss, NAT
                // timeout) the client can already have reconnected with a NEW socket — whose `open`
                // rebound the session to a NEWER sink — before THIS stale socket's close event lands
                // (the common case, not an edge one: ChatView's own reconnect fires off the client's
                // `onclose` within seconds, while this server has no `idleTimeout` set on the WS upgrade,
                // so the OLD half-open socket's close can lag well behind). chatDetachSink returns whether
                // it actually detached (false on a rejected guard) — the teardown timer below is armed
                // ONLY then: arming it unconditionally would kill a session that's live and actively
                // watched under the new sink 30s later, sending no frame, even though the guard just
                // correctly left it alone. A rejected guard leaks nothing: the newer socket's OWN close
                // will arm its own timer when it eventually happens, and a since-vanished session makes
                // scheduleClose a no-op regardless. ws.data.sink is only TYPED optional because it's
                // assigned after construction (see ChatWsData's comment) — always actually set by `open`
                // before any `close` can fire. Read once into a local rather than asserted with `!` at the
                // call site: an assertion would silently fail OPEN (skip the detach AND the teardown) on a
                // hypothetically-undefined sink, exactly inverting the old unguarded code's fail-SAFE
                // behavior (detach unconditionally). `!sink` here instead falls back to the same
                // always-schedule behavior, never silently orphaning a session with no teardown path.
                const sink = ws.data.sink
                if (code === 1000) {
                    closeChat(ws.data.chatId)
                    received.delete(ws.data.chatId)
                } else if (!sink || chatDetachSink(ws.data.chatId, sink)) {
                    scheduleChatClose(ws.data.chatId, chatGraceMs())
                }
                return
            }
            const data = ws.data
            // Detach the live sink (no ws.send on a closed socket) — output resumes buffering
            // for a possible reattach — and drop the exit listener.
            detachSink(data.sessionId)
            data.exitSub?.dispose()
            // A CLEAN close (code 1000) means either the shell process exited (server-side
            // ws.close after pty.onExit) or the client intentionally disposed the tab
            // (ws.close(1000)). Kill the PTY now. An ABNORMAL close (reload → 1001, network
            // drop → 1006, etc.) keeps the PTY alive for a grace window so the reconnecting
            // client can reattach by termId and keep its running process.
            if (code === 1000) killSession(data.sessionId)
            else scheduleSessionKill(data.sessionId, reattachGraceMs())
        },
    }
}
