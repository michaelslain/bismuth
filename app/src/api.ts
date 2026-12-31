// Backend base URL. Resolved at runtime so one frontend build can talk to different
// backends across windows: the `?api=<url>` query param wins (set when "Open folder"
// opens a sibling backend in a new window), then the VITE_API_BASE build env (used to
// run alongside another worktree), then the standard core port.
// Pure so it's unit-testable: given a location.search and the build env, pick the
// backend base. `?api=` wins (trailing slashes trimmed), then VITE_API_BASE, then default.
// Precedence: `?api=` (per-window, set by "Open folder") > `injected` (window.__BISMUTH_API__,
// set by the bundled Tauri app for the core server it spawned on a free port) >
// VITE_API_BASE (build env) > the standard core port.
export function resolveBase(
    search: string | undefined,
    envBase: string | undefined,
    injected?: string,
): string {
    try {
        const fromQuery = new URLSearchParams(search ?? '').get('api')
        if (fromQuery) return fromQuery.replace(/\/+$/, '')
    } catch {
        // malformed search — fall through to the injected/env/default
    }
    if (injected) return injected.replace(/\/+$/, '')
    return envBase ?? 'http://localhost:4321'
}
const BASE = resolveBase(
    globalThis.location?.search,
    import.meta.env.VITE_API_BASE,
    (globalThis as { __BISMUTH_API__?: string }).__BISMUTH_API__,
)

/**
 * A STABLE identity for this window's vault, for namespacing client-side caches
 * (the sidebar-tree and graph boot seeds in viewCache.ts).
 *
 * Those seeds were keyed by the backend URL, which is correct for isolating vaults but
 * is NOT stable across launches: the bundled app spawns its core on a free port chosen
 * fresh every time (`pick_free_port` in src-tauri/src/lib.rs), so the key never matched
 * the previous run and the sidebar + graph both painted empty until their first fetch
 * returned. The Tauri shell injects `__BISMUTH_VAULT__` (the vault path) so the key can
 * be stable AND still per-vault.
 *
 * A window opened with `?api=` (New window, Open folder) is pointed at a backend of its own, so
 * the vault the shell injected is not known to be its vault. Its opener names the vault in `?vault=`,
 * which wins; without one it falls back to the backend URL. It namespaces caches and nothing else.
 * Pure, so it is unit-testable.
 */
export function resolveCacheScope(
    search: string | undefined,
    base: string,
    injectedVault?: string,
): string {
    return resolveWindowVault(search, injectedVault) ?? base
}

/** The vault path this window was opened on, when the shell or the window's opener said it. */
export function resolveWindowVault(search: string | undefined, injectedVault?: string): string | undefined {
    const params = new URLSearchParams(search ?? '')
    const named = params.get('vault')?.replace(/(?!^)\/+$/, '')
    if (named) return named
    return params.get('api') ? undefined : injectedVault || undefined
}

/** This window's vault path (see resolveWindowVault), to name it to a window it opens. */
export const windowVault = (): string | undefined =>
    resolveWindowVault(
        globalThis.location?.search,
        (globalThis as { __BISMUTH_VAULT__?: string }).__BISMUTH_VAULT__,
    )

/** The cache-namespacing identity for this window (see resolveCacheScope). */
export const cacheScope = (): string =>
    resolveCacheScope(
        globalThis.location?.search,
        transport.base(),
        (globalThis as { __BISMUTH_VAULT__?: string }).__BISMUTH_VAULT__,
    )

/** The vault path the Tauri shell bound this window to, or undefined outside the bundled app.
 *
 *  `lib.rs` already injects this for cache namespacing (see resolveCacheScope above), so anything
 *  that only needs the vault's IDENTITY — its name, its path for a tooltip — can read it
 *  synchronously instead of asking the backend. That matters beyond saving a round-trip: a fetch
 *  has a failure mode, and the status bar's vault name silently fell back to the literal word
 *  "vault" whenever `GET /config` did not land, which is indistinguishable from a vault genuinely
 *  named `vault`. A value the shell hands us at startup cannot fail that way.
 *
 *  Not authoritative and never used to reach the filesystem — the owner token does that. Callers
 *  outside the bundled app (dev, the browser build) get undefined and must have a fallback. */
export const injectedVaultPath = (): string | undefined =>
    (globalThis as { __BISMUTH_VAULT__?: string }).__BISMUTH_VAULT__

/** The backend this window is bound to (already query/env resolved). Exposed so the UI
 *  can build "new window" / "open folder" URLs that pin the right backend via `?api=`. */
export const apiBase = (): string => transport.base()

/** The WebSocket base for the same backend (`http`→`ws`, `https`→`wss`). Read at connect time:
 *  `__BISMUTH_API__` and `?api=` are only known at runtime. */
export const wsBase = (): string => apiBase().replace(/^http/, 'ws')

/** A websocket url on this backend, signed (a browser socket cannot send the token header).
 *  `pathAndQuery` is complete (`/chat?chatId=…&rebind=…`): the signature covers every param, so it
 *  is added last, at connect time. */
export const socketUrl = (pathAndQuery: string): string =>
    signUrl(`${wsBase()}${pathAndQuery}`, ownerToken())

const epubResourcePath = (base: string, path: string, entry: string): string =>
    `${base}/epub/resource?path=${encodeURIComponent(path)}&entry=${encodeURIComponent(entry)}`

// Owner token (see core/src/ownerToken.ts): identifies THIS window as the vault's own app/editor
// — not an agent process — so core's content routes (GET /file, POST /search, …) keep serving
// everything unfiltered, exactly as before that gate existed. Resolved the same way as `BASE`
// above: the packaged app's Tauri shell injects `window.__BISMUTH_OWNER_TOKEN__` (mirroring
// `__BISMUTH_API__`); the dev server passes `VITE_OWNER_TOKEN` (see app/scripts/dev.ts — Vite's
// default `VITE_`-prefix env exposure needs no vite.config.ts change). Deliberately no
// `?api=`-style query-param form: unlike the backend base, a token must never end up in a URL
// that could be logged, screenshotted, or pasted into a bug report — it only ever rides as a
// header, which every transport call below attaches.
//
// Every window gets it, not only the first: "New window" and "Open folder" windows are built by
// the shell (lib.rs `open_app_window`, called from appWindow.ts), which injects the same token, and
// an Open folder backend is spawned answering to that same token (core/src/openFolder.ts). In dev
// every window loads the one bundle that carries VITE_OWNER_TOKEN.
export function resolveOwnerToken(
    envToken: string | undefined,
    injected: string | undefined,
): string | undefined {
    return injected || envToken || undefined
}

/** This window's owner token, for the places that build a signed url themselves (`buildAssetUrl`).
 *  It never goes into a url as is: only `signUrl`'s signature does. */
export const ownerToken = (): string | undefined =>
    resolveOwnerToken(
        import.meta.env.VITE_OWNER_TOKEN,
        (globalThis as { __BISMUTH_OWNER_TOKEN__?: string })
            .__BISMUTH_OWNER_TOKEN__,
    )

import { pageHidden } from './pageHidden'
import { trackWrite } from './writesUnderWay'
import { noteSave } from './running/savesUnderWay'
import { isResolvedStatus } from '../../core/src/taskReorder'
import { forgetRow, onRowNow, rowLanded, rowNow, rowsAsked, type RowEdit, type RowNote } from './bases/rowVersions'
import { placeNow, rowBack, rowGone } from './bases/rowPlaces'
import { transcriptionStarted } from './running/transcriptionsUnderWay'
import { keepOrigin } from './fileOrigin'
import { buildAssetUrl } from './preview/assetUrl'
import { signUrl } from './signedUrl'
import type { UiWindowInfo } from '../../core/src/uiControl'
import type { SpeechState } from '../../core/src/voice/voiceTypes'
import type { Ledger } from '../../core/src/aiLines/spans'
import type { LinkFix, LinkUndo } from '../../core/src/linkFix/types'
import type { ModFault, ModFetchRequest, ModFetchResponse, ModListEntry } from '../../core/src/mods/types'
import type { PageText, TranscribeEngine, TranscriptCheck, TranscriptEngine } from '../../core/src/transcript'
import type { PageSource, WithPdf } from '../../core/src/pdfPages'
import type { MergeMethod, MergeStep } from '../../core/src/pdfMergePlan'
import type { MarkerSetupState, MarkerStatus } from '../../core/src/markerSetup'
import type { TextLine } from '../../core/src/visionOcr'
import type { GraphData, TreeEntry, ViewLayout } from '../../core/src/graph'
import type { SearchOpts, SearchResult } from './searchOpts'
import type { Task, TaskStatus } from '../../core/src/tasks'
import type { ReviewResponse } from '../../core/src/srs/types'
import type { RowPlace } from '../../core/src/bases/rowOps'
import type { Row, ParsedBase, SourceSpec } from '../../core/src/bases/types'
import type { Schema } from '../../core/src/schema/types'
import type { PropertySchemaSet } from '../../core/src/schema/namedSchemas'
import type { ThemesFeed } from '../../core/src/theme/customTheme'
import type { DoctorReport } from '../../core/src/doctor/types'
import type { FeedbackError, FeedbackPayload } from '../../core/src/feedbackContract'
import type { AppErrorReport } from './errorReport'
import type { DaemonStatus, DeviceList, Owner } from '../../core/src/daemon'
import type { AnkiImportResult } from '../../core/src/ankiImport/run'
import type { SavedClip } from '../../core/src/webClip/saveClip'
import type { TranscribeJobRequest, TranscribeJobState } from '../../core/src/transcribeJobTypes'
import type { DaemonSnapshot } from '../../core/src/daemonGraph'
import type { ActivityEvent } from '../../core/src/daemonActivity'
import type { DaemonPage, ResolveResult } from '../../core/src/daemonPages'
import type { RunView, UndoResult } from '../../core/src/daemonRuns/types'
import type { ButtonState, PressRequest, PressResult } from '../../core/src/buttons/buttonTypes'
import type { MigrationReport } from '../../core/src/taskMigrateRun'
import type { StatusSegment } from '../../core/src/statusBarEval'
import type { InstallStatus, SetupResult } from '../../core/src/daemonInstall'
import type {
    BismuthStatus,
    InstallResult,
} from '../../core/src/bismuthInstall'
import type { UpdateStatus, UpdateProgress } from '../../core/src/selfUpdate'
import type { ProviderConfig } from '../../core/src/agentBackends/providerConfig'
import type { ProviderStatus } from '../../core/src/agentBackends/providerUpdates'
import type { FreeAgentStatus, FreeAgentProgress } from '../../core/src/freeAgent'
import type { GcalStatus } from '../../core/src/gcal'
import type { SyncResult } from '../../core/src/gcal/sync'
import type { PdfHighlightEdits } from '../../core/src/pdfHighlightStore'
import type { PdfHighlightRead } from '../../core/src/drawing/pdfHighlights'
import { moveMark, settledPath, type MoveMark } from './editor/moveTrail'
import type { MovedLinks } from '../../core/src/linkFollow'
import { commandDone, commandHeaders, keepCommand } from './outsideCommand'
import { moveOver } from './pendingMoves'
import { plural } from './plural'
import { sleep } from './debounce'
import type {
    ChatSearchHit as CoreChatSearchHit,
    ChatOrigin,
    ChatScope,
} from '../../core/src/chat'

