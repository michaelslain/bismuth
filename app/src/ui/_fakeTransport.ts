// A Storybook-only in-memory Transport (app/src/api.ts's `Transport` interface — the same
// seam app/src/mobile/inProcessTransport.ts implements to run the whole app with no HTTP
// server on iPad, so an in-memory fake here is known-feasible). Lets a story call
// `setTransport(fakeTransport(...))` and then use the real `api` object (tree/read/write/
// resolveRows/...) against seeded in-memory data instead of a live backend. NOT a story file
// itself — the `*.stories.*` glob (see `.storybook/main.ts`) skips underscore-prefixed files.
//
// Covers the paths `api`'s most-used verbs hit: GET /tree, GET /file, PUT /file, POST /rows,
// POST /tasks/create, POST /jot, POST /row/update (incl. `index: null` = append a row), POST /set-properties
// (+ /set-property, /delete-property), POST /move (renames the row), and a PUT/checked write that
// CREATES a note (it becomes a row beside its folder's siblings — see `noteCreated`).
// The row-mutating ones write into the SAME Row objects `/rows` already handed back (see
// `indexRow`), so a table toggle, kanban move, multiselect edit or map pin sticks across a
// refetch — real, mutable state, not a canned ack. Every OTHER mutation (move/delete/toggle
// file-level ones, not row ones) gets a generic 200 ack rather than a per-route implementation —
// a story exercising those usually isn't asserting on the response. Opt into `versioned` to
// also have every mutation bump the server version the way `mutatingHandler` does (see
// `bumpFakeServerVersion`) — without it a refetch never leaves BaseView's version-gated cache.
// An unmapped GET throws
// instead of guessing a shape, since a silently-wrong response is worse than a loud "add a case
// here" error.
import { upsertRows } from '../../../core/src/bases/rowOps'
import type { MovedLinks } from '../../../core/src/linkFollow'
import type { AnkiImportResult } from '../../../core/src/ankiImport/run'
import type { ModListEntry } from '../../../core/src/mods/types'
import { MODS_FIXTURE } from './_modsFixtures'
import type {
    ChatScope,
    ChatSearchHit,
    ChatSessionInfo,
    ChatVisibility,
    Transport,
    OpencodeProviderList,
} from '../api'
import type { ChatFrame } from '../../../core/src/chat'
import { resolveVisibility } from '../chat/chatVisibility'
import { jotBullet, jotNoteText, jotPlace, jotTitle } from '../../../core/src/jotText'
import { settings } from '../settings'
import type { Ledger } from '../../../core/src/aiLines/spans'
import type { TreeEntry } from '../../../core/src/graph'
import type { Row, SourceSpec } from '../../../core/src/bases/types'
import { parseFrontmatter } from '../../../core/src/frontmatter'
import { fakeProviders, type FakeProvider } from './_fakeProviders'
import { createFakeLinks, type FakeLinksSeed } from './_fakeLinks'
import {
    editPdfHighlights,
    migrateSidecarHighlights,
    readStoredPdfHighlights,
    type HighlightIO,
    type PdfHighlightEdits,
} from '../../../core/src/pdfHighlightStore'
import {
    setBaseConfigKey,
    deleteBaseConfigKey,
} from '../../../core/src/bases/baseFile'
import {
    start as startServerVersion,
    serverVersion,
    type StartDeps,
} from '../serverVersion'
import { sampleDaemonSnapshot, sampleActivity, sampleRuns, SAMPLE_LEFT, SAMPLE_REDO_LEFT } from './_daemonFixtures'
import { CRON_TEMPLATES, cronFileText, type CronTemplate } from '../../../core/src/cronTemplates'
import type { DaemonSnapshot } from '../../../core/src/daemonGraph'
import type { RunView } from '../../../core/src/daemonRuns/types'
import type { DaemonPage } from '../../../core/src/daemonPages'
import type { ActivityEvent } from '../../../core/src/daemonActivity'
import { STORYBOOK_THEMES_FEED } from './_awkwardTheme'
import { SAVED_ERRORS } from '../feedback/_feedbackFixtures'
import type { FeedbackError, FeedbackPayload } from '../../../core/src/feedbackContract'

/** The default opencode provider catalog a story gets: 2 connected, 12 available (api-key and
 *  OAuth methods mixed; one OAuth provider uses a paste-the-code method, the rest sign in
 *  automatically). Sorted by name, like the real `GET /opencode/providers`. */
export function sampleOpencodeProviders(): OpencodeProviderList {
    const api = [{ type: 'api' as const, label: 'API key' }]
    const auto = [{ type: 'oauth' as const, label: 'Browser sign-in' }]
    const code = [{ type: 'oauth' as const, label: 'Paste the code' }]
    return {
        connected: [
            { id: 'anthropic', name: 'anthropic', kind: 'oauth' },
            { id: 'opencode', name: 'opencode zen', kind: 'api' },
        ],
        available: [
            { id: 'azure', name: 'azure', methods: api },
            { id: 'cerebras', name: 'cerebras', methods: api },
            { id: 'deepseek', name: 'deepseek', methods: api },
            { id: 'fireworks', name: 'fireworks ai', methods: api },
            { id: 'github-copilot', name: 'github copilot', methods: auto },
            { id: 'google', name: 'google', methods: api },
            { id: 'groq', name: 'groq', methods: api },
            { id: 'huggingface', name: 'hugging face', methods: api },
            { id: 'mistral', name: 'mistral', methods: api },
            { id: 'openai', name: 'openai', methods: [...auto, ...api] },
            { id: 'openrouter', name: 'openrouter', methods: code },
            { id: 'xai', name: 'xai', methods: api },
        ],
    }
}

/** The local rows a story seeds beside `sampleOpencodeProviders()`: the user's two servers opencode
 *  finds itself plus one saved server (the removable one). */
export function sampleOpencodeLocal(): Pick<OpencodeProviderList, 'local' | 'saved'> {
    return {
        local: [
            { id: 'lmstudio', name: 'lm studio', url: '127.0.0.1:1234', models: 5, source: 'opencode' },
            { id: 'ollama', name: 'ollama', url: '127.0.0.1:11434', models: 2, source: 'opencode' },
            { id: 'local-lm-studio', name: 'lm studio', url: '192.168.1.20:1234', models: 3, source: 'saved' },
        ],
        saved: [{ id: 'local-lm-studio', name: 'lm studio', url: 'http://192.168.1.20:1234' }],
    }
}

