import { SEEDED_CRONS, setPendingEnabled, withEnabled } from './seededCronSwitch'
// core/src/daemon.ts
// Bismuth's read/write window onto the daemon's MACHINE-LEVEL identity state files.
// Machine-level identity (device-id, devices.json, owner.json, daemon.pid) now lives
// under ~/.bismuth/daemon (env override BISMUTH_DAEMON_DIR). Bismuth runs on the SAME
// machine as the daemon, so it reads and writes the same on-disk files; it only writes
// owner.json (the owner-device selection).
//
// It also reads and writes each vault's crons and background processes under <vault>/.daemon.
//
// Shared integration contract (kept byte-compatible with what the daemon reads):
//   <dir>/device-id   — a stable UUID for THIS machine.
//   <dir>/devices.json = { "<deviceId>": { "label", "lastSeenISO" }, ... }
//   <dir>/owner.json   = { ownerDeviceId, ownerLabel, updatedAt }  (ABSENT = unclaimed)
//   <dir>/daemon.pid   — the running daemon's pid (presence + liveness => running).
//
// Every function tolerates missing/malformed files and NEVER throws (a daemon
// that has never run yet, or a partially-written file, degrades to empty/null).
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import {
    readFileSync,
    writeFileSync,
    readdirSync,
    mkdirSync,
    cpSync,
    existsSync,
    lstatSync,
    statSync,
    appendFileSync,
    unlinkSync,
} from 'node:fs'
import { parse } from 'yaml'
import { isLink, readPlainSync } from '@bismuth/memory'
import { isDaemonAlive, readFrontmatter, readJsonObj, VAULT_REGISTRY_TTL_MS } from './daemonState'
import { isTempPath } from './tempPath'
import { daemonMachineDir, normalizeVaultEntry, type VaultRegistryEntry } from './vaultRegistry'
import { isDevVaultRoot } from './devVaultRoot'
import { writeFileAtomicSync } from './atomicWrite'
import { assertOwnCrons, inOwnCrons, makeInOwnCrons, type CronFolder } from './ownCrons'
import { CRON_TEMPLATES, cronFileText } from './cronTemplates'
import { writeTrigger } from './writeTrigger'
import { SETTINGS_FILE } from './settings'
import { AppError } from './error'
import { mayCommandWriteIn } from './daemonFolders'
import { makeKeptFolder, unknownFolder } from './keptFolder'
import { daemonPlaceKind } from './strayLink'
import { standIn } from './standIn'
import { leadsTo } from './visibility'
import { atChecked, makeFolderFor, writeChecked } from './checkedWrite'
import { FileInTheWay } from './heldFolder'
import { noteDefinition, noteEdit } from './definitionNotes'
import { switched } from './processChange'
import { askFirst, assertNoHiddenNote, definitionText, existsAlready, processTemplate, resolveDaemonFile, slugOf } from './definitionFiles'
import { checkOutsideWrite, movedMeanwhile, worksForAgent, type CheckOptions, type LetThrough } from './outsideWrite'

export { daemonMachineDir, registeredVaultRoots } from './vaultRegistry'

/**
 * A vault's daemon brain dir: `<vault>/.daemon`. This is where the daemon keeps the
 * PER-VAULT state (crons, processes, memory, session) — distinct from the machine-level
 * identity dir ({@link daemonMachineDir}). The cron/process accessors below read+write
 * `<dir>/crons` + `<dir>/processes` under this dir; callers (routes, CLI) resolve it from
 * the active vault.
 */
export function vaultDaemonDir(vault: string): string {
    return join(vault, '.daemon')
}

// ── Daemon session provenance ───────────────────────────────────────────────────────────────
//
// The daemon and the user's in-app chats share ONE session store (the Claude Code SDK's, keyed by
// cwd — and the daemon's cwd IS the vault root). So "who minted this session?" cannot be answered
// from the store; it has to be recorded when the session is minted. The daemon does that, in an
// append-only set:
//
//   <vault>/.daemon/session-ids — newline-delimited session ids, OLDEST FIRST, deduped; blank
//                                 lines ignored. Absent = no daemon sessions on record.
//
// Written by daemon/src/daemon/sessionIds.ts (see that file for the cap + concurrency rules) —
// this is the READ half of that shared contract, so the two must stay in sync.
//
// NOT to be confused with the sibling `<vault>/.daemon/session-id` (singular): that is a MOVING
// POINTER at the daemon's latest thread, overwritten on every new session. Testing membership
// against the pointer identifies only the most recent daemon run and mislabels every earlier one
// as a user chat — the exact bug this set exists to fix.

/** `<vault>/.daemon/session-ids` — the durable set of daemon-minted session ids. */
export function vaultSessionIdsFile(vault: string): string {
    return join(vaultDaemonDir(vault), 'session-ids')
}

/**
 * `<vault>/.daemon/session-ids-legacy` — the durable set's BACKFILL: daemon sessions that were
 * minted before `session-ids` existed, recovered once by scanning the store (see
 * chatDaemonLegacy.ts). Same format, read as part of the same set.
 *
 * Deliberately a SECOND FILE rather than more lines in `session-ids`, because the two have
 * different writers in different OS PROCESSES: `session-ids` is the daemon's (its in-process lock
 * serializes the cron fan-out), and this one is Bismuth core's. Giving each file a single writing
 * process keeps that lock sufficient — one shared file would need cross-process locking to avoid a
 * lost update. Frozen once written: it describes history, which does not change.
 */
export function vaultLegacySessionIdsFile(vault: string): string {
    return join(vaultDaemonDir(vault), 'session-ids-legacy')
}

/** Parse the session-ids file format → ids in file order, deduped, blanks dropped. Pure + total.
 *  Mirrors parseSessionIds in daemon/src/daemon/sessionIds.ts (the write half). */
export function parseSessionIds(text: string): string[] {
    const out: string[] = []
    const seen = new Set<string>()
    for (const line of text.split('\n')) {
        const id = line.trim()
        if (!id || seen.has(id)) continue
        seen.add(id)
        out.push(id)
    }
    return out
}