/** The three visibility levels a note has, applied to a chat log: `all` = daemon + chat can read
 *  it, `chat-only` = hidden from the daemon, `hidden` = hidden from both. */
export type ChatVisibility = 'all' | 'chat-only' | 'hidden'

/** What the history list adds to a chat row. `visibility` is the RESOLVED level (own entry, else the
 *  vault-wide chat default), omitted when it resolves to `all`; `ownVisibility` is the chat's own
 *  entry, omitted when it inherits the default. */
export type ChatVisibilityFields = {
    visibility?: 'chat-only' | 'hidden'
    ownVisibility?: ChatVisibility
}

export type ChatSearchHit = CoreChatSearchHit &
    ChatVisibilityFields & {
        /** The backend whose store holds the chat (`claude`, `opencode`); opening it switches the
         *  chat to that backend. */
        provider?: string
    }
export type { ChatOrigin, ChatScope }

/** Wire shapes of the owner-only `/opencode/*` provider routes (core/src/chatProviders/opencode/
 *  opencodeProviders.ts). Copied, not imported — the app does not import core's server types. */
export type OpencodeAuthMethod = { type: 'api' | 'oauth'; label: string }
export type OpencodeProviderList = {
    connected: { id: string; name: string; kind: 'api' | 'oauth' | 'env' }[]
    /** NOT connected; sorted by name; `methods` is never empty. */
    available: { id: string; name: string; methods: OpencodeAuthMethod[] }[]
    local?: OpencodeLocalProvider[]
    saved?: OpencodeSavedServer[]
}
/** A local server opencode can reach: its own config or discovery (`opencode`), the vault's
 *  localModel setting (`setting`), or one saved from the provider manager (`saved`, removable). */
export type OpencodeLocalProvider = {
    id: string
    name: string
    url: string // host:port as shown, e.g. 127.0.0.1:1234
    models: number
    source: 'opencode' | 'setting' | 'saved'
}
/** A saved server as the routes report it: never its key. */
export type OpencodeSavedServer = { id: string; name: string; url: string }
export type OpencodeAddServerResult =
    | { outcome: 'saved'; server: OpencodeLocalProvider; list: OpencodeProviderList }
    | { outcome: 'nothing'; url: string }
    | { outcome: 'existing'; name: string }

/** The message a failed `/opencode/*` route carries. The transport throws `Error(<response
 *  text>)` and the routes answer `{ error, message }` JSON, so pull `message` out; anything
 *  that is not that shape (a network error, a 403 `{ error: 'forbidden' }`) falls back to the
 *  raw text. Pure so it is unit-testable. */
export function opencodeErrorMessage(e: unknown): string {
    const raw = e instanceof Error ? e.message : String(e)
    try {
        const body = JSON.parse(raw) as { message?: unknown; error?: unknown }
        if (typeof body.message === 'string' && body.message) return body.message
        if (typeof body.error === 'string' && body.error) return body.error
    } catch {
        // not JSON — the raw text is the message
    }
    return raw
}

const opencodeCall = <T>(run: () => Promise<T>): Promise<T> =>
    run().catch(e => {
        throw new Error(opencodeErrorMessage(e))
    })

/** One row in the chat history picker — a past Claude Code session (terminal OR in-app) or an
 *  in-app opencode chat for the vault. Mirrors the `GET /chat/sessions` shape; newest first (the SDK store sorts it). */
export interface ChatSessionInfo extends ChatVisibilityFields {
    sessionId: string
    summary: string
    lastModified: number // ms epoch
    /** Who minted it — the vault's daemon (a cron chat) or the user (see core/src/chat.ts
     *  resolveChatOrigin). Lets the History picker mark the daemon's rows visibly. */
    origin: ChatOrigin
    /** The backend whose store holds the chat (`claude`, `opencode`); opening it switches the chat
     *  to that backend. */
    provider?: string
}

// --- Transport seam -------------------------------------------------------
// Everything the `api` object needs from the outside world is funnelled through
// a `Transport`. On desktop/browser this is plain HTTP to the Bun backend (the
// historical behavior). On iPad/iOS — where no Bun process can run — a future
// in-process transport will implement the same surface against in-WebView logic
// + tauri-plugin-fs, and `setTransport()` swaps it in at boot. Keeping the verbs
// (incl. post/put returning a `Response`, a web standard available in WKWebView)
// identical means zero call-site changes when the backend moves in-process.
export interface Transport {
    getJson<T>(path: string): Promise<T>
    getText(path: string): Promise<string>
    post(path: string, body: unknown): Promise<Response>
    put(path: string, body: unknown): Promise<Response>
    postJson<T>(path: string, body: unknown): Promise<T>
    /** PUT /file with an optimistic-concurrency guard (#46 — data-loss bug: an autosave racing an
     *  external writer to the same file silently clobbered whichever side wrote last). Succeeds only
     *  if the file still holds exactly `baseText`; on mismatch resolves `{ conflict: true, current }`
     *  (the fresh on-disk content) instead of throwing, so the caller can merge instead of losing an
     *  edit. Bypasses the generic `put()` verb (which always throws on a non-2xx response) the same
     *  way `uploadAsset` below does, since a 409 here is an expected, handled outcome — not an error.
     *  `from` and `file`: which file a text is, apart from its name (fileOrigin.ts): the one these contents
     *  were edited from, and the one written or, on a conflict, `current`'s. */
    writeFileChecked(
        path: string,
        contents: string,
        baseText: string,
        opts?: { fresh?: boolean; from?: string },
    ): Promise<{ conflict: false; file?: string } | { conflict: true; current: string; movedTo?: string; file?: string }>
    /** Upload attachment bytes to `targetPath`; returns the path actually written. */
    uploadAsset(targetPath: string, bytes: ArrayBuffer): Promise<string>
    /** Download a remote image at `url` into the vault at (or near) `targetPath`; returns the
     *  path actually written (extension may be corrected to match the fetched content type). */
    fetchAsset(url: string, targetPath: string): Promise<string>
    /** Transcode HEIC/HEIF bytes to JPEG (backend — WebKit can decode HEIC but Chromium can't, so
     *  doing it in-page would work only in the packaged macOS app). Rejects on undecodable input. */
    convertHeic(bytes: ArrayBuffer): Promise<ArrayBuffer>
    /** Stage bytes at a real filesystem path OUTSIDE the vault; returns that absolute path. Used
     *  when a chat intake has bytes but no path (a paste), since chat references files by path. */
    stageTmpFile(name: string, bytes: ArrayBuffer): Promise<string>
    /** The words of one phrase of 16 kHz sound (POST /voice/hear); absent where there is no
     *  speech model to ask. */
    hearPhrase?(pcm: Int16Array, signal?: AbortSignal): Promise<string>
    /** `src`-able URL for a vault media file (image/PDF/audio/video). */
    assetUrl(target: string): string
    /** `src`-able URL of one entry inside an epub (`GET /epub/resource`); absent, the HTTP form on `base()`. */
    epubResourceUrl?(path: string, entry: string): string
    /** URL passed to `new EventSource(...)` for live change events. */
    eventsUrl(): string
    /** The resolved backend base (used to pin `?api=` windows). */
    base(): string
}

