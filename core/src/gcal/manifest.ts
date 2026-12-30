// core/src/gcal/manifest.ts
// Sync bookkeeping kept OUTSIDE the vault: per calendar base, the map from a Google event
// id → the local Bismuth row id (plus the last-seen etag/updated for conflict handling).
// Storing this here — rather than as columns on the event rows — keeps the calendar base
// file clean and survives the frontend's calendar serializer, which only re-emits known
// event fields and would otherwise drop any extra sync columns on the next in-app edit.
//
// PER-CALENDAR: the manifest is keyed by base path, so a vault with several synced
// calendars keeps a SEPARATE link map + sync token + calendar target per base — two
// calendars can never clobber each other's links (which the old single-base manifest's
// retarget-guard papered over by wiping links whenever the bound base changed).
import { join, resolve, posix } from 'node:path'
import { bismuthHome } from '../bismuthHome'
import {
    mkdirSync,
    readFileSync,
    rmSync,
    existsSync,
    realpathSync,
} from 'node:fs'
import { writeFileAtomicSync } from '../atomicWrite'
import { createError } from '../error'
import { closedToThisShell, leadsTo } from '../visibility'
import { withSyncLock } from './lock'
import { claimsLegacySyncKey } from './sync'
import { withoutWords } from './map'

export interface SyncLink {
    bismuthId: string
    etag?: string
    updated?: string // remote `updated` at last sync (remote-change detection)
    sig?: string // content signature at last sync (local-change detection), without the event's own words
}

/** The sync state for ONE calendar base ↔ ONE Google calendar. */
export interface BaseSync {
    lastSyncAt?: string
    syncToken?: string // Google incremental-sync token (absent → next sync is a full sync)
    calendarId?: string // the Google calendar this base was last reconciled against — if it
    // changes (the base was pointed at a different Google calendar), links + token are dropped.
    links: Record<string, SyncLink> // keyed by Google event id
}

export interface SyncManifest {
    bases: Record<string, BaseSync> // keyed by the calendar base's vault path
}

/**
 * Where the durable Google-Calendar credentials + sync manifest live: `~/.bismuth/gcal`,
 * or BISMUTH_GCAL_DIR when set (the same override BISMUTH_RUN_DIR / BISMUTH_CHAT_DIR /
 * BISMUTH_DAEMON_DIR give their machine-wide dirs). This dir holds a real refresh token and
 * sits OUTSIDE every vault, so a process that must not touch the user's Google account — a
 * test run, a sandbox — has no other way to be isolated from it. An explicit `home` argument
 * still wins, so a caller that names a home means that home.
 */
export function gcalDir(home?: string): string {
    if (home === undefined && process.env.BISMUTH_GCAL_DIR)
        return process.env.BISMUTH_GCAL_DIR
    return home === undefined
        ? bismuthHome('gcal')
        : join(home, '.bismuth', 'gcal')
}
function manifestPath(home?: string): string {
    return join(gcalDir(home), 'sync.json')
}

/** Throws when the sync state is there and this process may not open it (an agent's sandbox): read as
 *  empty, it would say a calendar was never synced, and a moved calendar would lose its links. */
export function requireOpenManifest(home?: string): void {
    if (closedToThisShell(manifestPath(home)))
        throw createError(
            'EACCES',
            'this shell cannot open the Google sync state, so nothing was done: run the same command through the bismuth_cli tool',
            403,
        )
}

/**
 * Read the sync manifest; returns an empty one if absent or unreadable, and leaves out damaged
 * entries (never throws).
 * MIGRATES the old single-base shape ({ links, basePath, syncToken, lastSyncAt }) into the
 * per-base map ({ bases: { [basePath]: { links, syncToken, lastSyncAt } } }) so an existing
 * vault keeps its links + incremental token across the upgrade.
 */