export interface FakeTransportSeed {
    /** The `/agents/provider` routes: the ai providers on this pretend computer. Defaults to FAKE_PROVIDERS. */
    providers?: Record<string, FakeProvider>
    /** GET /mods and POST /mods/switch: the mods page's rows. Defaults to MODS_FIXTURE. Copied once, so a switch sticks. */
    mods?: ModListEntry[]
    /** GET /feedback/errors — the device's saved errors a feedback report can attach. Defaults to
     *  `SAVED_ERRORS`; `[]` poses a device with none. */
    feedbackErrors?: FeedbackError[]
    /** GET /chat/sessions and POST /chat/search — the chat history panel's past conversations,
     *  each with the frames a search reads. Unseeded: no
     *  past conversations, an empty list rather than a throw, because "nothing yet" is exactly what
     *  the real server answers for a fresh vault. */
    chatHistory?: { session: ChatSessionInfo; frames: ChatFrame[] }[]
    /** GET/POST /chat/visibility — the vault-wide level a chat with no `ownVisibility` of its own
     *  inherits. Defaults to `all`. The state is real: POSTs change what the next GET /chat/sessions
     *  returns, and POST /chat/delete removes rows. */
    chatVisibilityDefault?: ChatVisibility
    /** GET /opencode/providers (and the state the three `/opencode/*` writes mutate — a
     *  successful connect moves the provider from `available` to `connected`, so a refetch
     *  shows it). Defaults to `sampleOpencodeProviders()`. */
    opencodeProviders?: OpencodeProviderList
    /** `'loading'`: GET /opencode/providers never resolves (the popover's checking state).
     *  `'missing'`: every `/opencode/*` route answers 409 `opencode-missing`, like a machine
     *  with no opencode binary. */
    opencodeMode?: 'loading' | 'missing'
    /** Vault-relative path -> file contents. Drives GET/PUT /file and the default /tree. */
    files?: Record<string, string>
    /** Which lines of a note ai wrote, by its path. */
    aiLines?: Record<string, Ledger>
    /** Vault-relative path -> raw bytes (a PDF). POST /pdf/highlights and /pdf/highlights/migrate
     *  rewrite these with the core functions, so a story's PDF gains the annotation it adds. */
    binaries?: Record<string, Uint8Array>
    /** GET /daemon/status — components that gate on the daemon being enabled read this on mount. */
    daemonStatus?: unknown
    /** GET /daemon/pages — the inbox. */
    daemonPages?: unknown
    /** GET /daemon/snapshot — the daemon's crons + background services + liveness. */
    daemonSnapshot?: unknown
    /** GET /daemon/logs — the log page's activity log. */
    daemonLogs?: unknown
    /** GET /daemon/run — a run's changes by id; the undo/redo routes flip `undoneAt` on them. */
    daemonRuns?: Record<string, RunView>
    /** GET /graph — Backlinks and anything deriving from the vault graph. */
    graph?: unknown
    /** GET /update/status — the update banner. */
    updateStatus?: unknown
    /** Overrides the /tree response derived from `files` (one flat file entry per key). */
    tree?: TreeEntry[]
    /** POST /rows (api.resolveRows): a fixed Row[] for every spec, or a resolver keyed by spec. */
    rows?: Row[] | ((spec: SourceSpec) => Row[])
    /** `api.assetUrl(path)` per vault path, so a story's vault image (a card cover drawn from
     *  `file.path`) loads a real src; an unmapped path is returned as-is. */
    assets?: Record<string, string>
    /** Called on every `uploadAsset(targetPath, bytes)` instead of throwing, so a story can
     *  CAPTURE what an upload flow (e.g. a file-tree OS drop) tried to write without a real
     *  backend. Return the path actually written (defaults to `targetPath`, matching the real
     *  transport's de-collision-free happy path) — a story asserting a rename/collision can
     *  return something else. Omitting it keeps the previous behaviour (throws), so every
     *  existing caller is unaffected. */
    onUpload?: (targetPath: string, bytes: ArrayBuffer) => string | void
    /** The other notes a POST /move says it rewrote (`notes`) and could not (`left`). Unseeded: none. */
    movedLinks?: (from: string, to: string) => MovedLinks
    /** Behave like the real server's `mutatingHandler`: every mutating POST bumps the server
     *  version (driving `serverVersion` through its `StartDeps` seam, see
     *  `armFakeServerVersion`) AFTER the write lands, and `/rows` hands back a fresh copy of the
     *  rows (as JSON over the wire would) instead of the seed's own objects. Without the bump,
     *  BaseView's `rowCache.isFresh(key, serverVersion())` stays true forever in Storybook, so a
     *  view's `onChange` refetch resolves from cache and a write never shows. Off by default —
     *  every existing caller keeps its fixed version and shared Row references. */
    versioned?: boolean
    /** POST /import/anki (api.importAnki): what an import answers; throw for a refusal. */
    ankiImport?: (req: {
        file: string
        into?: string
        dryRun?: boolean
    }) => AnkiImportResult | Promise<AnkiImportResult>
    /** The `links` source over `files` and the `/links/*` routes (accept edits the seeded note,
     *  undo restores it). Resolves `/rows` for a `links` spec (or any spec, when seeded). */
    links?: FakeLinksSeed
}

// ---- a shared, bumpable server version for `versioned` transports ----------------------
//
// ONE module-level version + captured poll callback, shared by every versioned transport.
// `serverVersion.start()` is idempotent per page (`if (started) return dispose`) and Storybook's
// preview iframe keeps module state across story switches, so a start made while another story
// still owns it is a silent no-op — `setIntervalFn` never runs, the poll is never captured, and
// every bump does nothing. `armFakeServerVersion` detects that and takes the stream over
// (dispose the current owner, start again with these deps), so the capture is guaranteed.

let fakeVersion = 1
let fakePoll: (() => unknown) | undefined
let disposeFake: (() => void) | undefined

const fakeVersionDeps: Partial<StartDeps> = {
    eventSourceFactory: () => {
        throw new Error('no SSE in storybook')
    },
    fetchVersion: async () => ({ version: fakeVersion }),
    setIntervalFn: fn => {
        fakePoll = fn
        return 0 as unknown as ReturnType<typeof setInterval>
    },
    clearIntervalFn: () => {},
    setTimeoutFn: (fn, ms) =>
        setTimeout(fn, ms) as unknown as ReturnType<typeof setTimeout>,
    clearTimeoutFn: h => clearTimeout(h as unknown as number),
}

/** (Re)start `serverVersion` on the fake poll. Called by every `versioned` transport. */
function armFakeServerVersion(): void {
    fakePoll = undefined
    const dispose = startServerVersion(fakeVersionDeps)
    if (fakePoll) {
        disposeFake = dispose
        return
    }
    // Someone else already started it — take it over.
    dispose()
    disposeFake = startServerVersion(fakeVersionDeps)
}

/** True once a `versioned` transport has captured the poll — a story's play() asserts this so
 *  it cannot pass vacuously against a bump that silently went nowhere. */
let sentFeedback: FeedbackPayload | null = null

/** The last payload a story sent through POST /feedback, so a play function can check what a
 *  send carried (the attached errors above all). */
export function fakeSentFeedback(): FeedbackPayload | null {
    return sentFeedback
}

export function fakeServerVersionArmed(): boolean {
    return fakePoll !== undefined
}

/** Release the fake `serverVersion` ownership `armFakeServerVersion` took — call from an
 *  `onCleanup` in any story that arms it (e.g. a gallery mounting many `versioned` tiles), so
 *  the NEXT story's own `startServerVersion` call is not a silent no-op against an owner that
 *  never let go. Without this, `started` stays true in the preview iframe past this story's
 *  unmount and the next versioned story's poll is never captured. */
export function disarmFakeServerVersion(): void {
    disposeFake?.()
    disposeFake = undefined
    fakePoll = undefined
}

/** What `mutatingHandler` does after a write: advance the version and deliver it. Always past
 *  the current `serverVersion()` — the poll only fires a change for a HIGHER version, and
 *  another story may have left it anywhere. */
export async function bumpFakeServerVersion(): Promise<void> {
    fakeVersion = Math.max(fakeVersion, serverVersion()) + 1
    await fakePoll?.()
}