/**
 * The session ids this vault's daemon minted — the membership test behind "is this a daemon
 * session, or one the user started?".
 *
 * The UNION of both halves: what the daemon has recorded since the durable set shipped
 * (`session-ids`) plus what the one-time backfill recovered from before it (`session-ids-legacy`).
 * A vault that predates the set has ALL of its daemon history in the second file and none in the
 * first, so reading only one would answer this question wrongly for the machines that have the
 * problem.
 *
 * Answers BOTH directions: core/src/chat.ts subtracts this set so the chat page lists only the
 * user's own chats, and a surface for the daemon's own cron sessions can intersect with it to find
 * exactly those. Never throws (no daemon / never run / unreadable → empty set, i.e. "nothing is
 * known to be the daemon's", which degrades to today's unfiltered behavior rather than hiding a
 * user's chats). Read fresh per call: it changes whenever a cron fires, and callers are
 * user-initiated (opening History, searching), not hot.
 */
export function readDaemonSessionIds(vault: string): Set<string> {
    const ids = new Set<string>()
    for (const file of [
        vaultSessionIdsFile(vault),
        vaultLegacySessionIdsFile(vault),
    ]) {
        try {
            for (const id of parseSessionIds(readPlainSync(file)))
                ids.add(id)
        } catch {
            // Absent/unreadable half → contributes nothing. Never throws: an unreadable file must
            // degrade to "not known to be the daemon's", never to hiding the user's chats.
        }
    }
    return ids
}

// ── Why "last seen" lives in a SIDECAR and not in vaults.json ──────────────────────────────────
//
// `vaults.json` is not core's private file: it is an INTEGRATION CONTRACT with a separately
// installed, long-lived binary (`~/.bismuth/bin/bismuth-daemon`, run by launchd/systemd) that the
// user updates on their own schedule — often days after the app. That binary parses vaults.json as
// a plain JSON array of path STRINGS (`registeredVaultRoots()` in daemon/src/lib/registry.ts:
// `arr.filter(r => typeof r === "string")`).
//
// So enriching the elements into `{path,lastSeenISO}` objects — however carefully the in-repo
// daemon is taught to read both shapes — is a silent, machine-wide kill switch: the FIRST boot of
// a core that writes the new shape leaves the ALREADY-RUNNING old binary seeing zero vaults, and
// every cron in every vault stops firing with no log line, no toast, and a DaemonList still drawing
// the crons as enabled. Nothing heals it but reinstalling the daemon.
//
// The rule this encodes: a file two independently-versioned processes share may gain a NEIGHBOUR,
// never a new element shape. `vaults.json` keeps its exact on-disk format forever; the stamps live
// in `vaults-seen.json` beside it, which only code that knows about it ever opens. An old binary
// reading a vaults.json written by this code sees precisely what it sees today.

/**
 * The stamp sidecar: `~/.bismuth/daemon/vaults-seen.json`, a flat `{ "<abs vault root>": "<ISO>" }`
 * map of when each registered vault was last observed in use. Purely ADVISORY — it feeds
 * {@link VAULT_REGISTRY_TTL_MS} and nothing else, so losing it costs at most one TTL cycle.
 *
 * Two writers, matching the two honest signals of "in use": core stamps a vault when it boots
 * against it ({@link registerVaultRoot} = the user opened it), and the daemon stamps every vault it
 * actually serves (`refreshVaultsSeen`, daemon/src/lib/registry.ts = its crons are firing). Both
 * write temp-then-rename, so the worst interleaving is a lost refresh the next one redoes.
 */
export function vaultsSeenFile(home: string = daemonMachineDir()): string {
    return join(home, 'vaults-seen.json')
}

/**
 * Read the stamp sidecar. Returns `null` — deliberately distinct from `{}` — when there is NO
 * usable history at all (file absent, unreadable, not JSON, not an object). That distinction is
 * load-bearing: {@link registerVaultRoot} answers "how old is this entry?" with "unknown, so
 * baseline it" rather than "ancient, so retire it", which is what keeps a wiped or first-run
 * sidecar from mass-retiring a registry it simply has no history for. Never throws.
 */
