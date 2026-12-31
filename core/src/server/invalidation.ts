// core/src/server/invalidation.ts

import { dirname, join, resolve } from 'node:path'
import { statSync, readdirSync } from 'node:fs'
import { isBasePath } from '../bases/baseFile'
import { isAiLinesPath } from '../aiLines/place'
import { forgetParsedNotes, getParsedNote } from '../parsedNotes'
import { walkDir } from '../files'
import { isTreeListedName } from '../fileKinds'
import { scheduleBackup, snapshotMessage, memoryHolder, memoryLeftOut } from '../backup'
import { patchVaultRows } from '../basesData'
import { patchTaskRows } from '../bases/tasksData'
import { setPoolMemoryDir } from '../terminal'
import { isThemePath } from '../theme/customTheme'
import {
    isWatchIgnored,
    isSystemFolderPath,
    isDaemonMemoryPath,
    isModPath,
} from '../watchSkip'
import {
    createChangeTracker,
    createThemeFileTracker,
    createPresenceTracker,
    type Fingerprint,
    type PathStat,
    isSettingsPath,
    flushDelayMs,
} from '../changeClassifier'
import { fullAutoOf } from '../fullAuto'
import { loadAppConfig, type AppConfig } from '../settings'
import { readVaultSettingsDoc } from '@bismuth/memory'
import { followHiddenNotes, invalidateChatVisibility } from '../chat'
import { syncOpenAtLogin } from '../openAtLogin'
import { invalidateSearchIndex, updateSearchIndex } from '../search'
import { invalidateBrain } from '../brain'
import { invalidateRecallDenyPlans } from '../memoryRecall'
import { syncVaultEmbeddings } from '../vaultEmbed'
import { syncImageDescriptions } from '../imageDescribe'
import { followInkSetting, syncInkText } from '../inkRead'
import { migrateDaemonState } from '../daemon'
import type { RouteContext } from '../routes/context'
import { isDaemonRuntimeNoise } from './daemonNoise'
import { createBaseIndex } from './baseIndex'
import { asModFiles } from '../mods/modConsent'

export type InvalidationDeps = Pick<
    RouteContext,
    'cfg' | 'sse' | 'graphCache' | 'treeCache' | 'rowsCache' | 'tasksCache'
> & {
    /** When this server booted (epoch ms). */
    startedMs: number
    getAppConfig(): AppConfig
    setAppConfig(next: AppConfig): void
    effectiveMemoryDir(): string | undefined
    /** Bumps the server's vault version and returns the new one. */
    bumpVersion(): number
    /** Has the next request work out anew which notes are hidden from it. */
    forgetDenied(): void
    /** A change is being taken in; what it returns is told whether it only changed the text of notes (denyMemo.ts). */
    changing?(): (isQuiet: boolean) => void
    /** `.settings` was changed. */
    settingsChanged?(): void
    /** The rows feeds hold the changes to `paths` now; null when they were dropped as a whole. */
    feedsFollowed(paths: string[] | null): void
}

