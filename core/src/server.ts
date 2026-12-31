import { getFileAccess } from './fileAccess'
import { settleAllPages } from './pdfPagesSave'
import { isEmbedWorker } from './embedWorkerBoot'
import { join } from 'node:path'
import { existsSync, statSync } from 'node:fs'
import { createSseRegistry } from './sse'
import { createAsyncCache, type AsyncCache } from './asyncCache'
import { sweepAgentTempHourly } from './agentBackends/agentTemp'
import { createSelfWriteMarks } from './selfWriteMarks'
import { buildGraph } from './engine'
import { writingAs } from './aiLines/store'
import { createClusterNamesJob } from './server/clusterNamesJob'
import { attachLayout, computeViewLayouts, layoutEpoch } from './layout-cache'
import { listTree, readNote } from './files'
import {
    runTaskMigration,
    emptyReport as emptyMigrationReport,
    type MigrationReport,
} from './taskMigrateRun'
import { buildVaultRows } from './basesData'
import { buildTaskRows } from './bases/tasksData'
import type { GraphData, TreeEntry } from './graph'
import type { Row } from './bases/types'
import { prewarmPool, setPoolMemoryDir } from './terminal'
import { opencodeClient } from './chatProviders/opencode/opencode'
import { writeRunRecord } from './runRegistry'
import { registerAgentAppAccess, unregisterAgentAppAccess } from './agentAppAccess'
import { pruneTmpFiles } from './tmpFiles'
import { CHANNEL_HEADER, mintOwnerToken, resolveRequestChannel, shellChannel, type RequestChannel } from './ownerToken'
import { credentialOf, refuseAccess } from './server/access'
import {
    reconcileSettings,
    loadAppConfig,
    readDaemonEnabledSync,
    type AppConfig,
    SETTINGS_FILE,
    readSettings,
    stowKeysInFile,
} from './settings'
import { settleKeys } from './settingsKeys'
import { opensSettings } from './settingsPlace'
import { normalizeStatusBar } from './statusBarItems'
import { createStatusRunner } from './statusBarRun'
import { DEFAULTS as SETTINGS_DEFAULTS } from './schema/settingsSchema'
import { invalidateRecallDenyPlans } from './memoryRecall'
import { syncVaultEmbeddings } from './vaultEmbed'
import { syncDocsEmbeddings } from './docsEmbed'
import { docsIndexWantedSync } from './embeddingsSetting'
import { imageDescribeDeps, syncImageDescriptions } from './imageDescribe'
import { syncInkText } from './inkRead'
import { migrateDaemonState, daemonIdentityName, registerVaultRoot } from './daemon'
import { installDaemonFromBundle } from './daemonInstall'
import { recordNotifierPath } from './notifierPointer'
import { syncOpenAtLogin } from './openAtLogin'
import { error, withCors, type Handler, type RouteContext } from './routes/context'
import { readDeniedIn, vaultRealRel, writeDeniedPath } from './readDenied'
import { buildDenyPaths, fileRestrictedNow, hasSecondName, hidesAnything, inTrash, isInInnerVault, textRestricted } from './visibility'
import { folderRestricted } from './visibilityFilter'
import { isOwnerWriteArea, normalizeVaultRel } from './writeGate'
import { default as agentsRoutes } from './routes/agents'
import aiLinesRoutes from './routes/aiLines'
import { default as agentProviderRoutes } from './routes/agentProvider'
import { default as basesRoutes, basesMutatingRoutes } from './routes/bases'
import ankiImportRoutes from './routes/ankiImport'
import linksMutatingRoutes from './routes/links'
import { default as transcribeRoutes, transcribeMutatingRoutes } from './routes/transcribe'
import { registerAiTranscriber } from './transcribe'
import { default as daemonRoutes, daemonMutatingRoutes } from './routes/daemon'
import memoryRoutes from './routes/memory'
import { default as gcalRoutes, gcalMutatingRoutes } from './routes/gcal'
import { jotMutatingRoutes } from './routes/jot'
import { default as graphRoutes } from './routes/graph'
import { default as relayRoutes } from './routes/relay'
import { default as renderRoutes } from './routes/render'
import { default as settingsRoutes, settingsMutatingRoutes } from './routes/settings'
import { default as modsRoutes, modsMutatingRoutes } from './routes/mods'
import { default as outsideWriteRoutes } from './routes/outsideWrite'
import { default as systemRoutes } from './routes/system'
import { default as tasksRoutes, tasksMutatingRoutes } from './routes/tasks'
import { default as vaultRoutes, vaultMutatingRoutes } from './routes/vault'
import { default as voiceRoutes } from './routes/voice'
import { createInvalidation } from './server/invalidation'
import { createDenyEntries } from './server/denyMemo'
import { createMutatingHandler } from './server/mutatingHandler'
import { beginUserWrite } from './daemonRuns/userWrites'
import { notingWrites } from './definitionNotes'
import clipRoutes from './routes/clip'
import { startWatchers } from './server/watchers'
import { finishOwed } from './linkFix/moveLinks'
import { writingLinks } from './routes/writingLinks'
import { startGcalTicker } from './server/gcalTicker'
import { handleUpgrade, createWebsocketHandlers, type WsData, type WsDeps } from './server/websocket'
import { dispatchRoute } from './server/dispatch'
import { forRequest } from './commandWriter'
import { putBackLeft } from './chat/chatProcessWrites'
import { inOrder, writerOfConnection } from './connectionWriter'
import { findProcessVaults } from './processWriteGuard'
import { writerOfCommand } from './uiControl'
import { MOD_FETCH_HEADER } from './mods/modFetch'
import { runStandalone } from './server/cli'

