// Git-based self-update for the bundled Bismuth app.
//
// The bundled app was built from a local clone of the repo; the build baked a
// build-origin.json (repoRoot + sha) into the tools resource. The sidecar uses it to:
//   - auto-detect when the INSTALLED BUILD (build-origin sha) is behind origin/main
//     (getUpdateStatus) — measured from the built sha, not the clone's live HEAD, so a
//     developer who commits+pushes from the build-source clone still sees the update, and
//   - on request, `git pull --ff-only` + `bun run tauri build`, then hand off to a detached
//     script that waits for the app to quit, swaps the .app bundle, and relaunches.
//   - on request, cancel a run in flight: the running install/build process is killed, a git step
//     is let finish (a fast-forward killed mid-checkout would leave the clone dirty, which blocks
//     every later update), and the pipeline stops before its next step in the `cancelled` phase.
//   - when the clone and origin/main have DIVERGED (an upstream history rewrite, or local commits
//     upstream never got), stop with `diverged` set instead of a bare pull failure; the owner's
//     "reset to upstream" re-runs the pipeline with resetToUpstream, which saves HEAD on a
//     backup/pre-update-<stamp> branch and resets to origin/main before installing.
//
// A source build can also SWITCH to releases (startUpdate({ toRelease })): the newest published
// release is installed in its place, once the clone shows that release holds every commit of the
// installed build, and the app updates from GitHub Releases after that.
//
// A RELEASE build (build-origin.json `kind: "release"`, installed from GitHub Releases) has no clone
// to pull: getUpdateStatus / startUpdate / cancelUpdate dispatch to core/src/releaseUpdate.ts, which
// downloads the newest release, verifies its minisign signature and swaps the app. One state and one
// active run serve both kinds.
//
// Self-disables when there's no source build (no build-origin.json or no BISMUTH_APP_PATH) — e.g.
// dev (`bun run dev:browser`). Never throws; failures surface as an "error" phase / a reason.
import { appendFileSync, existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { claudeLookupPath } from './claudeWhich'
import { killProcessTree } from './shell'
import { WAITING_FOR_IDLE, relaunchNotice } from './updateNotice'
import { updateReasonMessage } from './updateReason'
import {
    CANT_UPDATE,
    checkRelease,
    macHelperScript,
    updateTurnFile,
    manualReason,
    releaseStatus,
    runReleaseInstall,
    sh,
    type ReleaseDeps,
    type ReleaseOrigin,
} from './releaseUpdate'

export interface UpdateStatus {
    available: boolean
    behind: number
    localSha: string | null
    remoteSha: string | null
    builtSha: string | null
    dirty: boolean
    /** When unavailable: why — "not-a-source-build" | "not-a-git-repo" | "access-denied"
     *  (the app can't read the build-source repo, typically macOS TCC: a Finder-launched app
     *  only has access to the vault folder it was granted, not the dev clone under ~/Documents)
     *  | "repo-missing" | "git-not-found" | "no-upstream" | "fetch-failed" (origin did not answer and
     *  the last fetched main holds nothing newer, so whether there is an update is unknown). */
    reason?: string
    /** Present exactly when the build is a release build. */
    release?: ReleaseStatus
    /** Whether this copy applies the update by itself (autoUpdateSetting.ts). Set by
     *  GET /update/status, which reads the vault's settings; absent from the CLI's direct reads. */
    auto?: boolean
    /** Whether a relaunch now would cut work short: an agent session open in an app terminal or a
     *  chat reply streaming (updateBusy.ts). An automatic update waits for it. Set by
     *  GET /update/status. */
    busy?: boolean
}

/** A release build's version against the newest published one. `manual`: this copy cannot replace
 *  itself ('package' = installed from the .deb, 'read-only' = the app's folder cannot be written:
 *  run from the dmg, translocated by macOS, another user's install). */
export interface ReleaseStatus {
    current: string
    latest: string | null
    page: string
    manual?: 'package' | 'read-only'
}

export type UpdatePhase =
    | 'idle'
    | 'pulling'
    | 'building'
    | 'downloading'
    | 'installing'
    | 'ready'
    | 'error'
    | 'cancelled'
export interface UpdateProgress {
    phase: UpdatePhase
    message?: string
    log?: string
    /** Set on the error that stops an update because a fast-forward is impossible: `ahead` local
     *  commits origin/main lacks, `behind` upstream commits the clone lacks. */
    diverged?: { ahead: number; behind: number }
    /** The branch that holds the clone's old HEAD after a reset to upstream. */
    backupBranch?: string
    /** A cancel was asked for and the run is winding down (a git step is let finish). */
    cancelling?: boolean
    /** Whole 0–100, only while downloading and the size is known. */
    percent?: number
    /** Seconds left of the notice before the app quits to relaunch (an automatic update's). The
     *  phase is still the one a cancel can stop: `downloading` or `building`. */
    relaunchIn?: number
    /** Set while that notice waits for an agent in an app terminal or a chat reply to finish
     *  (updateBusy.ts); the countdown starts over once it has. */
    waitingForIdle?: boolean
}

export interface UpdateOptions {
    /** Diverged clone: save HEAD on a backup branch and `git reset --hard origin/main` instead of
     *  stopping. Only the owner's explicit action passes it. */
    resetToUpstream?: boolean
    /** Seconds of notice, with a cancel, before the app quits to relaunch (updateNotice.ts). */
    notice?: number
    /** A source build: install the newest published release in its place, so the app updates from
     *  GitHub Releases from then on. Only the owner's explicit action passes it. */
    toRelease?: boolean
}

/** `backup/pre-update-20261013T184405Z`: sorts by time and never collides within a second. */
function backupBranchName(now: Date): string {
    return `backup/pre-update-${now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}`
}

// PATH augmented with the dirs a from-source rebuild needs (git, bun, cargo/rustup),
// since a Finder-launched sidecar inherits only the minimal launchd PATH. Built on
// claudeLookupPath (claudeWhich.ts) — same homebrew/bun/local/nvm augmentation every other
// binary lookup in this package needs — with ~/.cargo/bin appended for cargo/rustup, the one
// dir a rebuild needs that `claude` resolution doesn't.
function buildPath(): string {
    return [claudeLookupPath(process.env), join(homedir(), '.cargo', 'bin')]
        .filter(Boolean)
        .join(':')
}

/** A stable macOS code-signing identity for update rebuilds: APPLE_SIGNING_IDENTITY if the
 *  environment carries one, else the first login-keychain codesigning certificate whose name
 *  contains "Bismuth" (the documented one-time self-signed setup). Null → ad-hoc as before. */
async function findSigningIdentity(): Promise<string | null> {
    if (process.platform !== 'darwin') return null
    if (process.env.APPLE_SIGNING_IDENTITY)
        return process.env.APPLE_SIGNING_IDENTITY
    const probe = await runProc(
        ['security', 'find-identity', '-v', '-p', 'codesigning'],
        { timeoutMs: 10_000 },
    )
    if (probe.code !== 0) return null
    const line = probe.stdout.split('\n').find(l => l.includes('Bismuth'))
    return line?.match(/"([^"]+)"/)?.[1] ?? null
}