/** Watcher batching + change classification + cache invalidation, over the server's caches. */
export function createInvalidation(deps: InvalidationDeps) {
    const { cfg, sse, graphCache, treeCache, rowsCache, tasksCache } = deps
    const bootStartedMs = deps.startedMs
    let debounceTimer: ReturnType<typeof setTimeout> | null = null
    // When the current pending batch received its first event (0 = no batch pending).
    // Bounds the resetting debounce — see flushDelayMs.
    let firstPendingAt = 0
    let pendingVault = new Set<string>()
    let pendingVaultUnknown = false
    let pendingMemory = false

    // Tracks each note's graph/tree-relevant fingerprint (wikilinks + tags + icon),
    // so we can stay silent toward graph/tree consumers when a file is rewritten
    // without changing its connections — e.g. a bot status file restamped every
    // couple of seconds.
    const tracker = createChangeTracker()
    // The fingerprint a changed path currently has, read through the shared parse cache
    // (parsedNotes.ts) so a classify costs no second parse of a note the graph or rows build has.
    const readFingerprint = async (p: string): Promise<Fingerprint | null> =>
        (await getParsedNote(cfg.vault, p))?.fingerprint ?? null
    // `.themes/*.yaml` files already present at boot, so the first autosave of one is an edit.
    const themeFileExists = (rel: string) => {
        try {
            return statSync(join(cfg.vault, rel)).isFile()
        } catch {
            return false
        }
    }
    const pathStat = (rel: string): PathStat => {
        try {
            const st = statSync(join(cfg.vault, rel))
            return { exists: true, bornMs: st.birthtimeMs || st.ctimeMs }
        } catch {
            return { exists: false, bornMs: 0 }
        }
    }
    // `*.base.jsonl` files and their line-1 fingerprints: a write to an existing base changes no link,
    // tag or icon (a base is not a graph node), so only a create/delete/rename dirties the tree + graph.
    // Seeded by an async listing off the boot path; an event before it lands is a first sighting.
    const bases = createBaseIndex({
        vault: cfg.vault,
        startedMs: bootStartedMs,
        stat: pathStat,
        beforeSeed: cfg.beforeBaseSeed,
    })
    void bases.seed()
    // Non-markdown files and folders (pdfs, images, `.draw` sidecars): a write to an existing file
    // changes nothing the tree or graph shows, so only a create/delete/rename is structural. The
    // listing comes from an async walkDir (dot-entries skipped, as the watcher drops them) that runs
    // off the boot path; createPresenceTracker treats every event before it lands as structural.
    const otherFiles = createPresenceTracker()
    // Folders seen under the vault, each with which folder it is, apart from its name. A moved or
    // deleted folder arrives as its own path alone, so this is what tells that a path which is gone
    // was a folder, and that a path which is still one is another folder now. '' is not known.
    const folders = new Map<string, string>()
    const folderId = (rel: string): string | null => {
        const st = statSync(join(cfg.vault, rel), { throwIfNoEntry: false })
        return st?.isDirectory() ? `${st.dev}-${st.ino}-${st.birthtimeMs}` : null
    }
    let foldersSeeded = false
    walkDir(cfg.vault, (d, rel) => d.isDirectory() || !rel.endsWith('.md'))
        .then(entries => {
            otherFiles.seed(
                entries.map(e => e.rel),
                bootStartedMs,
            )
            for (const e of entries) {
                if (!e.isDir || folders.has(e.rel)) continue
                const st = statSync(join(cfg.vault, e.rel), { throwIfNoEntry: false })
                // one touched since boot may have been swapped after a cache read the old one
                const untouched = !!st && st.ctimeMs < bootStartedMs
                folders.set(e.rel, untouched ? (folderId(e.rel) ?? '') : '')
            }
            foldersSeeded = true
        })
        .catch(() => otherFiles.seed([], bootStartedMs))

    /** Whether one of `paths` is a folder that took the place of another of the same name since it was last
     *  seen. Nothing says what either holds, so the caller has every index rebuilt. */
    function swapsFolder(paths: string[]): boolean {
        let swapped = false
        for (const p of paths) {
            const was = folders.get(p)
            if (was === undefined) continue
            const now = folderId(p)
            if (now === null || now === was) continue
            swapped = true
            folders.set(p, now)
            forgetUnder(p)
            otherFiles.classify(p, { exists: false, bornMs: 0 })
            otherFiles.classify(p, pathStat(p))
        }
        return swapped
    }

    /** What was under the folder `p` is not what a later change there names. */
    function forgetUnder(p: string): void {
        for (const f of folders.keys()) if (f.startsWith(`${p}/`)) folders.delete(f)
        tracker.forgetFolder(p)
        bases.forgetFolder(p)
    }

    // The visibility rules in `.settings`, as last read. A chat's rules are fixed when it starts, so an edit
    // of them that no route made (by hand, or a `bismuth move` that took a folder's rule along) has to
    // flag the open chats here. A file that does not parse says nothing about the rules and changes nothing.
    const readRules = async (): Promise<string | null> => {
        const doc = (await readVaultSettingsDoc(cfg.vault, { strict: true })) as Record<string, unknown> | null
        return JSON.stringify([doc?.folderVisibility ?? null, doc?.chatVisibility ?? null])
    }
    let rules = readRules().catch(() => null)
    const followRules = () =>
        (rules = rules.then(async before => {
            const now = await readRules().catch(() => null)
            if (now === null || now === before) return before
            invalidateChatVisibility()
            return now
        }))

    /** Whether `paths` moved a folder in or out: every index is keyed by file, so what it holds
     *  under that folder is then unknown. */
    function movesFolder(paths: string[]): boolean {
        let moved = false
        const parents: string[] = []
        for (const p of paths) {
            const segs = p.split('/')
            if (segs.some(s => s.startsWith('.'))) continue
            const st = statSync(join(cfg.vault, p), { throwIfNoEntry: false })
            if (st) {
                if (st.isDirectory() && !folders.has(p)) {
                    moved = true
                    folders.set(p, folderId(p) ?? '')
                }
                for (let i = 1; i < segs.length; i++)
                    parents.push(segs.slice(0, i).join('/'))
            } else if (folders.delete(p)) {
                moved = true
                for (const f of folders.keys())
                    if (f.startsWith(`${p}/`)) folders.delete(f)
            } else if (!foldersSeeded && !isTreeListedName(p)) moved = true
        }
        // Added last, so a note listed beside its new folder does not make the folder look known.
        for (const f of parents) if (!folders.has(f)) folders.set(f, folderId(f) ?? '')
        return moved
    }
    const themeFiles = createThemeFileTracker(
        (() => {
            try {
                return readdirSync(join(cfg.vault, '.themes'))
                    .map(n => `.themes/${n}`)
                    .filter(isThemePath)
            } catch {
                return []
            }
        })(),
    )
    // Before anything takes the changed notes in: one just hidden is then on the list of hidden notes by
    // the time a feed holds it.
    const forgetHidden = () => {
        deps.forgetDenied()
        invalidateRecallDenyPlans(cfg.vault)
    }

    // Clear only the caches a change touched, bump version, and tell subscribers
    // exactly what's dirty. We always bump version (so the editor can reconcile an
    // externally-edited open file), but graph/tree consumers skip refetching when
    // their `dirty` flag is false.
    async function applyDirty(
        paths: string[],
        dirty: { graph: boolean; tree: boolean },
        vaultTouched = true,
        swapped = false,
    ): Promise<{ moved: boolean }> {
        if (dirty.graph) graphCache.invalidate()
        if (dirty.tree) treeCache.invalidate()
        // A write under `.mods/` rides the SSE `paths` and nothing else: a mod's files are not notes,
        // so they never reach the search index, the rows feeds or the embeddings.
        const ofNotes = paths.filter(p => !isModPath(p) && !isAiLinesPath(p))
        if (paths.length > 0 && ofNotes.length === 0) vaultTouched = false
        // The notes an index can patch one by one; empty when the extent is unknown, which makes
        // each of them rebuild.
        const moved = vaultTouched && movesFolder(ofNotes)
        const changed = vaultTouched && !moved && !swapped ? ofNotes : []
        // Search index, rows, and tasks are all built purely from vault notes, so a batch that
        // touched only the memory dir (3rd brain, no vault paths) has nothing for them to react
        // to — skip the drop/rebuild entirely so a daemon memory write doesn't force the next
        // /search, /rows, or /tasks request to pay a full vault re-walk for no content change.
        // The brain block's vault map is built from the notes, so any vault change drops it.
        if (vaultTouched) invalidateBrain(cfg.vault)
        if (vaultTouched) followHiddenNotes(cfg.vault, paths)
        if (vaultTouched)
            syncVaultEmbeddings(cfg.vault, changed.length > 0 ? changed : undefined)
        if (vaultTouched)
            void syncImageDescriptions(
                cfg.vault,
                changed.length > 0 ? changed : undefined,
            )
        if (vaultTouched) void syncInkText(cfg.vault, changed.length > 0 ? changed : undefined)
        if (vaultTouched) {
            // The search index covers note bodies (and basenames/headings/tags), so even a content-only edit
            // that's dirty to neither graph nor tree changes search results. When we know exactly which paths
            // changed, patch just those docs in place (re-read one file, not the whole vault); otherwise (an
            // unknown-extent change) drop the index so the next /search rebuilds from current files. The patch
            // is fire-and-forget: a search landing in the brief window before it resolves can return results one
            // edit stale, which self-heals on the next search; on patch failure we fall back to a full drop.
            if (changed.length > 0)
                void updateSearchIndex(cfg.vault, changed).catch(() =>
                    invalidateSearchIndex(cfg.vault),
                )
            else invalidateSearchIndex(cfg.vault)
            // Bases rows feed: patch just the changed notes into the cached Row[] instead of dropping it
            // and re-parsing the whole vault on the next base render (the ~400ms "base loads slowly right
            // after I typed" cost). Unlike the search patch this is AWAITED before the SSE publish below,
            // because a base render persists on screen — a client that refetches /rows on the event must
            // see the patched feed, not a one-edit-stale one. Patching reads only the changed notes (~1ms).
            if (changed.length > 0)
                await patchVaultRows(cfg.vault, changed, rowsCache).catch(() =>
                    rowsCache.invalidate(),
                )
            else rowsCache.invalidate()
            // Tasks feed: same patch-in-place as the rows feed above, for the same reason —
            // a client refetching POST /rows for a tasks-source base after this event must
            // see the patched feed, not a stale one. Awaited before the SSE publish below.
            if (changed.length > 0)
                await patchTaskRows(cfg.vault, changed, tasksCache).catch(() =>
                    tasksCache.invalidate(),
                )
            else tasksCache.invalidate()
            deps.feedsFollowed(changed.length > 0 ? changed : null)
        }
        const version = deps.bumpVersion()
        invalidateRecallDenyPlans(cfg.vault)
        // a mod can be a link to a folder of the vault: the app knows its files by where the mod is
        sse.publish({ version, paths: [...paths, ...asModFiles(cfg.vault, paths)], dirty })
        // A swapped folder changes files nobody named, beside the ones named above.
        if (swapped) sse.publish({ version: deps.bumpVersion(), paths: [], dirty })
        return { moved }
    }

    /** Whether a change of `paths` left every note's level as it was, by what they are and what was found of them. */
    const isQuiet = (paths: string[], dirty: { tree: boolean }, moved: boolean): boolean =>
        paths.length > 0 && !dirty.tree && !moved && paths.every(p => p.endsWith('.md') && !p.split('/').some(s => s.startsWith('.')))

    /** Runs `work`, which takes a change in and answers whether it is a quiet one. */
    async function takeIn(work: () => Promise<boolean>): Promise<void> {
        const settle = deps.changing?.()
        let quiet = false
        try {
            quiet = await work()
        } finally {
            settle?.(quiet)
        }
    }

    // Re-fingerprint changed vault notes; report whether the graph and/or tree
    // need to change. New/deleted notes are structural (both dirty); a content-only
    // edit that touches no link, tag, or icon is dirty to neither. Non-note and
    // unreadable (e.g. directory) paths are treated as structural to be safe;
    // hidden paths (.git/.trash) never affect graph or tree and are dropped.
    async function classifyVault(
        paths: string[],
    ): Promise<{ graph: boolean; tree: boolean }> {
        let graph = false
        let tree = false
        const notePaths: string[] = []
        const basePaths: string[] = []
        for (const p of paths) {
            // settings.yaml (now under .settings/) is dot-hidden, so it must be matched
            // BEFORE the isWatchIgnored drop below.
            if (isSettingsPath(p)) {
                deps.settingsChanged?.()
                await followRules()
                // turned off by hand, it takes the person to turn it on again (fullAuto.ts)
                fullAutoOf(cfg.vault)
                // settings.yaml drives the property registry + appearance — both graph
                // and tree consumers should refetch; /schema reads it fresh on demand.
                // Also refresh the backend runtime config (debounce, heartbeat, …).
                void loadAppConfig(cfg.vault)
                    .then(c => {
                        deps.setAppConfig(c)
                        // `app.openAtLogin` may have changed: register or unregister the app.
                        void syncOpenAtLogin(c)
                        void followInkSetting(cfg.vault).catch(() => {})
                        // Enabling the daemon for this vault triggers the one-time copy-only migration of
                        // any legacy ~/.claude-bot brain into <vault>/.daemon (machine-marker-gated).
                        if (c.daemon?.enabled) migrateDaemonState(cfg.vault)
                        // The graph/tree dirty flags below invalidate synchronously, but appConfig
                        // reloads async — so re-invalidate the daemon-gated caches AFTER it lands and
                        // nudge clients to refetch, so toggling daemon.enabled/name updates the sidebar
                        // (.daemon visibility + label) and graph (3rd brain) live, without a stale frame.
                        treeCache.invalidate()
                        graphCache.invalidate()
                        // Toggling daemon.enabled flips memory injection for newly-claimed tabs.
                        setPoolMemoryDir(deps.effectiveMemoryDir())
                        const version = deps.bumpVersion()
                        invalidateRecallDenyPlans(cfg.vault)
                        sse.publish({
                            version,
                            paths: [],
                            dirty: { graph: true, tree: true },
                        })
                    })
                    .catch(() => {})
                graph = true
                tree = true
                continue
            }
            // .mods/ holds personal mods: dot-hidden but meaningful. The path rides the SSE `paths`
            // so the app refetches GET /mods itself; it never feeds the tree or the graph.
            if (isModPath(p) || isAiLinesPath(p)) continue
            // .daemon/memory is the 3rd brain (feeds the graph) AND shows in the sidebar
            // tree, so a memory-file/subfolder change must dirty both — a new/deleted
            // sub-note or sub-folder is structural to the tree the same way an ordinary
            // vault note is; a content-only rewrite isn't, so an .md path still goes
            // through the tracker below rather than forcing tree=true unconditionally.
            if (isDaemonRuntimeNoise(p)) continue // daemon logs/pids/cron-state → never refetch
            if (isDaemonMemoryPath(p)) {
                graph = true
                if (p.endsWith('.md')) notePaths.push(p)
                else tree = true
                continue
            }
            // .themes/<name>.yaml is dot-hidden but meaningful: it never feeds the graph, but
            // the tree lists `.themes` + its yaml files, so a create/delete/rename must dirty it.
            // The path also rides the SSE `paths` and the app refetches GET /themes itself.
            if (isThemePath(p)) {
                // Only a create/delete is structural; an autosave of an existing file is not.
                if (themeFiles.classify(p, themeFileExists(p))) tree = true
                continue
            }
            if (isSystemFolderPath(p)) {
                tree = true
                continue
            }
            if (isWatchIgnored(p)) continue
            if (isBasePath(p)) {
                if (await bases.isStructural(p, readFingerprint)) {
                    graph = true
                    tree = true
                    continue
                }
                // An edit of an existing base: only line 1's icon/visibility reach the tree.
                basePaths.push(p)
                continue
            }
            if (!p.endsWith('.md')) {
                // A file or folder appearing or vanishing is structural. A content-only rewrite of an
                // existing file (a pdf highlight save, a `.draw` autosave) rides the SSE `paths`, but
                // the tree and graph are unchanged.
                const now = pathStat(p)
                if (!now.exists) forgetUnder(p) // a moved or deleted folder names only itself
                if (otherFiles.classify(p, now)) {
                    graph = true
                    tree = true
                }
                continue
            }
            notePaths.push(p)
        }
        const d = await tracker.classify(notePaths, readFingerprint)
        const b = await bases.classifyEdits(basePaths, readFingerprint)
        return {
            graph: graph || d.graph || b.graph,
            tree: tree || d.tree || b.tree,
        }
    }

    // Single entry point for vault content/structure changes (API mutations +
    // file-watch). With no paths the change extent is unknown, so refresh both.
    const invalidate = (...paths: string[]): Promise<void> => takeIn(() => takeInPaths(paths))

    async function takeInPaths(paths: string[]): Promise<boolean> {
        forgetHidden()
        const swapped = swapsFolder(paths)
        // The write that triggered this may land inside the parse cache's racy window or keep its
        // mtime and size, so drop the changed notes before anything below reads them.
        forgetParsedNotes(cfg.vault, paths.length && !swapped ? paths : undefined)
        if (paths.length === 0) await followRules()
        const dirty =
            paths.length === 0
                ? { graph: true, tree: true }
                : await classifyVault(paths)
        if (swapped) dirty.graph = dirty.tree = true
        const { moved } = await applyDirty(paths, dirty, true, swapped)
        return !swapped && isQuiet(paths, dirty, moved)
    }

    /** Schedule vault changes for debounced processing. */
    function scheduleVault(path?: string): void {
        if (path) pendingVault.add(path)
        else pendingVaultUnknown = true
        arm()
    }

    /** Schedule memory changes for debounced processing. */
    function scheduleMemory(): void {
        pendingMemory = true
        arm()
    }

    function arm() {
        // Stamp when this batch started accumulating so flushDelayMs can cap how long the
        // resetting debounce may keep deferring it (see MAX_COALESCE_INTERVALS): without the
        // cap, anything writing faster than the debounce — an agent editing a run of files
        // from a terminal/chat session, a bulk move — re-arms the timer forever and the
        // sidebar/graph never update until the writer stops.
        if (firstPendingAt === 0) firstPendingAt = Date.now()
        if (debounceTimer !== null) clearTimeout(debounceTimer)
        debounceTimer = setTimeout(
            () => {
                debounceTimer = null
                firstPendingAt = 0
                forgetHidden()
                const vaultPaths = [...pendingVault]
                const swapped = swapsFolder(vaultPaths)
                const unknown = pendingVaultUnknown
                const memory = pendingMemory
                pendingVault.clear()
                pendingVaultUnknown = false
                pendingMemory = false
                void takeIn(async () => {
                    let dirty = { graph: false, tree: false }
                    // An event of unknown extent names no path, but the settings and themes are read
                    // again only where they are named, here and in the app.
                    const named = unknown
                        ? vaultPaths.filter(p => isSettingsPath(p) || isThemePath(p))
                        : []
                    // An external delete, rename or edit may keep its mtime and size, or leave a
                    // dead key behind; drop every flushed path (all of them when the extent is
                    // unknown) before anything reads the notes again.
                    if (unknown || swapped) forgetParsedNotes(cfg.vault)
                    else if (vaultPaths.length)
                        forgetParsedNotes(cfg.vault, vaultPaths)
                    if (unknown) {
                        await followRules()
                        if (named.length) await classifyVault(named)
                        dirty = { graph: true, tree: true }
                    } else if (vaultPaths.length) {
                        dirty = await classifyVault(vaultPaths)
                        if (swapped) dirty.graph = dirty.tree = true
                    }
                    // This dedicated memory watcher only ever feeds the graph — it has no
                    // per-path info to classify a tree change from. In production cfg.memory
                    // IS <vault>/.daemon/memory, so the SAME writes also land on the vault
                    // watcher above, which does dirty the tree via classifyVault.
                    if (memory) {
                        dirty.graph = true
                        invalidateBrain(cfg.vault)
                        // Autosave the memory repo so it's revertable + gives the dream cron a commit
                        // history to diff against (refs/bismuth/dream). Coalesced so a burst of memory writes
                        // doesn't spam commits; best-effort, never blocks. Memory linked to a folder
                        // of notes is in the vault's snapshots instead, when those are on. In a repo of the
                        // person's, or left out by the vault's ignore rules, it is in none, and asking for
                        // one says so in the error log.
                        const inVault =
                            !!cfg.memory && memoryHolder(cfg.memory) === dirname(dirname(resolve(cfg.memory)))
                        const { vault } = deps.getAppConfig() as { vault?: { backupOnSave?: boolean } }
                        if (cfg.memory && (!inVault || memoryLeftOut(cfg.memory) !== null))
                            scheduleBackup(cfg.memory, () =>
                                snapshotMessage(new Date(), 'memory'),
                            )
                        if (inVault && vault?.backupOnSave !== false)
                            scheduleBackup(cfg.vault, () => snapshotMessage())
                    }
                    // A pure memory-dir batch (no vault paths, extent known) never touched the
                    // vault — skip the cache drops entirely.
                    const vaultTouched = unknown || vaultPaths.length > 0
                    const { moved } = await applyDirty(
                        unknown ? [] : vaultPaths,
                        dirty,
                        vaultTouched,
                        swapped && !unknown,
                    )
                    if (named.length)
                        sse.publish({ version: deps.bumpVersion(), paths: named, dirty })
                    // the notes the daemon remembers are in a folder with a level of its own
                    return !unknown && !swapped && !memory && isQuiet(vaultPaths, dirty, moved)
                })
            },
            flushDelayMs(
                Date.now(),
                firstPendingAt,
                deps.getAppConfig().server.fileWatchDebounceMs,
            ),
        )
    }

    return { invalidate, scheduleVault, scheduleMemory, tracker }
}
