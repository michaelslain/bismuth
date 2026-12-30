// A tiny on-disk registry of RUNNING core servers so an out-of-app caller (the `bismuth app …` CLI,
// the daemon) can discover which port serves which vault. The bundled app binds a DYNAMIC free port
// (lib.rs pick_free_port()), injected only into the webview as window.__BISMUTH_API__ — invisible to
// a shell. In-app terminal tabs already get the right URL via CLAUDE_RELAY_URL/BISMUTH_API
// (terminal.ts), but a separate process (the launchd daemon service) has neither, so each core drops
// a record here on boot: ~/.bismuth/run/<b64url(vault)>.json = {port, vault, pid}.
//
// Best-effort and never authoritative: a hard-killed core leaves a stale file, so the CLI's fetch
// simply fails and falls through — discovery is a convenience, not a correctness guarantee. Atomic
// temp+rename writes mirror daemonPages.ts's writePageState idiom.
//
// One rule governs the cleanup below: a record is only ever DELETED on proof its owner is dead.
// See the block comment above readRunRecords.
import { bismuthHome } from './bismuthHome'
import { dirname, join, resolve } from 'node:path'
import { mkdirSync, readdirSync, realpathSync, unlinkSync } from 'node:fs'
import { readPlainSync } from '../../memory/src/plainFile'
import { writeFileAtomicSync } from './atomicWrite'
import { pidAlive } from './daemonState'
import { OTHERS_SHUT, shellKey } from './shellKey'
import { isTempPath } from './tempPath'

/** One running-core record: which port serves which vault (+ pid, for future liveness checks).
 *  `token` (added for the owner-token gate — see ownerToken.ts) is this boot's random secret; a
 *  request presenting it via `X-Bismuth-Token` is treated as the vault's own owner, unfiltered.
 *  Optional so a record written by an older core (or read by tooling that predates the gate)
 *  still round-trips through readRunRecords' shape check below. */
export interface RunRecord {
    port: number
    vault: string
    pid: number
    token?: string
    /** Live cores on the same vault whose record this one replaced: their port, pid and token stay
     *  reachable through {@link tokenForPort} while they run. Absent in a record with none. */
    others?: { port: number; pid: number; token?: string }[]
}

/** `~/.bismuth/run` — where each running core drops its discovery record. Overridable via
 *  BISMUTH_RUN_DIR (tests). */
export function runRegistryDir(): string {
    return process.env.BISMUTH_RUN_DIR || bismuthHome('run')
}

/** Beside {@link runRegistryDir}: the same records with a key for the shell of an agent in place of each token
 *  (shellKey.ts). Such a shell is kept from the other folder. */
export const shellRegistryDir = (): string => (process.env.BISMUTH_RUN_DIR ? `${process.env.BISMUTH_RUN_DIR}-shell` : bismuthHome('run-shell'))

/** Stable per-vault filename (base64url of the absolute vault path), so relaunching the same vault
 *  overwrites its own record rather than piling up stale ones. */
export function runKey(vault: string): string {
    return Buffer.from(vault).toString('base64url')
}

/** Path of this vault's run record. Exported (not just used internally) so the owner-token gate
 *  (ownerToken.ts's `ownerTokenDenyPath`) can name the exact file that must be denied to every
 *  agent channel — it carries this boot's token (see `RunRecord.token` above). */
export function runRecordPath(vault: string): string {
    return join(runRegistryDir(), `${runKey(vault)}.json`)
}

/** Path of this vault's record for the shells of agents. */
export const shellRecordPath = (vault: string): string => join(shellRegistryDir(), `${runKey(vault)}.json`)

/** `rec` as the shells of agents get it. */
const forShells = (rec: RunRecord): RunRecord => {
    const keyed = <T extends { token?: string }>(r: T): T => (r.token === undefined ? r : { ...r, token: shellKey(r.token) })
    return { ...keyed(rec), ...(rec.others && { others: rec.others.map(keyed) }) }
}

let cleanupVault: string | null = null
let cleanupInstalled = false
/** The live record this core's write replaced, by its file: another core already serving the same vault. */
const replacedRecords = new Map<string, RunRecord | null>()