export async function runProc(
    cmd: string[],
    opts: {
        cwd?: string
        timeoutMs?: number
        env?: Record<string, string>
        signal?: AbortSignal
    } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
    try {
        const proc = Bun.spawn(cmd, {
            cwd: opts.cwd,
            env: { ...process.env, PATH: buildPath(), ...(opts.env ?? {}) },
            stdin: 'ignore',
            stdout: 'pipe',
            stderr: 'pipe',
            // Its own process group, killed whole: `bun run tauri build` runs the real build as a
            // child, and killing only the parent leaves that child running and holding the output
            // pipes open, so the run would never settle.
            detached: true,
        })
        const kill = () => {
            if (process.platform === 'win32') {
                // no process groups: taskkill /T walks the tree
                killProcessTree(proc.pid)
                proc.kill()
                return
            }
            try {
                process.kill(-proc.pid, 'SIGTERM')
            } catch {
                proc.kill() // the group is already gone; make sure the leader is too
            }
        }
        const timer = opts.timeoutMs ? setTimeout(kill, opts.timeoutMs) : undefined
        const onAbort = kill
        if (opts.signal?.aborted) onAbort()
        else opts.signal?.addEventListener('abort', onAbort, { once: true })
        try {
            const [stdout, stderr, code] = await Promise.all([
                new Response(proc.stdout).text(),
                new Response(proc.stderr).text(),
                proc.exited,
            ])
            return { code, stdout, stderr }
        } finally {
            if (timer) clearTimeout(timer)
            opts.signal?.removeEventListener('abort', onAbort)
        }
    } catch (e) {
        return {
            code: -1,
            stdout: '',
            stderr: e instanceof Error ? e.message : String(e),
        }
    }
}

/** Runs a git subcommand in a repo. Injectable so getUpdateStatus is unit-testable. */
export type GitRunner = (
    repoRoot: string,
    args: string[],
    timeoutMs?: number,
) => Promise<{ code: number; stdout: string; stderr: string }>

const realGit: GitRunner = (repoRoot, args, timeoutMs = 15_000) =>
    runProc(['git', '-C', repoRoot, ...args], { timeoutMs })

/** Runs an arbitrary command (same shape as runProc). Injectable so runPipeline's step
 *  order and failure handling is unit-testable without spawning real processes. */
export type ProcRunner = (
    cmd: string[],
    opts?: {
        cwd?: string
        timeoutMs?: number
        env?: Record<string, string>
        signal?: AbortSignal
    },
) => Promise<{ code: number; stdout: string; stderr: string }>