export function readVaultsSeen(
    home: string = daemonMachineDir(),
): Record<string, string> | null {
    let parsed: unknown
    try {
        parsed = JSON.parse(readFileSync(vaultsSeenFile(home), 'utf8'))
    } catch {
        return null // absent / unreadable / not JSON
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        return null
    const out: Record<string, string> = {}
    for (const [path, iso] of Object.entries(
        parsed as Record<string, unknown>,
    )) {
        if (typeof iso === 'string' && iso) out[path] = iso
    }
    return out
}

/** Persist the stamp sidecar (temp-then-rename, so the daemon never reads a half-written map).
 *  Best-effort: an unwritable sidecar must never fail a REGISTRATION — the registry itself is
 *  already on disk by the time this runs, and a lost sidecar just re-baselines next boot. */
function writeVaultsSeen(home: string, seen: Record<string, string>): void {
    try {
        mkdirSync(home, { recursive: true })
        writeFileAtomicSync(vaultsSeenFile(home), JSON.stringify(seen, null, 2))
    } catch {
        // best-effort — never blocks boot, never fails registration
    }
}

/**
 * Where a vault retirement is RECORDED so a human can actually find it:
 * `~/.bismuth/daemon/logs/vault-registry.log` (i.e. the daemon's own log dir).
 *
 * `console.log` alone is not good enough. In the bundled /Applications app `registerVaultRoot` runs
 * inside the core SIDECAR, whose stdout is not attached to any terminal the user will ever read —
 * so a retirement would be, from the user's side, a vault's crons silently stopping forever with no
 * trace. The daemon's log dir is where they already look when the daemon misbehaves.
 */
export function vaultRegistryLogFile(
    home: string = daemonMachineDir(),
): string {
    return join(home, 'logs', 'vault-registry.log')
}

/** Record a registry retirement in both places: the daemon's durable log (for the bundled app,
 *  where stdout goes nowhere) and stdout (for `bun run dev:browser`). Best-effort — a log must never be
 *  able to break server boot. */
function logVaultRegistryChange(home: string, message: string): void {
    console.log(`[daemon] ${message}`)
    try {
        mkdirSync(join(home, 'logs'), { recursive: true })
        appendFileSync(
            vaultRegistryLogFile(home),
            `[${new Date().toISOString()}] ${message}\n`,
        )
    } catch {
        // best-effort — never blocks boot
    }
}

/**
 * Has this vault opted its daemon IN? Three-valued on purpose.
 *
 * `enabled` is a POSITIVE statement that the vault is in use — its crons are firing on a schedule
 * whether or not anyone has opened it lately — and it always beats the TTL, which is only a
 * heuristic about disuse. `unknown` (a `.settings` that exists but we could not read or parse: a
 * permissions blip, a half-written file, an unmounted volume, a link that leads to nothing) counts as in-use too: we retire only
 * what we can PROVE is idle. Only a cleanly-parsed file that does not say `daemon.enabled: true`
 * reads as `disabled`.
 *
 * Deliberately a local sync read rather than settings.ts's `readDaemonEnabledSync`, which collapses
 * "absent", "corrupt" and "off" into a single `false` — exactly the distinction this needs.
 */
export function daemonOptIn(vault: string): 'enabled' | 'disabled' | 'unknown' {
    let raw: string
    try {
        raw = readPlainSync(join(vault, SETTINGS_FILE))
    } catch (err) {
        // Never opened / never configured → no opt-in exists, so the schema default (false) applies.
        // Anything else (EACCES, EIO, a directory) is a read we could not perform, not a "no".
        return (err as NodeJS.ErrnoException)?.code === 'ENOENT' && !isLink(join(vault, SETTINGS_FILE))
            ? 'disabled'
            : 'unknown'
    }
    try {
        const parsed = parse(raw) as Record<string, unknown> | null
        const daemon =
            parsed && typeof parsed === 'object' ? parsed.daemon : undefined
        const enabled =
            daemon && typeof daemon === 'object'
                ? (daemon as Record<string, unknown>).enabled
                : undefined
        return enabled === true ? 'enabled' : 'disabled'
    } catch {
        return 'unknown' // malformed YAML — we cannot tell, so we must not retire
    }
}

/** Milliseconds since `iso`, or null when there is nothing parseable to measure. Callers treat
 *  null as "unknown age", never as "ancient" — see {@link registerVaultRoot}. */
function ageSince(iso: string | undefined): number | null {
    if (!iso) return null
    const ms = Date.now() - Date.parse(iso)
    return Number.isFinite(ms) ? ms : null
}

// ── Two cheap, certain rules IN FRONT OF the 30-day TTL ────────────────────────────────────────
//
// The TTL is a heuristic about DISUSE, so it is deliberately slow and deliberately timid. But two
// kinds of junk entry are not ambiguous at all, and making them wait a month is pure cost: the
// daemon iterates every registered root on every cron tick, and a human reading vaults.json has to
// work out which of these paths are even real.
//
//   1. A root that has been DELETED — the daemon's pointer is dangling; there is no brain there to
//      serve, this month or next.
//   2. A root that was never a user's vault to begin with — an agent's scratch tree or a test
//      sandbox that some short-lived core booted against once. (The real case that motivated this:
//      `~/.claude/jobs/<id>/tmp/verify-vault` pinned into a user's machine registry by a test run.)
//
// Neither rule REPLACES the TTL. They run ahead of it and only ever fire on a certainty; everything
// they cannot decide falls through to the TTL logic unchanged.

/** Consecutive path-segment PAIRS that mark a tooling-owned scratch tree rather than a place a
 *  human keeps a vault. `.claude/jobs/<id>/…` is a Claude Code agent job's working dir — everything
 *  under it is deleted when the job ends, so a vault there is scaffolding by construction.
 *
 *  A PAIR, not a single segment, on purpose: `.claude` alone also covers `.claude/worktrees/…`,
 *  which is a real checkout a user may legitimately open, and this very repo lives under one. */
const EPHEMERAL_SEGMENT_PAIRS: ReadonlyArray<readonly [string, string]> = [
    ['.claude', 'jobs'],
]

export { isDevVaultRoot }

/**
 * Is this vault root throwaway scaffolding that must never reach the PERSISTENT machine registry?
 * PURE and total (string in, boolean out) — no IO, no clock — so the rule set is directly testable
 * and extending it is a one-line change rather than a new branch in registerVaultRoot.
 *
 * Two sources of scaffolding today: the OS temp dir (mkdtemp sandboxes, a dev server pointed at
 * /tmp) via the shared {@link isTempPath} guard — reused rather than re-derived so the run registry
 * and this registry cannot grow drifting copies of the same rule — and agent scratch trees (see
 * {@link EPHEMERAL_SEGMENT_PAIRS}) — plus dev vaults ({@link isDevVaultRoot}: a `.dev-vault*` segment).
 *
 * Used in BOTH directions by {@link registerVaultRoot}: it declines to add such a root, AND prunes
 * any that an earlier build (or an earlier version of this guard) already persisted.
 */
export function isEphemeralVaultRoot(root: string): boolean {
    if (isTempPath(root) || isDevVaultRoot(root)) return true
    const segments = root.split(/[/\\]+/)
    return EPHEMERAL_SEGMENT_PAIRS.some(([first, second]) =>
        segments.some((seg, i) => seg === first && segments[i + 1] === second),
    )
}

/** Mount roots beneath which "nothing is at this path" is at least as likely to mean "the volume is
 *  not attached right now" as "the user deleted it": macOS `/Volumes`, the usual Linux automount
 *  points, and NFS `/net`. A vault on an external drive is a completely ordinary setup. */
const REMOVABLE_MOUNT_ROOTS = [
    '/Volumes',
    '/mnt',
    '/media',
    '/net',
    '/run/media',
]

/** Does this path live on something that might simply be unplugged? Pure string test — deliberately
 *  NOT a check that the mount point exists, because the answer we want is "could this reasonably
 *  come back?", and the safe answer for anything under a mount root is yes. */
function isRemovableMountPath(root: string): boolean {
    return REMOVABLE_MOUNT_ROOTS.some(
        r => root === r || root.startsWith(r + '/'),
    )
}

/** What {@link vaultRootPresence} could establish about a registered root. `unknown` is a first-class
 *  answer, not a failure: it is what stops a stat we could not perform from reading as a deletion. */
export type VaultRootPresence = 'present' | 'missing' | 'unknown'

/**
 * Three-valued existence check for a registered vault root — the input to the "the directory is
 * gone" prune, and the reason that prune is safe.
 *
 * `existsSync` cannot back this decision: it collapses EVERY stat failure into `false`, so a vault
 * behind a locked parent dir (EACCES), on a wedged network mount (EIO/ETIMEDOUT), or reached
 * through a symlink cycle (ELOOP) reads exactly like a deleted one. Pruning on that is a silent,
 * unrecoverable kill: the registry is the daemon's ONLY pointer at a vault, so a mis-prune stops
 * every one of that vault's crons forever, with the user's data sitting untouched on disk.
 *
 * So only a clean "nothing is at this path" answers `missing`; every other errno answers `unknown`,
 * which keeps the entry and leaves it to the TTL. Never throws.
 */
export function vaultRootPresence(root: string): VaultRootPresence {
    try {
        statSync(root)
        return 'present'
    } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code
        // ENOENT = nothing there. ENOTDIR = a component of the path is a FILE, so nothing can be there
        // either. Everything else is a read we FAILED to perform, which says nothing about the vault.
        if (code !== 'ENOENT' && code !== 'ENOTDIR') return 'unknown'
        // A clean ENOENT under a removable mount is the ambiguous case that actually matters: an
        // unplugged external drive and a deleted vault are byte-for-byte identical from here. Plugging
        // the drive back in has to find the crons still registered, so we decline to judge and let the
        // TTL (which the daemon's own refreshVaultsSeen keeps honest) be the only thing that retires it.
        return isRemovableMountPath(root) ? 'unknown' : 'missing'
    }
}

