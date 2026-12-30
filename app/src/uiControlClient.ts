// app/src/uiControlClient.ts
// Client half of the core→frontend control channel (core/src/uiControl.ts). Opens a per-window
// WebSocket to /ui, answers inbound {type:"command"} frames by calling App-supplied handlers, and
// heartbeats a tab snapshot (piggybacked on App's existing tab-persistence effect) so
// GET /ui/windows can list this window. Reconnects on drop, serverVersion.ts-style.
//
// This is the browser end of `bismuth app …` / MCP app control. It enforces the same guards as the
// server (defense in depth): opening a `::chat:` tab is refused, and a blocklisted run-command id is
// refused — a live recursive Agent-SDK chat is a deliberately different trust boundary.
import { socketUrl } from './api'
import { UI_CONTROL_BLOCKLIST } from '../../core/src/commands'
import { CHAT_PREFIX } from './tabIds'
import type {
    UiTabsSnapshot,
    RunCommandResult,
    UiScrollOp,
    UiScrollPosition,
    UiSplitResult,
    UiSplitSide,
    UiZoomOp,
    UiZoomResult,
} from '../../core/src/uiControl'
import { forCommand } from './outsideCommand'
import { parseScrollOp } from './paneScroll'
import { applyExternalMove, parseMoveArgs } from './app/externalMove'

export type { UiTabsSnapshot, RunCommandResult }

/** The App-side handlers each control action maps to. Every handler except `runCommand` is
 *  synchronous; `runCommand` may be async because its underlying command action may be (e.g.
 *  `detect-ai`, `gcal-sync`) — the dispatcher below awaits it before replying, so a caller never
 *  gets `ok:true` before the action has actually resolved. A thrown error (sync or rejected) is
 *  caught and reported as `{ok:false}`. */
export interface UiControlHandlers {
    listTabs(): UiTabsSnapshot
    /** `start` names the ai provider a new terminal tab runs. */
    openTab(args: { content: string; newTab?: boolean; leafId?: string; start?: string }): {
        ok: boolean
        error?: string
        opened?: string
        tabId?: string
        leafId?: string
    }
    closeTab(args: { tabId: string }): { ok: boolean; error?: string }
    focusTab(args: { tabId: string }): { ok: boolean; error?: string }
    runCommand(args: {
        id: string
    }):
        | ({ ok: boolean; error?: string } & RunCommandResult)
        | Promise<{ ok: boolean; error?: string } & RunCommandResult>
    renameTab(args: { tabId: string; name: string }): {
        ok: boolean
        error?: string
    }
    pinTab(args: { tabId: string; pinned: boolean }): {
        ok: boolean
        error?: string
    }
    reorderTab(args: { tabId: string; index: number }): {
        ok: boolean
        error?: string
    }
    splitPane(args: {
        content: string
        tabId?: string
        leafId?: string
        side: UiSplitSide
        size?: number
    }): { ok: boolean; error?: string; result?: UiSplitResult }
    scrollPane(args: { tabId?: string; leafId?: string; op?: UiScrollOp }): {
        ok: boolean
        error?: string
        result?: UiScrollPosition
    }
    zoomPane(args: { tabId?: string; leafId?: string; op?: UiZoomOp }): {
        ok: boolean
        error?: string
        result?: UiZoomResult
    }
}

/** Validate a wire zoom `op`: `undefined` (read only), a `UiZoomOp`, or an error message. */
export function parseZoomOp(raw: unknown): UiZoomOp | undefined | string {
    if (raw === undefined || raw === null) return undefined
    if (typeof raw !== 'object' || Array.isArray(raw))
        return 'zoom op must be an object'
    const o = raw as Record<string, unknown>
    if (Object.keys(o).length !== 1)
        return 'zoom op takes exactly one of by, to, fit'
    if ('by' in o)
        return typeof o.by === 'number' && Number.isFinite(o.by) && o.by > 0
            ? { by: o.by }
            : 'by must be a positive factor'
    if ('to' in o)
        return typeof o.to === 'number' && Number.isFinite(o.to) && o.to > 0
            ? { to: o.to }
            : 'to must be a positive zoom (1 = fit width)'
    if ('fit' in o) return o.fit === true ? { fit: true } : 'fit must be true'
    return 'zoom op takes exactly one of by, to, fit'
}

export interface UiControlHandle {
    /** Push the latest tab snapshot (the heartbeat — App calls this from its tab-persistence effect). */
    heartbeat(snapshot: UiTabsSnapshot): void
    /** Tear the socket down (component cleanup). Suppresses reconnect. */
    disconnect(): void
}

function wsUrl(windowId: string): string {
    return socketUrl(`/ui?w=${encodeURIComponent(windowId)}`)
}

const RECONNECT_MS = 2000