function tail(s: string, n = 2000): string {
    const t = s.trim()
    return t.length > n ? `…${t.slice(-n)}` : t
}

// Persistent build log: every pipeline step's command line + full stdout/stderr/exit code,
// truncated at the start of each run — so a build failure survives past the ~2000-char tail
// kept in the in-memory banner (cf. the relauncher's own /tmp/bismuth-update.log). Writing
// it must never throw into the pipeline.
function resetUpdateLog(logPath: string): void {
    try {
        writeFileSync(logPath, '')
    } catch {}
}

function appendUpdateLog(
    logPath: string,
    cmd: string,
    r: { code: number; stdout: string; stderr: string },
): void {
    try {
        appendFileSync(
            logPath,
            `$ ${cmd}\n${r.stdout}${r.stderr}\nexit ${r.code}\n\n`,
        )
    } catch {}
}

interface BuildOrigin {
    repoRoot: string
    sha: string
}

function readOriginFile(): Record<string, unknown> | null {
    const src = process.env.BISMUTH_INSTALL_SRC
    if (!src) return null
    const file = join(src, 'build-origin.json')
    if (!existsSync(file)) return null
    try {
        const o = JSON.parse(readFileSync(file, 'utf8'))
        return o && typeof o === 'object' ? o : null
    } catch {
        return null
    }
}

function readBuildOrigin(): BuildOrigin | null {
    const o = readOriginFile() as Partial<BuildOrigin> | null
    return o?.repoRoot ? { repoRoot: o.repoRoot, sha: o.sha ?? '' } : null
}

/** The release form of build-origin.json, or null for a source build or no file. */
function readReleaseOrigin(): ReleaseOrigin | null {
    const o = readOriginFile()
    if (o?.kind !== 'release' || typeof o.version !== 'string' || !o.version) return null
    return { kind: 'release', version: o.version, sha: typeof o.sha === 'string' ? o.sha : '' }
}

/** Classify why a git probe against the build-source repo failed, so the status reports the
 *  REAL reason instead of a blanket "not-a-git-repo". The common surprise is macOS TCC: a
 *  Finder-launched app only has access to the vault folder it was granted (via the picker), not
 *  the build-source clone — so when that clone is under ~/Documents, git can't chdir into it and
 *  fails with "Operation not permitted", which is access-denied, NOT a missing repo. */
function classifyGitFailure(r: { code: number; stderr: string }): string {
    if (r.code === -1) return 'git-not-found' // spawn itself failed → no git on PATH
    const e = (r.stderr || '').toLowerCase()
    if (
        e.includes('operation not permitted') ||
        e.includes('permission denied')
    )
        return 'access-denied'
    if (e.includes('no such file or directory')) return 'repo-missing'
    return 'not-a-git-repo'
}

/** Read-only update status. Auto-fetches origin/main. Never throws. Deps injectable for tests. */
export async function getUpdateStatus(
    deps: {
        git?: GitRunner
        origin?: BuildOrigin | ReleaseOrigin | null
        /** A release build: skip the 30-minute manifest cache. */
        fresh?: boolean
        release?: ReleaseDeps
    } = {},
): Promise<UpdateStatus> {
    const git = deps.git ?? realGit
    const base: UpdateStatus = {
        available: false,
        behind: 0,
        localSha: null,
        remoteSha: null,
        builtSha: null,
        dirty: false,
    }
    const found = deps.origin !== undefined ? deps.origin : (readReleaseOrigin() ?? readBuildOrigin())
    if (found && 'kind' in found) return releaseStatus(found, deps.release, deps.fresh)
    const origin = found
    if (!origin?.repoRoot) return { ...base, reason: 'not-a-source-build' }
    const { repoRoot, sha: builtSha } = origin
    base.builtSha = builtSha || null

    const probe = await git(repoRoot, ['rev-parse', '--is-inside-work-tree'])
    if (probe.code !== 0) {
        return { ...base, reason: classifyGitFailure(probe) }
    }
    // A failed fetch still reports an update the last fetched main already shows; it never says
    // "up to date" (below).
    const fetched = await git(repoRoot, ['fetch', '--quiet', 'origin', 'main'], 20_000)
    const remote = await git(repoRoot, ['rev-parse', 'origin/main'])
    if (remote.code !== 0) return { ...base, reason: 'no-upstream' }

    const localSha =
        (await git(repoRoot, ['rev-parse', 'HEAD'])).stdout.trim() || null
    const remoteSha = remote.stdout.trim() || null

    // Measure how far the INSTALLED BUILD (builtSha) is behind origin/main — NOT the clone's
    // live HEAD. The build-source clone is often the same clone the developer commits from, so
    // after committing+pushing locally the clone's HEAD advances to origin/main while the
    // running .app is still at builtSha; a HEAD-based count would then report 0 (no update)
    // even though the installed app is stale. builtSha is what the app actually contains, so
    // it's the correct base for everyone — for a normal user whose clone == build, builtSha ==
    // HEAD and the result is unchanged. Fall back to HEAD when builtSha is missing/unresolvable
    // in this clone (e.g. shallow/GC'd), preserving the prior behavior.
    const baseRev = builtSha || 'HEAD'
    let behindOut = await git(repoRoot, [
        'rev-list',
        '--count',
        `${baseRev}..origin/main`,
    ])
    if (behindOut.code !== 0 && baseRev !== 'HEAD') {
        behindOut = await git(repoRoot, [
            'rev-list',
            '--count',
            'HEAD..origin/main',
        ])
    }
    const behind =
        behindOut.code === 0
            ? parseInt(behindOut.stdout.trim() || '0', 10) || 0
            : 0
    const dirty =
        (await git(repoRoot, ['status', '--porcelain'])).stdout.trim().length >
        0
    return {
        available: behind > 0,
        behind,
        localSha,
        remoteSha,
        builtSha: builtSha || null,
        dirty,
        ...(fetched.code !== 0 && behind === 0 ? { reason: 'fetch-failed' } : {}),
    }
}

