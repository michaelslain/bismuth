// core/src/changeClassifier.ts
//
// Decides whether a file change actually affects the knowledge graph or the file
// tree. The graph is built only from a note's wikilinks + tags; the tree shows
// only structure + the frontmatter `icon`/`visibility`/`theme`. Everything else in a
// file's content (prose, task lines, status tables, other frontmatter values) is
// irrelevant to both.
//
// This lets the server stay completely silent toward graph/tree consumers when a
// file is rewritten without changing its connections — e.g. a bot status file
// that gets stamped with a fresh timestamp every couple of seconds.
import { baseFormatOf, readBaseConfigRaw } from './bases/baseFile'
import { FRONTMATTER_REGEX, parseFrontmatter } from './frontmatter'
import { themeProperty } from './fileThemes'
import { extractTags } from './tags'
import { extractWikilinks } from './wikilinks'

export interface Fingerprint {
    /** Wikilink targets, order-independent. */
    links: string
    /** Tags, order-independent. */
    tags: string
    /** Frontmatter `icon`, or "" if absent. */
    icon: string
    /** Frontmatter `visibility`, or "" if absent. */
    visibility: string
    /** Frontmatter `theme` that can be a theme's name, or "" if absent. */
    theme: string
}

/** What a change touched. */
export interface Dirty {
    graph: boolean
    tree: boolean
}

const norm = (xs: readonly string[]): string =>
    [...new Set(xs)].sort().join('\n')

/** A `visibility` that is no text hides the note (visibility.ts). */
const levelOf = (v: unknown): string => (typeof v === 'string' ? v : v === undefined || v === null ? '' : 'hidden')

/**
 * The fingerprint of a note whose fields are already parsed (see parsedNotes.ts), so the
 * tracker never re-parses a note the rest of core has parsed. `raw` is still needed to tell a
 * JSON Lines base apart; for one, `data`/`links`/`tags` are ignored. Deep-equal to
 * `extractFingerprint(raw)` for the fields that function would have derived itself.
 */
export function fingerprintOfParsed(
    raw: string,
    data: Record<string, unknown>,
    links: readonly string[],
    tags: readonly string[],
): Fingerprint {
    // A JSON Lines base: only line 1 (the config) shows in the tree; its rows feed neither
    // the graph nor the tree, so a row-only edit fingerprints identically.
    if (baseFormatOf(raw) === 'jsonl') {
        const cfg = readBaseConfigRaw(raw) ?? {}
        return {
            links: '',
            tags: '',
            icon: typeof cfg.icon === 'string' ? cfg.icon : '',
            visibility: levelOf(cfg.visibility),
            theme: themeProperty(cfg) ?? '',
        }
    }
    return {
        links: norm(links),
        tags: norm(tags),
        icon: typeof data.icon === 'string' ? data.icon : '',
        // frontmatter that does not read hides the note where it names the key (visibility.ts)
        visibility: levelOf(data.visibility) || (Object.keys(data).length === 0 && /visibility/i.test(raw.match(FRONTMATTER_REGEX)?.[1] ?? '') ? 'not read' : ''),
        theme: themeProperty(data) ?? '',
    }
}

/** Derive the graph/tree-relevant fingerprint of a note from its raw content. */
export function extractFingerprint(content: string): Fingerprint {
    if (baseFormatOf(content) === 'jsonl')
        return fingerprintOfParsed(content, {}, [], [])
    const { data, body } = parseFrontmatter(content)
    return fingerprintOfParsed(
        content,
        data,
        extractWikilinks(content),
        extractTags(data, body),
    )
}

/**
 * How many debounce intervals a batch may keep growing before it is flushed anyway.
 * The file watcher coalesces with a RESETTING debounce, which alone has no upper bound:
 * while something writes faster than `debounceMs` — an agent editing a run of files over
 * a terminal/chat session, a bulk move, a git checkout — the timer is re-armed on every
 * event and the sidebar/graph never refresh until the writer finally pauses. Capping the
 * total window keeps bursts coalesced while guaranteeing the UI still updates during one.
 * Derived from the configured debounce (rather than a separate setting) so raising
 * `server.fileWatchDebounceMs` widens both windows together.
 */
export const MAX_COALESCE_INTERVALS = 4

/**
 * Delay before flushing the pending watch batch: the normal debounce, shortened so the
 * batch never spans more than `MAX_COALESCE_INTERVALS * debounceMs` from its first event.
 * `firstPendingAt === 0` means the batch is empty (nothing accumulating yet).
 * Never negative — an already-overdue batch flushes on the next tick.
 */
export function flushDelayMs(
    now: number,
    firstPendingAt: number,
    debounceMs: number,
): number {
    if (firstPendingAt === 0) return debounceMs
    const deadline = firstPendingAt + debounceMs * MAX_COALESCE_INTERVALS
    return Math.max(0, Math.min(debounceMs, deadline - now))
}

/** True when a changed path is the vault settings file (drives registry re-parse + SSE).
 *  Settings live in the single `.settings` file; the legacy root `settings.yaml` and the interim
 *  `.settings/settings.yaml` are still matched during the migration window. */
export function isSettingsPath(path: string): boolean {
    return (
        path === '.settings' ||
        path === 'settings.yaml' ||
        path === '.settings/settings.yaml'
    )
}

/**
 * Compare a file's previous and current fingerprints.
 * - A missing prev (new/first-seen file) or missing next (deleted file) is
 *   treated as fully structural — both graph and tree are dirty.
 * - Otherwise, links/tags drive the graph; icon, visibility and theme drive the tree.
 */
