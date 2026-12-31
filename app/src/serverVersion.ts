import { createSignal, type Accessor } from 'solid-js'
import { api, eventsUrl } from './api'
import { asksMove } from './oldCopies/asked'
import { transcriptionStarted } from './running/transcriptionsUnderWay'
import { recordSseError, recordPollCatchup } from './telemetry'
// Pulls from toastStore (not ./Toast) deliberately: ./Toast also exports the real JSX ToastHost
// component, and a static import of anything from it forces Bun to transpile that JSX — which
// breaks `bun test app/` from the repo root (the commit/push gate's invocation). See
// toastStore.ts's header comment and docs/contributing/testing.md's JSX-resolution trap.
import { pushToast, dismissToast } from './ui/toastStore'
import {
    decideConnectionState,
    type ConnectionEvent,
    type ConnectionState,
} from './connectionState'

/**
 * `dirty` tells graph/tree consumers whether their data actually changed. The
 * server omits it for the initial snapshot and the fallback poll; an absent
 * `dirty` means "extent unknown — assume everything changed."
 */
export type ServerChange = {
    version: number
    paths: string[]
    dirty?: { graph: boolean; tree: boolean }
}

/**
 * Connection state for error recovery tracking.
 * - 'connected': EventSource is open and receiving messages
 * - 'disconnected': EventSource closed or errored; polling at the faster interval
 * - 'reconnecting': Attempting to re-establish the EventSource connection
 *
 * The type lives in ./connectionState (re-exported here) alongside the pure
 * `decideConnectionState` transition function — see that module for why the
 * decision had to be extracted (github issue #3).
 */
export type { ConnectionState }

/**
 * Reactive accessor for the latest server cache `version` plus the paths
 * that triggered the current invalidation.
 *
 * `paths` is empty when we don't know what changed (initial snapshot,
 * fallback poll). Consumers that care about specific files should treat
 * an empty `paths` as "assume anything could have changed."
 *
 * Module-level singleton: one EventSource per browser tab, plus a low-frequency
 * `/version` poll as a belt-and-suspenders fallback in case the SSE stream
 * silently dies (proxies / sleep modes drop long-lived connections without
 * an explicit close).
 */
const [change, setChange] = createSignal<ServerChange>({
    version: 0,
    paths: [],
})
const [connectionState, setConnectionState] =
    createSignal<ConnectionState>('connected')

// ---------------------------------------------------------------------------
// Imperative subscription — for non-Solid callers (e.g. CodeMirror widgets)
// ---------------------------------------------------------------------------
type ChangeCallback = (c: ServerChange) => void
const changeListeners = new Set<ChangeCallback>()

/** Internal: update the Solid signal and notify any imperative subscribers. */
function fireChange(c: ServerChange): void {
    setChange(c)
    for (const cb of changeListeners) cb(c)
}

/** Last version observed specifically via SSE (not bumped by the poll). */
let lastSseVersion = 0

// Have we EVER reached the backend this session? On a cold launch (esp. right after a
// self-update relaunch) the sidecar takes ~1–4s to start listening, so the first SSE connect
// fails. That's normal boot warmup, not a dropped connection — showing "Connection lost.
// Retrying…" then would flash a scary toast on every launch. So the disconnect toast is
// suppressed until we've connected at least once; the GET retry in api.ts fills the UI in
// silently meanwhile. After the first successful contact, a real drop toasts as usual.
let everConnected = false

// Tracks the active "connection lost" toast so we show it only once per
// disconnect session (deduplication).
let connectionErrorToastId: number | null = null

// When the toast was last dismissed (ms, Date.now()), or null if it never has
// been this session. Feeds decideConnectionState's cooldown, which stops a
// flapping SSE stream (opens, errors, opens, errors... — a real corporate
// proxy/VPN pattern that kills long-lived streams but serves ordinary GETs
// fine) from showing/dismissing the toast on every poll tick.
let toastDismissedAt: number | null = null

const NORMAL_POLL_INTERVAL = 5000 // 5 seconds
const DISCONNECTED_POLL_INTERVAL = 1000 // 1 second when disconnected

let currentPollInterval = NORMAL_POLL_INTERVAL
let pollIntervalHandle: ReturnType<typeof setInterval> | undefined

// Try to create EventSource; if server is down, we'll catch this on first poll
let es: EventSource | null = null
let esClosed = false