export interface CoreConfig {
    vault: string
    memory?: string
    port?: number
    /** The owner token this server accepts. Absent: `BISMUTH_OWNER_TOKEN`, else a fresh one. A
     *  standalone entry passes it here after taking it out of the environment. */
    ownerToken?: string
    /** Test seam for the /opencode/* routes: resolves the shared opencode server's client, or null
     *  when opencode is absent. Defaults to the real lookup. A rejection counts as null. */
    opencodeClient?: () => Promise<Awaited<ReturnType<typeof opencodeClient>>>
    /** Re-sends the opencode frames after a provider or local-server change; tests pass a recorder. */
    refreshOpencodeFrames?: (vault?: string) => Promise<void>
    /** Test seam: awaited after the tree build settles and before the boot task-migration scan
     *  starts, so a test can write a note while the scan is held and release it afterwards. */
    beforeTaskMigration?: () => Promise<void>
    /** Test seam: awaited before the boot listing of `*.base.jsonl` files starts, so a test can land a
     *  base event ahead of the seed. */
    beforeBaseSeed?: () => Promise<void>
}

// Floor under the configurable fileWatchDebounceMs (min 50ms) for how long a self-write mark
// stays armed once RE-armed (see selfWriteMarks.ts's rearm()) after its write resolves. The
// debounce alone isn't enough headroom: a write that itself takes longer than the debounce (a
// big rename, a slow disk) would otherwise have its mark expire before the watcher even notices
// the write, letting the echo through as a second, spurious change. A busy FSEvents holds echoes
// back for several seconds, so the floor is generous: an echo is still matched by the file's
// stamp, so a genuine external edit inside the window changes the stamp and is reported. An echo that
// never came is reported by the watch's sweep instead, up to two of its rests later (liveWatch.ts).
const SELF_WRITE_GRACE_MS = 150_000
/** How long `.settings` is left alone before a key in it is moved out: the person may still be typing it. */
const KEY_STOW_MS = 5_000

// A literal import() so a compiled core embeds the ai transcriber; the app and iPad paths never reach this file.
registerAiTranscriber(() => import('./aiTranscribe'))

export { cliArg } from './server/cliArg'

/** Whether the vault keeps anything from an agent, or that cannot be told. */
const mayHide = (vault: string): Promise<boolean> => buildDenyPaths(vault, 'daemon').then(hidesAnything, () => true)