let state: UpdateProgress = { phase: 'idle' }
export function getUpdateProgress(): UpdateProgress {
    return state
}

/** The run in flight: its abort switch, and the promise that settles once it has stopped. */
let active: { abort: AbortController; settled: Promise<unknown> } | null = null

const CANCELLED = 'update cancelled'

/**
 * Kick off an update (idempotent while running). Validates first (must be available, clean,
 * a real source build), sets phase=pulling, and fires the pipeline WITHOUT awaiting so the
 * HTTP request returns immediately — the frontend polls getUpdateProgress(). Never throws.
 */
export async function startUpdate(
    opts: UpdateOptions = {},
    deps: {
        release?: ReleaseDeps
        origin?: ReleaseOrigin | null
        spawnRelauncher?: RelauncherFn
        /** A source build's origin (tests); read from build-origin.json otherwise. */
        source?: BuildOrigin | null
        git?: GitRunner
    } = {},
): Promise<UpdateProgress> {
    if (
        state.phase === 'pulling' ||
        state.phase === 'building' ||
        state.phase === 'downloading' ||
        state.phase === 'installing'
    )
        return state
    // Claim the slot synchronously, BEFORE the first await, so a second concurrent caller
    // sees phase==="pulling" at the guard above and returns early (the guard ran before any
    // await gap, so two callers could otherwise both pass it).
    state = { phase: 'pulling', message: 'checking for update…' }
    const releaseOrigin = deps.origin !== undefined ? deps.origin : readReleaseOrigin()
    if (opts.toRelease) {
        if (releaseOrigin) {
            state = { phase: 'error', message: 'this copy already updates from releases' }
            return state
        }
        return startSwitchToRelease(deps)
    }
    if (releaseOrigin) return startReleaseUpdate(releaseOrigin, deps, opts.notice)
    const origin = deps.source !== undefined ? deps.source : readBuildOrigin()
    const appPath = process.env.BISMUTH_APP_PATH
    if (!origin?.repoRoot || !appPath) {
        state = {
            phase: 'error',
            message: 'self-update unavailable (not a bundled source build)',
        }
        return state
    }
    const abort = new AbortController()
    const checking = getUpdateStatus({ origin, git: deps.git })
    active = { abort, settled: checking }
    const status = await checking
    if (abort.signal.aborted) {
        active = null
        state = { phase: 'cancelled', message: CANCELLED }
        return state
    }
    // `available: false` with a reason means the check could not run, not that it found nothing.
    if (status.reason) {
        active = null
        state = { phase: 'error', message: updateReasonMessage(status.reason) }
        return state
    }
    if (!status.available) {
        active = null
        state = { phase: 'idle', message: 'already up to date' }
        return state
    }
    if (status.dirty) {
        active = null
        state = {
            phase: 'error',
            message:
                "the Bismuth repo has uncommitted changes — won't overwrite",
        }
        return state
    }
    state = { phase: 'pulling', message: 'pulling latest…' }
    const run = runPipeline(origin.repoRoot, appPath, {
        ...opts,
        signal: abort.signal,
    })
    active = { abort, settled: run }
    void run.finally(() => {
        if (active?.abort === abort) active = null
    })
    return state
}

/** A release build's update: refuse a copy that cannot replace itself before anything is fetched,
 *  then check the manifest fresh and run the download, verify and swap. */