/** The vaults in `vaults.json`: what it holds, and the entries to go on with. A list that is there and cannot be read
 *  whole, or is a link to nothing, is made up from the stamps, which name every vault in it. Null when there are none either: which vaults it
 *  named cannot be told then, and a list of this one alone would read as if there were no other. */
function readVaultList(
    file: string,
    stamped: Record<string, string> | null,
): { onDisk: unknown[]; known: VaultRegistryEntry[]; damaged: boolean } | null {
    let parsed: unknown
    try {
        parsed = JSON.parse(readPlainSync(file))
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT' && !isLink(file)) return { onDisk: [], known: [], damaged: false }
    }
    const onDisk: unknown[] = Array.isArray(parsed) ? parsed : []
    const entries = onDisk.map(normalizeVaultEntry)
    const known = entries.filter((e): e is VaultRegistryEntry => e !== null)
    if (Array.isArray(parsed) && known.length === entries.length) return { onDisk, known, damaged: false }
    const paths = Object.keys(stamped ?? {})
    if (paths.length === 0) return null
    const lost = paths.filter(path => !known.some(e => e.path === path))
    return { onDisk, known: [...known, ...lost.map(path => ({ path, lastSeenISO: '' }))], damaged: true }
}

/**
 * Register this vault's absolute root in the machine-level `vaults.json` registry — the
 * list the daemon's `loadEnabledVaults()` (daemon/src/lib/registry.ts) iterates every cron
 * tick to discover which vaults exist at all. Each vault still opts in via its OWN
 * `.settings` (`daemon.enabled`); this just makes the vault DISCOVERABLE so that check ever
 * runs. Idempotent (dedupes on the resolved path) and best-effort — a failed read/write here must
 * never block server boot, and must never crash the daemon's own read of a mid-write file, so the
 * write goes through a temp-then-rename swap.
 *
 * ON-DISK SHAPE IS FROZEN: a plain JSON array of absolute path strings, exactly as the separately
 * installed `bismuth-daemon` binary has always parsed it. "Last seen" stamps go to the
 * {@link vaultsSeenFile} sidecar instead — see the block comment there for why enriching the
 * elements is a machine-wide kill switch rather than a schema upgrade.
 *
 * A DAMAGED LIST is rebuilt from the sidecar, or left as it is when that is gone too, never replaced by
 * one with this vault alone: see {@link readVaultList}.
 *
 * TWO PROCESSES stamp the sidecar: this one (a core boot = "the user opened this vault") and the
 * daemon (`refreshVaultsSeen`, daemon/src/lib/registry.ts = "this brain is actually being served").
 * See {@link VAULT_REGISTRY_TTL_MS} for why the second writer is not optional.
 */