// Fast retry BEFORE the stream has ever opened: on a cold launch the core often isn't listening
// yet, so the very first connect attempt fails. That's boot warmup, not the "real disconnection"
// case the poll-based reconnect (above) is tuned for — waiting for the poll to drop to its 1s
// disconnected interval cost ~1.05s to first connect when a direct retry gets there in ~300ms.
// Stops entirely once the stream has opened at least once, so a LATER drop (proxy/VPN/sleep) still
// goes through the existing toast + poll-driven recovery path unchanged.
//
// FLAT 250ms interval, deliberately NOT backed off (controller ruling 2026-09-13, after review
// found a growing interval regressed the very bar this exists to hit): with an exponential
// backoff, a core that starts listening in the gap between two attempts can wait almost as long as
// the grown interval before the next attempt catches it — e.g. attempt 2 fires at 250ms, attempt 3
// at a backed-off 750ms, so a core listening at 300ms isn't caught until 750ms, well past the
// ≤400ms connect bar this mechanism is measured against. A flat 250ms schedule bounds the
// worst case near 250ms regardless of how many attempts it takes.
const BOOT_RETRY_MS = 250
let sseEverOpened = false
let bootRetryTimer: ReturnType<typeof setTimeout> | undefined

/**
 * Injectable seams so the whole SSE + poll chain can be driven in a headless test. Defaults are
 * the real browser/API primitives, so app code calls `start()` with no arguments and gets exactly
 * today's behaviour.
 */
export interface StartDeps {
    eventSourceFactory: (url: string) => EventSource
    fetchVersion: () => Promise<{ version: number }>
    setIntervalFn: (
        fn: () => void,
        ms: number,
    ) => ReturnType<typeof setInterval>
    clearIntervalFn: (h: ReturnType<typeof setInterval>) => void
    setTimeoutFn: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
    clearTimeoutFn: (h: ReturnType<typeof setTimeout>) => void
}

const defaultDeps: StartDeps = {
    eventSourceFactory: url => new EventSource(url),
    fetchVersion: () => api.version(),
    setIntervalFn: (fn, ms) => setInterval(fn, ms),
    clearIntervalFn: h => clearInterval(h),
    setTimeoutFn: (fn, ms) => setTimeout(fn, ms),
    clearTimeoutFn: h => clearTimeout(h),
}

// Resolved against `defaultDeps` (or a test's overrides) by `start()`; every use of
// EventSource/fetch/setInterval/clearInterval below goes through this rather than the globals
// directly, so a test can substitute fakes without touching the network or a real timer.
let deps: StartDeps = defaultDeps

/**
 * Run the pure `decideConnectionState` for one of the four observation points
 * (SSE opened/errored, poll succeeded/failed) and apply its decision: update
 * the `connectionState` signal, show/dismiss the toast, and switch the poll
 * cadence. Single call site for all four paths so none of them can drift out
 * of sync with each other again (github issue #3).
 */
function applyConnectionDecision(event: ConnectionEvent) {
    const previousState = connectionState()
    const decision = decideConnectionState({
        state: previousState,
        event,
        everConnected,
        toastShown: connectionErrorToastId !== null,
        now: Date.now(),
        dismissedAt: toastDismissedAt,
    })

    everConnected = decision.everConnected
    toastDismissedAt = decision.dismissedAt
    setConnectionState(decision.nextState)

    if (decision.dismissToast && connectionErrorToastId !== null) {
        dismissToast(connectionErrorToastId)
        connectionErrorToastId = null
    }

    // Show toast only once per disconnect session, never during initial boot before we've ever
    // reached the backend (that's warmup, not a lost connection), and never within the cooldown
    // right after a dismissal (otherwise a flapping SSE stream re-shows it on every poll tick).
    // decideConnectionState already encodes all three rules; this just avoids pushing a second
    // toast on top of one already showing.
    if (decision.showToast && connectionErrorToastId === null) {
        connectionErrorToastId = pushToast('Connection lost. Retrying...', {
            // Stays until the person closes it or a reconnect clears it.
            ttl: 0,
            action: {
                label: 'Retry now',
                onClick: () => {
                    setConnectionState('reconnecting')
                    attemptReconnect()
                },
            },
        })
    }

    const desiredInterval =
        decision.pollInterval === 'normal'
            ? NORMAL_POLL_INTERVAL
            : DISCONNECTED_POLL_INTERVAL
    if (currentPollInterval !== desiredInterval) {
        currentPollInterval = desiredInterval
        startPolling() // restart the timer so the new cadence actually takes effect
    }

    // Single call site for this log line (it used to be duplicated at each of the three
    // error-observation call sites) so the wording can't drift between them. Gated on an
    // actual transition INTO "disconnected" (previousState !== "disconnected"), not on
    // every repeat event: poll-failure is now called unconditionally below (regression
    // fix — see that catch handler's comment), so without this gate a sustained outage
    // would warn once per DISCONNECTED_POLL_INTERVAL (1s) for as long as it stayed down.
    if (
        (event === 'sse-error' || event === 'poll-failure') &&
        previousState !== 'disconnected'
    ) {
        console.warn('[sse] connection lost; switching to aggressive polling', {
            at: new Date().toISOString(),
        })
    }

    return decision
}