async function startReleaseUpdate(
    origin: ReleaseOrigin,
    deps: { release?: ReleaseDeps; spawnRelauncher?: RelauncherFn },
    notice?: number,
): Promise<UpdateProgress> {
    const rd: ReleaseDeps = { relaunchMac: deps.spawnRelauncher ?? spawnRelauncher, ...deps.release }
    if (manualReason(rd)) {
        state = { phase: 'error', message: CANT_UPDATE }
        return state
    }
    state = { phase: 'downloading', message: 'checking for update…' }
    const abort = new AbortController()
    const checking = checkRelease(origin, rd, true)
    active = { abort, settled: checking }
    const { status, entry } = await checking
    if (abort.signal.aborted) {
        active = null
        state = { phase: 'cancelled', message: CANCELLED }
        return state
    }
    if (status.reason === 'offline') {
        active = null
        state = { phase: 'error', message: "couldn't reach GitHub to check for updates" }
        return state
    }
    if (!entry || !status.release?.latest) {
        active = null
        state = { phase: 'idle', message: 'already up to date' }
        return state
    }
    state = { phase: 'downloading', message: 'downloading update…' }
    const run = runReleaseInstall(
        {
            version: status.release.latest,
            entry,
            signal: abort.signal,
            report: p => (state = p),
            ...(notice ? { notice } : {}),
        },
        rd,
    )
    active = { abort, settled: run }
    void run.finally(() => {
        if (active?.abort === abort) active = null
    })
    return state
}

/** The version a source build is treated as when it switches: older than every release, so the
 *  newest published one always counts as available. */
const SOURCE_VERSION = '0.0.0'

/**
 * A source build's switch to releases: the newest published release is downloaded, verified and
 * swapped in exactly as a release build's update is, and from then on the app updates from GitHub
 * Releases. The vault, `.settings` and `~/.bismuth` stay where they are, and the app id is the same,
 * so nothing moves. The check before anything is fetched: the release must hold every commit the
 * installed build has (its tag `v<version>` contains the built sha), so a switch never takes the
 * person back to older code that may not read what the newer build wrote.
 */
async function startSwitchToRelease(deps: {
    release?: ReleaseDeps
    spawnRelauncher?: RelauncherFn
    source?: BuildOrigin | null
    git?: GitRunner
}): Promise<UpdateProgress> {
    const source = deps.source !== undefined ? deps.source : readBuildOrigin()
    const fail = (message: string): UpdateProgress => {
        active = null
        state = { phase: 'error', message }
        return state
    }
    if (!source?.repoRoot) return fail('self-update unavailable (not a bundled source build)')
    const rd: ReleaseDeps = { relaunchMac: deps.spawnRelauncher ?? spawnRelauncher, ...deps.release }
    if (manualReason(rd)) return fail(CANT_UPDATE)
    state = { phase: 'downloading', message: 'checking for a release…' }
    const abort = new AbortController()
    const checking = (async () => {
        const got = await checkRelease({ kind: 'release', version: SOURCE_VERSION, sha: '' }, rd, true)
        if (got.status.reason === 'offline' || !got.entry || !got.status.release?.latest) return { got }
        return { got, holds: await releaseHolds(deps.git ?? realGit, source, got.status.release.latest) }
    })()
    active = { abort, settled: checking }
    const { got, holds } = await checking
    if (abort.signal.aborted) {
        active = null
        state = { phase: 'cancelled', message: CANCELLED }
        return state
    }
    if (got.status.reason === 'offline') return fail("couldn't reach GitHub to check for updates")
    const latest = got.status.release?.latest
    if (!latest) return fail('no release has been published yet')
    if (!got.entry) return fail(`Bismuth ${latest} has no download for this machine`)
    if (holds && !holds.ok) return fail(holds.message)
    state = { phase: 'downloading', message: 'downloading update…' }
    const run = runReleaseInstall(
        { version: latest, entry: got.entry, signal: abort.signal, report: p => (state = p) },
        rd,
    )
    active = { abort, settled: run }
    void run.finally(() => {
        if (active?.abort === abort) active = null
    })
    return state
}

/** Whether release `version` holds every commit of the installed source build, read from the clone:
 *  fetch the tag `v<version>`, then ask whether the built sha is its ancestor. Anything git cannot
 *  answer is a refusal that says so, never a pass. */
