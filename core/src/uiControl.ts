// In-process registry of the app's OPEN WINDOWS and a request/reply command channel to each of
// them. This is the core→frontend control channel that powers the `app` CLI group (bismuth app …)
// and, through it, MCP app-control — the ONE surface that can drive a running window's tabs from
// outside the webview (list/open/close/focus/rename/pin/reorder tabs, run a safe command). SSE
// hard-drops any non-version frame and `bismuth-open` is a same-realm DOM event, so neither can
// carry a command; this is a dedicated per-window WebSocket, modeled on relay.ts's Map idiom +
// chat.ts's pending-reply idiom.
//
// Pure over injectable `send` functions (the WebSocket is wired in server.ts's `case "ui"`), so the
// whole registry + reply round-trip is unit-testable like relay.test.ts. Lives in core (not a
// daemon) for the same reason relay does: the only clients are windows of THIS running app.

import { randomUUID } from 'node:crypto'
import type { CommandWriter } from './commandWriter'

/** A leaf (pane) inside a tab, as the client reports it. `content` is a note path or a `::` sentinel. */
export interface UiLeafSummary {
    leafId: string
    content: string
    label: string
    icon?: string
    active: boolean
    /** Present on a leaf whose pane is a registered PDF or image preview. */
    preview?: UiPreviewSummary
}

/** What a preview pane shows: the page in view, the zoom (1 = fit width) and the reading mode. */
export interface UiPreviewSummary {
    page: number
    pageCount: number
    zoom: number
    mode: 'scroll' | 'flip' | 'text' | 'side by side'
}

/** One open tab (a pane tree) in a window. */
export interface UiTabSummary {
    tabId: string
    label: string
    active: boolean
    leaves: UiLeafSummary[]
}

/** A window's reported tab layout — pushed by the client heartbeat (piggybacked on App's existing
 *  tab-persistence effect) and returned verbatim by the `list-tabs` command. */
export interface UiTabsSnapshot {
    tabs: UiTabSummary[]
    activeTabId: string | null
}

/** What `GET /ui/windows` returns — one row per connected window. */
export interface UiWindowInfo {
    id: string
    label: string
    activeTabId: string | null
    tabCount: number
}

/**
 * Extra structured fields a `run-command` reply carries, nested in `UiReply.result`. Ordinary
 * commands report nothing extra (`result` stays undefined). An INTERACTIVE command — one whose
 * `CommandSpec.interactive` is true because its action only opens a modal and then waits on a
 * person (core/src/commands.ts) — sets `interactive: true` plus a human-readable `note`, so a caller
 * can tell "the action ran to completion" apart from "a dialog is now waiting on a person in the
 * app". `label` echoes the command's catalog label for a friendlier note without a second lookup.
 */
export interface RunCommandResult {
    interactive?: boolean
    label?: string
    note?: string
}

/** How a `scroll-pane` command moves a pane: by pixels (negative is up), by pages (one page is 90%
 *  of the visible height), or to an absolute place — the top, the bottom, or a fraction 0–1 of the
 *  way down. */
export type UiScrollOp =
    { by: number } | { pages: number } | { to: 'top' | 'bottom' | number }

/** A `scroll-pane` reply's `result`: the pane scrolled and where it now sits. `top` is the scroll
 *  offset in pixels, `max` the largest offset, `height` the visible height, and `fraction` is
 *  `top / max` (0 when nothing overflows). */
export interface UiScrollPosition {
    leafId: string
    content: string
    top: number
    max: number
    height: number
    fraction: number
}

/** How a `zoom-pane` command changes a preview pane's zoom: by a factor, to an absolute zoom
 *  (1 = fit width), or back to fit width. */
export type UiZoomOp = { by: number } | { to: number } | { fit: true }

/** A `zoom-pane` reply's `result`: the pane's state after the change. */
export interface UiZoomResult {
    path: string
    kind: 'pdf' | 'image'
    page: number
    pageCount: number
    zoom: number
    mode: UiPreviewSummary['mode']
}

/** Where a `split-pane` command puts the new pane beside its target: left/right split side by
 *  side, up/down stack. */
export type UiSplitSide = 'left' | 'right' | 'up' | 'down'