export function createServer(cfg: CoreConfig) {
    // Backend runtime config (.settings merged over defaults). Seeded synchronously
    // from DEFAULTS so timings are sane before the async load lands, then refreshed on
    // boot and whenever .settings changes (see classifyVault). Declared BEFORE
    // reconcileSettings (below) so the self-write marks constructed off it can be used to mark
    // that call's own boot-time write.
    let appConfig: AppConfig = SETTINGS_DEFAULTS as unknown as AppConfig
    // Reflect the on-disk daemon.enabled SYNCHRONOUSLY before the first cache warm (below).
    // The tree gates the `.daemon` folder and the graph gates the 3rd brain on this flag, so
    // the FIRST cached /tree + /graph build (treeCache/graphCache.warm()) must already see the
    // real value — otherwise the DEFAULTS-seeded `false` makes that first build omit `.daemon`
    // (and the 3rd brain), and they only pop in a beat later once the async loadAppConfig below
    // resolves and re-invalidates (worse on a cold-boot SSE miss → up to the 5s /version poll).
    // Mirrors daemonIdentityName's sync identity.md read. A fresh object so the shared
    // SETTINGS_DEFAULTS is never mutated; the async load still reassigns appConfig wholesale.
    const daemonEnabledAtBoot = readDaemonEnabledSync(cfg.vault)
    if (daemonEnabledAtBoot !== (appConfig.daemon?.enabled ?? false)) {
        appConfig = {
            ...SETTINGS_DEFAULTS,
            daemon: {
                ...(SETTINGS_DEFAULTS as { daemon: Record<string, unknown> })
                    .daemon,
                enabled: daemonEnabledAtBoot,
            },
        } as unknown as AppConfig
    }

    // Self-write suppression marks (core/src/selfWriteMarks.ts) — constructed here, before
    // reconcileSettings runs, so that call's own `.settings` write can be marked too (see
    // below). debounceMs reads `appConfig` live, so a settings change that adjusts
    // fileWatchDebounceMs takes effect on the next mark without reconstructing this.
    const selfWriteMarks = createSelfWriteMarks({
        now: Date.now,
        debounceMs: () => appConfig.server.fileWatchDebounceMs,
        graceMs: SELF_WRITE_GRACE_MS,
        stampOf: rel => {
            try {
                const st = statSync(join(cfg.vault, rel))
                return `${st.mtimeMs}:${st.size}`
            } catch {
                return null
            }
        },
    })
    function markSelfWritten(paths: string[]): void {
        selfWriteMarks.mark(paths)
    }
    /** Re-arm paths whose write just resolved — see mutatingHandler and PUT /file. */
    function rearmSelfWritten(paths: string[]): void {
        selfWriteMarks.rearm(paths)
    }
    function consumeSelfWritten(path: string): boolean {
        return selfWriteMarks.consume(path)
    }
    function unmarkSelfWritten(paths: string[]): void {
        // someone else's edit, reported while the mark was on: no other report of it comes
        for (const p of selfWriteMarks.unmark(paths)) scheduleVault(p)
    }

    // On boot: reconcile .settings against SETTINGS_SCHEMA — write a fresh
    // defaults file if absent, or fill in any keys added since the file was written
    // (preserving the user's values, comments, and unknown keys). Fire-and-forget so
    // server start stays synchronous; the write lands within ms. Swallow failures
    // (e.g. a non-existent/read-only vault dir in tests) so it can never take the
    // whole server down on boot.
    //
    // Marked self-written like any other write this server performs: reconcileSettings only
    // actually writes `.settings` when it's missing or under-filled (most boots: no-op), but an
    // unmarked write here leaked a spurious version bump the moment the watcher noticed it —
    // flaking core/test/server.bootConfig.test.ts under load. Rearmed only when it actually
    // wrote (reconcileSettings's return value); on a no-op run, or a throw, the mark is taken
    // back off instead — otherwise `.settings` stays armed until the mark's debounce backstop
    // expires, with nothing on disk to ever produce the echo that would consume it, and a real
    // external `.settings` edit landing in that window would be silently swallowed as a phantom echo.
    markSelfWritten([SETTINGS_FILE])
    // Kept (never rejects) so GET /settings can wait for it: serializing a fully materialized
    // legacy `.settings` BEFORE the reconcile strips its defaults folds all the legacy keys into
    // `appearance.tokens`, pinning them over the active theme for that first load.
    const bootReconcile: Promise<void> = reconcileSettings(cfg.vault)
        .then(wrote => {
            if (wrote) rearmSelfWritten([SETTINGS_FILE])
            else unmarkSelfWritten([SETTINGS_FILE])
        })
        .catch(() => unmarkSelfWritten([SETTINGS_FILE]))
        .then(async () => {
            const res = await readSettings(cfg.vault)
            if (res && res.parseError === undefined) settleKeys(cfg.vault, res.data)
            stowKeysSoon()
        })
        .catch(() => {})
    // Vault-note embeddings (a no-op while `embeddings.enabled` is false): index once at boot, after the
    // settings reconcile so the switch is read from the settled file.
    imageDescribeDeps.marks = { mark: markSelfWritten, rearm: rearmSelfWritten, unmark: unmarkSelfWritten }
    imageDescribeDeps.written = paths => invalidate(...paths)
    // a save of a PDF's pages that a crash cut short is finished before its ink is read again
    void getFileAccess()
        .then(fa => settleAllPages(fa, cfg.vault))
        .catch(e => console.error('[pdf pages] looking for saves cut short failed:', e))
    void bootReconcile.then(() => {
        syncVaultEmbeddings(cfg.vault)
        void syncImageDescriptions(cfg.vault)
        void syncInkText(cfg.vault)
        // The docs index (Bismuth's own pages, a recall source) builds once too, persisted after,
        // only when recall can inject it: embeddings alone may be on just for search.
        if (docsIndexWantedSync(cfg.vault, readDaemonEnabledSync(cfg.vault))) syncDocsEmbeddings()
    })

    // On boot: convert this vault's emoji task syntax to bracket fields, once. The emoji
    // spelling has no reader any more (core/src/taskLegacy.ts says why), so an un-migrated
    // vault silently loses every date, priority and recurrence it has — the pass takes a
    // local git snapshot first and aborts rather than writing if that snapshot fails
    // (core/src/taskMigrateRun.ts). The report is held for GET /tasks/migration, which the app
    // polls once on mount to toast what changed; `null` means the pass has not finished yet,
    // NOT that it found nothing.
    //
    // The actual call is DEFERRED until treeCache.get() settles (see the boot warm-up chain
    // below) — this scan reads every markdown file in the vault, which used to run in the same
    // breath as the graph and tree builds and steal CPU from both on a large vault. But the
    // SKIP decision itself must stay synchronous, right here: core/test/server.test.ts sets
    // BISMUTH_NO_TASK_MIGRATE around a single synchronous createServer() call and deletes it
    // immediately after, so a deferred read would see it already unset.
    let taskMigration: MigrationReport | null = null
    const skipTaskMigrate = process.env.BISMUTH_NO_TASK_MIGRATE === '1'

    // Boot-time: install/refresh the bundled daemon as a launchd/systemd service so it keeps
    // running while the app is closed. No-op in dev (no BISMUTH_DAEMON_BUNDLE); best-effort.
    void installDaemonFromBundle()
    // Boot-time: tell the daemon where bismuth-notify is, so its notifications carry Bismuth's
    // name and icon. No-op in dev (no BISMUTH_APP_PATH).
    recordNotifierPath()

    // Boot-time: make this vault DISCOVERABLE to the daemon by registering its root in the
    // machine-level vaults.json registry (daemon/src/lib/registry.ts's loadEnabledVaults()
    // iterates this every cron tick — a vault absent from it never fires a single cron, no
    // matter how its own daemon.enabled is set). Unconditional (not gated on daemon.enabled):
    // the daemon re-checks each vault's own .settings itself. Idempotent; best-effort.
    registerVaultRoot(cfg.vault)

    // /graph, /tree, and the unscoped vault feeds (rows + tasks) all go through a deduped,
    // invalidation-safe cache (see asyncCache.ts): concurrent first requests share ONE build,
    // and a file change mid-build won't repopulate a stale value. This matters most for rows:
    // one SSE event can fan out to N independent /rows resolves (one per open base/calendar pane),
    // and a bare lazy cache would let each kick off its own full-vault walk concurrently.
    // The 3rd brain (memory) is gated on the daemon: when enabled, memory lives at
    // <vault>/.daemon/memory; when disabled there is no 3rd brain at all (undefined →
    // engine skips buildMemoryGraph + the about-edges, emitting no mem: nodes). Resolved
    // live from appConfig so a daemon.enabled toggle adds/removes the 3rd brain.
    const effectiveMemoryDir = (): string | undefined =>
        appConfig.daemon?.enabled
            ? join(cfg.vault, '.daemon', 'memory')
            : undefined
    // The view warm-up (warmViews, end of createServer) is UNREQUESTED work — nothing awaits it — so a pass
    // that is IN FLIGHT is cancelled the moment the graph is invalidated: its full settle must never hold the
    // one layout worker ahead of the rebuild that invalidation asks for. See the cancellation rule in
    // layout-cache.ts's layoutFor. Each pass creates its OWN controller when it starts and clears it when it
    // ends, so an invalidation that lands before a pass starts cancels nothing: one controller shared for the
    // life of the process was already aborted by then (an early daemon memory write was enough), and the
    // warm-up never ran even for the fresh graph. Aborted from graphCache.invalidate() itself, so no
    // invalidation path can miss a running one; the same call wakes warmViews for its next pass.
    let viewWarmup: AbortController | null = null
    let wakeViewWarmup: () => void = () => {}
    // Set by stop(): warmViews must not start (or keep) layout work for a server nobody can reach any
    // more. The layout worker is ONE per process, fed FIFO, so a stopped server's leftover graph build +
    // view warm-up would otherwise run ahead of every later server's jobs.
    let stopped = false
    let moveRetry: ReturnType<typeof setTimeout> | undefined
    const graphLayoutCache = createAsyncCache<GraphData>(async signal => {
        // The rename epoch is captured BEFORE the vault walk: a POST /move landing while buildGraph reads
        // the old tree must void this build's seed write even when the build is a full settle, which
        // ignores its signal (layout-cache.ts renameEpoch + layoutFor).
        const epoch = layoutEpoch(cfg.vault)
        const graph = await buildGraph(cfg.vault, effectiveMemoryDir())
        await clusterNamesJob.apply(graph)
        return attachLayout(
            graph,
            cfg.vault,
            { signal, epoch, onSettled: publishSettledGraph },
        )
    })
    // A graph that needed a full layout settle (a first run, a large import) is served at once with a rough
    // layout marked `layoutPending`; when the settle ends this rebuilds it from the cache and tells clients
    // to refetch, so the graph pane shows nodes in a fraction of a second instead of after the settle.
    const publishSettledGraph = () => {
        if (stopped) return
        graphCache.invalidate()
        version++
        sse.publish({
            version,
            paths: [],
            dirty: { graph: true, tree: false },
        })
    }
    // graph.clusterNames: ai — stored ai names go on each build; new clusters are named in the background
    // and the graph is rebuilt once they are (core/src/server/clusterNamesJob.ts).
    const clusterNamesJob = createClusterNamesJob({ vault: cfg.vault, onNamed: publishSettledGraph })
    const graphCache: AsyncCache<GraphData> = {
        ...graphLayoutCache,
        invalidate() {
            graphLayoutCache.invalidate()
            viewWarmup?.abort()
            wakeViewWarmup()
        },
    }
    const treeCache = createAsyncCache<TreeEntry[]>(() =>
        listTree(cfg.vault, {
            daemonEnabled: appConfig.daemon?.enabled,
            daemonName: daemonIdentityName(cfg.vault),
        }),
    )
    // The unscoped vault feeds, shared by /vault-data, /rows, and the source resolver.
    // A build or a patch reads the disk, which may hold a note hidden since the list of hidden notes was made
    // and not heard of yet, so the list is made again after one.
    let hiddenAge = 0
    const forgetDenied = () => void hiddenAge++
    const rowsFeed = (build: () => Promise<Row[]>): AsyncCache<Row[]> => {
        const cache = createAsyncCache<Row[]>(async () => {
            const rows = await build()
            forgetDenied()
            return rows
        })
        return {
            ...cache,
            patch(mutate) {
                forgetDenied()
                return cache.patch(mutate)
            },
        }
    }
    const rowsCache = rowsFeed(() => buildVaultRows(cfg.vault))
    const tasksCache = rowsFeed(() => buildTaskRows(cfg.vault, undefined))
    // ONE runner for the server's life so a `run:` item's `every` cache spans requests.
    const statusRunner = createStatusRunner({ vault: cfg.vault })
    const statusItems = async () =>
        normalizeStatusBar((await readSettings(cfg.vault))?.data.statusBar)
    let version = 0
    const sse = createSseRegistry()

    // Load the real .settings over DEFAULTS. daemon.enabled was already read SYNCHRONOUSLY
    // above (readDaemonEnabledSync) before the first cache warm, so on the overwhelming majority
    // of boots this async load reconfirms a value the caches already have — invalidating and
    // bumping the version unconditionally threw away the graph/tree builds already in flight and
    // forced every already-connected client through a wasted SSE-triggered refetch. Only actually
    // invalidate when daemon.enabled turns out to have changed since that sync read (.settings
    // was edited in the instant between the sync read and this resolving, or the sync read itself
    // failed and fell back). (Defined after the caches so we can reference them here.)
    void loadAppConfig(cfg.vault)
        .then(c => {
            const prevDaemon = appConfig.daemon?.enabled ?? false
            appConfig = c
            // Boot-time: make Bismuth.app a login item or not, per `app.openAtLogin`. No-op in
            // dev (no BISMUTH_APP_PATH) and off macOS.
            void syncOpenAtLogin(c)
            // First boot after upgrade: if this vault's daemon is enabled, copy any legacy
            // ~/.claude-bot brain into <vault>/.daemon (copy-only — never deletes the source).
            // Machine-marker-gated, so it lands in exactly one vault. Runs before the cache
            // rebuilds below so the migrated memory shows up immediately.
            if (c.daemon?.enabled) migrateDaemonState(cfg.vault)
            // Re-bake the warm pool with the now-known memory dir so the first terminal tab
            // injects (or doesn't) per the loaded daemon.enabled, not the DEFAULTS-seeded state.
            setPoolMemoryDir(effectiveMemoryDir())
            if ((c.daemon?.enabled ?? false) === prevDaemon) return
            treeCache.invalidate()
            graphCache.invalidate()
            // Notify any already-connected client to refetch — daemon.enabled in the loaded
            // config may add the 3rd brain (graph) and the .daemon folder (tree) that the
            // DEFAULTS-seeded boot state did not have.
            version++
            invalidateRecallDenyPlans(cfg.vault)
            sse.publish({
                version,
                paths: [],
                dirty: { graph: true, tree: true },
            })
        })
        .catch(() => {})

    // When this server booted (epoch ms). A note born at or after it may be a create whose own
    // watcher event is still in flight, so the boot scan must not record its fingerprint.
    const bootStartedMs = Date.now()
    // A key typed into `.settings` goes to the machine folder once the person is done with the file for a moment. The
    // watcher tells of that write as of any other, so that an open editor gets it.
    let keyTimer: ReturnType<typeof setTimeout> | undefined
    const stowKeysSoon = (): void => {
        clearTimeout(keyTimer)
        if (stopped) return
        keyTimer = setTimeout(() => void stowKeysInFile(cfg.vault).catch(e => console.error('[settings] a key stayed in .settings:', e instanceof Error ? e.message : e)), KEY_STOW_MS)
        keyTimer.unref?.()
    }
    const { invalidate, scheduleVault, scheduleMemory, tracker } = createInvalidation({
        cfg,
        sse,
        graphCache,
        treeCache,
        rowsCache,
        tasksCache,
        startedMs: bootStartedMs,
        getAppConfig: () => appConfig,
        setAppConfig: next => {
            appConfig = next
        },
        effectiveMemoryDir,
        bumpVersion: () => ++version,
        forgetDenied,
        changing: () => denyLists.changing(),
        settingsChanged: stowKeysSoon,
        feedsFollowed: paths => denyLists.feedsFollowed(paths),
    })

    // markSelfWritten/rearmSelfWritten/consumeSelfWritten/unmarkSelfWritten are defined above
    // (constructed before reconcileSettings, from core/src/selfWriteMarks.ts) — a path this
    // server is ABOUT TO WRITE is marked BEFORE the write happens (see mutatingHandler and
    // PUT /file below), not confirmation that it succeeded or published. The OS watcher notices
    // the same write a beat later (see the `watch()` callback below) and would otherwise replay
    // an identical structural wave — doubling every graph/tree rebuild on a rename, where
    // diffFingerprints marks a vanished/new path dirty unconditionally. consumeSelfWritten at
    // the watcher callback deletes the entry on the very first check, so at most ONE watcher
    // event is swallowed per write: a genuine external write to the same path — the CLI, an
    // agent, a `git checkout`, the daemon — landing after our own echo has already been consumed
    // still schedules normally. If the write never happens — mutatingHandler's run() throws, OR
    // it resolves but returns a >=400 response (several routes reject that way on their everyday
    // failure paths instead of throwing) — the mark is undone; see unmarkSelfWritten. So a
    // failed request can't leave a path armed with nothing to echo. rearmSelfWritten is called
    // once the write actually RESOLVES, extending the expiry so a write slower than the debounce
    // (a big rename, a slow disk) doesn't let its own echo through — see selfWriteMarks.ts.

    async function readNoteOrEmpty(
        vault: string,
        path: string,
    ): Promise<string> {
        // Single fs op on the hot open path: read directly and treat a missing file
        // as empty. The old exists()+readNote pair did two round-trips (stat then
        // open+read) per GET /file, doubling syscall latency for no benefit — and it
        // had a TOCTOU window between the two.
        return (await readNoteOrNull(vault, path)) ?? ''
    }

    // Like readNote, but returns null for a missing file instead of throwing. Only a missing one: any
    // other failure throws, or a caller would write its change over a note it could not read.
    // Distinguishes missing (null) from empty-but-present ("") in a single read,
    // avoiding the TOCTOU of a separate existence check.
    async function readNoteOrNull(
        vault: string,
        path: string,
    ): Promise<string | null> {
        try {
            return await readNote(vault, path)
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
            return null
        }
    }

    // --- Owner token (see ownerToken.ts, server/access.ts) ---
    // Minted fresh per boot, held only in memory + this vault's 0600 run record. The gate in front
    // of `fetch` below serves a request only when it presents a credential derived from it: the
    // vault's own app/CLI. A credential may lower itself to the chat or daemon channel with
    // X-Bismuth-Channel, and those channels get the SAME visibility filter that already gates
    // Claude's own tools, so the HTTP API never shows an agent more than the tool-level gate does.
    //
    // Whoever SPAWNED this process can supply the value instead of us minting our own, so it can
    // also hand the SAME value to the frontend it points at us: the Tauri shell (app/src-tauri/src/
    // lib.rs's start_backend, which injects window.__BISMUTH_OWNER_TOKEN__) and the dev script
    // (app/scripts/dev.ts, which sets VITE_OWNER_TOKEN). The standalone entry reads
    // BISMUTH_OWNER_TOKEN, removes it from the environment and passes it as `cfg.ownerToken`; the
    // environment is the fallback for a caller that did not. Absent both (tests) → mint fresh.
    const ownerToken =
        cfg.ownerToken || process.env.BISMUTH_OWNER_TOKEN || mintOwnerToken()

    function requestChannel(req: Request): RequestChannel {
        const url = new URL(req.url)
        const credential = credentialOf(req, url, ownerToken)
        // The agent app key is a chat's shell: always the chat channel, never raised (access.ts).
        if (credential === 'agent') return 'chat'
        if (credential === 'shell') return shellChannel(req.headers, req.method, url.pathname)
        return resolveRequestChannel(req.headers, ownerToken, credential === 'signature')
    }

    const denyLists = createDenyEntries({
        vault: cfg.vault,
        requestChannel,
        version: () => version + hiddenAge,
        forget: forgetDenied,
    })
    const { denyEntriesForRequest, denyEntriesAfterRead, denyEntriesKept } = denyLists
    const hiddenNow: RouteContext['hiddenNow'] = async (req, path, read, list = denyEntriesForRequest) => {
        const channel = requestChannel(req)
        if (channel === 'owner') return false
        const paths = new Set(typeof path === 'string' ? [path] : path)
        for (const p of paths) if (opensSettings(cfg.vault, p)) return true
        const listed = await list(req)
        const linked: string[] = []
        for (const p of paths) {
            if (readDeniedIn(cfg.vault, listed, p)) return true
            const rel = normalizeVaultRel(p)
            if (vaultRealRel(cfg.vault, p) === rel && !inTrash(rel) && !/^\.daemon(\/|$)/i.test(rel)) {
                if (await fileRestrictedNow(cfg.vault, rel, channel, read)) return true
                if (hasSecondName(join(cfg.vault, rel)) || isInInnerVault(cfg.vault, rel)) linked.push(p)
                continue
            }
            if (typeof read === 'string' && (await textRestricted(rel, channel, read))) return true
            if (read === true && !existsSync(join(cfg.vault, p))) return true
            linked.push(p)
        }
        // a link, a second name, a vault in this one, the trash and the daemon's folder take their level from other files: one new list for them all
        if (linked.length === 0) return false
        const now = await denyEntriesAfterRead(req)
        return linked.some(p => readDeniedIn(cfg.vault, now, p))
    }

    // What an agent channel may not write: a note hidden from it, a new file or folder inside a hidden
    // folder, and the areas only the owner writes (writeGate.ts), as named and as resolved through links.
    const writeRefusedFor: RouteContext['writeRefusedFor'] = async (req, list = denyEntriesForRequest) => {
        const channel = requestChannel(req)
        if (channel === 'owner') return () => false
        const denied = await list(req)
        const inHidden = await folderRestricted(cfg.vault, channel)
        const realRel = (rel: string) => vaultRealRel(cfg.vault, rel)
        return (rel: string) => {
            const real = realRel(rel)
            if (isOwnerWriteArea(rel) || (real !== null && isOwnerWriteArea(real))) return true
            if (writeDeniedPath(denied, rel, realRel)) return true
            // a file already there may be visible by its own frontmatter; one made now would be hidden
            const given = normalizeVaultRel(rel)
            return inHidden(given) && !existsSync(join(cfg.vault, given))
        }
    }

    const mutatingHandler = createMutatingHandler({
        markSelfWritten,
        rearmSelfWritten,
        unmarkSelfWritten,
        invalidate,
        // What a person saves from the app is never a daemon run's change (daemonRuns/recorder.ts).
        userWrite: (req, paths) =>
            requestChannel(req) === 'owner' ? beginUserWrite(cfg.vault, paths) : undefined,
        noting: async (req, paths, run, keysOf) =>
            requestChannel(req) === 'owner' ? notingWrites(cfg.vault, paths, run, { keysOf, isFailed: res => res.status >= 400 }) : run(),
        refuse: async (req, paths) => {
            const refused = await writeRefusedFor(req)
            return paths.some(refused) || hiddenNow(req, paths)
        },
    })

    // Retained so stop() can close them: like gcalTicker below, a watcher outlives the server that made it.
    // `bun test core` builds hundreds of servers in one process, and every leaked recursive watch slows the
    // FSEvents stream setup of every later one.
    const watchers = startWatchers(cfg, {
        consumeSelfWritten,
        scheduleVault,
        scheduleMemory,
        movesOwed: () => void finishMoves(),
    })

    const ctx: RouteContext = {
        cfg,
        get appConfig() {
            return appConfig
        },
        get version() {
            return version
        },
        set appConfig(next) {
            appConfig = next
        },
        get server() {
            return server
        },
        get taskMigration() {
            return taskMigration
        },
        sse,
        graphCache,
        treeCache,
        rowsCache,
        tasksCache,
        bootReconcile,
        statusRunner,
        statusItems,
        invalidate,
        markSelfWritten,
        rearmSelfWritten,
        unmarkSelfWritten,
        readNoteOrEmpty,
        readNoteOrNull,
        requestChannel,
        ownerToken,
        denyEntriesForRequest,
        denyEntriesAfterRead,
        denyEntriesKept,
        hiddenNow,
        writeRefusedFor,
        mutatingHandler,
    }
    const routes: Record<string, Handler> = {
        ...agentsRoutes(ctx),
        ...aiLinesRoutes(ctx),
        ...agentProviderRoutes(ctx),
        ...ankiImportRoutes(ctx),
        ...basesRoutes(ctx),
        ...transcribeRoutes(ctx),
        ...clipRoutes(ctx),
        ...daemonRoutes(ctx),
        ...gcalRoutes(ctx),
        ...graphRoutes(ctx),
        ...memoryRoutes(ctx),
        ...modsRoutes(ctx),
        ...outsideWriteRoutes(ctx),
        ...relayRoutes(ctx),
        ...renderRoutes(ctx),
        ...settingsRoutes(ctx),
        ...systemRoutes(ctx),
        ...tasksRoutes(ctx),
        ...vaultRoutes(ctx),
        ...voiceRoutes(ctx),
    }
    const mutatingRoutes: Record<string, Handler> = {
        ...basesMutatingRoutes(ctx),
        ...transcribeMutatingRoutes(ctx),
        ...daemonMutatingRoutes(ctx),
        ...gcalMutatingRoutes(ctx),
        ...jotMutatingRoutes(ctx),
        ...linksMutatingRoutes(ctx),
        ...modsMutatingRoutes(ctx),
        ...settingsMutatingRoutes(ctx),
        ...tasksMutatingRoutes(ctx),
        ...vaultMutatingRoutes(ctx),
    }

    // What an agent's moves left in the notes hidden from it: now, and whenever one writes such a move down.
    // The next move of the same file may still be missing: then it looks again.
    const finishMoves = async () => {
        clearTimeout(moveRetry)
        const isWaiting = await finishOwed(cfg.vault, writingLinks(ctx, true))
        clearTimeout(moveRetry)
        if (isWaiting && !stopped) moveRetry = setTimeout(finishMoves, 11_000)
    }
    void finishMoves()

    // Warm the graph + tree caches off the critical path so the first webview request
    // finds them ready (or already building, and deduped) instead of paying the build
    // serially after launch. Errors are swallowed (e.g. vault dir absent in tests).
    graphCache.warm()
    treeCache.warm()

    // Fire-and-forget, like every other boot-time pass: start the task-syntax migration scan
    // once the tree build has settled (treeCache.warm() already kicked it off above — this
    // .get() dedupes onto it, per asyncCache's in-flight sharing), instead of firing it
    // immediately alongside reconcileSettings/registerVaultRoot. It walks + reads every
    // markdown file in the vault, and running that in the same breath as the graph/tree builds
    // stole CPU from both on a large vault. onScanned seeds the change tracker with each
    // scanned note's fingerprint (whether or not that note needed migrating), so a note's FIRST
    // save after boot can be classified content-only instead of forced structural — see
    // changeClassifier.ts's seed(). Independent of, and does not reorder, the graph→tree+rows+
    // tasks→view-layouts chain immediately below (both simply await the same treeCache).
    if (skipTaskMigrate) {
        // Wave 3 review (M2): report a FINISHED no-op immediately, not `ran: null` forever —
        // `null` means "hasn't finished yet" (see GET /tasks/migration's comment), and the app's
        // poll (app/src/migrationPoll.ts) would otherwise retry for its whole backoff budget
        // waiting on a result that will never arrive.
        taskMigration = emptyMigrationReport()
    } else {
        void treeCache
            .get()
            .catch(() => {})
            .then(() => cfg.beforeTaskMigration?.())
            .then(() =>
                runTaskMigration(cfg.vault, {
                    // A note born during boot is left unseeded: its watcher event may not have been
                    // classified yet, and a seeded baseline would report it content-only (dirty
                    // neither graph nor tree) so it never reaches the sidebar.
                    onScanned: note => {
                        if (
                            Math.floor(
                                Math.max(
                                    note.stat.birthtimeMs,
                                    note.stat.ctimeMs,
                                ),
                            ) >= bootStartedMs
                        )
                            return
                        tracker.seed(note.rel, note.fingerprint)
                    },
                }),
            )
            .then(r => {
                taskMigration = r
            })
            .catch(() => {})
    }

    // Once the graph is ready, warm tree (already building above — .get() dedupes onto it)
    // alongside the bases rows + tasks feeds, so the first base render doesn't pay the ~400ms
    // cold vault walk (the "first base loads slowly" cost) and the sidebar isn't left waiting
    // behind view-layout CPU. ONLY THEN compute the 2nd/3rd-brain view layouts and attach them to
    // the cached graph object in place (exactly as GET /graph/views does) — this is unrequested
    // work (nothing has asked for a brain-mode switch yet), and its force-sim CPU previously ran
    // right after the graph, on the single JS thread, ahead of — and delaying — /tree and the
    // feeds. Moving it last means the first brain-mode switch still finds it precomputed (instant
    // instead of a cold subgraph layout on click); it just no longer starves everything else on
    // the boot critical path to get there. Being unrequested, it is also `speculative` and carries a
    // controller of its own per pass (viewWarmup): a graph invalidation while it runs cancels it — even mid
    // full settle — so it never holds the layout worker ahead of the rebuild a real edit needs, and the next
    // pass runs on the rebuilt graph. After boot it keeps going: see warmViews below.

    // Keeps the 2nd/3rd-brain view layouts warm for the graph as it is NOW: one pass after boot, then one
    // more after every graph invalidation (a structural edit, a daemon memory write). Before this, views
    // were computed once at boot and any later structural edit dropped them, so the next brain-mode switch
    // paid a cold subgraph layout — and an edit landing DURING the boot pass aborted it for good. A pass is
    // speculative, so it never holds the layout worker ahead of a requested rebuild; a burst of edits
    // costs one aborted pass per invalidation and one completed pass once the graph settles.
    //
    // It builds nothing while no SSE client is connected: the warmed layouts only serve a connected app's
    // next brain-mode switch, and a structural edit made with no client (a sync, an agent, a CLI run) used
    // to cost a graph build and a force-sim pass nobody asked for. It parks until a client subscribes, then
    // warms the graph as it is by then; GET /graph and GET /graph/views build on demand either way.
    const warmViews = async (): Promise<void> => {
        while (!stopped) {
            await sse.whenSubscribed()
            if (stopped) return
            // Armed BEFORE reading the graph, so an invalidation during the read or the pass is never lost.
            const invalidated = new Promise<void>(r => (wakeViewWarmup = r))
            const g = await graphCache.get().catch(() => null)
            if (stopped) return
            // A rough graph's settle is still on the layout worker; its end invalidates the graph and
            // wakes this loop for the settled one.
            if (g && !g.layoutPending) {
                const warmup = new AbortController()
                viewWarmup = warmup
                try {
                    g.views = await computeViewLayouts(g, cfg.vault, {
                        signal: warmup.signal,
                        speculative: true,
                    })
                } catch {
                    // Aborted by an invalidation (the next pass picks it up) or a failed layout (retried
                    // on the next invalidation rather than spun on) — either way, wait below.
                } finally {
                    if (viewWarmup === warmup) viewWarmup = null
                }
            }
            await invalidated
        }
    }

    void graphCache
        .get()
        .then(() =>
            Promise.allSettled([
                treeCache.get(),
                rowsCache.get(),
                tasksCache.get(),
            ]),
        )
        .then(() => warmViews())
        .catch(() => {})

    const wsDeps: WsDeps = {
        cfg,
        appConfig: () => appConfig,
        effectiveMemoryDir,
    }
    putBackLeft()
    void findProcessVaults(cfg.vault).catch(() => {})
    const answered = inOrder()
    const server = Bun.serve<WsData>({
        port: cfg.port ?? 4321,
        // Loopback only: every client (the app, the CLI, the relay, the Tauri shell) runs on this
        // machine, and Bun's default of every interface would let any device on the same network
        // call these routes. `localhost` would bind only ::1 here; 127.0.0.1 also answers
        // `http://localhost:…`, which every client uses.
        hostname: '127.0.0.1',
        // Bun's default idleTimeout is 10s, which would drop a connection mid-request for the
        // few slow handlers we have (notably long export/GCal-sync requests). 255s is Bun's
        // max; long enough for those, harmless for everything else.
        idleTimeout: 255,
        async fetch(req, server) {
            const url = new URL(req.url)
            const refused = refuseAccess(req, url, ownerToken)
            if (refused) return refused
            if (req.method === 'OPTIONS') return withCors(new Response(null), req)
            // The key of an agent's shell is for a vault that hides nothing. Where this one does, the shell may be one of
            // another vault or of a chat from before, so it sees what every agent may.
            if (credentialOf(req, url, ownerToken) === 'shell' && (await mayHide(cfg.vault))) req.headers.set(CHANNEL_HEADER, 'daemon')
            // A mod's `bismuth.fetch` never reaches a Bismuth core, whatever address led here.
            if (req.headers.has(MOD_FETCH_HEADER))
                return withCors(error('a mod cannot fetch from the app itself', 403), req)

            // The first phrase of a dictation waits for the speech model's download, longer than any
            // idle timeout. The speech engine has its own limits. Only the owner's call is let wait.
            if (url.pathname === '/voice/hear' && req.method === 'POST' && requestChannel(req) === 'owner')
                server.timeout(req, 0)
            // An ai turn over many notes may say nothing for longer too, and ends at its own limit.
            // So does a question that waits for the person.
            if (['/outside-write', '/process-change'].includes(url.pathname) && req.method === 'POST' && requestChannel(req) === 'owner') server.timeout(req, 0)
            if (url.pathname === '/ask' && req.method === 'POST') server.timeout(req, 0)
            // Disconnecting waits for a running sync, and the first one of a large calendar is slow.
            if (url.pathname === '/gcal/disconnect' && req.method === 'POST' && requestChannel(req) === 'owner') server.timeout(req, 0)

            const upgrade = handleUpgrade(req, url, server, wsDeps)
            if (upgrade) return upgrade

            const channel = requestChannel(req)
            const answer = () => dispatchRoute(req, url, cfg, routes, mutatingRoutes)
            if (channel !== 'owner') return writingAs({ by: channel === 'daemon' ? 'daemon' : 'chat' }, answer)
            if (req.method === 'GET') return forRequest(url.pathname, req.headers, writerOfCommand, answer)
            const from = server.requestIP(req)?.port
            const find = async () => (from === undefined || server.port === undefined ? undefined : writerOfConnection(from, server.port))
            return answered(cfg.vault, find, sender => forRequest(url.pathname, req.headers, writerOfCommand, answer, sender))
        },

        websocket: createWebsocketHandlers(wsDeps),
    })

    // Drop this core's discovery record (~/.bismuth/run/<vault>.json = {port, vault, pid, token}) now
    // that Bun.serve has bound its (possibly dynamic) port, so an out-of-app caller — the `bismuth
    // app …` CLI, the launchd daemon — can find which port serves this vault AND this boot's owner
    // token, which it presents on every request (cli/src/http.ts).
    // Best-effort; cleaned up on exit. Written 0600 (runRegistry.ts) since it now carries a secret.
    if (typeof server.port === 'number') {
        writeRunRecord({
            port: server.port,
            vault: cfg.vault,
            pid: process.pid,
            token: ownerToken,
        })
        registerAgentAppAccess(cfg.vault, server.port, ownerToken)
    }

    // Sweep last session's leftovers out of the chat scratch dir (~/.bismuth/tmp — files staged
    // by POST /tmp-file so a pasted chat attachment has a readable path). Staging only happens on
    // a user gesture, so there is nothing to justify a background timer; pruning what the previous
    // run left behind is the behaviour that matters. Best-effort — a fire-and-forget promise so a
    // slow/unreadable scratch dir never delays boot.
    void pruneTmpFiles().catch(() => {})
    // And the folders of agents in vaults that hide files, which are made only while such a vault is in use.
    void sweepAgentTempHourly()

    // Pre-warm one login shell so the first terminal tab paints its prompt instantly
    // (cwd = vault, reporting to this server's port). Guarded so a spawn failure here can
    // never take the server down — terminals still cold-spawn on demand.
    try {
        prewarmPool(cfg.vault, server.port, effectiveMemoryDir())
    } catch {
        /* pre-warm is best-effort */
    }

    const gcalTicker = startGcalTicker(cfg, () => appConfig)

    // Teardown rides the verbs a caller already uses to shut a server down — rather than a separate
    // disposer or an augmented return type, so the returned value stays exactly Bun's `Server` and
    // every existing call site is unchanged. Anything else would leave the leak in place for
    // every caller that didn't adopt the new API, which is the whole problem. Idempotent
    // (clearInterval on a cleared handle is a no-op), and stop()'s argument + Promise result are
    // forwarded untouched, so `stop()` / `stop(true)` behave as before in every other respect.
    const stopHttp = server.stop.bind(server)
    const shutdown = (closeActiveConnections?: boolean): Promise<void> => {
        stopped = true
        // Aborts an in-flight graph build and the boot view warm-up, freeing the shared layout worker.
        graphCache.invalidate()
        clearInterval(gcalTicker)
        clearTimeout(moveRetry)
        clearTimeout(keyTimer)
        for (const w of watchers.splice(0)) w.close()
        if (typeof server.port === 'number') unregisterAgentAppAccess(cfg.vault, server.port)
        return stopHttp(closeActiveConnections)
    }
    server.stop = shutdown

    // Bun's `Server` is `Disposable`, so `using server = createServer(…)` is a SECOND shutdown verb:
    // it closes the listener through Bun's own `Symbol.dispose` without ever reaching stop() above.
    // Route it through the same teardown, or a disposed server keeps ticking. Defined rather than
    // assigned because Bun's prototype property is non-writable (`writable: false`) — a plain
    // assignment throws in strict mode, which every module here is.
    Object.defineProperty(server, Symbol.dispose, {
        value: () => {
            void shutdown(true)
        },
        configurable: true,
    })

    Object.defineProperty(server, 'routeKeys', {
        value: [...Object.keys(routes), ...Object.keys(mutatingRoutes)],
    })

    return server
}

if (import.meta.main && !isEmbedWorker) runStandalone(createServer)