async function releaseHolds(
    git: GitRunner,
    source: BuildOrigin,
    version: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
    const cantCheck = {
        ok: false as const,
        message: `couldn't check that Bismuth ${version} holds this build — the clone at ${source.repoRoot} must be readable and reach origin`,
    }
    if (!source.sha) return cantCheck
    const tag = `v${version}`
    // `+` overwrites a local tag of the same name, so the check reads origin's tag, never a stale
    // or hand-made one; a fetch that fails is a refusal, not a fall-back to whatever tag is local.
    const fetched = await git(source.repoRoot, ['fetch', '--quiet', 'origin', `+refs/tags/${tag}:refs/tags/${tag}`], 30_000)
    if (fetched.code !== 0) return cantCheck
    const commit = await git(source.repoRoot, ['rev-parse', '--verify', '--quiet', `${tag}^{commit}`])
    if (commit.code !== 0) return cantCheck
    const ancestor = await git(source.repoRoot, ['merge-base', '--is-ancestor', source.sha, tag])
    if (ancestor.code === 0) return { ok: true }
    if (ancestor.code !== 1) return cantCheck
    // Not an ancestor, but branches land as squash commits: the release still holds the build when
    // merging the build into the tag changes nothing (a clean merge whose tree is the tag's own).
    const merged = await git(source.repoRoot, ['merge-tree', '--write-tree', tag, source.sha])
    const tagTree = await git(source.repoRoot, ['rev-parse', `${tag}^{tree}`])
    const mergedTree = merged.stdout.split('\n')[0]?.trim()
    if (merged.code === 0 && tagTree.code === 0 && mergedTree && mergedTree === tagTree.stdout.trim())
        return { ok: true }
    // 0 and 1 (a conflict) are answers; anything else is a git without `--write-tree` (before 2.38)
    // or unrelated histories, which says nothing about what the release holds.
    if (merged.code !== 0 && merged.code !== 1) return cantCheck
    const missing = await countRange(git, source.repoRoot, `${tag}..${source.sha}`)
    if (missing === null) return cantCheck
    return {
        ok: false,
        message: `Bismuth ${version} lacks ${missing} ${missing === 1 ? 'commit' : 'commits'} this build has — switch after the next release`,
    }
}

/**
 * Cancel the run in flight and resolve once it has stopped, with the final state: `cancelled`, or
 * whatever the run had already reached — a run past `ready` has spawned its relauncher and cannot
 * be called back, and with nothing running this returns the current state unchanged. Never throws.
 */
export async function cancelUpdate(): Promise<UpdateProgress> {
    const run = active
    // A run past `ready` has spawned its relauncher, and one in `installing` is swapping the app:
    // neither can be called back, so both answer with the state unchanged.
    if (!run || state.phase === 'ready' || state.phase === 'installing') return state
    if (!run.abort.signal.aborted) {
        run.abort.abort()
        state = { ...state, message: 'cancelling…', cancelling: true }
    }
    await run.settled.catch(() => {})
    return state
}

/** Starts the detached script that swaps `appPath` for `newApp` once the app quits. */
type RelauncherFn = (newApp: string, appPath: string, cleanupDir?: string) => void

/** Deps for runPipeline, all injectable so its step order and failure handling is
 *  unit-testable without spawning real processes or touching the real relauncher/keychain. */
interface PipelineDeps {
    git?: GitRunner
    proc?: ProcRunner
    signingIdentity?: () => Promise<string | null>
    spawnRelauncher?: RelauncherFn
    logPath?: string
    now?: () => Date
    /** Aborted by cancelUpdate: kills the running install/build and stops before the next step. */
    signal?: AbortSignal
    /** The relaunch notice's one-second wait (updateNotice.ts). */
    wait?: (ms: number) => Promise<void>
}

/** `git rev-list --count <range>`, or null when git cannot answer. */
async function countRange(
    git: GitRunner,
    repoRoot: string,
    range: string,
): Promise<number | null> {
    const r = await git(repoRoot, ['rev-list', '--count', range])
    if (r.code !== 0) return null
    const n = parseInt(r.stdout.trim() || '0', 10)
    return Number.isFinite(n) ? n : null
}

/** The name of the build plugin that refuses an app holding old copies of the editor packages
 *  (app/scripts/singleCopies.ts), as it stands in the failed build's output. */
export const OLD_PACKAGES = 'bismuth-single-copies'

/** The clone's own check of the Bun that will build it: exits 1 with what to tell the person. */
export const BUN_CHECK = 'app/scripts/bunVersion.ts'

/** Delete the clone's own node_modules folders, the root's and each workspace's, so the next install
 *  starts clean. A folder that is a link belongs to another checkout and stays. */
export async function clearInstalledPackages(repoRoot: string): Promise<void> {
    const { workspaces = [] } = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as {
        workspaces?: string[]
    }
    for (const dir of ['.', ...workspaces]) {
        const path = join(repoRoot, dir, 'node_modules')
        if (lstatSync(path, { throwIfNoEntry: false })?.isDirectory())
            await rm(path, { recursive: true, force: true })
    }
}