/** A `split-pane` reply's `result`: the tab the split happened in, the new pane's id, and the
 *  content it opened (after legacy-id rewriting). */
export interface UiSplitResult {
    tabId: string
    leafId: string
    content: string
}

/** The outcome of a command dispatched to a window. NEVER rejects — a timeout / vanished window
 *  resolves `{ok:false, error}` so the caller (and the daemon) treats "no response" as data, not a
 *  thrown exception to retry-loop on. For `run-command`, `result` (when present) is a
 *  `RunCommandResult`. */
export interface UiReply {
    ok: boolean
    result?: unknown
    error?: string
}

/** The command frame pushed down the socket to a window; it answers with a matching `reply`.
 *  `action` is one of `list-tabs` | `open-tab` | `close-tab` | `focus-tab` | `run-command` |
 *  `rename-tab` | `pin-tab` | `reorder-tab` | `scroll-pane` | `zoom-pane` | `split-pane` | `path-moved` — kept as a plain `string` (not a literal union) since
 *  server.ts's `/ui/command` reads it out of an untyped JSON body and relays it opaquely; the
 *  client (`app/src/uiControlClient.ts`) is where each action's `args` shape is actually enforced.
 *  `rename-tab` takes `{tabId, name}`, `pin-tab` takes `{tabId, pinned}`, `reorder-tab` takes
 *  `{tabId, index}` — all three delegate to the pure `app/src/panes.ts` helpers and reply
 *  `{ok:true}` or `{ok:false, error}` (an unknown `tabId` is the one failure mode), same shape as
 *  `close-tab`/`focus-tab`. `path-moved` takes `{from, to}` (vault-relative): `bismuth move` sends it before
 *  moving, and the window saves pending edits under `from` and repoints its tabs. `scroll-pane` takes `{tabId?, leafId?, op?}` (a `UiScrollOp`; none
 *  only reads the position) and replies a `UiScrollPosition`. `zoom-pane` takes `{tabId?, leafId?, op?}` (a
 *  `UiZoomOp`; none only reads) and replies a `UiZoomResult`. `open-tab` takes `{content, newTab?, leafId?}`: `leafId` names the pane the content fills (else a
 *  focused empty pane is filled, else it opens like any file) and the reply's result is
 *  `{opened, tabId?, leafId?}`. `split-pane` takes `{content, tabId?,
 *  leafId?, side?, size?}` (a `UiSplitSide`, default right; `size` the new pane's share, 0-1) and
 *  replies a `UiSplitResult`. */
export interface UiCommandFrame {
    type: 'command'
    reqId: string
    action: string
    args?: unknown
}

type Send = (frame: unknown) => void

interface WindowEntry {
    id: string
    send: Send
    snapshot: UiTabsSnapshot | null
    lastSeen: number
}

/** Default per-command timeout — long enough for a webview to build a tab snapshot and answer,
 *  short enough that a wedged window can't hang an MCP/daemon caller. */
export const DEFAULT_COMMAND_TIMEOUT_MS = 8000

const windows = new Map<string, WindowEntry>()
const pending = new Map<
    string,
    { resolve: (r: UiReply) => void; timer: ReturnType<typeof setTimeout> }
>()

/** Who had a window run a command, by the command's id: what the window writes for it is theirs, and may come after the
 *  reply. */
const writers = new Map<string, { by: CommandWriter; at: number }>()
const WRITES_FOR_MS = 60_000

/** Each request of the window for the command keeps it known for longer: a mod may go on for minutes. */
export function writerOfCommand(reqId: string, now = Date.now()): CommandWriter | undefined {
    const its = writers.get(reqId)
    if (!its || now - its.at >= WRITES_FOR_MS) return undefined
    its.at = Math.max(its.at, now)
    return its.by
}

/** Register (or replace) a window's control socket, keyed by its stable window id (`?w=`). A
 *  reconnect reuses the same id and swaps in the new socket; the previous snapshot is preserved so
 *  `list-windows` doesn't briefly empty out on a reload. */
export function registerWindow(id: string, send: Send, now = Date.now()): void {
    windows.set(id, {
        id,
        send,
        snapshot: windows.get(id)?.snapshot ?? null,
        lastSeen: now,
    })
}