/** Close the live EventSource (if any) so a fresh one can be created. */
function closeEventSource(): void {
    if (es !== null) {
        es.close()
        es = null
    }
}

// Fallback poll: aggressive when disconnected, normal when connected
function startPolling(): void {
    if (pollIntervalHandle !== undefined)
        deps.clearIntervalFn(pollIntervalHandle)

    pollIntervalHandle = deps.setIntervalFn(async () => {
        try {
            const { version: v } = await deps.fetchVersion()
            // Capture BEFORE applying the decision: the poll reaching the backend means we are not
            // disconnected, whatever the SSE stream is doing — clear the state and the toast right
            // here rather than only ever doing it from es.onopen, which could leave a stalled SSE
            // handshake (one that never fires onopen OR onerror) showing "connection lost" forever
            // even though this very poll proves the app is working (github issue #3).
            const wasNotConnected = connectionState() !== 'connected'
            applyConnectionDecision('poll-success')

            if (v > change().version) {
                // Only log as 'SSE missed' when the version wasn't already delivered via SSE.
                if (v > lastSseVersion) recordPollCatchup(v, lastSseVersion)
                fireChange({ version: v, paths: [] })
            }

            // If the SSE stream wasn't already connected, try reopening it in the background — the
            // poll alone is a coarser fallback, not a replacement for real-time updates. Guard on
            // `es === null` so we don't tear down an EventSource that's still mid-handshake —
            // otherwise a handshake slower than the poll interval would be killed every tick and
            // never reach `onopen`.
            if (wasNotConnected && !esClosed && es === null) {
                attemptReconnect()
            }
        } catch {
            // Poll failed. Always re-evaluate — decideConnectionState already dedupes
            // correctly (toastShown short-circuits showToast once the notice is up, and the
            // cooldown handles a flapping SSE stream), so this alone won't spam the toast.
            // This used to be guarded on `connectionState() === "connected"`, which meant a
            // poll-failure arriving any time after state had already left "connected" was
            // silently dropped: once the toast was dismissed (e.g. a brief recovery) and the
            // cooldown passed, a still-dead backend never got the notice — or its Retry-now
            // button — back, even across minutes of continuous failure (regression found in
            // whole-branch review; see connectionState.test.ts's matching case).
            const wasConnected = connectionState() === 'connected'
            applyConnectionDecision('poll-failure') // always — do NOT re-guard this
            // Only tear down on the transition into disconnected, not on every repeat tick — otherwise
            // this races the mid-handshake guard above (`es === null`) and starves SSE reconnection
            // indefinitely under an alternating poll (flaky network / proxy), since a fresh handshake
            // started by the previous poll's success gets killed before it can reach `onopen`.
            if (wasConnected) closeEventSource()
        }
    }, currentPollInterval)
}

function attemptReconnect(): void {
    closeEventSource()
    createEventSource()
}