/** Mirrors core/src/taskCreate.ts's resolveTaskFilePath (the server-side resolution a real
 *  `POST /tasks/create` does): strip `[[`/`]]`, an EXACT match on the ref among the seeded
 *  paths wins (with or without a trailing `.md`), else a basename match, else `${ref}.md`
 *  names a brand-new note — same as a wikilink to a nonexistent note everywhere else.
 *  Deliberately simpler than core's `pickByBase`/`preferId` tie-break — a story seeding two
 *  notes with the same basename would resolve differently here; `core/test/taskCreate.test.ts`
 *  owns that case. */
function resolveTaskFilePath(ref: string, paths: Iterable<string>): string {
    const bare = ref.replace(/^\[\[/, '').replace(/\]\]$/, '').trim()
    const withoutExt = bare.endsWith('.md') ? bare.slice(0, -3) : bare
    const ids = [...paths].map(p => (p.endsWith('.md') ? p.slice(0, -3) : p))
    if (ids.includes(withoutExt)) return `${withoutExt}.md`
    const base = withoutExt.split('/').pop()
    const byBase = ids.find(id => id.split('/').pop() === base)
    if (byBase !== undefined) return `${byBase}.md`
    return `${withoutExt}.md`
}

/** What a story can pose besides the snapshot: the inbox's pages, the activity log, and a daemon whose
 *  pages, snapshot and log cannot be read until the next reset. */
export type FakeDaemonPose = { pages?: DaemonPage[]; logs?: ActivityEvent[]; failReads?: boolean }

/** Puts the daemon pages' live state (crons, services, inbox, log, runs) back to its seed,
 *  optionally posing a different snapshot, inbox or log. A story that changes it calls this first,
 *  so it starts the same however many stories ran before it in one session. */
export function resetFakeDaemon(snapshot?: unknown, pose?: FakeDaemonPose): void {
    lastDaemonReset(snapshot, pose)
}
let lastDaemonReset: (snapshot?: unknown, pose?: FakeDaemonPose) => void = () => {}

function splitPath(pathAndQuery: string): {
    pathname: string
    params: URLSearchParams
} {
    const qIdx = pathAndQuery.indexOf('?')
    if (qIdx === -1)
        return { pathname: pathAndQuery, params: new URLSearchParams() }
    return {
        pathname: pathAndQuery.slice(0, qIdx),
        params: new URLSearchParams(pathAndQuery.slice(qIdx + 1)),
    }
}

/** Every `Row` object `/rows` has ever handed back, indexed by `file.path` (note rows) and by
 *  a synthetic `path::index` key (own-rows/stored rows, which share one path across many rows).
 *  `resolveRows` returns whatever array/object the seed's rows source already holds — the SAME
 *  Row references every time a given spec resolves — so mutating a row's `.note` in place here
 *  is enough to make a write "stick": the next `/rows` call returns the same, now-mutated,
 *  objects. This is what lets a hand-authored fixture array (`const PLACE_ROWS: Row[] = [...]`)
 *  serve as a gallery/story's REAL mutable row store with no separate store abstraction. */
function indexRow(index: Map<string, Row>, row: Row): void {
    index.set(row.file.path, row)
    if (row.index !== undefined)
        index.set(`${row.file.path}::${row.index}`, row)
}

/** Build an in-memory Transport over a plain `Map<path, contents>`. Call `setTransport
 *  (fakeTransport(...))` (app/src/api.ts) before rendering a component that calls `api.*` —
 *  e.g. in a story's `render`, or a decorator shared by every story in a file. */
/** Mirrors core/src/chat.ts's scope filter: `user` = everything not minted by the daemon. */
function inChatScope(s: ChatSessionInfo, scope: ChatScope): boolean {
    if (scope === 'all') return true
    return scope === 'daemon' ? s.origin === 'daemon' : s.origin !== 'daemon'
}

/** POST /chat/search over seeded history: a case-insensitive substring match on the title and
 *  every user/assistant text frame, with a snippet cut around the first body match. */
function searchChatHistory(
    history: { session: ChatSessionInfo; frames: ChatFrame[] }[],
    query: string,
    scope: ChatScope,
): ChatSearchHit[] {
    const q = query.trim().toLowerCase()
    if (!q) return []
    const hits: ChatSearchHit[] = []
    for (const { session, frames } of history) {
        if (!inChatScope(session, scope)) continue
        const body = frames
            .map(f =>
                f.type === 'user-message' || f.type === 'assistant-text'
                    ? f.text
                    : '',
            )
            .join(' ')
            .replace(/\s+/g, ' ')
        const inTitle = session.summary.toLowerCase().includes(q)
        const at = body.toLowerCase().indexOf(q)
        if (!inTitle && at < 0) continue
        const from = Math.max(0, at - 40)
        const snippet =
            at < 0
                ? body.slice(0, 120)
                : `${from > 0 ? '…' : ''}${body.slice(from, at + 120)}${at + 120 < body.length ? '…' : ''}`
        hits.push({ ...session, snippet, inTitle })
    }
    return hits
}

/** The small epub every story's `GET /epub/info` answers with: five chapters, the third untitled. */
export const EPUB_FIXTURE = {
    title: 'Walden',
    chapters: [
        { index: 1, title: 'Economy' },
        { index: 2, title: 'Where I Lived' },
        { index: 3, title: '' },
        { index: 4, title: 'Sounds' },
        { index: 5, title: 'Solitude' },
    ],
}

/** The fixture epub's one figure, drawn once as a PNG data URL (`GET /epub/resource`'s stand-in). */
let figure: string | undefined
function epubFigureUrl(): string {
    if (figure) return figure
    const c = document.createElement('canvas')
    c.width = 640
    c.height = 360
    const g = c.getContext('2d')!
    const grad = g.createLinearGradient(0, 0, 640, 360)
    grad.addColorStop(0, '#3a6ea5')
    grad.addColorStop(1, '#c9d6df')
    g.fillStyle = grad
    g.fillRect(0, 0, 640, 360)
    g.fillStyle = '#ffffff'
    g.fillRect(40, 240, 560, 6)
    return (figure = c.toDataURL('image/png'))
}