/** The raw text of `file`, or null when it cannot be read. */
function readText(file: string): string | null {
    try {
        return readPlainSync(file)
    } catch {
        return null
    }
}

/** The record in `file`, or null when missing or unreadable. */
function readRunRecordFile(file: string): RunRecord | null {
    try {
        const rec = JSON.parse(readPlainSync(file)) as RunRecord
        return rec && typeof rec.pid === 'number' && typeof rec.port === 'number' ? rec : null
    } catch {
        return null
    }
}

/** The record a dead owner leaves to the cores still serving its vault: the first live one in
 *  `others` takes it over. Null when none is live. */
function promoteLiveOther(rec: RunRecord): RunRecord | null {
    const [next, ...rest] = (Array.isArray(rec.others) ? rec.others : []).filter(
        o => o && typeof o.port === 'number' && typeof o.pid === 'number' && pidAlive(o.pid),
    )
    if (!next) return null
    return {
        port: next.port,
        vault: rec.vault,
        pid: next.pid,
        token: next.token,
        ...(rest.length ? { others: rest } : {}),
    }
}

/** Write this core's discovery record atomically (temp+rename) and arrange best-effort cleanup on
 *  exit/termination. Never throws — a failure just means discovery falls back to :4321.
 *
 *  Two cores can serve one vault at once (the app's own core, and a second one started by the app
 *  binary run with arguments, a dev server or a test). The second overwrites the first's record, and
 *  remembers it: on exit it puts that record back when its core is still alive, so the app that
 *  keeps running stays reachable. */
export function writeRunRecord(rec: RunRecord): void {
    // each by itself: a core that the shell of an agent starts can write the second alone
    writeRecordTo(runRecordPath(rec.vault), rec)
    writeRecordTo(shellRecordPath(rec.vault), forShells(rec))
}

function writeRecordTo(file: string, rec: RunRecord): void {
    try {
        mkdirSync(dirname(file), { recursive: true })
        const prior = readRunRecordFile(file)
        const replacedRecord = prior && prior.pid !== rec.pid && pidAlive(prior.pid) ? prior : null
        replacedRecords.set(file, replacedRecord)
        const others = [
            ...(replacedRecord
                ? [{ port: prior!.port, pid: prior!.pid, token: prior!.token }]
                : []),
            ...(Array.isArray(prior?.others) ? prior!.others : []),
        ].filter(
            (o, i, all) =>
                o &&
                typeof o.port === 'number' &&
                typeof o.pid === 'number' &&
                o.pid !== rec.pid &&
                pidAlive(o.pid) &&
                all.findIndex(x => x.pid === o.pid) === i,
        )
        if (others.length > 0) rec = { ...rec, others }
        // 0600: this record now carries the boot's owner token (ownerToken.ts) — a per-process
        // secret that must not be world-readable. writeFileAtomicSync applies the mode to a fresh
        // tmp file at CREATE time and renames that inode onto `file`, so the mode survives rather
        // than being reset to the destination path's prior permissions.
        writeFileAtomicSync(file, JSON.stringify(rec, null, 2), { mode: 0o600 })
        cleanupVault = rec.vault
        if (!cleanupInstalled) {
            cleanupInstalled = true
            const clean = () => {
                if (!cleanupVault) return
                for (const at of [runRecordPath(cleanupVault), shellRecordPath(cleanupVault)])
                    releaseRecordAt(at, process.pid, replacedRecords.get(at) ?? null)
            }
            process.on('exit', clean)
            for (const sig of ['SIGINT', 'SIGTERM'] as const)
                process.once(sig, clean)
        }
    } catch {
        /* best-effort — discovery is a convenience, not a requirement */
    }
}

/** The owner token of the live core listening on `port`: a record's own, or one of its `others`.
 *  A dead pid is never returned. Undefined when nothing live matches or the record has no token. */
export function tokenForPort(port: number): string | undefined {
    for (const r of readRunRecords()) {
        if (r.port === port && r.token) return r.token
        for (const o of Array.isArray(r.others) ? r.others : [])
            if (o && o.port === port && o.token && typeof o.pid === 'number' && pidAlive(o.pid))
                return o.token
    }
    return undefined
}