function createEventSource(): void {
    if (es !== null || esClosed) return // Already created or manually closed

    try {
        es = deps.eventSourceFactory(eventsUrl())

        es.onopen = () => {
            sseEverOpened = true
            if (bootRetryTimer !== undefined) {
                deps.clearTimeoutFn(bootRetryTimer)
                bootRetryTimer = undefined
            }
            const wasNotConnected = connectionState() !== 'connected'
            applyConnectionDecision('sse-open')
            // one begun while the stream was down was never heard of
            transcriptionStarted()
            asksMove()
            if (wasNotConnected) console.log('[sse] connection restored')
        }

        es.onmessage = e => {
            everConnected = true
            try {
                const raw = JSON.parse(e.data) as Partial<ServerChange> & { running?: boolean; asks?: boolean }
                // a terminal began a transcription: the list of what is running moved, the vault did not
                if (raw.running) return transcriptionStarted()
                if (raw.asks) return asksMove()
                if (typeof raw.version !== 'number') return
                lastSseVersion = raw.version
                fireChange({
                    version: raw.version,
                    paths: Array.isArray(raw.paths) ? raw.paths : [],
                    dirty: raw.dirty,
                })
            } catch {
                // ignore malformed frames
            }
        }

        es.onerror = e => {
            recordSseError(e)
            applyConnectionDecision('sse-error')
            closeEventSource()
            // Before the first successful open, retry fast instead of waiting for the poll —
            // see the comment above `sseEverOpened`'s declaration.
            if (!sseEverOpened) {
                bootRetryTimer = deps.setTimeoutFn(() => {
                    bootRetryTimer = undefined
                    if (!sseEverOpened && !esClosed && es === null)
                        createEventSource()
                }, BOOT_RETRY_MS)
            }
        }
    } catch {
        // EventSource constructor itself failed; fall back to poll
        applyConnectionDecision('sse-error')
    }
}

let started = false
let beforeUnloadHandler: (() => void) | null = null

/**
 * Start the SSE stream + fallback poll. Called once at app boot (app/src/index.tsx).
 *
 * This is deliberately NOT done at module scope. Doing so made the module impossible to import in
 * a headless test — bun has no global EventSource, and a module-scope setInterval leaks a live
 * timer into every later test in the process. That blind spot is where github issues #3 and #8
 * both lived. Returns a disposer; idempotent, so a double-call cannot open two streams.
 */
export function start(overrides: Partial<StartDeps> = {}): () => void {
    if (started) return dispose
    started = true
    deps = { ...defaultDeps, ...overrides }

    createEventSource()
    startPolling()

    // Close EventSource on page unload to prevent connection leaks. `esClosed = true` here is
    // permanent (the page is going away) — deliberately NOT set by `dispose()` below, which needs
    // to leave the door open for a later `start()` call to reconnect (tests rely on this).
    beforeUnloadHandler = () => {
        esClosed = true
        if (es !== null) {
            es.close()
            es = null
        }
        if (pollIntervalHandle !== undefined) {
            deps.clearIntervalFn(pollIntervalHandle)
        }
    }
    if (typeof window !== 'undefined') {
        window.addEventListener('beforeunload', beforeUnloadHandler)
    }

    return dispose
}

/** Disposer returned by `start()`: closes the stream, clears the poll, and lets a later `start()`
 *  call restart cleanly (unlike the real `beforeunload` path, this does not set `esClosed`). */
function dispose(): void {
    started = false
    closeEventSource()
    if (pollIntervalHandle !== undefined) {
        deps.clearIntervalFn(pollIntervalHandle)
        pollIntervalHandle = undefined
    }
    if (bootRetryTimer !== undefined) {
        deps.clearTimeoutFn(bootRetryTimer)
        bootRetryTimer = undefined
    }
    sseEverOpened = false
    if (typeof window !== 'undefined' && beforeUnloadHandler) {
        window.removeEventListener('beforeunload', beforeUnloadHandler)
    }
    beforeUnloadHandler = null
    deps = defaultDeps
}

/** Just the version number. Triggers re-runs on any invalidation. */
export const serverVersion: Accessor<number> = () => change().version

/** Full change record (version + changed paths). */
export const lastChange: Accessor<ServerChange> = change

/** Current connection state (connected, disconnected, or reconnecting). */
export const currentConnectionState: Accessor<ConnectionState> = connectionState

/**
 * Subscribe to server change events from outside Solid's reactive scope
 * (e.g. CodeMirror widgets). Returns an unsubscribe function.
 *
 * The callback fires whenever the backend version advances — driven by the
 * same SSE + poll paths that update `serverVersion`.
 */
export function onServerChange(cb: ChangeCallback): () => void {
    changeListeners.add(cb)
    return () => changeListeners.delete(cb)
}