export async function runPipeline(
    repoRoot: string,
    appPath: string,
    deps: PipelineDeps & UpdateOptions = {},
): Promise<void> {
    const git = deps.git ?? realGit
    const proc = deps.proc ?? runProc
    const getSigningIdentity = deps.signingIdentity ?? findSigningIdentity
    const relaunch = deps.spawnRelauncher ?? spawnRelauncher
    const logPath = deps.logPath ?? join(tmpdir(), 'bismuth-update-build.log')
    const signal = deps.signal
    resetUpdateLog(logPath)
    let backupBranch: string | undefined
    // Checked after every step, BEFORE its exit code is read: a killed process exits non-zero,
    // and that is the cancel, not a failure.
    const stopped = (): boolean => {
        if (!signal?.aborted) return false
        appendUpdateLog(logPath, 'cancelled', { code: 0, stdout: '', stderr: '' })
        state = {
            phase: 'cancelled',
            message: CANCELLED,
            ...(backupBranch ? { backupBranch } : {}),
        }
        return true
    }
    try {
        if (stopped()) return
        // A fast-forward is impossible when both sides have commits the other lacks. Measured
        // against the fetched origin/main (startUpdate's status check fetched it); a count git
        // cannot answer falls through to the pull, which then reports its own failure.
        const ahead = await countRange(git, repoRoot, 'origin/main..HEAD')
        const behind = await countRange(git, repoRoot, 'HEAD..origin/main')
        const diverged = !!ahead && !!behind
        if (diverged && !deps.resetToUpstream) {
            appendUpdateLog(logPath, 'diverged', {
                code: 1,
                stdout: `${ahead} local commits origin/main lacks, ${behind} upstream commits HEAD lacks\n`,
                stderr: '',
            })
            state = {
                phase: 'error',
                message: `the Bismuth clone has ${ahead} ${ahead === 1 ? 'commit' : 'commits'} origin/main lacks — reset saves them on a backup branch and moves to origin/main`,
                diverged: { ahead, behind },
            }
            return
        }
        if (diverged) {
            backupBranch = backupBranchName((deps.now ?? (() => new Date()))())
            for (const args of [
                ['branch', backupBranch, 'HEAD'],
                ['reset', '--hard', 'origin/main'],
            ]) {
                if (args[0] === 'reset' && stopped()) return
                const r = await git(repoRoot, args, 60_000)
                appendUpdateLog(logPath, `git ${args.join(' ')}`, r)
                if (r.code !== 0) {
                    state = {
                        phase: 'error',
                        message: `git ${args[0]} failed — full log: ${logPath}`,
                        log: tail(`${r.stderr}\n${r.stdout}`),
                        ...(args[0] === 'reset' ? { backupBranch } : {}),
                    }
                    return
                }
            }
        } else {
            const pullArgs = ['pull', '--ff-only', 'origin', 'main']
            const pull = await git(repoRoot, pullArgs, 120_000)
            appendUpdateLog(logPath, `git ${pullArgs.join(' ')}`, pull)
            if (stopped()) return
            if (pull.code !== 0) {
                state = {
                    phase: 'error',
                    message: `git pull failed — full log: ${logPath}`,
                    log: tail(`${pull.stderr}\n${pull.stdout}`),
                }
                return
            }
        }
        const kept = backupBranch ? { backupBranch } : {}
        if (stopped()) return

        state = { phase: 'building', message: 'installing dependencies…', ...kept }
        // Resolve bun from PATH: in the COMPILED sidecar process.execPath is the sidecar
        // binary, NOT bun, so we must look bun up (buildPath includes ~/.bun/bin).
        const bun = Bun.which('bun', { PATH: buildPath() }) ?? 'bun'
        // Asked of the tree just pulled, whose minimum may be newer than this app's, and before the
        // install, which an old Bun can already fail for reasons that name no version.
        const bunCheck = await proc([bun, BUN_CHECK], { cwd: repoRoot, timeoutMs: 60_000, signal })
        appendUpdateLog(logPath, `${bun} ${BUN_CHECK}`, bunCheck)
        if (stopped()) return
        if (bunCheck.code !== 0) {
            // Its own line: Bun can print a warning about the CPU before it.
            const refusal = /^Bun .+ is too old .+$/m.exec(bunCheck.stderr)?.[0]
            state = {
                phase: 'error',
                message: refusal ?? `couldn't check the Bun version — full log: ${logPath}`,
                ...kept,
                log: tail(`${bunCheck.stderr}\n${bunCheck.stdout}`),
            }
            return
        }
        // `--frozen-lockfile`: bun.lock is committed, and a plain `bun install` could rewrite
        // it, leaving the clone dirty — and startUpdate() refuses to run against a dirty
        // clone, so the NEXT update would be blocked.
        const installArgs = ['install', '--frozen-lockfile']
        // False when the run ended here, cancelled or failed.
        const install = async (): Promise<boolean> => {
            const r = await proc([bun, ...installArgs], {
                cwd: repoRoot,
                timeoutMs: 300_000,
                signal,
            })
            appendUpdateLog(logPath, `${bun} ${installArgs.join(' ')}`, r)
            if (stopped()) return false
            if (r.code === 0) return true
            state = {
                phase: 'error',
                message: `bun install failed — full log: ${logPath}`,
                ...kept,
                log: tail(`${r.stderr}\n${r.stdout}`),
            }
            return false
        }
        if (!(await install())) return

        state = {
            phase: 'building',
            message: 'rebuilding Bismuth (this takes a few minutes)…',
            ...kept,
        }
        // `bun run tauri build --bundles app` in app/ — rebuilds frontend + sidecar + tools +
        // the .app, but SKIPS the .dmg: self-update only swaps the .app, and the dmg packaging
        // step (bundle_dmg.sh) is intermittently flaky, so building it would just add a failure
        // mode.
        // Stable code identity (macOS): with only ad-hoc signing, every rebuild changes the
        // .app's CDHash, and macOS TCC — which pins Files-and-Folders grants to the code
        // identity — silently revokes the user's folder permissions on EVERY update. If a
        // signing identity exists (a certificate containing "Bismuth" in the login keychain,
        // created once via Keychain Access → Certificate Assistant → "Code Signing"; see
        // docs/overview/install.md), pass it to Tauri (APPLE_SIGNING_IDENTITY) so the identity
        // stays stable across rebuilds and grants survive. Opt-in: no cert → same as before.
        const signingIdentity = await getSigningIdentity()
        if (stopped()) return
        const buildArgs = ['run', 'tauri', 'build', '--bundles', 'app']
        const runBuild = async () => {
            const r = await proc([bun, ...buildArgs], {
                cwd: join(repoRoot, 'app'),
                timeoutMs: 900_000,
                signal,
                ...(signingIdentity
                    ? { env: { APPLE_SIGNING_IDENTITY: signingIdentity } }
                    : {}),
            })
            appendUpdateLog(logPath, `${bun} ${buildArgs.join(' ')}`, r)
            return r
        }
        let build = await runBuild()
        const oldPackages = () => build.code !== 0 && `${build.stderr}${build.stdout}`.includes(OLD_PACKAGES)
        if (stopped()) return
        // An install over old links can leave them in place and still exit 0. The build refuses to
        // make an app from them; clear them, install again and build once more.
        if (oldPackages()) {
            state = { phase: 'building', message: 'clearing old packages and installing again…', ...kept }
            await clearInstalledPackages(repoRoot)
            if (stopped() || !(await install())) return
            state = { phase: 'building', message: 'rebuilding Bismuth (this takes a few minutes)…', ...kept }
            build = await runBuild()
            if (stopped()) return
        }
        if (build.code !== 0) {
            state = {
                phase: 'error',
                message: oldPackages()
                    ? `node_modules holds old packages — delete every node_modules folder in ${repoRoot}, run bun install there, then update again`
                    : `build failed — full log: ${logPath}`,
                ...kept,
                log: tail(`${build.stderr}\n${build.stdout}`),
            }
            return
        }
        if (deps.notice) {
            const done = await relaunchNotice(
                deps.notice,
                signal,
                left => {
                    state = left
                        ? {
                              phase: 'building',
                              message: `relaunching in ${left}s…`,
                              relaunchIn: left,
                              ...kept,
                          }
                        : {
                              phase: 'building',
                              message: WAITING_FOR_IDLE,
                              waitingForIdle: true,
                              ...kept,
                          }
                },
                deps.wait,
            )
            if (!done && stopped()) return
        }
        relaunch(
            join(repoRoot, 'app', 'src-tauri', 'target', 'release', 'bundle', 'macos', 'Bismuth.app'),
            appPath,
        )
        state = { phase: 'ready', message: 'update ready — relaunching…', ...kept }
    } catch (e) {
        if (stopped()) return
        state = {
            phase: 'error',
            message: e instanceof Error ? e.message : String(e),
            ...(backupBranch ? { backupBranch } : {}),
        }
    }
}