// During app boot the bundled Tauri shell spawns the core sidecar on a free port and points
// the webview at it immediately — but Bun.serve isn't listening yet (it warms the graph/tree
// caches first), so the first reads can hit a not-yet-bound port and `fetch` REJECTS with a
// network error. Without a retry those boot reads (tree / file / graph / quick-switcher) fail
// once and stay failed: the server's version sits at 0, so the SSE + /version-poll fallback
// never fires a refetch, and the app looks broken (blank file tree, cmd+O "no files", pages
// don't render, new tabs empty) until some incidental change finally bumps the version. We
// instead retry GETs through a connection failure for a bounded window, riding out the ~1–4s
// warmup transparently. Once the backend is up these errors don't occur, so steady-state is
// untouched. Mutations are NEVER retried (a repeated POST/PUT could double-write); a non-2xx
// RESPONSE is a real error, not a connect failure, so it isn't retried either — only an
// outright `fetch` rejection (the port isn't accepting connections) is.
//
// The retry is ONE shared readiness wait per transport: the first GET whose fetch rejects starts a
// probe loop (cheap `GET /config` every step until any response arrives, or the budget runs out)
// and every other failed GET awaits that same promise, then runs its own request once more.
// Tunable by the boot-ready test only.
export const bootRetry = { budgetMs: 20_000, stepMs: 250 }

// Every request this window makes carries the owner token (when one was resolved) so core's
// content routes treat it as the vault's own app, never as a non-owner agent channel — see
// core/src/ownerToken.ts. A plain object (not `Headers`) so callers below can spread it
// alongside their own headers with a simple `{...}` merge.
export function ownerTokenHeaders(): Record<string, string> {
    const token = ownerToken()
    return token ? { 'X-Bismuth-Token': token } : {}
}

/** HTTP transport: the original fetch-against-`base` behavior, plus boot-time connect retry on GETs. */
export function httpTransport(base: string): Transport {
    // The one in-flight readiness probe loop, shared by every GET that hit a connect failure.
    let readiness: Promise<void> | null = null
    function waitReady(firstError: unknown): Promise<void> {
        readiness ??= (async () => {
            const deadline = Date.now() + bootRetry.budgetMs
            let last = firstError
            try {
                for (;;) {
                    if (Date.now() >= deadline) throw last
                    await sleep(bootRetry.stepMs)
                    try {
                        await fetch(`${base}/config`, {
                            headers: ownerTokenHeaders(),
                        })
                        return
                    } catch (e) {
                        last = e
                    }
                }
            } finally {
                readiness = null
            }
        })()
        return readiness
    }

    /** Generic fetch wrapper: throw server error text on non-2xx, optionally parse JSON/text. */
    async function request<T>(
        method: 'GET' | 'POST' | 'PUT',
        path: string,
        body?: unknown,
        responseType?: 'json' | 'text',
    ): Promise<T | Response | string> {
        const init: RequestInit = {
            method,
            headers: {
                ...ownerTokenHeaders(),
                ...(method !== 'GET' && commandHeaders(path, body)),
                ...(body !== undefined && {
                    'Content-Type': 'application/json',
                }),
            },
            ...(body !== undefined && { body: JSON.stringify(body) }),
        }
        let r: Response
        try {
            r = await fetch(`${base}${path}`, init)
        } catch (e) {
            // `fetch` rejects only on a network/connection failure (never on HTTP status). Only GETs
            // ride out a not-yet-listening backend; mutations must not auto-retry.
            if (method !== 'GET') throw e
            await waitReady(e)
            r = await fetch(`${base}${path}`, init)
        }
        if (!r.ok) throw new Error(await r.text())
        commandDone(path, body, init.headers as Record<string, string>)
        if (responseType === 'json') return r.json() as Promise<T>
        if (responseType === 'text') return r.text() as Promise<string>
        return r
    }
    /** A request with its own body: adds the owner token and throws the server's error text on
     *  non-2xx, except the `expected` status, which the caller reads itself. */
    async function send(
        path: string,
        type: string,
        body: BodyInit,
        opts: { method?: 'PUT'; signal?: AbortSignal; expected?: number } = {},
    ): Promise<Response> {
        const r = await fetch(`${base}${path}`, {
            method: opts.method ?? 'POST',
            headers: { 'Content-Type': type, ...ownerTokenHeaders() },
            body,
            signal: opts.signal,
        })
        if (!r.ok && r.status !== opts.expected) throw new Error(await r.text())
        return r
    }
    const sendBytes = (path: string, bytes: ArrayBuffer) =>
        send(path, 'application/octet-stream', bytes)
    const pathOf = async (r: Response) =>
        ((await r.json()) as { path: string }).path
    return {
        getJson: <T>(path: string) =>
            request<T>('GET', path, undefined, 'json') as Promise<T>,
        getText: async (path: string) => {
            const r = (await request('GET', path)) as Response
            const text = await r.text()
            const note = path.startsWith('/file?') && new URLSearchParams(path.slice('/file?'.length)).get('path')
            if (note) keepOrigin(note, text, r.headers.get('X-Bismuth-File'))
            return text
        },
        post: (path: string, body: unknown) =>
            request('POST', path, body) as Promise<Response>,
        put: (path: string, body: unknown) =>
            request('PUT', path, body) as Promise<Response>,
        postJson: <T>(path: string, body: unknown) =>
            request<T>('POST', path, body, 'json') as Promise<T>,
        writeFileChecked: async (
            path: string,
            contents: string,
            baseText: string,
            opts?: { fresh?: boolean; from?: string },
        ) => {
            const r = await send(
                '/file',
                'application/json',
                JSON.stringify({ path, contents, baseText, window: WINDOW_ID, ...opts }),
                { method: 'PUT', expected: 409 },
            )
            const file = r.headers.get('X-Bismuth-File') ?? undefined
            if (r.status === 409) {
                // a conflict is JSON; any other 409 says in words why the save cannot be made
                if (!r.headers.get('Content-Type')?.includes('application/json')) throw new Error(await r.text())
                const { current, movedTo } = (await r.json()) as { current: string; movedTo?: string }
                return { conflict: true as const, current, movedTo, file }
            }
            keepOrigin(path, contents, file)
            return { conflict: false as const, file }
        },
        uploadAsset: async (targetPath: string, bytes: ArrayBuffer) =>
            pathOf(
                await sendBytes(
                    `/asset?path=${encodeURIComponent(targetPath)}`,
                    bytes,
                ),
            ),
        fetchAsset: async (url: string, targetPath: string) =>
            pathOf(
                await send(
                    '/asset/fetch',
                    'application/json',
                    JSON.stringify({ url, path: targetPath }),
                ),
            ),
        // A 400 means "not a readable photo": the caller shows the message, so a corrupt HEIC
        // gets an explanation instead of a silently missing attachment.
        convertHeic: async (bytes: ArrayBuffer) =>
            (await sendBytes('/convert/heic', bytes)).arrayBuffer(),
        stageTmpFile: async (name: string, bytes: ArrayBuffer) =>
            pathOf(
                await sendBytes(
                    `/tmp-file?name=${encodeURIComponent(name)}`,
                    bytes,
                ),
            ),
        hearPhrase: async (pcm: Int16Array, signal?: AbortSignal) => {
            const r = await send(
                '/voice/hear',
                'application/octet-stream',
                pcm as unknown as BodyInit,
                { signal },
            )
            return ((await r.json()) as { text: string }).text
        },
        assetUrl: (target: string) =>
            buildAssetUrl(base, target, ownerToken()),
        eventsUrl: () => signUrl(`${base}/events`, ownerToken()),
        epubResourceUrl: (path: string, entry: string) =>
            signUrl(epubResourcePath(base, path, entry), ownerToken()),
        base: () => base,
    }
}

/** Tells this window's blank pages from another window's view of the note that had the name before. */
const WINDOW_ID = `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`

// Active transport. Defaults to HTTP against the runtime-resolved `BASE`; a
// mobile entrypoint may `setTransport(inProcessTransport())` before first use.
let transport: Transport = httpTransport(BASE)
/** Swap the active transport (e.g. an in-process one on iOS). Desktop never calls this. */
export const setTransport = (t: Transport): void => {
    transport = t
}

/** Absolute URL for the SSE stream; passed to `new EventSource(...)`. */
export const eventsUrl = () => transport.eventsUrl()

// Thin call-site helpers that route through the active transport. Kept as
// free functions so the `api` object below reads exactly as before.
const getJson = <T>(path: string) => transport.getJson<T>(path)
const getText = (path: string) => transport.getText(path)
const post = (path: string, body: unknown) => trackWrite(transport.post(path, body))
const put = (path: string, body: unknown) => trackWrite(transport.put(path, body))
const writeChecked = (...a: Parameters<Transport['writeFileChecked']>) => noteSave(a[0], trackWrite(transport.writeFileChecked(...a)))
/** Run a read or a save of `path`, after any move that is still bringing it there. */
const onceMoved = <T>(path: string, run: () => Promise<T>): Promise<T> => {
    const over = moveOver(path)
    return over ? over.then(run) : run()
}
/** Run a write where the file that had `path` at `mark` is once its moves are over. */
const whereItIs = <T>(path: string, mark: MoveMark, write: (at: string) => Promise<T>): Promise<T> => {
    const at = settledPath(path, mark)
    return typeof at === 'string' ? write(at) : at.then(write)
}
const postJson = <T>(path: string, body: unknown) =>
    transport.postJson<T>(path, body)