export function readManifest(home?: string): SyncManifest {
    const m = readStored(home)
    // the next write of any calendar, or `clearWords`, takes the words of every event out of the file
    for (const base of Object.values(m.bases))
        for (const link of Object.values(base?.links ?? {}))
            if (typeof link?.sig === 'string') link.sig = withoutWords(link.sig)
    return m
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** The calendars of a stored state without what is damaged. One with no links reads as never synced. One that lost a link
 *  also loses its token: only a sync without one looks for the events of rows that have no link. */
function undamaged(bases: Record<string, unknown>): Record<string, BaseSync> {
    const out: Record<string, BaseSync> = {}
    for (const [key, base] of Object.entries(bases)) {
        if (!isObject(base) || !isObject(base.links)) continue
        const all = Object.entries(base.links)
        const good = all.filter(([, l]) => isObject(l) && typeof l.bismuthId === 'string' && l.bismuthId)
        const kept = { ...base, links: Object.fromEntries(good) } as BaseSync
        if (good.length < all.length || typeof kept.syncToken !== 'string') delete kept.syncToken
        out[key] = kept
    }
    return out
}

function readStored(home?: string): SyncManifest {
    try {
        const obj = JSON.parse(
            readFileSync(manifestPath(home), 'utf8'),
        ) as Record<string, unknown>
        if (obj && typeof obj === 'object') {
            if (isObject(obj.bases)) return { bases: undamaged(obj.bases) }
            // Legacy single-base manifest → nest it under its bound base path.
            if (obj.links && typeof obj.links === 'object') {
                const basePath =
                    typeof obj.basePath === 'string' ? obj.basePath : ''
                const entry: BaseSync = {
                    links: obj.links as Record<string, SyncLink>,
                    syncToken:
                        typeof obj.syncToken === 'string'
                            ? obj.syncToken
                            : undefined,
                    lastSyncAt:
                        typeof obj.lastSyncAt === 'string'
                            ? obj.lastSyncAt
                            : undefined,
                }
                return { bases: undamaged(basePath ? { [basePath]: entry } : {}) }
            }
        }
    } catch {
        /* fall through to empty */
    }
    return { bases: {} }
}

/**
 * The manifest key for one base in one vault: `${realpath(vault)}::${basePath}`. Namespacing
 * by vault (not just base path) is the fix for the data-safety bug this file exists to close —
 * a dev/test/agent core running against a COPY of the real vault must never share the real
 * vault's links + sync token, or its Phase C (`sync.ts`) deletes the user's real Google Calendar
 * events out from under them. `realpathSync` (not the raw string) so `/tmp` and `/private/tmp`
 * spellings of the same directory agree; falls back to `path.resolve` when the vault doesn't
 * exist yet (a brand-new vault, or a test fixture vault that was never materialized on disk).
 */
export function manifestKey(vault: string, basePath: string): string {
    let v: string
    try {
        v = realpathSync(vault)
    } catch {
        v = resolve(vault)
    }
    return `${v}::${basePath}`
}

/**
 * The namespaced BaseSync entry for one base in one vault.
 *
 * Returns the namespaced entry if one already exists. Otherwise, when `claimLegacy` is true AND
 * a legacy bare entry (`m.bases[basePath]`, from before per-vault namespacing existed) is
 * present, MOVES it to the namespaced key (deletes the bare key) and returns it — a one-time
 * claim, not a copy, so the legacy entry can never be read from two vaults at once. Otherwise
 * creates a fresh, empty namespaced entry. An unclaimed legacy entry is never read, mutated or
 * deleted — it simply sits there until the one caller allowed to claim it (see
 * `gcalAutoSyncEnabled` below) does.
 */
export function baseSyncFor(
    m: SyncManifest,
    vault: string,
    basePath: string,
    opts: { claimLegacy: boolean },
): BaseSync {
    const key = manifestKey(vault, basePath)
    const existing = m.bases[key]
    if (existing) return existing
    if (opts.claimLegacy) {
        const legacy = m.bases[basePath]
        if (legacy) {
            delete m.bases[basePath]
            m.bases[key] = legacy
            return legacy
        }
    }
    const fresh: BaseSync = { links: {} }
    m.bases[key] = fresh
    return fresh
}

/**
 * Whether THIS core may touch Google Calendar at all (`server.ts`): run the background auto-sync
 * ticker, AND serve every route that calls Google or writes the machine-wide `~/.bismuth/gcal`
 * state — `POST /gcal/sync`, `/gcal/disconnect`, `/gcal/credentials`, `/gcal/auth/start` and
 * `GET /gcal/callback` (each answers 403 otherwise; `GET /gcal/status` stays open). Off by default
 * for every dev/test/agent core: a sync writes to the user's real Google Calendar (Phase C of
 * `sync.ts` deletes remote events missing from the vault it's pointed at), and the token,
 * credentials and manifest are the real app's, so a core started against a vault COPY must never
 * sync, disconnect or reconnect. On only for the installed app (`BISMUTH_APP_PATH`, set by the
 * Tauri sidecar — `app/src-tauri/src/lib.rs`) or when a human explicitly opts in with
 * `BISMUTH_GCAL_AUTOSYNC=1` (e.g. to test sync itself against a throwaway calendar) — despite its
 * name, that variable enables connect/disconnect and manual sync as well as the ticker. `env`
 * defaults to `process.env`; tests pass a plain object so they never depend on ambient process state.
 */
export function gcalAutoSyncEnabled(
    env: NodeJS.ProcessEnv = process.env,
): boolean {
    return claimsLegacySyncKey(env) || env.BISMUTH_GCAL_AUTOSYNC === '1'
}

/** Persist the manifest (creating the dir 0700, file 0600). */
export function writeManifest(m: SyncManifest, home?: string): void {
    mkdirSync(gcalDir(home), { recursive: true, mode: 0o700 })
    // whole or not at all: a half would read as never synced. A link stays one, also while what it leads to is missing
    const path = leadsTo(manifestPath(home))
    writeFileAtomicSync(path, JSON.stringify(m, null, 2), { mode: 0o600 })
}

/** Takes the words of the events out of a stored state that holds them ({@link readManifest}), also when nothing syncs.
 *  Does nothing while a sync runs: that one writes the state itself. */
export async function clearWords(home?: string): Promise<void> {
    const holdsWords = () => Object.values(readStored(home).bases).some(b => Object.values(b?.links ?? {}).some(l => typeof l?.sig === 'string' && withoutWords(l.sig) !== l.sig))
    if (!holdsWords()) return
    await withSyncLock(async () => {
        if (holdsWords()) writeManifest(readManifest(home), home)
    }, home).catch(e => console.warn('[gcal] the sync state still holds the words of events:', e instanceof Error ? e.message : e))
}

/** Delete the whole manifest (on disconnect). Never throws. */
export function clearManifest(home?: string): void {
    try {
        if (existsSync(manifestPath(home))) rmSync(manifestPath(home))
    } catch {
        /* ignore */
    }
}

export type RekeyOpts = { claimLegacy?: boolean; home?: string }

export type RekeyResult = {
    moved: boolean
    /** Put back exactly the entries this re-key changed (a snapshot, not a key swap). */
    restore: () => void
}

/**
 * Move each `[from, to]` pair's entry. The CALLER holds the sync lock. No manifest file → nothing
 * moved, nothing created. Throws EEXIST, changing nothing, when a destination key already has its
 * own entry (a pair's own source key does not count as occupied).
 */
export function rekeyPairsUnlocked(
    vault: string,
    pairs: Array<[string, string]>,
    opts: RekeyOpts = {},
): RekeyResult {
    const none: RekeyResult = { moved: false, restore: () => {} }
    if (pairs.length === 0 || !existsSync(manifestPath(opts.home))) return none
    const m = readManifest(opts.home)
    const before = { ...m.bases }
    const sources = new Set<string>()
    for (const [from] of pairs) {
        sources.add(manifestKey(vault, from))
        if (opts.claimLegacy) sources.add(from)
    }
    const touched = new Set<string>()
    let moved = false
    for (const [from, to] of pairs) {
        const oldKey = manifestKey(vault, from)
        const newKey = manifestKey(vault, to)
        const src =
            m.bases[oldKey] ?? (opts.claimLegacy ? m.bases[from] : undefined)
        if (!src) continue
        if (newKey in before && !sources.has(newKey))
            throw createError(
                'EEXIST',
                `destination already has Google sync state: ${to} — run \`bismuth gcal forget ${to}\` if that calendar no longer exists`,
                409,
            )
        m.bases[newKey] = src
        touched.add(newKey).add(oldKey)
        delete m.bases[oldKey]
        if (opts.claimLegacy) {
            touched.add(from)
            delete m.bases[from]
        }
        moved = true
    }
    if (!moved) return none
    writeManifest(m, opts.home)
    return {
        moved,
        restore: () => {
            const cur = readManifest(opts.home)
            for (const k of touched) {
                if (k in before) cur.bases[k] = before[k]
                else delete cur.bases[k]
            }
            writeManifest(cur, opts.home)
        },
    }
}

/**
 * `rekeyPairsUnlocked` for one base (a rename or a format migration). The CALLER holds the sync
 * lock. The bare legacy key moves only with `claimLegacy`.
 */
export function rekeyBaseSyncUnlocked(
    vault: string,
    from: string,
    to: string,
    opts: RekeyOpts = {},
): RekeyResult {
    return rekeyPairsUnlocked(vault, [[from, to]], opts)
}

/** The `[old, new]` base paths a move of `from` (a base or a folder) to `to` re-keys. Read-only. */
export function movedSyncPairs(
    vault: string,
    from: string,
    to: string,
    opts: RekeyOpts = {},
): Array<[string, string]> {
    if (!existsSync(manifestPath(opts.home))) return []
    const m = readManifest(opts.home)
    const prefix = manifestKey(vault, '')
    const out: Array<[string, string]> = []
    const consider = (path: string, key: string) => {
        if (path === from || path.startsWith(`${from}/`)) {
            if (key in m.bases) out.push([path, to + path.slice(from.length)])
        }
    }
    for (const key of Object.keys(m.bases)) {
        if (key.startsWith(prefix)) {
            const path = key.slice(prefix.length)
            consider(path, key)
        } else if (opts.claimLegacy && !key.includes('::')) {
            if (!out.some(([p]) => p === key)) consider(key, key)
        }
    }
    return out
}

/** `./a//b/` and `a\b` all name `a/b`: the manifest is keyed by the normalised path. */
export function normaliseBasePath(p: string): string {
    const n = posix.normalize(p.replace(/\\/g, '/')).replace(/^(\.\/)+/, '')
    return n.length > 1 ? n.replace(/\/+$/, '') : n
}

/**
 * Drop the Google sync state kept for one base path, under the sync lock. Clears a stale entry
 * (a deleted synced base) that would otherwise block moving or migrating onto that name. The bare
 * legacy key goes only with `claimLegacy`. Returns whether anything was removed; with no manifest
 * file nothing is created. Throws SyncLocked while another process syncs.
 */
export async function forgetBaseSync(
    vault: string,
    basePath: string,
    opts: { claimLegacy?: boolean; home?: string } = {},
): Promise<boolean> {
    if (!existsSync(manifestPath(opts.home))) return false
    const path = normaliseBasePath(basePath)
    return withSyncLock(async () => {
        const m = readManifest(opts.home)
        let removed = false
        const keys = [manifestKey(vault, path)]
        if (opts.claimLegacy) keys.push(path)
        for (const k of keys)
            if (k in m.bases) {
                delete m.bases[k]
                removed = true
            }
        if (removed) writeManifest(m, opts.home)
        return removed
    }, opts.home)
}