export function registerVaultRoot(
    vault: string,
    home: string = daemonMachineDir(),
): void {
    const root = resolve(vault)
    // Guard a PERSISTENT machine registry against throwaway vaults: every `bun test core` boot
    // (and any dev server pointed at a temp dir, or a vault inside an agent job's scratch tree)
    // used to append its ephemeral vault here, bloating vaults.json with dead entries the daemon
    // walks every tick. A temp-dir HOME is itself throwaway (a test sandbox), so it keeps full
    // mechanics.
    const realHome = !isTempPath(resolve(home))
    if (realHome && isEphemeralVaultRoot(root)) return
    const file = join(home, 'vaults.json')
    try {
        const stored = readVaultsSeen(home)
        const list = readVaultList(file, stored)
        if (!list) {
            logVaultRegistryChange(
                home,
                `vaults.json is damaged and nothing else tells which vaults it named, so ${root} was not added. Delete ${file}, then open each of your vaults in Bismuth`,
            )
            return
        }
        const { onDisk, known, damaged } = list
        if (damaged) logVaultRegistryChange(home, `vaults.json was damaged and is made again from vaults-seen.json: ${known.map(e => e.path).join(', ')}`)
        const now = new Date().toISOString()

        // Stamps come from the sidecar, plus anything inlined by the read-only legacy object shape
        // (most recent wins — both mean "observed in use at"). `readVaultsSeen` returns null for
        // "no history on record", which is NOT the same as "seen long ago".
        const seen: Record<string, string> = { ...(stored ?? {}) }
        for (const e of known) {
            if (
                e.lastSeenISO &&
                (!seen[e.path] || e.lastSeenISO > seen[e.path])
            )
                seen[e.path] = e.lastSeenISO
        }
        // With no history AT ALL we cannot judge any entry's age, so nothing may be retired for age on
        // this pass: every survivor is baselined to now and gets a real TTL clock from here on. This is
        // the first-upgrade / wiped-sidecar path, and it is what stops a missing sidecar from reading
        // as "every vault is 30 days stale".
        const noHistory = Object.keys(seen).length === 0

        const kept: string[] = []
        const nextSeen: Record<string, string> = {}
        for (const e of known) {
            if (kept.includes(e.path)) continue // dedupe (also collapses a legacy dup)
            if (e.path === root) {
                kept.push(root) // the vault being registered always survives; stamped below
                continue
            }
            if (!realHome) {
                // Throwaway home (test sandbox): keep the mechanics, skip the destructive self-heal.
                kept.push(e.path)
                nextSeen[e.path] = seen[e.path] || now
                continue
            }
            // Self-healing (real home only): drop scratch strays from before the guard above, vanished
            // vaults, and vaults not seen in VAULT_REGISTRY_TTL_MS — the registry stays a small list of
            // real, ACTIVE brains. Retirement is a DELETION of the daemon's only pointer at a vault, and
            // getting it wrong stops that vault's crons forever, so it is biased hard toward keeping:
            // only a CERTAINTY fires the two fast rules (see isEphemeralVaultRoot + vaultRootPresence),
            // an opt-in (or an unreadable `.settings`) outranks the clock, and every retirement is
            // logged where the user can find it (see logVaultRegistryChange).
            if (isEphemeralVaultRoot(e.path)) {
                logVaultRegistryChange(
                    home,
                    `dropping throwaway (temp/agent-scratch) vault: ${e.path}`,
                )
                continue
            }
            if (vaultRootPresence(e.path) === 'missing') {
                logVaultRegistryChange(
                    home,
                    `dropping vault whose directory no longer exists: ${e.path}`,
                )
                continue
            }
            const stamp = seen[e.path]
            if (!stamp && noHistory) {
                kept.push(e.path)
                nextSeen[e.path] = now // baseline: start its clock rather than judging it unseen
                continue
            }
            const ageMs = ageSince(stamp)
            // No stamp (the sidecar has history, just not for this one) = never seen. An unparseable
            // stamp = unknown age, which stays a KEEP: we retire only what we can measure.
            const expired =
                stamp === undefined ||
                (ageMs !== null && ageMs > VAULT_REGISTRY_TTL_MS)
            if (expired && daemonOptIn(e.path) === 'disabled') {
                logVaultRegistryChange(
                    home,
                    `retiring vault not seen in 30+ days (daemon disabled): ${e.path} (last seen ${stamp || 'never'})`,
                )
                continue
            }
            // Kept — with its OLD stamp: refreshing "last seen" belongs to the processes that actually
            // serve or open the vault, not to a side effect of some other vault's boot.
            // One without a stamp starts its clock, so that the sidecar names every vault in the list.
            kept.push(e.path)
            nextSeen[e.path] = stamp || now
        }
        if (!kept.includes(root)) kept.push(root)
        nextSeen[root] = now

        mkdirSync(home, { recursive: true })
        // Only rewrite the registry when its CONTENT actually changed. The installed daemon reads this
        // file on a timer; leaving identical bytes in place keeps the steady state a pure no-op.
        const unchanged =
            onDisk.length === kept.length &&
            kept.every((p, i) => onDisk[i] === p)
        if (!unchanged) {
            writeFileAtomicSync(file, JSON.stringify(kept, null, 2))
        }
        writeVaultsSeen(home, nextSeen)
    } catch {
        // best-effort — never blocks boot
    }
}

/**
 * The daemon's name for a vault, read from <vault>/.daemon/identity.md's `name:` frontmatter.
 * The name lives WITH the identity (not in settings.yaml), so this is the single source for the
 * sidebar folder label + the daemon-graph hub. Defaults to "daemon" when identity.md is absent or
 * has no name. Never throws.
 */
export function daemonIdentityName(vault: string): string {
    const name = readFrontmatter(
        join(vaultDaemonDir(vault), 'identity.md'),
    ).name
    return typeof name === 'string' && name.trim() ? name.trim() : 'daemon'
}

/**
 * One-time, COPY-ONLY migration of a legacy standalone claude-bot brain
 * (~/.claude-bot/{memory,crons,processes}) into a vault's `.daemon/`.
 *
 * Data-safety by construction (the no-data-loss rule): the source is NEVER deleted or
 * moved — it stays as a permanent backup, so this can never lose the user's memory graph.
 * A machine-level marker ensures the brain lands in exactly ONE vault (the first one whose
 * daemon gets enabled after upgrade), not duplicated into every opened vault. Idempotent,
 * and it skips any target subdir that already has content. Best-effort; never throws.
 *
 * Returns true when it performed (or had already performed) the migration into THIS vault.
 *
 * The legacy source defaults to ~/.claude-bot but is overridable via BISMUTH_LEGACY_CLAUDE_BOT_DIR
 * (or the `legacy` arg) so the boot path (which passes no arg) can be pointed at a throwaway dir
 * in tests — otherwise a daemon-enabled test would read the user's REAL ~/.claude-bot and write a
 * marker into their REAL machine dir.
 */
export function migrateDaemonState(
    vault: string,
    legacy: string = process.env.BISMUTH_LEGACY_CLAUDE_BOT_DIR ??
        join(homedir(), '.claude-bot'),
): boolean {
    const machineMarker = join(daemonMachineDir(), '.claude-bot-migrated')
    // Already migrated into some vault (records which) — never migrate again machine-wide.
    if (existsSync(machineMarker)) {
        try {
            return readFileSync(machineMarker, 'utf8').trim() === vault
        } catch {
            return false
        }
    }
    // Nothing to migrate.
    if (!existsSync(legacy)) return false

    const daemonDir = join(vault, '.daemon')
    try {
        mkdirSync(daemonDir, { recursive: true })
        for (const sub of ['memory', 'crons', 'processes'] as const) {
            const src = join(legacy, sub)
            if (!existsSync(src)) continue
            const dst = join(daemonDir, sub)
            mkdirSync(dst, { recursive: true })
            // Per-FILE merge: bring over each legacy item that isn't already in the vault. The old
            // per-DIRECTORY check (`!existsSync(dst)`) skipped the WHOLE brain whenever the daemon had
            // already pre-created an empty `.daemon/memory` or reconcileSeeds had seeded default crons —
            // stranding the user's real memory/crons in ~/.claude-bot. Per-file is race-proof and never
            // clobbers what's already there (seeded defaults, the bot's own newer notes).
            for (const name of readdirSync(src)) {
                const d = join(dst, name)
                if (!existsSync(d))
                    cpSync(join(src, name), d, { recursive: true })
            }
        }
        mkdirSync(daemonMachineDir(), { recursive: true })
        writeFileSync(machineMarker, vault) // record the destination; gate future vaults
        return true
    } catch {
        return false // leave ~/.claude-bot untouched — it remains the source of truth
    }
}