/** The last write out in each queue. */
const writeQueue = new Map<string, Promise<unknown>>()
/** Sends a write once the one before it in its queue has settled. */
const inTurn = <T>(queue: string, write: () => Promise<T>): Promise<T> => {
    const mine = writeQueue.get(queue)?.then(write) ?? write() // with none out it leaves at once, as a closing window needs
    const settled = mine.catch(() => {})
    writeQueue.set(queue, settled)
    void settled.then(() => writeQueue.get(queue) === settled && writeQueue.delete(queue))
    return trackWrite(mine) // one still waiting its turn is not sent yet, and a quit waits for it too
}
/** Row writes to one base go one at a time, so what a row reads by then is known. */
const inRowOrder = <T>(file: string, write: () => Promise<T>): Promise<T> => noteSave(file, inTurn(`rows ${file}`, write))

/** Sends row edits made from the rows a view shows as edits of what those rows read by now. */
const sendRowEdits = (file: string, edits: RowEdit[], send: (as: ReturnType<typeof onRowNow>[]) => Promise<Response>) =>
    inRowOrder(file, async () => {
        const out = edits.map(e => onRowNow(file, e))
        try {
            const res = await send(out)
            out.forEach((e, i) => rowLanded(file, e.index, edits[i].was, e.note, edits[i].note))
            return res
        } catch (err) {
            for (const e of edits) forgetRow(file, e.index, e.was)
            throw err
        }
    })

// In-flight /rows POSTs, keyed by serialized SourceSpec, so identical concurrent
// resolutions share one request (dedup) — see `api.resolveRows`. Each entry also carries the
// server `version` its caller issued it at: a call made once the version has moved on (a write
// landed) must NOT be handed a promise that was issued before that write, or it silently
// resolves with pre-write rows. Callers that don't pass a version (undefined) dedupe against
// each other exactly as before — that's every call site except BaseView.tsx's revalidation path.
const rowsInflight = new Map<
    string,
    { version: number | undefined; promise: Promise<Row[]> }
>()

/** What `GET /config` returns: how core was launched. */
export type CoreConfig = { vault: string; memory: string | null }