export function fakeTransport(seed: FakeTransportSeed = {}): Transport {
    // The chat history is MUTABLE here (a delete removes rows, a visibility write changes the next
    // list), so it is copied out of the seed once.
    const chatRows = (seed.chatHistory ?? []).map(h => ({
        session: { ...h.session },
        frames: h.frames,
    }))
    const providers = fakeProviders(seed.providers)
    const modRows = (seed.mods ?? MODS_FIXTURE).map(m => ({ ...m }))
    const chatTrash = new Map<string, (typeof chatRows)[number]>()
    let chatDefault: ChatVisibility = seed.chatVisibilityDefault ?? 'all'
    /** A session as GET /chat/sessions sends it: the resolved `visibility` plus its own entry. */
    const wireSession = (s: ChatSessionInfo): ChatSessionInfo => ({
        ...s,
        visibility: resolveVisibility(s.ownVisibility, chatDefault),
    })
    const files = new Map<string, string>(Object.entries(seed.files ?? {}))
    // The daemon pages' live state: adding a template appends a cron, run/off/delete change the
    // cron or service, archive and log delete remove their row, and a put back flips its run, so a
    // story's buttons really change what the page shows.
    let snapState: DaemonSnapshot | undefined
    const liveSnapshot = (): DaemonSnapshot =>
        (snapState ??= structuredClone(
            (seed.daemonSnapshot ?? sampleDaemonSnapshot()) as DaemonSnapshot,
        ))
    const putTemplateCron = (t: CronTemplate): void => {
        const snap = liveSnapshot()
        if (snap.crons.some(c => c.file === t.id)) return
        snap.crons.push({
            name: t.name,
            file: t.id,
            schedule: t.frontmatter.schedule ?? '',
            on: t.frontmatter.on === 'file-change' ? 'file-change' : 'schedule',
            watch: t.frontmatter.watch ?? null,
            ...(t.frontmatter.reactTo ? { reactTo: t.frontmatter.reactTo.split(', ') } : {}),
            enabled: true,
            lastFired: null,
            running: false,
            startedAt: null,
        })
    }
    const seedRuns = () => new Map<string, RunView>(Object.entries(structuredClone(seed.daemonRuns ?? sampleRuns())))
    let runs = seedRuns()
    let pagesState: DaemonPage[] | undefined
    const livePages = (): DaemonPage[] =>
        (pagesState ??= structuredClone(
            (seed.daemonPages ?? []) as DaemonPage[],
        ))
    let logState: ActivityEvent[] | undefined
    const liveLog = (): ActivityEvent[] =>
        (logState ??= structuredClone(
            (seed.daemonLogs ?? sampleActivity()) as ActivityEvent[],
        ))
    let failReads = false
    lastDaemonReset = (snapshot, pose) => {
        snapState = snapshot ? structuredClone(snapshot as DaemonSnapshot) : undefined
        pagesState = pose?.pages ? structuredClone(pose.pages) : undefined
        logState = pose?.logs ? structuredClone(pose.logs) : undefined
        runs = seedRuns()
        failReads = pose?.failReads ?? false
    }
    const transcribed = new Set<string>()
    const binaries = new Map<string, Uint8Array>(
        Object.entries(seed.binaries ?? {}),
    )
    /** The store's IO over the in-memory maps — the same code the server and the iPad run. */
    const highlightIO: HighlightIO = {
        readBinary: async rel => binaries.get(rel) ?? null,
        writeBinary: async (rel, bytes) => {
            binaries.set(rel, bytes)
        },
        readText: async rel => files.get(rel) ?? null,
        writeText: async (rel, text) => {
            files.set(rel, text)
        },
    }
    const tree =
        seed.tree ??
        [...files.keys()].map((path): TreeEntry => ({ path, kind: 'file' }))
    const themeInTree = (path: string, theme: string | undefined) => {
        const at = tree.findIndex(e => e.path === path)
        if (at >= 0) tree[at] = { ...tree[at]!, theme }
    }
    /** The icon a row wears: a file's `icon` property, a folder's own setting. */
    const iconInTree = (path: string, icon: string | undefined) => {
        const at = tree.findIndex(e => e.path === path)
        if (at >= 0) tree[at] = { ...tree[at]!, icon }
    }
    const trash = new Map<string, string>()
    const seedRows = seed.rows
    const rowsSource: (spec: SourceSpec) => Row[] =
        typeof seedRows === 'function' ? seedRows : () => seedRows ?? []
    // Every row `/rows` has ever resolved, so a later `/row/update`/`/set-properties`/
    // `/set-property`/`/delete-property` can find the SAME Row object and mutate it in place —
    // see `indexRow` above for why that's what makes state stick across a refetch.
    const rowIndex = new Map<string, Row>()
    // An ARRAY seed is known up front, so index it now: a component handed those same rows
    // directly (a MapView story renders `sampleViewResult(rows)` with no `/rows` call of its own)
    // can still write into them and see the write on its next re-render.
    if (Array.isArray(seedRows))
        for (const row of seedRows) indexRow(rowIndex, row)
    // Every row ARRAY the seed has handed out (the array seed up front, each resolver result as it
    // is first seen) — where a CREATED row has to go for the next read to include it. A new note
    // joins every array already holding a note in its folder (the shape of a folder-scoped base,
    // which is what a `from:` source resolves to in practice); an appended stored row joins the
    // array holding its base file's other stored rows.
    const knownArrays = new Set<Row[]>()
    const createdNotes: Row[] = []
    const adopt = (arr: Row[], row: Row): void => {
        if (arr.includes(row)) return
        if (
            !arr.some(
                r => r.index === undefined && r.file.folder === row.file.folder,
            )
        )
            return
        if (arr.some(r => r.file.path === row.file.path)) return
        arr.push(row)
    }
    const noteFromText = (path: string, text: string): Row | undefined => {
        if (!path.endsWith('.md')) return undefined
        const name = path.split('/').pop()!.replace(/\.md$/, '')
        const folder = path.includes('/')
            ? path.slice(0, path.lastIndexOf('/'))
            : ''
        return {
            file: {
                name,
                basename: name,
                path,
                folder,
                ext: 'md',
                size: text.length,
                ctime: 0,
                mtime: 0,
                tags: [],
                links: [],
            },
            note: parseFrontmatter(text).data as Record<string, unknown>,
            formula: {},
        }
    }
    /** A write that CREATES a note (nothing indexed at that path yet) makes it a row, the way the
     *  real server's next `/rows` would find the new file. */
    const noteCreated = (path: string, text: string): void => {
        if (rowIndex.has(path)) return
        const row = noteFromText(path, text)
        if (!row) return
        indexRow(rowIndex, row)
        createdNotes.push(row)
        for (const arr of knownArrays) adopt(arr, row)
    }
    if (Array.isArray(seedRows)) knownArrays.add(seedRows)
    const fakeLinks = seed.links ? createFakeLinks(files, seed.links) : undefined
    const resolveRows = (spec: SourceSpec): Row[] => {
        if (fakeLinks) return fakeLinks.rows()
        const rows = rowsSource(spec)
        if (!knownArrays.has(rows)) {
            knownArrays.add(rows)
            for (const row of createdNotes) adopt(rows, row)
        }
        for (const row of rows) indexRow(rowIndex, row)
        // A versioned transport answers like the wire: a fresh copy, so a refetch after a write
        // is a NEW array Solid sees change, while the index above keeps the seed objects the
        // writes mutate.
        return seed.versioned
            ? (JSON.parse(JSON.stringify(rows)) as Row[])
            : rows
    }
    if (seed.versioned) armFakeServerVersion()
    // The opencode provider catalog, copied so a connect in one story never leaks into the next.
    const opencode = structuredClone(
        seed.opencodeProviders ?? sampleOpencodeProviders(),
    )
    const opencodeFail = (error: string, message: string): never => {
        throw new Error(JSON.stringify({ error, message }))
    }
    const opencodeGuard = (): void => {
        if (seed.opencodeMode === 'missing')
            opencodeFail(
                'opencode-missing',
                'opencode is not installed — install it, then reopen this panel.',
            )
    }
    /** Mirrors a successful connect: the provider leaves `available` for `connected`. */
    const opencodeConnect = (id: string, kind: 'api' | 'oauth'): void => {
        const i = opencode.available.findIndex(p => p.id === id)
        if (i === -1) return opencodeFail('bad-request', `unknown provider ${id}`)
        const [p] = opencode.available.splice(i, 1)
        opencode.connected.push({ id: p.id, name: p.name, kind })
    }
    const bump = async (pathname: string) => {
        if (seed.versioned && pathname !== '/rows')
            await bumpFakeServerVersion()
    }

    /** Every plain-`post` route; `post` below runs this, then bumps the version for a
     *  versioned transport — AFTER the write, so the refetch the bump triggers reads it. */
    const handlePost = async (
        pathname: string,
        body: unknown,
    ): Promise<Response> => {
        // POST /chat/visibility: `{ default }` sets the vault-wide level; `{ sessionId, level }` sets
        // one chat's own entry (`level: null` clears it so the chat inherits the default again).
        if (pathname === '/chat/visibility') {
            const b = body as {
                default?: ChatVisibility
                sessionId?: string
                level?: ChatVisibility | null
            }
            if (b.default) chatDefault = b.default
            else {
                const row = chatRows.find(
                    h => h.session.sessionId === b.sessionId,
                )
                if (!row) return new Response('no such chat', { status: 404 })
                row.session.ownVisibility = b.level ?? undefined
            }
            return new Response('ok')
        }
        if (pathname === '/daemon/cron/delete') {
            const { name } = body as { name: string }
            const snap = liveSnapshot()
            const i = snap.crons.findIndex(c => c.name === name)
            if (i < 0) return new Response('no such cron', { status: 404 })
            const [gone] = snap.crons.splice(i, 1)
            files.delete(`.daemon/crons/${gone!.file}.md`)
            return new Response('ok')
        }
        if (pathname === '/daemon/cron/toggle' || pathname === '/daemon/cron/run') {
            const { name, enabled } = body as { name: string; enabled?: boolean }
            const cron = liveSnapshot().crons.find(c => c.name === name)
            if (!cron) return new Response('no such cron', { status: 404 })
            if (pathname.endsWith('/run')) {
                cron.running = true
                cron.startedAt = new Date().toISOString()
            } else cron.enabled = enabled!
            return new Response('ok')
        }
        if (pathname === '/daemon/process/toggle') {
            const { name, enabled } = body as { name: string; enabled: boolean }
            const service = liveSnapshot().processes.find(p => p.name === name)
            if (!service) return new Response('no such service', { status: 404 })
            service.enabled = enabled
            return new Response('ok')
        }
        if (pathname === '/daemon/process/delete') {
            const { name } = body as { name: string }
            const snap = liveSnapshot()
            const i = snap.processes.findIndex(p => p.name === name)
            if (i < 0) return new Response('no such service', { status: 404 })
            snap.processes.splice(i, 1)
            return new Response('ok')
        }
        if (pathname === '/daemon/pages/archive') {
            const { path } = body as { path: string }
            pagesState = livePages().filter(p => p.path !== path)
            return new Response('ok')
        }
        if (pathname === '/daemon/logs/restore') {
            const { line } = body as { line: string }
            logState = [...liveLog(), JSON.parse(line) as ActivityEvent].sort(
                (a, b) => b.ts.localeCompare(a.ts),
            )
            return new Response('ok')
        }
        if (pathname === '/rows') {
            const { spec } = body as { spec: SourceSpec }
            return new Response(JSON.stringify(resolveRows(spec)), {
                headers: { 'Content-Type': 'application/json' },
            })
        }
        // Own-rows write-back (kanban drag, task status, a map pin on an inline row): the
        // real server addresses the row by `index` within `file`; here that's the same
        // `path::index` key `indexRow` registered the last time `/rows` resolved it.
        if (pathname === '/row/update') {
            const { file, index, note } = body as {
                file: string
                index: number | null
                note: Record<string, unknown>
            }
            if (index === null) {
                // Append (api.rowCreate): the real server upserts a new row at the END of the
                // file's own table, so its index is one past the last stored row.
                for (const arr of knownArrays) {
                    const siblings = arr.filter(
                        r => r.file.path === file && r.index !== undefined,
                    )
                    if (!siblings.length) continue
                    const created: Row = {
                        file: { ...siblings[0].file },
                        note,
                        formula: {},
                        index: Math.max(...siblings.map(r => r.index!)) + 1,
                    }
                    arr.push(created)
                    indexRow(rowIndex, created)
                    break
                }
                return new Response('ok')
            }
            const row = rowIndex.get(`${file}::${index}`)
            if (row) row.note = note
            return new Response('ok')
        }
        // The batch form (a kanban drop): the rows of a seeded base file, else those `/rows` resolved.
        if (pathname === '/rows/update') {
            const { file, updates } = body as { file: string; updates: Parameters<typeof upsertRows>[2] }
            const text = files.get(file)
            if (text !== undefined) files.set(file, upsertRows(text, { name: file, path: file }, updates))
            for (const { index, note } of updates) {
                const row = rowIndex.get(`${file}::${index}`)
                if (row) row.note = note
            }
            return new Response('ok')
        }
        // A rename (a row editor's title field on a note row): the SAME Row object moves, so every
        // array holding it reads the new name on its next resolve.
        if (pathname === '/restore') {
            const { trashPath, to } = body as { trashPath: string; to: string }
            const raw = trash.get(trashPath)
            if (raw !== undefined && trash.delete(trashPath)) {
                files.set(to, raw)
                tree.push({ path: to, kind: 'file' })
            }
            return new Response('ok')
        }
        if (pathname === '/move') {
            const { from, to } = body as { from: string; to: string }
            const raw = files.get(from)
            if (raw !== undefined) {
                files.delete(from)
                files.set(to, raw)
            }
            const row = rowIndex.get(from)
            if (row) {
                const name = to.split('/').pop()!.replace(/\.md$/, '')
                row.file = { ...row.file, path: to, name, basename: name }
                rowIndex.delete(from)
                indexRow(rowIndex, row)
            }
            return Response.json({ ok: true, links: seed.movedLinks?.(from, to) ?? { notes: [], left: [] } })
        }
        // Batch property writes (kanban multi-card reorder, a map pin's lat+lng in one
        // request): each write targets a NOTE row by its file path.
        if (pathname === '/set-properties') {
            const { writes } = body as {
                writes: Array<{ path: string; key: string; value: unknown }>
            }
            const skipped = new Set<string>()
            for (const w of writes) {
                const raw = files.get(w.path)
                if (raw === undefined && !rowIndex.has(w.path))
                    skipped.add(w.path)
                if (raw !== undefined)
                    files.set(w.path, setBaseConfigKey(w.path, raw, w.key, w.value))
                const row = rowIndex.get(w.path)
                if (row) row.note[w.key] = w.value
            }
            return Response.json({ skipped: [...skipped] })
        }
        // Mirror the real server: a base's view keys live at the TOP LEVEL of its frontmatter
        // (`flattenBaseViews` first rewrites a legacy `views:` list into that flat form), so a
        // property write edits the SEEDED FILE TEXT, not only a row. Without this,
        // `armFakeServerVersion`'s bump still fires but the next `/file` read (BaseView's doc
        // refetch) hands back the same unedited text, so a gallery tile's kanban column
        // rename/delete looks acked but never shows.
        if (pathname === '/set-property') {
            const {
                path: p,
                key,
                value,
            } = body as {
                path: string
                key: string
                value: unknown
            }
            const raw = files.get(p)
            if (raw !== undefined) files.set(p, setBaseConfigKey(p, raw, key, value))
            const row = rowIndex.get(p)
            if (row) row.note[key] = value
            if (key === 'theme') themeInTree(p, String(value))
            if (key === 'icon') iconInTree(p, String(value))
            return new Response('ok')
        }
        if (pathname === '/file-theme') return new Response('ok')
        if (pathname === '/folder-icon') {
            const { path: p, icon } = body as { path: string; icon: string }
            iconInTree(p, icon || undefined)
            return new Response('ok')
        }
        if (pathname === '/delete-property') {
            const { path: p, key } = body as { path: string; key: string }
            const raw = files.get(p)
            if (raw !== undefined) files.set(p, deleteBaseConfigKey(p, raw, key))
            const row = rowIndex.get(p)
            if (row) delete row.note[key]
            if (key === 'theme') themeInTree(p, undefined)
            if (key === 'icon') iconInTree(p, undefined)
            return new Response('ok')
        }
        return new Response('ok')
    }

    const transport: Transport = {
        getJson: async <T>(path: string): Promise<T> => {
            const { pathname, params } = splitPath(path)
            if (pathname === '/tree') return [...tree] as unknown as T
            if (pathname === '/transcript')
                return { pages: [] } as unknown as T
            if (pathname === '/epub/info') return EPUB_FIXTURE as unknown as T
            if (pathname === '/feedback/errors')
                return { errors: seed.feedbackErrors ?? SAVED_ERRORS } as unknown as T
            if (pathname === '/version')
                return {
                    version: seed.versioned ? fakeVersion : 1,
                } as unknown as T
            // Read-only status/graph routes that components hit on mount. Without these a story renders
            // its error state instead of the component — InboxPageView did exactly that, failing on
            // `unhandled GET /daemon/status`. `seed` overrides win so a story can pose a specific state
            // (daemon off, an update available) rather than always the happy path.
            if (pathname === '/daemon/status') {
                return (seed.daemonStatus ?? {
                    enabled: true,
                    running: true,
                    crons: [],
                    processes: [],
                    // Present because the REAL response carries them and consumers read them. Omitting them
                    // made the default fixture a shape the server never sends, which is how
                    // InboxPageView's undefined-vs-null bug stayed invisible.
                    owner: null,
                    thisDeviceId: 'story-device',
                }) as unknown as T
            }
            if (pathname === '/mods')
                return modRows.map(m => ({ ...m })).sort((a, b) => a.id.localeCompare(b.id)) as unknown as T
            if (pathname === '/mods/notes') return [] as unknown as T
            if (pathname === '/mods/note') return { hidden: false, text: '' } as unknown as T
            if (failReads && ['/daemon/pages', '/daemon/snapshot', '/daemon/logs'].includes(pathname))
                throw new Error('the daemon cannot be read')
            if (pathname === '/daemon/pages')
                return structuredClone(livePages()) as unknown as T
            if (pathname === '/daemon/snapshot')
                return structuredClone(liveSnapshot()) as unknown as T
            if (pathname === '/daemon/run') {
                const run = runs.get(params.get('id') ?? '')
                // The real transport throws the server's text for a 404.
                if (!run) throw new Error('no such run')
                return structuredClone(run) as unknown as T
            }
            if (pathname === '/daemon/logs')
                return structuredClone(liveLog()) as unknown as T
            if (pathname === '/themes') return STORYBOOK_THEMES_FEED as unknown as T
            if (pathname === '/graph') {
                return (seed.graph ?? { nodes: [], edges: [] }) as unknown as T
            }
            if (pathname === '/chat/sessions') {
                const scope = (params.get('scope') ?? 'user') as ChatScope
                const sessions = chatRows
                    .map(h => wireSession(h.session))
                    .filter(x => inChatScope(x, scope))
                return { sessions } as unknown as T
            }
            if (pathname === '/chat/visibility')
                return { default: chatDefault } as unknown as T
            if (pathname === '/update/progress')
                return { phase: 'idle' } as unknown as T
            if (pathname === '/update/status') {
                return (seed.updateStatus ?? {
                    current: '0.0.0',
                    latest: '0.0.0',
                    behind: 0,
                }) as unknown as T
            }
            if (pathname === '/opencode/providers') {
                // Never settles: the popover's "checking providers…" state, with no timer.
                if (seed.opencodeMode === 'loading')
                    return new Promise<T>(() => {})
                opencodeGuard()
                return structuredClone(opencode) as unknown as T
            }
            // An embedded ```query block (BaseView's hostMeta resource) fetches the HOST note's
            // own frontmatter to expose it as `this.*` in filters — real GET /meta parses it off
            // the note's own text (core/src/server.ts), so this mirrors that off the seeded file
            // rather than faking a shape: a missing path parses as `""`, same as a new/unsaved note.
            if (pathname === '/meta') {
                const p = params.get('path') ?? ''
                return parseFrontmatter(files.get(p) ?? '').data as unknown as T
            }
            if (pathname === '/pdf/highlights') {
                const read = await readStoredPdfHighlights(
                    highlightIO,
                    params.get('path') ?? '',
                )
                if (!read) throw new Error('pdf not found')
                return read as unknown as T
            }
            if (pathname === '/ai-lines') return { ledger: seed.aiLines?.[params.get('path') ?? ''] ?? null } as T
            const provider = providers.get(pathname, params)
            if (provider) return provider as unknown as T
            // Deliberately THROWS rather than returning empty: a silent {} lets a component render a
            // blank shell that looks like a passing story. A loud failure names the missing route.
            throw new Error(`fakeTransport: unhandled GET ${path}`)
        },
        getText: async (path: string): Promise<string> => {
            const { pathname, params } = splitPath(path)
            if (pathname === '/file')
                return files.get(params.get('path') ?? '') ?? ''
            throw new Error(`fakeTransport: unhandled GET(text) ${path}`)
        },
        post: async (path: string, body: unknown): Promise<Response> => {
            const { pathname } = splitPath(path)
            if (!seed.versioned) return handlePost(pathname, body)
            const res = await handlePost(pathname, body)
            await bump(pathname)
            return res
        },
        put: async (path: string, body: unknown): Promise<Response> => {
            const { pathname } = splitPath(path)
            if (pathname === '/file') {
                const { path: p, contents } = body as {
                    path: string
                    contents: string
                }
                const isNew = !files.has(p)
                files.set(p, contents)
                if (isNew) noteCreated(p, contents)
                if (isNew && !seed.tree) tree.push({ path: p, kind: 'file' })
                // A removed template's undo writes its cron file back.
                const t = CRON_TEMPLATES.find(x => p === `.daemon/crons/${x.id}.md`)
                if (t) putTemplateCron(t)
                return new Response('ok')
            }
            return new Response('ok')
        },
        postJson: async <T>(path: string, body: unknown): Promise<T> => {
            const { pathname } = splitPath(path)
            if (pathname === '/import/anki' && seed.ankiImport)
                return (await seed.ankiImport(
                    body as { file: string; into?: string; dryRun?: boolean },
                )) as unknown as T
            if (pathname === '/mods/switch') {
                const { id, on } = body as { id: string; on: boolean }
                const m = modRows.find(r => r.id === id)
                if (!m) throw new Error(`no mod named ${id} in .mods/`)
                if (on && !m.valid) throw new Error(`${id} has problems`)
                m.enabled = on
                if (on) {
                    m.lastFault = null
                    m.state = 'on'
                } else m.state = 'off'
                return { ...m } as unknown as T
            }
            if (pathname === '/daemon/logs/delete') {
                const want = body as ActivityEvent
                const log = liveLog()
                const i = log.findIndex(
                    e =>
                        e.ts === want.ts &&
                        e.kind === want.kind &&
                        e.name === want.name &&
                        e.event === want.event &&
                        e.outcome === want.outcome,
                )
                if (i < 0) throw new Error('no such log entry')
                const [gone] = log.splice(i, 1)
                return { line: JSON.stringify(gone) } as unknown as T
            }
            if (pathname === '/daemon/run/undo' || pathname === '/daemon/run/redo') {
                const { id } = body as { id: string }
                const run = runs.get(id)
                if (!run) throw new Error('no such run')
                const undo = pathname.endsWith('/undo')
                if (!run.endedAt) throw new Error('this run is still going')
                // The server's texts and rules: a redo that left files keeps the run put back, marked
                // `partial` so it can be put back again, and a put back that left every file did nothing.
                if (undo && run.undoneAt && !run.partial) throw new Error('this run is already put back')
                if (!undo && !run.undoneAt) throw new Error('nothing to redo: this run is not put back')
                const left = (undo ? SAMPLE_LEFT : SAMPLE_REDO_LEFT)[id as keyof typeof SAMPLE_LEFT] ?? []
                const paths = run.files.map(f => f.path)
                run.partial = undefined
                run.left = undefined
                if (undo) {
                    if (left.length < paths.length) {
                        run.undoneAt = new Date().toISOString()
                        if (left.length > 0) run.left = [...left]
                    }
                } else if (left.length > 0) {
                    run.partial = true
                    run.left = [...left]
                } else run.undoneAt = undefined
                return {
                    changed: paths.filter(p => !left.some(l => l.path === p)),
                    already: [],
                    left,
                } as unknown as T
            }
            if (pathname === '/daemon/cron/template') {
                const { id } = body as { id: string }
                const t = CRON_TEMPLATES.find(x => x.id === id)
                if (!t) throw new Error(`no cron template named ${id}`)
                files.set(`.daemon/crons/${t.id}.md`, cronFileText(t))
                putTemplateCron(t)
                return { file: t.id, name: t.name } as unknown as T
            }
            if (pathname === '/transcribe') {
                const { file, engine, onlyMissing } = body as { file: string; engine?: string; onlyMissing?: boolean }
                // the server skips a file whose companion is already stamped when asked only for the missing
                if (onlyMissing && transcribed.has(file))
                    return { ok: true, companion: `${file}.md`, engine: 'on-device', pages: [], skipped: true } as unknown as T
                transcribed.add(file)
                return {
                    ok: true,
                    companion: `${file}.md`,
                    engine: engine === 'ai' ? 'ai' : 'on-device',
                    pages: [],
                } as unknown as T
            }
            if (pathname === '/transcript/mark')
                return {
                    ok: true,
                    companion: `${(body as { file: string }).file}.md`,
                    marks: (body as { add?: string[] }).add ?? [],
                } as unknown as T
            // Ask ai about one note, faked live: each line holding a word that shares its first four
            // letters with a word of the query is a passage ("tooth" finds "toothache"); with `ask`,
            // the answer quotes the best one. A short wait so `asking…` shows; a path with "hidden"
            // in it refuses like one hidden from ai, worded for a note (`.md`) or a file as the route words it.
            if (pathname === '/find-ai') {
                const { path: notePath, query, text, ask } = body as {
                    path: string
                    query: string
                    text: string
                    ask?: boolean
                }
                await new Promise(r => setTimeout(r, 600))
                if (/hidden/i.test(notePath))
                    throw new Error(`this ${/\.md$/i.test(notePath) ? 'note' : 'file'} is hidden from ai`)
                const stems = query.toLowerCase().match(/[a-z]{4,}/g)?.map(w => w.slice(0, 4)) ?? []
                const matches: { from: number; to: number; text: string }[] = []
                let at = 0
                for (const line of text.split('\n')) {
                    const words = line.toLowerCase().match(/[a-z]+/g) ?? []
                    const trimmed = line.trim()
                    if (trimmed && stems.some(s => words.some(w => w.startsWith(s)))) {
                        const from = at + line.indexOf(trimmed)
                        matches.push({ from, to: from + trimmed.length, text: trimmed })
                    }
                    at += line.length + 1
                    if (matches.length >= 5) break
                }
                if (!ask) return { matches, backend: 'fake' } as unknown as T
                const answer = matches.length
                    ? `The note says: ${matches[0].text.replace(/^[-*]\s+(\[.\]\s+)?/, '')}`
                    : "The note doesn't say."
                return { matches, backend: 'fake', answer } as unknown as T
            }
            if (pathname === '/transcript/lines')
                return { pages: [] } as unknown as T
            if (pathname === '/rows') {
                const { spec } = body as { spec: SourceSpec }
                return resolveRows(spec) as unknown as T
            }
            if (fakeLinks && pathname.startsWith('/links/')) {
                const res = fakeLinks.post(pathname, body)
                await bump(pathname)
                return res as T
            }
            // api.setProperties posts JSON: same handler and result as the plain-post route,
            // plus the version bump a versioned fake needs to refetch `/rows`.
            if (pathname === '/set-properties') {
                const res = await handlePost(pathname, body)
                await bump(pathname)
                return (await res.json()) as T
            }
            // Mirrors core/src/taskCreate.ts's appendTaskLine: resolve `file` against the
            // seeded vault paths, then append `- [ ] <body>`, inserting the separating newline
            // only when the file doesn't already end in one.
            if (pathname === '/tasks/create') {
                const { file, body: taskBody } = body as {
                    file: string
                    body: string
                }
                const path = resolveTaskFilePath(file, files.keys())
                const text = files.get(path) ?? ''
                const sep = text.length === 0 || text.endsWith('\n') ? '' : '\n'
                files.set(path, `${text}${sep}- [ ] ${taskBody}\n`)
                await bump(pathname)
                return { path } as unknown as T
            }
            if (pathname === '/jot') {
                const { text } = body as { text: string }
                const at = settings.jot.dateTime ? new Date() : undefined
                const own = settings.jot.separateNotes
                const path = own ? `${settings.jot.folder}/${jotTitle(text)}.md` : resolveTaskFilePath('Inbox', files.keys())
                files.set(path, own ? jotNoteText(text, at) : `${files.get(path) ?? ''}${jotBullet(text, at)}`)
                await bump(pathname)
                return { path, place: jotPlace(path, own) } as unknown as T
            }
            // api.del posts JSON (unlike move/create/restore, which use the plain `post` verb
            // above and already fall through to a generic 200 ack) — give it the same generic
            // ack this file's header comment already promises for "delete", so a story can
            // drive a real FileTree delete + Cmd+Z undo round trip.
            if (pathname === '/chat/search') {
                const { query, scope } = body as {
                    query: string
                    scope?: ChatScope
                }
                const hits = searchChatHistory(
                    chatRows.map(h => ({
                        ...h,
                        session: wireSession(h.session),
                    })),
                    query,
                    scope ?? 'user',
                )
                return { hits } as unknown as T
            }
            // Delete: the named chats, or every chat in a scope, into a trash `/chat/restore` (the
            // undo) takes them back from. Answers the ids removed.
            if (pathname === '/chat/delete') {
                const target = body as
                    | { sessionIds: string[] }
                    | { scope: ChatScope }
                const ids: string[] = []
                for (let i = chatRows.length - 1; i >= 0; i--) {
                    const sess = chatRows[i].session
                    const gone =
                        'sessionIds' in target
                            ? target.sessionIds.includes(sess.sessionId)
                            : inChatScope(sess, target.scope)
                    if (!gone) continue
                    chatTrash.set(sess.sessionId, chatRows[i])
                    chatRows.splice(i, 1)
                    ids.push(sess.sessionId)
                }
                return { deleted: ids.length, sessionIds: ids } as unknown as T
            }
            if (pathname === '/chat/restore') {
                const { sessionIds } = body as { sessionIds: string[] }
                let restored = 0
                for (const id of sessionIds) {
                    const row = chatTrash.get(id)
                    if (!row) continue
                    chatTrash.delete(id)
                    chatRows.push(row)
                    restored++
                }
                chatRows.sort((a, b) => b.session.lastModified - a.session.lastModified)
                return { restored } as unknown as T
            }
            // Mirrors core's POST /feedback: an id for a payload with a title and a body, else core's
            // 400 text — so the feedback page's host story drives a real send round trip.
            if (pathname === '/feedback') {
                const { title, body: text } = body as { title?: string; body?: string }
                if (!title?.trim()) throw new Error('title is required')
                if (!text?.trim()) throw new Error('body is required')
                sentFeedback = body as FeedbackPayload
                return { id: 'fb_story' } as unknown as T
            }
            if (pathname === '/pdf/highlights') {
                const { path: p, edits, arranged, pages } = body as {
                    path: string
                    edits: PdfHighlightEdits
                    arranged?: string | null
                    pages?: string
                }
                return (await editPdfHighlights(
                    highlightIO,
                    p,
                    edits,
                    undefined,
                    arranged,
                    pages,
                )) as unknown as T
            }
            if (pathname === '/pdf/highlights/migrate') {
                const { path: p } = body as { path: string }
                return (await migrateSidecarHighlights(
                    highlightIO,
                    p,
                )) as unknown as T
            }
            if (pathname === '/delete') {
                // A text file goes for real, so what shows it sees it gone; `/restore` takes it back.
                const { path: p } = body as { path: string }
                const raw = files.get(p)
                if (raw !== undefined && !seed.tree) {
                    trash.set(`.trash/${p}`, raw)
                    files.delete(p)
                    tree.splice(0, tree.length, ...tree.filter(e => e.path !== p))
                }
                await bump(pathname)
                return { trashPath: `.trash/${p}` } as unknown as T
            }
            if (pathname.startsWith('/opencode/')) {
                opencodeGuard()
                if (pathname === '/opencode/refresh')
                    return { ok: true } as unknown as T
                if (pathname === '/opencode/local-servers') {
                    const lb = body as { add?: { url: string }; remove?: string }
                    if (lb.remove) {
                        opencode.local = (opencode.local ?? []).filter(l => l.id !== lb.remove)
                        opencode.saved = (opencode.saved ?? []).filter(l => l.id !== lb.remove)
                        return structuredClone(opencode) as unknown as T
                    }
                    const url = (lb.add?.url ?? '').trim()
                    // `nothing…` answers nothing; `existing…` is an address opencode already reaches.
                    if (/nothing/.test(url)) return { outcome: 'nothing', url } as unknown as T
                    if (/existing/.test(url))
                        return { outcome: 'existing', name: 'lm studio' } as unknown as T
                    const server = {
                        id: `local-server-${(opencode.saved ?? []).length + 1}`,
                        name: 'ollama',
                        url: url.replace(/^https?:\/\//, ''),
                        models: 4,
                        source: 'saved' as const,
                    }
                    opencode.local = [...(opencode.local ?? []), server]
                    opencode.saved = [...(opencode.saved ?? []), { id: server.id, name: server.name, url }]
                    return { outcome: 'saved', server, list: structuredClone(opencode) } as unknown as T
                }
                const b = body as {
                    id: string
                    key?: string
                    method?: number
                    code?: string
                }
                const provider = opencode.available.find(p => p.id === b.id)
                // A key spelled `bad…` is the story's rejected key; the message never echoes it.
                if (pathname === '/opencode/auth') {
                    if (b.key?.startsWith('bad'))
                        opencodeFail('bad-request', 'opencode rejected that key')
                    opencodeConnect(b.id, 'api')
                    return { ok: true } as unknown as T
                }
                const method = provider?.methods[b.method ?? 0]
                if (pathname === '/opencode/oauth/authorize') {
                    if (!method)
                        opencodeFail('bad-request', `unknown provider ${b.id}`)
                    const paste = /code/i.test(method?.label ?? '')
                    return {
                        url: `https://example.test/oauth/${b.id}`,
                        method: paste ? 'code' : 'auto',
                        instructions: paste
                            ? 'Sign in, then paste the code shown on the final page.'
                            : 'Finish signing in in your browser.',
                    } as unknown as T
                }
                if (pathname === '/opencode/oauth/callback') {
                    if (b.code?.startsWith('bad'))
                        opencodeFail('bad-request', 'that code was not accepted')
                    opencodeConnect(b.id, 'oauth')
                    return { ok: true } as unknown as T
                }
            }
            const provider = providers.post(path, body)
            if (provider) return structuredClone(provider) as unknown as T
            throw new Error(`fakeTransport: unhandled POST(json) ${path}`)
        },
        writeFileChecked: async (
            path: string,
            contents: string,
            baseText: string,
        ) => {
            // A path an indexed ROW already holds is taken even with no seeded file text — the
            // real server reads that note off disk, so a create aimed at it must conflict.
            const current =
                files.get(path) ?? (rowIndex.has(path) ? '---\n---\n' : '')
            if (current !== baseText)
                return { conflict: true as const, current }
            const isNew = !files.has(path) && !rowIndex.has(path)
            files.set(path, contents)
            if (isNew) {
                // A brand-new note is a structural change the real watcher reports, so a
                // versioned transport advances the version too (an ordinary autosave does not).
                noteCreated(path, contents)
                await bump('/file')
            }
            return { conflict: false as const }
        },
        convertHeic: async () => {
            throw new Error('fakeTransport: convertHeic is not supported')
        },
        stageTmpFile: async () => {
            throw new Error('fakeTransport: stageTmpFile is not supported')
        },
        uploadAsset: async (
            targetPath: string,
            bytes: ArrayBuffer,
        ): Promise<string> => {
            if (seed.onUpload)
                return seed.onUpload(targetPath, bytes) || targetPath
            throw new Error('fakeTransport: uploadAsset is not supported')
        },
        fetchAsset: async (_url: string, targetPath: string): Promise<string> =>
            targetPath,
        assetUrl: (target: string) => seed.assets?.[target] ?? target,
        epubResourceUrl: () => epubFigureUrl(),
        eventsUrl: () => '',
        base: () => 'fake://storybook',
    }
    return transport
}