export interface Owner {
    ownerDeviceId: string
    ownerLabel: string
    updatedAt: string
}

export interface DeviceEntry {
    deviceId: string
    label: string
    lastSeenISO: string
    isOwner: boolean
    isThis: boolean
}

export interface DeviceList {
    devices: DeviceEntry[]
    ownerDeviceId: string | null
}

export interface DaemonStatus {
    running: boolean
    thisDeviceId: string | null
    owner: Owner | null
}

/** Read + JSON-parse a file under <home>, returning null on any failure. */
function readJson<T>(name: string): T | null {
    try {
        const raw = readFileSync(join(daemonMachineDir(), name), 'utf8')
        return JSON.parse(raw) as T
    } catch {
        return null
    }
}

/** This machine's stable device id (from <home>/device-id), or null if absent. */
export function thisDeviceId(): string | null {
    try {
        const raw = readFileSync(
            join(daemonMachineDir(), 'device-id'),
            'utf8',
        ).trim()
        return raw.length > 0 ? raw : null
    } catch {
        return null
    }
}

/** The current owner (owner.json), or null when unclaimed / unreadable. */
export function getOwner(): Owner | null {
    const o = readJson<Partial<Owner>>('owner.json')
    if (
        !o ||
        typeof o.ownerDeviceId !== 'string' ||
        o.ownerDeviceId.length === 0
    )
        return null
    return {
        ownerDeviceId: o.ownerDeviceId,
        ownerLabel: typeof o.ownerLabel === 'string' ? o.ownerLabel : '',
        updatedAt: typeof o.updatedAt === 'string' ? o.updatedAt : '',
    }
}

/** Daemon liveness: <home>/daemon.pid exists AND that pid is alive. */
export function daemonStatus(): DaemonStatus {
    return {
        running: isDaemonAlive(daemonMachineDir()),
        thisDeviceId: thisDeviceId(),
        owner: getOwner(),
    }
}

/** All heartbeating devices (devices.json), each flagged owner/this. */
export function listDevices(): DeviceList {
    const owner = getOwner()
    const ownerDeviceId = owner?.ownerDeviceId ?? null
    const me = thisDeviceId()
    const raw =
        readJson<Record<string, { label?: unknown; lastSeenISO?: unknown }>>(
            'devices.json',
        )
    const devices: DeviceEntry[] = []
    if (raw && typeof raw === 'object') {
        for (const [deviceId, info] of Object.entries(raw)) {
            if (!info || typeof info !== 'object') continue
            devices.push({
                deviceId,
                label: typeof info.label === 'string' ? info.label : '',
                lastSeenISO:
                    typeof info.lastSeenISO === 'string'
                        ? info.lastSeenISO
                        : '',
                isOwner: deviceId === ownerDeviceId,
                isThis: deviceId === me,
            })
        }
    }
    return { devices, ownerDeviceId }
}

/**
 * Claim a device as the owner: write owner.json with that device's label (looked
 * up in devices.json). Byte-compatible with what the daemon reads — a plain object
 * with exactly { ownerDeviceId, ownerLabel, updatedAt }. Throws (via the caller's
 * mutating handler) if the deviceId isn't a known, heartbeating device.
 */
export function setOwner(deviceId: string): Owner {
    const { devices } = listDevices()
    const match = devices.find(d => d.deviceId === deviceId)
    if (!match) {
        throw new AppError('EINVAL', `unknown device: ${deviceId}`, 400)
    }
    const owner: Owner = {
        ownerDeviceId: deviceId,
        ownerLabel: match.label,
        updatedAt: new Date().toISOString(),
    }
    // atomic: the daemon reads this file, and reads a half-written one as no owner
    writeFileAtomicSync(
        join(daemonMachineDir(), 'owner.json'),
        JSON.stringify(owner, null, 2),
    )
    return owner
}

// ── Daemon supervision: enable / disable / run ───────────────────────────────
// Bismuth controls a vault's crons + background processes by writing the SAME shared
// files the daemon reads under that vault's `.daemon` dir (the read side lives in
// daemonGraph.ts). The `home` param these accessors take is the vault's `.daemon` dir
// (vaultDaemonDir(vault)) — callers (routes/CLI) resolve it from the active vault. The
// daemon keys both crons and processes by their FILE basename (`<name>.md`) — its loader
// reads `<dir>/<name>.md`, and its trigger port (cron.ts `processTriggers`) consumes trigger
// files named by that basename, which `runCron` below drops. The graph node's label, though,
// is `frontmatter.name ?? basename` (see daemonGraph.buildDaemonGraph), so we resolve the
// backing file by matching either.

/** These commands are the ones that keep the definitions of processes, which every other writer of an agent is
 *  refused (outsideWrite.ts). */
const KEEPS: CheckOptions = { keeps: true }

/** Has a cron run that ends leave this change of a definition as it is: `text` is what it reads now, null once deleted.
 *  With `switchOf`, the person saw no more of it than its switch, and nothing else in it counts as theirs: a script of the
 *  run may have written the rest by hand. */
function noteChange(home: string, subdir: 'crons' | 'processes', base: string, text: string | null, switchOf?: { md: string; isOn: boolean; by?: LetThrough }): void {
    // an agent's change of a process that the person was asked about is theirs as a whole, since they saw the text; that of
    // a cron is asked of nobody
    if (basename(home) !== '.daemon' || (subdir === 'crons' && worksForAgent())) return
    const path = `.daemon/${subdir}/${base}.md`
    if (switchOf && text !== null && switchOf.by !== 'asked') noteEdit(dirname(home), path, switchOf.md, text, [{ key: 'enabled', value: switchOf.isOn }], undefined, worksForAgent())
    else noteDefinition(dirname(home), path, text, undefined, worksForAgent())
}

/** Has `work` change `<home>/processes/<name>`, given the path to do it at. In a vault the folder is not one that a link
 *  leads to the notes or to a hidden folder, and the person's command does it standing in the very folder that was judged. */