/** Path of the record this core wrote, or undefined before it has written one. */
export function ownRunRecordPath(): string | undefined {
    return cleanupVault ? runRecordPath(cleanupVault) : undefined
}

/**
 * An exiting core's cleanup. The record is removed only when it is still `pid`'s own: a record a
 * newer core wrote since is left alone. When this core had replaced a live core's record
 * (`previous`), that record is written back instead, so the core still running stays reachable.
 */
export function releaseRunRecord(
    vault: string,
    pid: number,
    previous: RunRecord | null = null,
): void {
    releaseRecordAt(runRecordPath(vault), pid, previous)
    releaseRecordAt(shellRecordPath(vault), pid, previous && forShells(previous))
}

function releaseRecordAt(file: string, pid: number, previous: RunRecord | null): void {
    const text = readText(file)
    const current = readRunRecordFile(file)
    if (current && current.pid !== pid) return
    if (previous && previous.pid !== pid && pidAlive(previous.pid)) {
        try {
            writeFileAtomicSync(file, JSON.stringify(previous, null, 2), { mode: 0o600 })
            return
        } catch {
            /* fall through to delete our own */
        }
    }
    if (current) {
        const next = promoteLiveOther(current)
        // A record another core rewrote since the read is newer: it is left as written.
        if (next && readText(file) !== text) return
        if (next) {
            try {
                writeFileAtomicSync(file, JSON.stringify(next, null, 2), {
                    mode: 0o600,
                })
                return
            } catch {
                /* fall through to delete */
            }
        }
        deleteRecordAt(file)
    }
}

export function deleteRunRecord(vault: string): void {
    deleteRecordAt(runRecordPath(vault))
    deleteRecordAt(shellRecordPath(vault))
}

function deleteRecordAt(file: string): void {
    try {
        unlinkSync(file)
    } catch {
        /* already gone */
    }
}

// A hard-killed core (SIGKILL, OOM, a `bun test` worker that never reaches writeRunRecord's
// exit/SIGINT/SIGTERM cleanup) leaves its record behind forever — readdirSync/JSON.parse is O(n)
// per call, so a registry that only ever grows eventually makes EVERY `bismuth app …` invocation
// pay for parsing tens of thousands of dead files (measured: 4.5s over ~33k records). readRunRecords
// therefore prunes as it reads.
//
// LIVENESS IS THE ONLY LICENCE TO DELETE. A record is unlinked when — and only when — its owning
// process is PROVABLY gone (`!pidAlive`). That is positive identification: nothing can be using a
// port held by a pid that no longer exists.
//
// A throwaway-LOOKING vault path (a temp dir) is emphatically NOT such proof. Verification servers,
// sandbox/preview cores and `bun run dev:browser` against a scratch vault are all real, RUNNING cores whose
// record must survive: delete it and `bismuth app …` silently falls through to :4321 and drives the
// WRONG window, permanently (the record is gone, so it never recovers). A temp path only downgrades
// a record in the no-vault AMBIGUITY guess — see resolveRunRegistryBase. It never deletes one.
//
// The prune is UNBOUNDED, deliberately. An earlier cap (200 unlinks/call) bounded the wrong
// operation: the readdir + read + JSON.parse runs over EVERY record regardless and is what costs
// the seconds, so a capped drain made each of ~165 successive CLI calls pay the full multi-second
// stall instead of one call paying it once. unlinkSync is the cheap part; let it finish.

/** True when the registry folder exists but this process may not list it (EPERM or EACCES), and that for the shells of
 *  agents gives it no record either: the OS sandbox a restricted vault's agent shell runs in denies the whole folder, because each record
 *  carries an owner token (visibility.ts's `buildSandboxDenyPaths`). {@link readRunRecords} still
 *  returns `[]` there, so a caller that must tell "denied" from "no core running" asks this. */
export function runRegistryBlocked(): boolean {
    try {
        readdirSync(runRegistryDir())
        return false
    } catch (e) {
        // that shell runs all that a command needs besides the app, so only the app can be missing
        if (process.env[OTHERS_SHUT] || readRecordsIn(shellRegistryDir()).length > 0) return false
        const code = (e as { code?: string })?.code
        return code === 'EPERM' || code === 'EACCES'
    }
}