export function connectUiControl(
    windowId: string,
    handlers: UiControlHandlers,
): UiControlHandle {
    let ws: WebSocket | null = null
    let closed = false
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined
    let lastSnapshot: UiTabsSnapshot | null = null

    const send = (frame: unknown): void => {
        if (ws && ws.readyState === WebSocket.OPEN) {
            try {
                ws.send(JSON.stringify(frame))
            } catch {
                /* socket died mid-send */
            }
        }
    }

    // Async because `run-command` awaits its handler (see UiControlHandlers). The other actions are
    // synchronous — awaiting their already-resolved return values is a no-op tick, not a behavior
    // change.
    const dispatch = async (
        action: string,
        args: Record<string, unknown> | undefined,
        reqId: string,
    ): Promise<{ ok: boolean; result?: unknown; error?: string }> => {
        try {
            switch (action) {
                case 'list-tabs':
                    return { ok: true, result: handlers.listTabs() }
                case 'open-tab': {
                    const content = args?.content
                    if (typeof content !== 'string' || !content)
                        return {
                            ok: false,
                            error: 'open-tab requires a content id',
                        }
                    if (content.startsWith(CHAT_PREFIX))
                        return {
                            ok: false,
                            error: 'opening chat tabs via app control is disabled',
                        }
                    const leafId = args?.leafId
                    if (
                        leafId !== undefined &&
                        (typeof leafId !== 'string' || !leafId)
                    )
                        return {
                            ok: false,
                            error: 'open-tab leafId must be a pane id',
                        }
                    // `opened` (and the pane it filled, if any) rides in `result` (the wire reply
                    // carries only {ok,result,error}), so `bismuth app open` prints where it landed.
                    const r = handlers.openTab({
                        content,
                        newTab: args?.newTab === true,
                        leafId,
                        ...(typeof args?.start === 'string' ? { start: args.start } : {}),
                    })
                    if (!r.ok) return { ok: false, error: r.error }
                    const result: Record<string, string> = {
                        opened: r.opened ?? content,
                    }
                    if (r.tabId) result.tabId = r.tabId
                    if (r.leafId) result.leafId = r.leafId
                    return { ok: true, result }
                }
                case 'close-tab': {
                    const tabId = args?.tabId
                    if (typeof tabId !== 'string' || !tabId)
                        return {
                            ok: false,
                            error: 'close-tab requires a tabId',
                        }
                    return handlers.closeTab({ tabId })
                }
                case 'focus-tab': {
                    const tabId = args?.tabId
                    if (typeof tabId !== 'string' || !tabId)
                        return {
                            ok: false,
                            error: 'focus-tab requires a tabId',
                        }
                    return handlers.focusTab({ tabId })
                }
                case 'path-moved': {
                    // A move made outside the app: save and repoint the tabs, as the app's own
                    // rename does, before the caller moves the file.
                    const move = parseMoveArgs(args)
                    if (typeof move === 'string') return { ok: false, error: move }
                    await applyExternalMove(move.from, move.to)
                    return { ok: true }
                }
                case 'rename-tab': {
                    const tabId = args?.tabId
                    const name = args?.name
                    if (typeof tabId !== 'string' || !tabId)
                        return {
                            ok: false,
                            error: 'rename-tab requires a tabId',
                        }
                    if (typeof name !== 'string' || !name.trim())
                        return {
                            ok: false,
                            error: 'rename-tab requires a name',
                        }
                    return handlers.renameTab({ tabId, name })
                }
                case 'pin-tab': {
                    const tabId = args?.tabId
                    const pinned = args?.pinned
                    if (typeof tabId !== 'string' || !tabId)
                        return { ok: false, error: 'pin-tab requires a tabId' }
                    if (typeof pinned !== 'boolean')
                        return {
                            ok: false,
                            error: 'pin-tab requires a boolean pinned',
                        }
                    return handlers.pinTab({ tabId, pinned })
                }
                case 'reorder-tab': {
                    const tabId = args?.tabId
                    const index = args?.index
                    if (typeof tabId !== 'string' || !tabId)
                        return {
                            ok: false,
                            error: 'reorder-tab requires a tabId',
                        }
                    if (typeof index !== 'number' || !Number.isInteger(index))
                        return {
                            ok: false,
                            error: 'reorder-tab requires an integer index',
                        }
                    return handlers.reorderTab({ tabId, index })
                }
                case 'scroll-pane': {
                    const tabId = args?.tabId
                    const leafId = args?.leafId
                    if (
                        tabId !== undefined &&
                        (typeof tabId !== 'string' || !tabId)
                    )
                        return {
                            ok: false,
                            error: 'scroll-pane tabId must be a tab id',
                        }
                    if (
                        leafId !== undefined &&
                        (typeof leafId !== 'string' || !leafId)
                    )
                        return {
                            ok: false,
                            error: 'scroll-pane leafId must be a pane id',
                        }
                    const op = parseScrollOp(args?.op)
                    if (typeof op === 'string') return { ok: false, error: op }
                    return handlers.scrollPane({ tabId, leafId, op })
                }
                case 'zoom-pane': {
                    const tabId = args?.tabId
                    const leafId = args?.leafId
                    if (
                        tabId !== undefined &&
                        (typeof tabId !== 'string' || !tabId)
                    )
                        return {
                            ok: false,
                            error: 'zoom-pane tabId must be a tab id',
                        }
                    if (
                        leafId !== undefined &&
                        (typeof leafId !== 'string' || !leafId)
                    )
                        return {
                            ok: false,
                            error: 'zoom-pane leafId must be a pane id',
                        }
                    const op = parseZoomOp(args?.op)
                    if (typeof op === 'string') return { ok: false, error: op }
                    return handlers.zoomPane({ tabId, leafId, op })
                }
                case 'split-pane': {
                    const content = args?.content
                    const tabId = args?.tabId
                    const leafId = args?.leafId
                    const side = args?.side ?? 'right'
                    const size = args?.size
                    if (typeof content !== 'string' || !content)
                        return {
                            ok: false,
                            error: 'split-pane requires a content id',
                        }
                    if (content.startsWith(CHAT_PREFIX))
                        return {
                            ok: false,
                            error: 'opening chat tabs via app control is disabled',
                        }
                    if (tabId !== undefined && (typeof tabId !== 'string' || !tabId))
                        return { ok: false, error: 'split-pane tabId must be a tab id' }
                    if (leafId !== undefined && (typeof leafId !== 'string' || !leafId))
                        return { ok: false, error: 'split-pane leafId must be a pane id' }
                    if (
                        side !== 'left' &&
                        side !== 'right' &&
                        side !== 'up' &&
                        side !== 'down'
                    )
                        return {
                            ok: false,
                            error: 'split-pane side must be left, right, up or down',
                        }
                    if (
                        size !== undefined &&
                        (typeof size !== 'number' || !(size > 0 && size < 1))
                    )
                        return {
                            ok: false,
                            error: 'split-pane size must be a fraction between 0 and 1',
                        }
                    return handlers.splitPane({
                        content,
                        tabId,
                        leafId,
                        side,
                        size,
                    })
                }
                case 'run-command': {
                    const id = args?.id
                    if (typeof id !== 'string' || !id)
                        return {
                            ok: false,
                            error: 'run-command requires an id',
                        }
                    if (UI_CONTROL_BLOCKLIST.includes(id))
                        return {
                            ok: false,
                            error: `command "${id}" is not allowed via app control`,
                        }
                    const r = await forCommand(reqId, () => handlers.runCommand({ id }))
                    // Nest the interactive/label/note fields in `result` — the wire reply (core/src/uiControl.ts's
                    // UiReply, and server.ts's parse of the {type:"reply"} frame) only carries {ok,result,error}.
                    const extra: RunCommandResult = {}
                    if (r.interactive) extra.interactive = true
                    if (r.label) extra.label = r.label
                    if (r.note) extra.note = r.note
                    return {
                        ok: r.ok,
                        error: r.error,
                        result:
                            Object.keys(extra).length > 0 ? extra : undefined,
                    }
                }
                default:
                    return { ok: false, error: `unknown action: ${action}` }
            }
        } catch (e) {
            return { ok: false, error: (e as Error).message }
        }
    }

    const scheduleReconnect = (): void => {
        if (closed || reconnectTimer) return
        reconnectTimer = setTimeout(() => {
            reconnectTimer = undefined
            open()
        }, RECONNECT_MS)
    }

    const open = (): void => {
        if (closed) return
        try {
            ws = new WebSocket(wsUrl(windowId))
        } catch {
            scheduleReconnect()
            return
        }
        ws.onopen = () => {
            // A reconnect: re-seed the heartbeat so /ui/windows re-lists this window immediately.
            if (lastSnapshot) send({ type: 'tabs', snapshot: lastSnapshot })
        }
        ws.onmessage = e => {
            let msg: {
                type?: string
                reqId?: string
                action?: string
                args?: Record<string, unknown>
            }
            try {
                msg = JSON.parse(typeof e.data === 'string' ? e.data : '')
            } catch {
                return
            }
            if (
                !msg ||
                msg.type !== 'command' ||
                typeof msg.reqId !== 'string' ||
                typeof msg.action !== 'string'
            )
                return
            const reqId = msg.reqId
            dispatch(msg.action, msg.args, reqId).then(reply => {
                send({
                    type: 'reply',
                    reqId,
                    ok: reply.ok,
                    result: reply.result,
                    error: reply.error,
                })
            })
        }
        ws.onclose = () => {
            ws = null
            scheduleReconnect()
        }
        ws.onerror = () => {
            try {
                ws?.close()
            } catch {
                /* */
            }
        }
    }

    open()

    return {
        heartbeat(snapshot) {
            lastSnapshot = snapshot
            send({ type: 'tabs', snapshot })
        },
        disconnect() {
            closed = true
            if (reconnectTimer) clearTimeout(reconnectTimer)
            try {
                ws?.close(1000)
            } catch {
                /* */
            }
            ws = null
        },
    }
}