function atProcess<T>(home: string, name: string, work: (at: string) => T): T {
    const dir = join(home, 'processes')
    if (basename(home) !== '.daemon') return work(join(dir, name))
    const vault = dirname(home)
    const judge = (real: string) => {
        const isOurs = mayCommandWriteIn(vault, real)
        // the link may be the person's own, and is not to be removed for a vault whose rules cannot be read now
        if (!isOurs && daemonPlaceKind(vault, real) === 'unknown') throw unknownFolder('.daemon/processes')
        if (!isOurs) throw new AppError('EINVAL', '.daemon/processes is a link to another folder; remove the link first', 409)
        const file = join(real, name)
        if (lstatSync(file, { throwIfNoEntry: false })?.isFile()) assertNoHiddenNote(vault, 'processes', real, basename(name, '.md'), readPlainSync(file))
    }
    judge(leadsTo(dir))
    // an agent's write stands where it was checked to land (checkedWrite.ts)
    if (worksForAgent()) return work(join(dir, name))
    const done = standIn(dir, real => {
        judge(real)
        return { result: work(name) }
    })
    if (!done) throw movedMeanwhile(join(dir, name))
    return done.result
}

const notFound = (subdir: 'crons' | 'processes', name: string) => new AppError('ENOENT', `${subdir === 'crons' ? 'Cron' : 'Process'} "${name}" not found`, 404)

/** Runs `work`, a change of the definition that was asked for as `name`. One that may not be told of is not found by that
 *  name, as one that is not there: its file name says something of it. */
function asNamed<T>(subdir: 'crons' | 'processes', name: string, work: () => T): T {
    try {
        return work()
    } catch (e) {
        if (e instanceof AppError && e.code === 'ENOENT') throw notFound(subdir, name)
        throw e
    }
}

/** Flip the `enabled` frontmatter of a cron/process `*.md`, preserving the rest of the
 *  file (comments, key order, body). Returns the resolved file basename. Throws
 *  AppError("ENOENT") if no file matches. */
function setEnabled(
    subdir: 'crons' | 'processes',
    name: string,
    enabled: boolean,
    home: string,
): string {
    let base: string | null | undefined
    let change: { md: string; text: string; by?: LetThrough } | undefined
    if (subdir === 'crons')
        base = inOwnCrons(home, crons => {
            const found = resolveDaemonFile(crons.dir, name)
            // Only the line is edited, so a seeded cron (dream) still hashes as stock afterwards.
            if (found)
                crons.rewrite(`${found}.md`, md => {
                    change = { md, text: withEnabled(md, enabled) }
                    return change.text
                })
            return found
        })?.done
    else {
        base = resolveDaemonFile(join(home, subdir), name)
        const found = base
        if (found)
            atProcess(home, `${found}.md`, file => {
                checkOutsideWrite(file, { ...KEEPS, ahead: true })
                // the text that is asked about is the one that is written
                const md = readPlainSync(file)
                const by = askFirst(home, enabled ? 'on' : 'off', name, found, md)
                // the rest of a process reads as before
                change = { md, text: switched(md, enabled), by }
                writeChecked(file, change.text, KEEPS)
            })
    }
    if (base && change) noteChange(home, subdir, base, change.text, { md: change.md, isOn: enabled, by: change.by })
    if (base) return base
    throw notFound(subdir, name)
}

/** Enable/disable a cron by editing its `enabled` frontmatter. The daemon re-reads
 *  every cron file on its next scheduler tick, so no trigger is needed for crons. A seeded cron
 *  (dream) the daemon has not written yet keeps the choice for the daemon to apply when it does. */
export function setCronEnabled(
    name: string,
    enabled: boolean,
    home: string,
): void {
    assertOwnCrons(home)
    if (
        SEEDED_CRONS.includes(name) &&
        !resolveDaemonFile(join(home, 'crons'), name)
    ) {
        setPendingEnabled(home, name, enabled)
        return
    }
    asNamed('crons', name, () => setEnabled('crons', name, enabled, home))
}

/**
 * Enable/disable a background process. Flips its `enabled` frontmatter on disk (the
 * source of truth — instant in the graph read, honored on the next daemon boot) AND
 * drops a reconcile trigger at `<home>/processes/.triggers/<basename>`. Unlike crons,
 * the daemon doesn't re-read process defs per tick, so the trigger nudges the running
 * daemon to bring this process's RUNTIME in line with its new on-disk `enabled` (start
 * it / stop it) via the daemon's general process-trigger port. No-op vs the live process
 * if the daemon isn't running; the disk flip still takes effect on next boot.
 */
export function setProcessEnabled(
    name: string,
    enabled: boolean,
    home: string,
): void {
    const base = asNamed('processes', name, () => setEnabled('processes', name, enabled, home))
    writeTrigger(join(home, 'processes'), base)
}

/** Has the process in `<home>/processes/<base>.md` read `text`. The daemon is not told: it goes on with what it runs. */
export function writeProcess(home: string, base: string, text: string): void {
    atProcess(home, `${base}.md`, at => writeChecked(at, text, KEEPS))
    noteChange(home, 'processes', base, text)
}

/** Tells the daemon that the process `base` reads otherwise, or is gone. */
export const tellProcess = (home: string, base: string): void => writeTrigger(join(home, 'processes'), base)

/**
 * Request the daemon to run a cron NOW, out of schedule: drop a trigger file at
 * `<home>/crons/.triggers/<basename>` — the exact contract the daemon polls
 * (~5s) via processTriggers(). Fires only if the daemon is running AND this device is
 * the owner; otherwise the file is consumed without firing. Throws AppError("ENOENT")
 * if no cron matches `name`.
 */
export function runCron(name: string, home: string): void {
    assertOwnCrons(home)
    const dir = join(home, 'crons')
    const base = resolveDaemonFile(dir, name)
    if (!base) throw notFound('crons', name)
    writeTrigger(dir, base)
}

// ── Daemon supervision: create / delete ──────────────────────────────────────
// The crons and services pages' "new cron"/"new service" + row-context "delete" actions. Like the
// enable/disable/run writes above, these edit the SAME shared files the daemon reads —
// nothing here talks to a running daemon process directly.

/** Create a new cron/process definition under `<home>/<subdir>/<slug>.md`. `slug` is the
 *  kebab-cased `name` — empty (a name with no letters/digits) → `AppError("EINVAL", …, 400)`;
 *  an existing file at that slug → `AppError("EEXIST", …, 409)`. Returns the slug as `file`,
 *  matching the shape every other accessor here keys crons/processes by.
 *
 *  The existence check and the write are ONE atomic filesystem op (`{ flag: 'wx' }` — fail if
 *  the path already exists) rather than a separate `existsSync` followed by a write: two calls
 *  race against a concurrent creator of the same slug (two agents creating the same display
 *  name at once, say), where the second `existsSync` can observe "absent" a moment before the
 *  first writer's file lands, then clobber it. `wx` makes the OS itself the single source of
 *  truth for "did this file already exist", with no window in between. */