/** Whether this process may be a shell of an agent, for which the folder of the tokens is shut: it cannot be listed, or
 *  looks empty. */
function isKeptFromTokens(): boolean {
    if (process.env[OTHERS_SHUT] || process.env.SANDBOX_RUNTIME) return true
    try {
        readdirSync(runRegistryDir())
        return false
    } catch (e) {
        return ['EPERM', 'EACCES'].includes((e as { code?: string })?.code ?? '')
    }
}

/** All current, LIVE records: with the owner tokens, or with the keys for the shell of an agent in such a shell. A record whose pid is dead is filtered out AND unlinked from disk;
 *  everything else is returned as-is (including temp-path vaults — a live core is a live core).
 *  Tolerant: a missing dir or a malformed file is skipped, never thrown. */
export function readRunRecords(): RunRecord[] {
    const found = readRecordsIn(runRegistryDir())
    return found.length > 0 || !isKeptFromTokens() ? found : readRecordsIn(shellRegistryDir())
}

function readRecordsIn(dir: string): RunRecord[] {
    let names: string[]
    try {
        names = readdirSync(dir).filter(n => n.endsWith('.json'))
    } catch {
        return []
    }
    const out: RunRecord[] = []
    for (const n of names) {
        const file = join(dir, n)
        let rec: RunRecord
        const text = readText(file)
        try {
            rec = JSON.parse(text ?? '') as RunRecord
        } catch {
            continue // malformed/unreadable — skip, leave it for a future pass to reconsider
        }
        if (
            !rec ||
            typeof rec.port !== 'number' ||
            typeof rec.vault !== 'string' ||
            typeof rec.pid !== 'number'
        ) {
            continue // wrong shape — skip without pruning (be conservative about deleting the unknown)
        }
        if (!pidAlive(rec.pid)) {
            const next = promoteLiveOther(rec)
            // A record rewritten since the read belongs to a newer core: skip, the next read sees it.
            if (next && readText(file) !== text) continue
            if (next) {
                try {
                    writeFileAtomicSync(file, JSON.stringify(next, null, 2), { mode: 0o600 })
                    out.push(next)
                    continue
                } catch {
                    /* fall through to delete */
                }
            }
            try {
                unlinkSync(file)
            } catch {
                /* best-effort; a future call retries */
            }
            continue
        }
        out.push(rec)
    }
    return out
}

/** One spelling for a vault path: absolute (relative paths resolve against the cwd), no trailing
 *  slash, symlinks followed. A vault that is gone from disk keeps its absolute spelling. */
function canonicalVault(p: string): string {
    const abs = resolve(p)
    try {
        return realpathSync(abs)
    } catch {
        return abs
    }
}

/** Whether two spellings name one vault: `./x`, `/abs/x/` and a symlink to `/abs/x` all do. */
function sameVault(a: string, b: string): boolean {
    return canonicalVault(a) === canonicalVault(b)
}

/**
 * Resolve a base URL from the registry.
 *
 * With a vault this is POSITIVE IDENTIFICATION — the same directory under any spelling (relative,
 * trailing slash, symlink), honoured whatever the path looks like, so a sandbox core on `/tmp/…` is still reachable by name.
 *
 * Without one it is a GUESS, only safe when unambiguous. Persistent vaults win the guess: a stray
 * sandbox/verification core on a temp path must not hijack a bare `bismuth app …` typed in a shell
 * that meant the user's real vault. If temp-path cores are ALL that is running, they become the
 * pool — inside a sandbox that IS the right answer. Undefined when still ambiguous, or none.
 */
export function resolveRunRegistryBase(vault?: string): string | undefined {
    const recs = readRunRecords()
    if (vault) {
        const hit = recs.find(r => r.vault === vault) ?? recs.find(r => sameVault(r.vault, vault))
        return hit ? `http://localhost:${hit.port}` : undefined
    }
    const persistent = recs.filter(r => !isTempPath(r.vault))
    const pool = persistent.length > 0 ? persistent : recs
    const [only, ...rest] = pool
    return only && rest.length === 0 ? `http://localhost:${only.port}` : undefined
}