// Write + spawn a DETACHED script that waits for the app to quit, swaps the .app bundle,
// and relaunches. Detached (nohup + reparent) so it survives the sidecar being killed when
// the app exits. The frontend calls the Tauri `quit_app` command once phase=ready.
function spawnRelauncher(newApp: string, appPath: string, cleanupDir?: string): void {
    const appPid = process.env.BISMUTH_APP_PID ?? ''
    const logPath = join(tmpdir(), 'bismuth-update.log')
    // Self-deleting: copy the new app beside DEST, move DEST aside, rename the copy in; a failure
    // puts the old app back and opens it.
    const script = macHelperScript({ newApp, dest: appPath, appPid, cleanupDir, turnFile: updateTurnFile(appPath) })
    const scriptPath = join(
        tmpdir(),
        `bismuth-update-${process.pid}-${performance.now().toFixed(0)}.sh`,
    )
    writeFileSync(scriptPath, script, { mode: 0o700, flag: 'wx' })
    // nohup + & so the job reparents to launchd and outlives this sidecar.
    Bun.spawn(
        [
            '/bin/bash',
            '-c',
            `nohup bash ${sh(scriptPath)} >${sh(logPath)} 2>&1 &`,
        ],
        {
            stdin: 'ignore',
            stdout: 'ignore',
            stderr: 'ignore',
        },
    )
}