export function diffFingerprints(
    prev: Fingerprint | undefined,
    next: Fingerprint | null,
): Dirty {
    if (!prev || !next) return { graph: true, tree: true }
    return {
        graph: prev.links !== next.links || prev.tags !== next.tags,
        tree: prev.icon !== next.icon || prev.visibility !== next.visibility || prev.theme !== next.theme,
    }
}

/** Reads a note's current fingerprint, or null if it no longer exists. */
export type ReadFingerprint = (path: string) => Promise<Fingerprint | null>

export interface ChangeTracker {
    /**
     * Re-fingerprint each changed path against its last-known state and report the
     * aggregate dirtiness. Updates the internal store as it goes, so the next call
     * compares against this one.
     */
    classify(paths: string[], read: ReadFingerprint): Promise<Dirty>
    /**
     * Record `path`'s fingerprint WITHOUT going through classify — for the boot-time
     * task-migration scan, which reads every note anyway and can hand its fingerprint over so the
     * tracker already knows every note's baseline before the first save lands. A no-op if the
     * path already has a fingerprint (from an earlier seed OR an earlier classify), so a boot
     * scan can never clobber state a real change has already recorded.
     */
    seed(path: string, fp: Fingerprint): void
    /** The folder is gone: a note that later appears under it is a new one, however like the old. */
    forgetFolder(folder: string): void
}

/** Stateful tracker of per-file fingerprints, decoupled from any file system. */
export function createChangeTracker(): ChangeTracker {
    const fps = new Map<string, Fingerprint>()
    return {
        async classify(paths, read) {
            let graph = false
            let tree = false
            for (const p of paths) {
                const next = await read(p)
                const prev = fps.get(p)
                const d = diffFingerprints(prev, next)
                graph ||= d.graph
                tree ||= d.tree
                if (next) fps.set(p, next)
                else fps.delete(p)
            }
            return { graph, tree }
        },
        seed(path, fp) {
            if (!fps.has(path)) fps.set(path, fp)
        },
        forgetFolder(folder) {
            for (const p of fps.keys()) if (p.startsWith(`${folder}/`)) fps.delete(p)
        },
    }
}

/**
 * Tracks which `.themes/*.yaml` files exist, so a change event can be told apart as a create,
 * an edit or a delete. The tree lists the `.themes` folder's files, so only a create or delete
 * is structural; an autosave of an EXISTING theme file changes nothing the tree shows (the app
 * refetches `GET /themes` itself off the SSE `paths`).
 */
export interface ThemeFileTracker {
    /** Record a change to `path`; true when the TREE is dirty (the file appeared or vanished). */
    classify(path: string, existsNow: boolean): boolean
}

/** `known` seeds the files already on disk at boot, so the first edit of one is not a "create". */
export function createThemeFileTracker(
    known: Iterable<string>,
): ThemeFileTracker {
    const files = new Set(known)
    return {
        classify(path, existsNow) {
            const wasKnown = files.has(path)
            if (existsNow) files.add(path)
            else files.delete(path)
            return wasKnown !== existsNow
        },
    }
}

/** One stat of a changed path: whether it exists (a file OR a folder) and when it was born. */
export interface PathStat {
    exists: boolean
    /** Birth time in epoch ms (ctime where the filesystem records no birth time); 0 when absent. */
    bornMs: number
}

/**
 * Tracks which non-markdown files and folders exist, so a change event can be told apart as a
 * create/delete (structural: tree + graph) or a content-only rewrite of an existing file (neither).
 * It starts empty and is seeded from an async walk that runs off the boot path:
 * - before the seed lands, every event is structural, since what was there before is unknown;
 * - a path an event saw before the seed landed keeps what the event saw, not what the walk listed;
 * - a listed path born after the walk started may be a create whose own event is still in flight,
 *   so its first event after the seed is structural.
 */
export interface PresenceTracker {
    /** Record a change to `path`; true when the tree and graph are dirty (it appeared or vanished). */
    classify(path: string, now: PathStat): boolean
    /** Merge the boot walk's listing; `startedMs` is when the walk began (epoch ms). */
    seed(paths: Iterable<string>, startedMs: number): void
}

export function createPresenceTracker(): PresenceTracker {
    const present = new Set<string>()
    // Paths an event classified before the seed landed.
    const touched = new Set<string>()
    // Paths the seed listed that no event has classified since.
    const listed = new Set<string>()
    let walkStartedMs: number | null = null
    const record = (path: string, exists: boolean) => {
        if (exists) present.add(path)
        else present.delete(path)
    }
    return {
        classify(path, now) {
            if (walkStartedMs === null) {
                touched.add(path)
                record(path, now.exists)
                return true
            }
            let wasKnown = present.has(path)
            if (
                listed.delete(path) &&
                now.exists &&
                Math.floor(now.bornMs) > walkStartedMs
            )
                wasKnown = false
            if (!now.exists) {
                // a folder's children are listed once at boot and never pruned by folder events
                for (const q of present)
                    if (q.startsWith(path + '/')) present.delete(q)
                record(path, false)
                // any delete is structural; dot-prefixed atomic-write temp names are dropped by
                // isWatchIgnored before they reach the classifier
                return true
            }
            record(path, true)
            return !wasKnown
        },
        seed(paths, startedMs) {
            for (const p of paths) {
                if (touched.has(p)) continue
                present.add(p)
                listed.add(p)
            }
            touched.clear()
            walkStartedMs = startedMs
        },
    }
}