function createDaemonFile(
    subdir: 'crons' | 'processes',
    name: string,
    home: string,
    frontmatter: string[],
): { file: string } {
    const slug = slugOf(subdir, name)
    const file = join(home, subdir, `${slug}.md`)
    const text = definitionText(subdir, name, frontmatter)
    try {
        if (subdir === 'crons') makeInOwnCrons(home, `${slug}.md`, crons => crons.create(`${slug}.md`, text))
        else {
            checkOutsideWrite(file, { ...KEEPS, replaces: true, ahead: true })
            if (existsSync(file)) throw existsAlready(subdir, slug)
            askFirst(home, 'create', name, slug, text)
            if (basename(home) === '.daemon' && !worksForAgent()) makeKeptFolder(dirname(home), '.daemon/processes', `${slug}.md`)
            else makeFolderFor(file, { ...KEEPS, replaces: true })
            atProcess(home, `${slug}.md`, at => writeChecked(at, text, { ...KEEPS, replaces: true, flag: 'wx' }))
        }
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EEXIST' && !(err instanceof FileInTheWay)) throw existsAlready(subdir, slug)
        throw err
    }
    noteChange(home, subdir, slug, text)
    return { file: slug }
}

/** Create `<home>/crons/<slug>.md` from a template: `name`, a daily 9am `schedule`,
 *  `enabled: false`, and a placeholder prompt body. `name` is the DISPLAY name (trimmed,
 *  always `JSON.stringify`'d) — it can differ from the file's slug, and is written quoted
 *  so it round-trips through the daemon's own frontmatter reader
 *  (`daemon/src/lib/frontmatter.ts`'s `parseFrontmatter`, which JSON-decodes a `"…"`-wrapped
 *  value) even when it contains a `:`/`#`/leading space that a bare value would mangle. The
 *  file itself stays `<slug>.md` — see `createDaemonFile` for the slug/EINVAL/EEXIST contract. */
export function createCron(name: string, home: string): { file: string } {
    return createDaemonFile('crons', name, home, [
        `name: ${JSON.stringify(name.trim())}`,
        `schedule: 0 9 * * *`,
        `enabled: false`,
    ])
}

/** Create `<home>/crons/<id>.md` from the ready-made cron `id` (`cronTemplates.ts`), switched on.
 *  An unknown `id` → `AppError("ENOENT", …, 404)`; a cron that already has that file or that
 *  display name → `AppError("EEXIST", …, 409)`. The write is `wx` for the same reason as
 *  `createDaemonFile`: the OS decides whether the file existed, with no window in between. */
export function createCronFromTemplate(
    id: string,
    home: string,
): { file: string; name: string } {
    const t = CRON_TEMPLATES.find(c => c.id === id)
    if (!t) throw new AppError('ENOENT', `No cron template "${id}"`, 404)
    const text = cronFileText(t, new Date())
    const write = (crons: CronFolder) => {
        if (resolveDaemonFile(crons.dir, t.name) || resolveDaemonFile(crons.dir, t.id))
            throw new AppError('EEXIST', `Cron "${t.name}" already exists`, 409)
        crons.create(`${t.id}.md`, text)
    }
    try {
        makeInOwnCrons(home, `${t.id}.md`, write)
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EEXIST')
            throw new AppError('EEXIST', `Cron "${t.name}" already exists`, 409)
        throw err
    }
    noteChange(home, 'crons', t.id, text)
    return { file: t.id, name: t.name }
}

/** Create `<home>/processes/<slug>.md` from a template: `name`, a placeholder `command`,
 *  `enabled: false`. `name` is the quoted display name, same reason as `createCron`. See
 *  `createDaemonFile` for the slug/EINVAL/EEXIST contract. */
export function createProcess(name: string, home: string): { file: string } {
    return createDaemonFile('processes', name, home, processTemplate(name))
}

/**
 * Delete a cron's definition file. Unknown `name` → `AppError("ENOENT", …, 404)`. A cron
 * listed as running in `<home>/crons/.running.json` (keyed the same way daemonSnapshot()
 * reads it — frontmatter `name`, else the file basename) → `AppError("EBUSY", …, 409)`,
 * leaving the file in place. Unlinks the `.md` only — recoverable via the vault's own git
 * backup (`.daemon/crons` is on the backup allow-list).
 */
export function deleteCron(name: string, home: string): void {
    const deleted = asNamed('crons', name, () => inOwnCrons(home, ({ dir, remove }) => {
        const base = resolveDaemonFile(dir, name)
        if (!base) return undefined
        const data = readFrontmatter(join(dir, `${base}.md`))
        const fm = (typeof data.name === 'string' && data.name) || base
        const runningMap = readJsonObj(join(dir, '.running.json'))
        if (runningMap[fm])
            throw new AppError('EBUSY', `Cron "${name}" is running`, 409)
        remove(`${base}.md`)
        return base
    }))?.done
    if (!deleted) throw notFound('crons', name)
    noteChange(home, 'crons', deleted, null)
}

/**
 * Delete a background process's definition file, then drop a reconcile trigger (the same
 * general process-trigger port `setProcessEnabled` uses) so a running daemon stops it.
 * Unknown `name` → `AppError("ENOENT", …, 404)`.
 */
export function deleteProcess(name: string, home: string): void {
    const dir = join(home, 'processes')
    const base = resolveDaemonFile(dir, name)
    if (!base) throw notFound('processes', name)
    const file = join(dir, `${base}.md`)
    checkOutsideWrite(file, { ...KEEPS, replaces: true, ahead: true })
    asNamed('processes', name, () =>
        atProcess(home, `${base}.md`, path => {
            if (worksForAgent()) askFirst(home, 'delete', name, base, readPlainSync(file))
            atChecked(path, { ...KEEPS, replaces: true }, at => unlinkSync(at))
        }),
    )
    noteChange(home, 'processes', base, null)
    writeTrigger(dir, base)
}