export const api = {
    /** How core was launched (GET /config), through the transport: owner token, boot retry, mobile. */
    config: () => getJson<CoreConfig>('/config'),
    /** The words of one phrase of 16 kHz sound (POST /voice/hear), '' when it holds none. An empty
     *  phrase only gets the speech model ready. Rejects with the server's sentence. */
    hearPhrase: async (pcm: Int16Array, signal?: AbortSignal): Promise<string> => {
        if (!transport.hearPhrase) throw new Error('voice is not available here')
        return transport.hearPhrase(pcm, signal)
    },
    /** Whether speech can be turned into words here, and how far the model's download is
     *  (GET /voice/speech). */
    speechState: () => getJson<SpeechState>('/voice/speech'),
    /** Import an Anki package by its path on disk (POST /import/anki); `dryRun` only says what it would do. */
    importAnki: (req: { file: string; into?: string; dryRun?: boolean }) =>
        postJson<AnkiImportResult>('/import/anki', req),
    /** Every mod in `.mods/` with its switch, validity and last fault (GET /mods). */
    listMods: () => getJson<ModListEntry[]>('/mods'),
    /** One file of a mod's folder, for the loader (GET /mods/file). `reads` for a mod that runs with `notes:read`: in a
     *  vault that hides notes it is given only the files the person agreed to. */
    readModFile: (id: string, path: string, reads: boolean) =>
        getText(`/mods/file?id=${encodeURIComponent(id)}&path=${encodeURIComponent(path)}${reads ? '&reads=1' : ''}`),
    /** The vault's notes without those hidden from ai (GET /mods/notes). */
    openNotes: () => getJson<string[]>('/mods/notes'),
    /** Whether a note is hidden from ai, and its text: null for a hidden one and one that is not there (GET /mods/note). */
    openNote: (path: string) =>
        onceMoved(path, () => getJson<{ hidden: boolean; text: string | null }>(`/mods/note?path=${encodeURIComponent(path)}`)),
    /** Switch a mod on or off in `.settings` (POST /mods/switch). `made` is the mod's own, as it was shown. */
    switchMod: (id: string, on: boolean, made?: string) => postJson<ModListEntry>('/mods/switch', { id, on, made }),
    /** Record a mod's fault; core switches it off (POST /mods/fault). */
    reportModFault: (id: string, fault: Omit<ModFault, 'at'>) =>
        postJson<ModListEntry>('/mods/fault', { id, ...fault }),
    /** A mod's network request, made by core for the worker (POST /mods/fetch). */
    modFetch: (req: ModFetchRequest) => postJson<ModFetchResponse>('/mods/fetch', req),
    /** The app windows connected to core's control channel (GET /ui/windows), by window id. */
    uiWindows: () => getJson<UiWindowInfo[]>('/ui/windows'),
    /** The bottom bar's evaluated segments (GET /status-bar). */
    statusBar: async (): Promise<StatusSegment[]> =>
        (await getJson<{ segments: StatusSegment[] }>('/status-bar')).segments,
    /** Approve a `run:` status command on this machine (owner only). */
    trustStatusCommand: async (command: string): Promise<void> => {
        await post('/status-bar/trust', { command })
    },
    // Every custom theme in the vault's .themes/ (valid ones with tokens, invalid with diagnostics).
    themes: () => getJson<ThemesFeed>('/themes'),
    graph: () => getJson<GraphData>('/graph'),
    // The daemon's crons + background services + liveness for this vault.
    daemonSnapshot: () => getJson<DaemonSnapshot>('/daemon/snapshot'),
    // This vault's daemon activity log (cron outcomes, process lifecycle, brain starts),
    // newest first. `q` mirrors ActivityQuery (limit/kind/name/since), all optional.
    daemonLogs: (q?: {
        limit?: number
        kind?: string
        name?: string
        since?: string
    }) => {
        const params = new URLSearchParams()
        if (q?.limit !== undefined) params.set('limit', String(q.limit))
        if (q?.kind) params.set('kind', q.kind)
        if (q?.name) params.set('name', q.name)
        if (q?.since) params.set('since', q.since)
        const qs = params.toString()
        return getJson<ActivityEvent[]>(`/daemon/logs${qs ? `?${qs}` : ''}`)
    },
    // Daemon supervision writes (crons + processes). Enable/disable edits the
    // shared `enabled` frontmatter; runCron drops a trigger the daemon fires. Return the
    // raw Response so the caller can surface a toast on failure (404 = unknown name).
    setCronEnabled: (name: string, enabled: boolean) =>
        post('/daemon/cron/toggle', { name, enabled }),
    runCron: (name: string) => post('/daemon/cron/run', { name }),
    setProcessEnabled: (name: string, enabled: boolean) =>
        post('/daemon/process/toggle', { name, enabled }),
    // Delete a cron/process definition. A running cron rejects (409); unknown name rejects (404).
    deleteCron: (name: string) =>
        post('/daemon/cron/delete', { name }).then(() => {}),
    deleteProcess: (name: string) =>
        post('/daemon/process/delete', { name }).then(() => {}),
    // Remove one event from the activity log's day file; an entry no longer there rejects (404).
    // Resolves with the removed line, which `restoreDaemonLogEntry` (the undo) writes back.
    deleteDaemonLogEntry: (e: ActivityEvent) =>
        postJson<{ line: string }>('/daemon/logs/delete', {
            file: e.file,
            ts: e.ts,
            kind: e.kind,
            name: e.name,
            event: e.event,
            outcome: e.outcome,
        }).then(r => r.line),
    restoreDaemonLogEntry: (file: string, line: string) =>
        post('/daemon/logs/restore', { file, line }).then(() => {}),
    // One daemon run's changes as the log shows them. An unknown run rejects with the text
    // `no such run` (404). Owner-only.
    daemonRun: (id: string) =>
        getJson<RunView>(`/daemon/run?id=${encodeURIComponent(id)}`),
    // Put back what a run changed / bring it back. Files edited since are left, named in `left`.
    undoDaemonRun: (id: string) =>
        postJson<UndoResult>('/daemon/run/undo', { id }),
    redoDaemonRun: (id: string) =>
        postJson<UndoResult>('/daemon/run/redo', { id }),
    // Add a built-in cron template, switched on. Resolves the new cron's file and name.
    addCronTemplate: (id: string) =>
        postJson<{ file: string; name: string }>('/daemon/cron/template', { id }),
    graphViews: () =>
        getJson<{ second: ViewLayout; third: ViewLayout }>('/graph/views'),
    tree: () => getJson<TreeEntry[]>('/tree'),
    /** `fresh`: a view starting on this name, so the server sends none of its saves to a note that had the
     *  name before. */
    read: (path: string, opts?: { fresh?: boolean }) => {
        const here = rowsAsked(path)
        return onceMoved(path, () => getText(`/file?path=${encodeURIComponent(path)}${opts?.fresh ? `&fresh=${WINDOW_ID}` : ''}`)).then(
            text => (here(), text),
        )
    },
    // Absolute URL to a vault file's BINARY bytes (image/PDF/audio/video), resolved
    // filename-first by the backend. Used as the `src` of an embed widget. Honors the
    // window's bound backend via the transport so multi-window/?api= previews load correctly.
    assetUrl: (target: string) => transport.assetUrl(target),
    // Resolve a vault-relative path to its ABSOLUTE machine-local path (filename-first, like
    // /asset) — used by the preview's "Open in default app" / "Reveal" affordances, which hand
    // an absolute path to the OS opener. 404s when the file doesn't exist.
    absPath: (path: string) =>
        getJson<{ path: string }>(`/abs-path?path=${encodeURIComponent(path)}`),
    // Upload pasted/dropped attachment bytes to `targetPath` (under the attachments
    // folder). The backend de-collides the name and returns the path actually written,
    // whose basename the caller inserts as `![[basename]]`.
    uploadAsset: (targetPath: string, bytes: ArrayBuffer): Promise<string> =>
        transport.uploadAsset(targetPath, bytes),
    // Downloads a remote image (a URL dragged/pasted from a browser) into the vault, server-side —
    // avoids a CORS-blocked in-page fetch and lets the backend correct the extension against the
    // fetched Content-Type.
    fetchAsset: (url: string, targetPath: string): Promise<string> =>
        transport.fetchAsset(url, targetPath),
    convertHeic: (bytes: ArrayBuffer): Promise<ArrayBuffer> =>
        transport.convertHeic(bytes),
    stageTmpFile: (name: string, bytes: ArrayBuffer): Promise<string> =>
        transport.stageTmpFile(name, bytes),
    // The server exposes file writes as PUT /file (POST /file 404s) — use PUT so
    // editor autosave + .settings persistence actually reach disk.
    /** Held by a move, it lands where the file is when the move is over, back at the old path when it failed.
     *  `mark`: when the file had `path`, for a writer that has held it since (moveTrail.ts `holdFile`). */
    write: (path: string, contents: string, mark = moveMark()) => {
        const forIt = keepCommand()
        return whereItIs(path, mark, at => forIt(() => noteSave(at, put('/file', { path: at, contents }))).then(() => {}))
    },
    // Optimistic-concurrency write (#46): only writes if the file still holds `baseText`; a
    // mismatch resolves a conflict instead of throwing, so the note editor's autosave can merge the
    // two edits (see app/src/editor/saveReconcile.ts) rather than silently overwrite a concurrent
    // external write. Used by Editor.tsx's autosave; every other write site keeps using `write`.
    // `fresh`: a note being made at a free name, never sent on to a note that had the name before.
    writeChecked: (path: string, contents: string, baseText: string, opts?: { fresh?: boolean; from?: string }) =>
        onceMoved(path, () =>
            opts
                ? writeChecked(path, contents, baseText, opts)
                : writeChecked(path, contents, baseText),
        ),
    /** `writeChecked` that goes where the file is, as `write` does. */
    writeCheckedFollowing: (path: string, contents: string, baseText: string, mark = moveMark()) =>
        whereItIs(path, mark, at => writeChecked(at, contents, baseText)),
    backup: () => post('/backup', {}).then(() => {}),
    // `snippetLimit` caps snippets PER NOTE (the switcher sends 3); results themselves are
    // uncapped — every matching note comes back. Omitted when undefined so the server's own
    // default (SearchVaultOptions) applies. `path` matches that one note only.
    search: (
        query: string,
        opts: SearchOpts,
        snippetLimit?: number,
        path?: string,
    ) =>
        postJson<SearchResult[]>('/search', {
            query,
            opts,
            ...(snippetLimit !== undefined ? { snippetLimit } : {}),
            ...(path !== undefined ? { path } : {}),
        }),
    // AI prompt-search fallback (one-shot Haiku re-rank of keyword candidates). Enter-gated in the
    // UI; 400 when Claude Code isn't installed, 500 on a model failure — both surfaced inline by
    // the Cmd+O switcher's error panel (palette/SwitcherBar.tsx). (Vault-wide find-and-replace has
    // no GUI since the Search tab folded into the switcher — POST /replace remains for the CLI.)
    searchPrompt: (query: string) =>
        postJson<SearchResult[]>('/search-prompt', { query }),
    // Ask ai about one note (core/src/findAi.ts): with `ask`, the find bar's question, answered from
    // the note, plus the passages the answer rests on as ranges into the editor text sent.
    findAi: (path: string, query: string, text: string, ask = false) =>
        postJson<{ matches: { from: number; to: number; text: string }[]; backend: string; answer?: string }>(
            '/find-ai',
            { path, query, text, ...(ask ? { ask } : {}) },
        ),
    meta: (path: string) =>
        getJson<Record<string, unknown>>(
            `/meta?path=${encodeURIComponent(path)}`,
        ),
    version: () => getJson<{ version: number }>('/version'),
    // Absolute vault path (the terminal's cwd) — used to absolutize a tree-dragged file
    // path before inserting it at the terminal prompt.
    terminalInfo: () => getJson<{ vault: string }>('/terminal/info'),
    schema: () => getJson<Schema>('/schema'),
    propertySchemas: () => getJson<PropertySchemaSet>('/property-schemas'),
    settings: () => getJson<Record<string, unknown>>('/settings'),
    base: (file: string) =>
        getJson<ParsedBase>(`/base?file=${encodeURIComponent(file)}`),
    // Single source resolver: resolve a SourceSpec to Row[] server-side, following
    // base composition + scoped tasks. Replaces the per-kind client-side resolver.
    // Concurrent identical specs (the same base reopened in a split, or many ```query
    // blocks pointing at one base) collapse onto one in-flight POST — keyed by the
    // serialized spec, cleared once it settles so a later refetch re-hits the server.
    // `version`, when passed, is the server version this call is resolving AT — only an
    // in-flight request issued at that SAME version is reused; a call at a newer version always
    // issues a fresh POST rather than dedupe onto a stale one. Omitted, it dedupes purely by
    // spec, matching the historical behaviour (safe for callers with no write/revalidate race).
    // `fresh` never joins an in-flight request: a caller that just wrote the rows' own file would
    // otherwise be handed rows read before its write, whose indexes name the wrong rows.
    resolveRows: (spec: SourceSpec, version?: number, fresh = false) => {
        const key = JSON.stringify(spec)
        const inflight = rowsInflight.get(key)
        if (!fresh && inflight && inflight.version === version) return inflight.promise
        const here = rowsAsked()
        const p = postJson<Row[]>('/rows', { spec })
            .then(rows => (here(), rows))
            .finally(() => {
                if (rowsInflight.get(key)?.promise === p) rowsInflight.delete(key)
            })
        rowsInflight.set(key, { version, promise: p })
        return p
    },
    rowCreate: (file: string, note: Record<string, unknown>) =>
        noteSave(file, post('/row/update', { file, index: null, note })), // it moves no row, so it waits for none
    // `was`, in every write to a stored row: what the row read in the list the caller holds (`storedNote(row)`).
    // `index` is a place in that list, which can be older than the file. The write goes to the row that reads
    // so, wherever it is by now, and is refused when it was changed or is gone.
    // `sets`: fields the write means to set even where `note` has them as `was` does (rowVersions.ts).
    rowUpdate: (file: string, index: number, note: RowNote, was: RowNote, sets?: readonly string[]) =>
        sendRowEdits(file, [{ index, note, was, sets }], ([row]) => post('/row/update', { file, ...row })),
    /** Several rows of one file in one write; `index: null` appends. `after` is the place of the task a new row is
     *  the next occurrence of: it is left out when an earlier write from the same list has resolved that task. */
    rowUpdateMany: (file: string, updates: Array<RowEdit | { index: null; note: RowNote; after?: number }>) => {
        const edits = updates.filter(u => u.index !== null)
        return sendRowEdits(file, edits, async rows => {
            const next = rows.values()
            const resolved = (index?: number) => rows.some(r => r.index === index && isResolvedStatus(r.was.status as TaskStatus))
            return post('/rows/update', {
                file,
                updates: updates.flatMap(u => (u.index !== null ? next.next().value! : resolved(u.after) ? [] : { index: null, note: u.note })),
            })
        })
    },
    /** Resolves to where the row stood, for `rowRestore`. */
    rowDelete: (file: string, index: number, was: RowNote): Promise<RowPlace> =>
        inRowOrder(file, async () => {
            try {
                const now = rowNow(file, index, was)
                const res = await post('/row/delete', { file, index, was: now })
                const { place = { index } } = ((await res.json().catch(() => null)) ?? {}) as { place?: RowPlace }
                rowGone(file, now, place)
                return place
            } finally {
                forgetRow(file, index, was)
            }
        }),
    /** Puts a deleted row back at the `place` its delete resolved to, beside the rows it stood between even when
     *  others were added since. Takes the very `place` the delete resolved to, which later deletes and undos are remembered by. */
    rowRestore: (file: string, note: RowNote, place: RowPlace) =>
        inRowOrder(file, async () => {
            const res = await post('/row/update', { file, index: null, note, at: placeNow(place) })
            rowBack(place)
            return res
        }),
    /** Broken and lonely notes: apply a row's fix to its note. `undo` puts the text back. */
    linkAccept: (id: string, path: string, fix: LinkFix) =>
        postJson<{ undo: LinkUndo }>('/links/accept', { id, path, fix }),
    /** Refuse, ignore (`ignored: true`) or restore (`false`) a problem row. Edits no note. */
    linkIgnore: (id: string, path: string, ignored: boolean) =>
        postJson<Record<string, never>>('/links/ignore', { id, path, ignored }),
    /** Undo an accepted fix; rejects (409) when the note changed since. */
    linkUndo: (undo: LinkUndo) => postJson<Record<string, never>>('/links/undo', { undo }),
    /** One turn of suggesting fixes for up to 20 problem rows. */
    linkSuggest: (ids: string[]) =>
        postJson<{ suggested: number; failed: number }>('/links/suggest', { ids }),
    /** The vault's first `links` base, made at the vault root when there is none. */
    linksBase: () => postJson<{ path: string; created: boolean }>('/links/base', {}),
    /** `was` is undefined only for a row the caller has not read, such as one it just made. */
    rowReorder: (file: string, from: number, to: number, was: RowNote | undefined) =>
        inRowOrder(file, () => post('/row/reorder', { file, from, to, was: was && rowNow(file, from, was) })),
    /** Transcribe an image or PDF (all its pages, or `pages`) into its companion note. */
    transcribe: (body: {
        file: string
        engine?: TranscribeEngine
        pages?: number[]
        book?: string
        onlyMissing?: boolean
        math?: 'careful' | 'fast' | 'ai'
    }) =>
        postJson<{
            ok: true
            companion: string
            engine: TranscriptEngine
            pages: { page: number; chars: number }[]
            escalated?: number[]
            math?: number[]
            markerSkipped?: string
            aiSkipped?: string
            skipped?: true
        }>('/transcribe', body),
    /** Whether Marker, the local math reader, is installed, and its install job. */
    markerSetup: () => getJson<MarkerStatus>('/transcribe/setup'),
    /** Start installing Marker in the background; answers the job's state. */
    startMarkerSetup: () => postJson<MarkerSetupState>('/transcribe/setup', {}),
    /** An epub's title and its chapters (spine order, 1-based `index`; `title` is '' when the book names none). */
    epubInfo: (path: string) =>
        getJson<{ title: string; chapters: { index: number; title: string }[] }>(
            `/epub/info?path=${encodeURIComponent(path)}`,
        ),
    /** `src`-able URL of one entry (an image) inside an epub, built like the other GET urls. */
    epubResourceUrl: (path: string, entry: string): string =>
        transport.epubResourceUrl?.(path, entry) ??
        signUrl(epubResourcePath(transport.base(), path, entry), ownerToken()),
    /** The transcript a page file's companion note holds. `arranged` marks a PDF's page order: an edit of one
     *  page sends it back, and is refused once the pages were rearranged. */
    storedTranscript: (file: string) =>
        getJson<{ engine?: TranscriptEngine; at?: string; pages: PageText[]; arranged?: string | null }>(
            `/transcript?file=${encodeURIComponent(file)}`,
        ),

    /** Mark (`add`) or unmark (`remove`) quotes in one page's transcript; returns that page's marks. */
    markTranscript: (req: {
        file: string
        page?: number
        add?: string[]
        remove?: string[]
        arranged?: string | null
    }) =>
        postJson<{ ok: true; companion: string; marks: string[] }>(
            '/transcript/mark',
            req,
        ),
    /** Clear one review check on a page (the line's text, or '' for the whole page); answers the checks left. */
    approveTranscriptCheck: (file: string, page: number, line: string, arranged?: string | null) =>
        postJson<{ ok: true; companion: string; checks: TranscriptCheck[] }>('/transcript/check', { file, page, line, arranged }),
    /** Replace (or add) one page's transcript text by hand; empty text removes the page's text. */
    setTranscriptPage: (file: string, page: number, text: string, arranged?: string | null) =>
        trackWrite(postJson<{ ok: true }>('/transcript/page', { file, page, text, arranged })),
    /** Start (or join) a background transcription of one file; answers the job's state at once. */
    startTranscribeJob: (req: TranscribeJobRequest) =>
        postJson<TranscribeJobState>('/transcribe/job', req).then(job => {
            transcriptionStarted()
            return job
        }),
    /** The file's current or last transcription job; null when none ran this server run. */
    transcribeJob: (file: string) =>
        getJson<TranscribeJobState | null>(`/transcribe/job?file=${encodeURIComponent(file)}`),
    /** Every transcription job running now, whichever window started it. */
    transcribeJobs: () => getJson<TranscribeJobState[]>('/transcribe/jobs'),
    /** Stop the file's running transcription; pages already done keep their text. */
    cancelTranscribeJob: (file: string) =>
        postJson<TranscribeJobState>('/transcribe/job/cancel', { file }),
    /** Answer the running job's math question: re-read math pages properly, or keep the fast text. */
    decideTranscribeMath: (file: string, choice: 'careful' | 'fast' | 'ai') =>
        postJson<TranscribeJobState>('/transcribe/job/math', { file, choice }).then(job => {
            // a job that was done runs again
            transcriptionStarted()
            return job
        }),
    /** How many pages the pdf on disk has and their fingerprint (`of`), which `pdfPages` takes as `expect`. */
    pdfPageInfo: (file: string) => getJson<{ pages: number; of: string }>(`/pdf/pages?path=${encodeURIComponent(file)}`),
    /** Rewrite a pdf's pages to exactly `order`; ink, highlights and transcript follow their page.
     *  With `expect`, a pdf that has other pages by then is refused and nothing is written. Answers the pages as `pdfPageInfo`
     *  would after it. */
    pdfPages: (file: string, order: PageSource[], withPdf?: WithPdf, expect?: string) =>
        noteSave(file, postJson<{ pages: number; of?: string }>('/pdf/pages', { file, order, ...(withPdf ? { with: withPdf } : {}), ...(expect ? { expect } : {}) })),
    /** Which pages a newer version of the pdf keeps, updates and adds; writes nothing. With `id`, the
     *  plan's progress is read and the plan stopped by that id while it runs. With `method`, that
     *  one matches the pages; the plan says which one did. */
    pdfMergePlan: (file: string, withPdf: WithPdf, opts?: { id?: string; method?: MergeMethod }) =>
        postJson<{ method: MergeMethod; of: string; steps: MergeStep[]; pages: number; kept: number; updated: number; added: number; only: number }>(
            '/pdf/merge/plan',
            { file, with: withPdf, ...(opts?.id ? { id: opts.id } : {}), ...(opts?.method ? { method: opts.method } : {}) },
        ),
    /** Pages of both pdfs a running merge plan has drawn so far; `total` is 0 until both are open. */
    pdfMergeProgress: (id: string) => postJson<{ done: number; total: number }>('/pdf/merge/progress', { id }),
    /** Stop a running merge plan at its next page; it then fails with `MERGE_STOPPED`. */
    pdfMergeStop: (id: string) => postJson<{ ok: true }>('/pdf/merge/stop', { id }),
    /** The page's text lines with boxes as page fractions, recognised on demand. */
    transcriptLines: (file: string, pages?: number[]) =>
        postJson<{ pages: { page: number; lines: TextLine[] }[] }>(
            '/transcript/lines',
            { file, pages },
        ),

    /** Which lines of the note at `path` ai wrote, null when it wrote none. */
    aiLines: async (path: string): Promise<Ledger | null> =>
        (await getJson<{ ledger: Ledger | null }>(`/ai-lines?path=${encodeURIComponent(path)}`)).ledger,
    /** Marks the lines `lines` of the note, which reads `text`, as ai's no more, or all of them. */
    clearAiLines: (path: string, text: string, lines?: number[]) => postJson<{ ok: true }>('/ai-lines/clear', { path, text, lines }),

    /** Answers the other notes whose links the server rewrote to follow, and those it could not. */
    move: async (from: string, to: string): Promise<MovedLinks> => {
        const res = await post('/move', { from, to })
        const body = (await res?.json?.().catch(() => null)) as { links?: Partial<MovedLinks> } | null
        return { notes: body?.links?.notes ?? [], left: body?.links?.left ?? [] }
    },
    del: (path: string) => postJson<{ trashPath: string }>('/delete', { path }),
    restore: (trashPath: string, to: string) =>
        post('/restore', { trashPath, to }),
    create: (path: string, kind: 'file' | 'dir') =>
        post('/create', { path, kind }),
    // Spawn a sibling backend pointed at `folder` (its own brain). Returns the new
    // backend's base URL; the caller opens a window with `?api=<url>` to show it.
    openFolder: (folder: string) =>
        postJson<{ url: string; vault: string }>('/open-folder', { folder }),
    // List filesystem directory entries matching a partial path (absolute or "~"-relative)
    // — backs autocomplete for `scope:"fs"` settings.
    listDir: (path: string, only?: 'dir' | 'file') =>
        postJson<{ entries: Array<{ path: string; kind: 'file' | 'dir' }> }>(
            '/list-dir',
            { path, only },
        ).then(r => r.entries),
    templates: () =>
        getJson<Array<{ name: string; path: string }>>('/templates'),
    dailyNote: (id: string) =>
        postJson<{ path: string; created: boolean }>('/daily-note', { id }),
    tasks: () => getJson<Task[]>('/tasks'),
    // What the boot-time task-syntax migration did to this vault (core/src/taskMigrateRun.ts).
    // `ran: null` means the pass is still walking the vault — ask again in a moment rather than
    // reading it as "nothing happened".
    taskMigration: () =>
        getJson<MigrationReport | { ran: null }>('/tasks/migration'),
    // Move a task LINE's whole block to another note. `to` is a taskFile-style ref (wikilink,
    // bare name, or path), resolved server-side exactly like createTask's `file`. Moving onto
    // the note the task is already in is a no-op that still resolves.
    // `raw`: what the line reads; the move is refused when it reads something else by then.
    moveTaskLine: (path: string, line: number, to: string, raw?: string) =>
        postJson<{ path: string }>('/tasks/move', { path, line, to, raw }),

    // Permanently remove completed/cancelled tasks. Pass a path to archive that note only;
    // omit it to sweep the whole vault. Returns how many tasks (and files) were affected.
    archiveTasks: (path?: string) =>
        post('/tasks/archive', path ? { path } : {}).then(
            r => r.json() as Promise<{ removed: number; files: number }>,
        ),
    // Append `- [ ] <body>` to the note a taskFile ref (`file`) resolves to — resolved server-side
    // against the vault (see core/src/taskCreate.ts), not by turning the ref into a root-level
    // path. Returns the vault-relative path actually written.
    createTask: (file: string, body: string) =>
        trackWrite(postJson<{ path: string }>('/tasks/create', { file, body })),

    // File one thought where the `jot` settings say: a bullet in the jot note, or a note of its own.
    // Returns the note written
    // and the name of the note or folder it went to.
    jot: (text: string) => postJson<{ path: string; place: string }>('/jot', { text }),

    // Row-based review for a flashcard base: advances the row's due/ease/interval columns.
    // `fields` overrides which columns to advance — a bidirectional reverse review passes
    // the `*Back` triple so each direction is scheduled independently.
    reviewCardRow: (
        file: string,
        index: number,
        response: ReviewResponse,
        was: RowNote,
        fields?: { due: string; ease: string; interval: string },
    ) =>
        inRowOrder(file, async () => {
            const body = {
                file,
                index,
                was: rowNow(file, index, was),
                response,
                ...(fields ? { dueField: fields.due, easeField: fields.ease, intervalField: fields.interval } : {}),
            }
            try {
                const r = await post('/cards/review', body)
                // Core works out the new schedule, so the row as it now reads comes from its answer.
                const { note } = ((await r.json().catch(() => null)) ?? {}) as { note?: RowNote }
                if (note) rowLanded(file, index, was, note)
            } catch (e) {
                forgetRow(file, index, was)
                throw e
            }
        }),

    setProperty: (path: string, key: string, value: unknown, mark = moveMark()) =>
        inTurn('properties', () => whereItIs(path, mark, at => post('/set-property', { path: at, key, value }))),
    deleteProperty: (path: string, key: string, mark = moveMark()) =>
        inTurn('properties', () => whereItIs(path, mark, at => post('/delete-property', { path: at, key }))),
    // Batch many frontmatter writes (across notes) in ONE request → ONE invalidation → ONE refetch.
    // Used by the kanban drag-drop so a multi-card reorder doesn't storm the view with refetches.
    // Resolves `{ skipped }`: the paths that no longer existed (not written); the rest still landed.
    // Property writes go one at a time: a batch is written note by note, so two under way at once could each win
    // on some of the notes they share, and leave an order that neither drag asked for. One that waited goes to
    // where its notes are by then.
    setProperties: (
        writes: Array<{ path: string; key: string; value: unknown }>,
        mark = moveMark(),
    ) =>
        inTurn('properties', () => {
            const send = (now: typeof writes) => postJson<{ skipped: string[] }>('/set-properties', { writes: now })
            const at = writes.map(w => settledPath(w.path, mark))
            const there = (paths: string[]) => writes.map((w, i) => ({ ...w, path: paths[i] }))
            return at.every(p => typeof p === 'string') ? send(there(at)) : Promise.all(at).then(paths => send(there(paths)))
        }),
    // Folders have no frontmatter — their icon override lives in .settings.
    // An empty icon clears the override (back to the default folder icon).
    setFolderIcon: (path: string, icon: string) =>
        post('/folder-icon', { path, icon }),
    // A theme of its own for a file with no properties; `null` puts it back on the app's. Any other
    // file has a `theme` property.
    setFileTheme: (path: string, theme: string | null) => post('/file-theme', { path, theme }),
    // Folders have no frontmatter — their AI visibility override lives in .settings.
    // `null` clears the override (folder inherits from its own ancestors, or "all").
    setFolderVisibility: (
        path: string,
        visibility: 'chat-only' | 'hidden' | null,
    ) => post('/folder-visibility', { path, visibility }),
    // Persist a single setting by path (the backend merges it into .settings in
    // place, preserving comments + the property registry + unknown keys).
    setSetting: (path: string[], value: unknown) =>
        post('/set-setting', { path, value }).then(() => {}),

    // A PDF's highlights are annotations inside the PDF file. One call is one read-modify-write of
    // the file; a PDF Bismuth cannot rewrite rejects (409 PDF_NOT_WRITABLE).
    // `arranged` is the mark of the sidecar they were made beside: rearranged since, they are refused
    // (409 PDF_CHANGED).
    /** With `pages` (the pdf's `pdfPageInfo().of` as the edits were drawn on it), a pdf whose pages changed
     *  since is refused with `PDF_CHANGED` and nothing is written. */
    editPdfHighlights: (path: string, edits: PdfHighlightEdits, arranged: string | null, pages?: string) =>
        noteSave(
            path,
            postJson<{ ok: true; rewrote?: boolean }>('/pdf/highlights', {
                path,
                edits,
                arranged,
                ...(pages ? { pages } : {}),
            }),
        ),
    // The PDF's highlights as the server's light reader sees them; no pdf.js text extraction.
    pdfHighlights: (path: string) =>
        getJson<PdfHighlightRead>(
            `/pdf/highlights?path=${encodeURIComponent(path)}`,
        ),
    // Moves the sidecar's highlights into the PDF; `writable: false` = the PDF cannot be rewritten
    // and its highlights stay in the sidecar.
    migratePdfHighlights: (path: string) =>
        postJson<{ moved: number; writable: boolean; rewrote?: boolean }>(
            '/pdf/highlights/migrate',
            { path },
        ),

    // Daemon supervision. Status (running + this device + owner, augmented server-side with this
    // vault's identity name), the list of heartbeating devices, and claiming a device as the owner
    // (writes owner.json).
    daemonStatus: () =>
        getJson<DaemonStatus & { name: string }>('/daemon/status'),
    daemonDevices: () => getJson<DeviceList>('/daemon/devices'),
    // Rename this vault's daemon (`name:` in .daemon/identity.md; the route creates the file when
    // the daemon has not seeded it yet). Resolves the stored, trimmed name.
    setDaemonName: (name: string) =>
        postJson<{ name: string }>('/daemon/name', { name }),
    setDaemonOwner: (deviceId: string) =>
        postJson<Owner>('/daemon/owner', { deviceId }),
    // Daemon install probe (read-only) + the idempotent, adopt-only setup action
    // (core/src/daemonInstall.ts registers the launchd/systemd service server-side).
    daemonInstall: () => getJson<InstallStatus>('/daemon/install'),
    daemonSetup: () => postJson<SetupResult>('/daemon/setup', {}),
    // The daemon "inbox": pages the daemon authored asking the user to approve/dismiss an action
    // (core/src/daemonPages.ts). Resolve is dual-purpose (approve when the pressed action has a
    // prompt, else a pure dismiss) — see daemonPages.ts's resolvePage. markFailed is the
    // client-side "stuck working" escape hatch; neither is a vault mutation (see server.ts).
    /** Save the web page at `url` as a new note (POST /clip, owner only). */
    clipPage: (url: string) => postJson<SavedClip>('/clip', { url }),
    daemonPages: () => getJson<DaemonPage[]>('/daemon/pages'),
    resolveDaemonPage: (path: string, actionId: string) =>
        postJson<ResolveResult>('/daemon/pages/resolve', { path, actionId }),
    replyToDaemonPage: (path: string, text: string) =>
        postJson<ResolveResult>('/daemon/pages/reply', { path, text }),
    // Daemon buttons (```button fences): press a prompt button, poll the stored states by key.
    pressButton: (req: PressRequest) =>
        postJson<PressResult>('/buttons/press', req),
    buttonStates: (keys: string[]) =>
        postJson<Record<string, ButtonState>>('/buttons/states', { keys }),
    markDaemonPageFailed: (path: string) =>
        post('/daemon/pages/mark-failed', { path }).then(() => {}),
    // Archive = delete the page (and its sidecar) outright, whatever its state — refused (409)
    // only while the daemon is mid-run on it. Owner-only (403 otherwise).
    archiveDaemonPage: (path: string) =>
        post('/daemon/pages/archive', { path }).then(() => {}),
    // Re-register the daemon service — no git pull; the binary updates WITH the app.
    daemonUpdate: () => postJson<SetupResult>('/daemon/update', {}),
    // Machine-wide bismuth CLI + MCP install: read-only status + idempotent ensure.
    bismuthInstallStatus: () => getJson<BismuthStatus>('/bismuth/install'),
    bismuthInstall: () => postJson<InstallResult>('/bismuth/install', {}),
    // The doctor (core/src/doctor/): owner-only dry run, and apply the named repairs (both risks).
    getDoctor: () => getJson<DoctorReport>('/doctor'),
    fixDoctor: (only: string[]) =>
        postJson<DoctorReport>('/doctor/fix', { only }),
    // Feedback to Bismuth's developer (core/src/feedback.ts): owner-only, forwarded to the hosted
    // relay. Throws the relay's or core's error text on failure.
    sendFeedback: (payload: FeedbackPayload) =>
        postJson<{ id: string }>('/feedback', payload),
    // The saved errors a feedback report can attach: the device's newest, without their vault.
    feedbackErrors: () => getJson<{ errors: FeedbackError[] }>('/feedback/errors'),
    // An error the window threw and nothing caught (errorReport.ts), appended to the log
    // `bismuth errors` reads (core/src/appErrors.ts).
    reportAppError: (report: AppErrorReport) =>
        postJson<unknown>('/app-errors', report),
    // Self-update (git for a source build, GitHub Releases for a downloaded one): auto-check status + start (background) + poll progress.
    // `fresh` skips the backend's 30-minute release-manifest cache (the palette command asks).
    updateStatus: (opts: { fresh?: boolean } = {}) =>
        getJson<UpdateStatus>(opts.fresh ? '/update/status?fresh=1' : '/update/status'),
    // `reset` (a diverged clone only): save HEAD on a backup branch and reset to origin/main first.
    // `toRelease` (a source build only): install the newest release in its place.
    applyUpdate: (opts: { reset?: boolean; toRelease?: boolean; notice?: number } = {}) =>
        postJson<UpdateProgress>('/update/apply', {
            ...(opts.reset ? { reset: true } : {}),
            ...(opts.toRelease ? { toRelease: true } : {}),
            ...(opts.notice ? { notice: opts.notice } : {}),
        }),
    /** Says whether this window is in view: an automatic update counts down only where someone can see it. */
    updateProgress: () => getJson<UpdateProgress>(pageHidden() ? '/update/progress' : '/update/progress?seen=1'),
    cancelUpdate: () => postJson<UpdateProgress>('/update/cancel', {}),
    // One-click free agent: opencode download state + start (idempotent server-side).
    freeAgentStatus: () => getJson<FreeAgentStatus>('/agents/free'),
    freeAgentInstall: () => postJson<FreeAgentProgress>('/agents/free/install', {}),
    // One ai provider's version (`latest` also asks which is newest), its update, and its config file.
    provider: (id: string, latest = false) =>
        getJson<ProviderStatus>(`/agents/provider?id=${encodeURIComponent(id)}${latest ? '&latest=1' : ''}`),
    updateProvider: (id: string) => postJson<ProviderStatus>('/agents/provider/update', { id }),
    providerConfig: (id: string) =>
        getJson<ProviderConfig>(`/agents/provider/config?id=${encodeURIComponent(id)}`),
    // What that file may hold, as a JSON Schema; null from a provider that publishes none.
    providerSchema: (id: string) =>
        getJson<{ schema: Record<string, unknown> | null }>(`/agents/provider/schema?id=${encodeURIComponent(id)}`).then(r => r.schema),
    // `was` is the text the edit started from (null for no file); a file changed since is refused.
    saveProviderConfig: (id: string, text: string, was: string | null) =>
        postJson<ProviderConfig>('/agents/provider/config', { id, text, was }),

    // Google Calendar sync — Phase 0: OAuth plumbing. Credentials + tokens live OUTSIDE
    // the vault (~/.bismuth/gcal). The consent URL opens in the system browser; the
    // loopback callback completes on the backend. `post`/`postJson` throw on non-2xx.
    gcalStatus: () => getJson<GcalStatus>('/gcal/status'),
    gcalSetCredentials: (clientId: string, clientSecret: string) =>
        post('/gcal/credentials', { clientId, clientSecret }).then(() => {}),
    gcalAuthStart: () => postJson<{ url: string }>('/gcal/auth/start', {}),
    // Not a tracked write: it can wait for a running sync, and a quit must not read it as an unsaved edit.
    gcalDisconnect: () => postJson('/gcal/disconnect', {}).then(() => {}),
    // Two-way sync (Google ⇄ Bismuth); pass `basePath` to target a specific calendar now
    // (avoids a race with the debounced settings write). Returns counts.
    gcalSync: (basePath?: string) =>
        postJson<SyncResult>('/gcal/sync', basePath ? { basePath } : {}),
    // Chat history picker. The read operates on the vault cwd server-side (the SDK's session store
    // unifies the user's terminal Claude Code sessions AND in-app chat sessions) and lists them
    // newest first.
    // `scope` (user|daemon|all) is the picker's filter — the dedicated place to access daemon chats.
    // Sent to the SERVER, not applied to the response, because the scan pages the store until it has
    // a full page OF THAT SCOPE — see core/src/chat.ts. Omitted → the server's default, "user".
    // `quick` leaves out a backend whose own server may have to start before it can list.
    chatSessions: (scope?: ChatScope, quick?: boolean) =>
        getJson<{ sessions: ChatSessionInfo[] }>(
            `/chat/sessions${scope ? `?scope=${encodeURIComponent(scope)}${quick ? '&quick=1' : ''}` : ''}`,
        ).then(r => r.sessions),
    // Search past sessions by CONTENT (title + message text) — filters the SDK's own session data
    // server-side (no index). Returns matches newest-first, each with a snippet of where it matched.
    // Scoped by the same picker control as chatSessions, so search always searches the list you're
    // looking at.
    chatSearch: (query: string, scope?: ChatScope) =>
        postJson<{ hits: ChatSearchHit[] }>('/chat/search', {
            query,
            scope,
        }).then(r => r.hits),
    // Chat log visibility — the same three levels notes have. A chat with no own level inherits the
    // vault-wide chat default (what "hide all" sets). `post`/`postJson` throw on a non-2xx.
    chatVisibilityDefault: () =>
        getJson<{ default: ChatVisibility }>('/chat/visibility').then(
            r => r.default,
        ),
    /** `null` clears the chat's own entry so it inherits the default again. */
    setChatVisibility: (sessionId: string, level: ChatVisibility | null) =>
        post('/chat/visibility', { sessionId, level }).then(() => {}),
    setChatDefaultVisibility: (level: ChatVisibility) =>
        post('/chat/visibility', { default: level }).then(() => {}),
    /** Delete the named chats, or every chat in a scope (the history dialog's you/daemon/all
     *  filter). They wait in the server's trash for `restoreChats` — the undo — for 10 minutes. */
    deleteChats: (target: { sessionIds: string[] } | { scope: ChatScope }) =>
        postJson<{ deleted: number; sessionIds: string[] }>(
            '/chat/delete',
            target,
        ).then(r => r.sessionIds),
    restoreChats: (sessionIds: string[]) =>
        postJson<{ restored: number }>('/chat/restore', { sessionIds }).then(
            () => {},
        ),

    // opencode provider manager (the chat credentials popover). Owner-only routes over the running
    // `opencode serve`; each throws an Error carrying the route's `message` on a non-2xx (409 =
    // opencode missing, 400 = rejected). A key goes core -> opencode and is never echoed back.
    opencodeProviders: () =>
        opencodeCall(() => getJson<OpencodeProviderList>('/opencode/providers')),
    opencodeSetKey: (id: string, key: string) =>
        opencodeCall(() => postJson('/opencode/auth', { id, key })).then(() => {}),
    opencodeOauthAuthorize: (id: string, method: number) =>
        opencodeCall(() =>
            postJson<{
                url: string
                method: 'auto' | 'code'
                instructions: string
            }>('/opencode/oauth/authorize', { id, method }),
        ),
    opencodeOauthCallback: (id: string, method: number, code?: string) =>
        opencodeCall(() =>
            postJson('/opencode/oauth/callback', { id, method, code }),
        ).then(() => {}),
    opencodeRefresh: () =>
        opencodeCall(() => postJson('/opencode/refresh', {})).then(() => {}),
    opencodeAddServer: (url: string, apiKey: string) =>
        opencodeCall(() =>
            postJson<OpencodeAddServerResult>('/opencode/local-servers', {
                add: { url, apiKey },
            }),
        ),
    opencodeRemoveServer: (id: string) =>
        opencodeCall(() =>
            postJson<OpencodeProviderList>('/opencode/local-servers', { remove: id }),
        ),
}

/** Concise one-line summary of a sync result for a toast. */
export function summarizeSync(r: SyncResult): string {
    const removed = r.deletedLocal + r.deletedRemote
    const parts = [
        `${r.pulledNew + r.pulledUpdate} in`,
        `${r.pushedNew + r.pushedUpdate} out`,
    ]
    if (removed) parts.push(`${removed} removed`)
    if (r.conflicts) parts.push(plural(r.conflicts, 'conflict'))
    return `Synced — ${parts.join(', ')}`
}