/** Drop a window's socket. Identity-guarded: a stale close of an OLD socket (after a reconnect
 *  already re-registered a new one under the same id) is ignored, so the live window survives. */
export function unregisterWindow(id: string, send?: Send): void {
    const w = windows.get(id)
    if (!w) return
    if (send && w.send !== send) return
    windows.delete(id)
}

/** Store a window's latest tab layout (the client heartbeat). */
export function updateTabs(
    id: string,
    snapshot: UiTabsSnapshot,
    now = Date.now(),
): void {
    const w = windows.get(id)
    if (!w) return
    w.snapshot = snapshot
    w.lastSeen = now
}

function labelFor(w: WindowEntry): string {
    const active = w.snapshot?.tabs.find(t => t.active) ?? w.snapshot?.tabs[0]
    return active && active.label ? `${w.id} — ${active.label}` : w.id
}

/** Every connected window (id, a distinct label, active tab, tab count). */
export function listWindows(): UiWindowInfo[] {
    const out: UiWindowInfo[] = []
    for (const w of windows.values()) {
        out.push({
            id: w.id,
            label: labelFor(w),
            activeTabId: w.snapshot?.activeTabId ?? null,
            tabCount: w.snapshot?.tabs.length ?? 0,
        })
    }
    return out
}

export type TargetResolution =
    { ok: true; id: string } | { ok: false; status: number; error: string }

/** Resolve which window a command targets. An explicit id must be a CONNECTED window; with no id,
 *  the single open window is used, but zero (404) or many (409) is an error — the daemon must treat
 *  "no Bismuth window is open" as an expected outcome, not a condition to retry. */
export function resolveTarget(windowId?: string): TargetResolution {
    if (windowId) {
        if (windows.has(windowId)) return { ok: true, id: windowId }
        return {
            ok: false,
            status: 404,
            error: `no Bismuth window "${windowId}" is connected`,
        }
    }
    const ids = [...windows.keys()]
    if (ids.length === 0)
        return { ok: false, status: 404, error: 'no Bismuth window is open' }
    if (ids.length === 1) return { ok: true, id: ids[0] }
    return {
        ok: false,
        status: 409,
        error: `multiple Bismuth windows open — pass --window <id> (open: ${ids.join(', ')})`,
    }
}

/** Send a command to a resolved window and await its reply. Resolves `{ok:false}` on timeout, a
 *  send failure, or a vanished window; never rejects. */
export function sendCommand(
    id: string,
    action: string,
    args?: unknown,
    timeoutMs = DEFAULT_COMMAND_TIMEOUT_MS,
    by?: CommandWriter,
): Promise<UiReply> {
    const w = windows.get(id)
    if (!w)
        return Promise.resolve({
            ok: false,
            error: `no Bismuth window "${id}" is connected`,
        })
    const reqId = randomUUID()
    if (by) {
        for (const [id, { at }] of writers) if (Date.now() - at >= WRITES_FOR_MS) writers.delete(id)
        writers.set(reqId, { by, at: Date.now() })
    }
    return new Promise<UiReply>(resolve => {
        const timer = setTimeout(() => {
            pending.delete(reqId)
            resolve({
                ok: false,
                error: `window "${id}" did not respond within ${timeoutMs}ms`,
            })
        }, timeoutMs)
        pending.set(reqId, { resolve, timer })
        try {
            w.send({
                type: 'command',
                reqId,
                action,
                args,
            } satisfies UiCommandFrame)
        } catch (e) {
            clearTimeout(timer)
            pending.delete(reqId)
            resolve({
                ok: false,
                error: `failed to reach window "${id}": ${(e as Error).message}`,
            })
        }
    })
}

/** Settle a pending command with the client's reply. An unknown reqId (already timed out, or a
 *  stale duplicate) is ignored. */
export function resolveReply(reqId: string, reply: UiReply): void {
    const p = pending.get(reqId)
    if (!p) return
    clearTimeout(p.timer)
    pending.delete(reqId)
    p.resolve(reply)
}

export function windowCount(): number {
    return windows.size
}

/** Clear all registry + pending state (tests). */
export function resetUiControl(): void {
    for (const p of pending.values()) clearTimeout(p.timer)
    pending.clear()
    writers.clear()
    windows.clear()
}
