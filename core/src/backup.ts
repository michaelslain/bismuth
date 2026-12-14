import { existsSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { realpathSync } from 'node:fs'
import { $ } from 'bun'
import { createError } from './error'
import { samePathText } from './posixPath'

// Env vars that redirect WHICH REPOSITORY a git call operates on, regardless of the path given.
//
// `git -C <dir>` does not protect against these: it changes where relative paths resolve, not which
// repo is targeted. This module runs `git init`, `git config`, `git add -A` and `git commit` against
// a user's VAULT, so a leaked GIT_DIR silently redirects every one of them at some other repository.
//
// That is not hypothetical — it is how this repo's own history got stamped. The gate runs inside a
// git hook, git injects these vars into hook environments, and the gate forwarded them to the test
// subprocesses that exercise this file against temp vaults. `git -C <tempdir>` resolved to the
// Bismuth checkout instead: it staged the temp vault into the real index, marked every real file
// deleted, and wrote `user.name = Bismuth` / `user.email = vault@local` into the checkout's config,
// which then authored 326 commits before anyone noticed. scripts/gate.ts's sanitizeGitEnv() fixed
// the leak AT THE GATE; this list closes it at the other end, so any future caller with a dirty
// environment cannot aim this module at a repo the user did not ask for.
//
// Deliberately narrow, and kept in sync with scripts/gate.ts's copy by intent rather than by import
// — the gate is a standalone hook script and must not depend on a workspace to run.
export const GIT_LOCATION_VARS = [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_COMMON_DIR',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
] as const

/** The environment every git call in this module runs under: the caller's, minus the vars above. */
function gitEnv(): Record<string, string | undefined> {
    const out: Record<string, string | undefined> = { ...process.env }
    for (const k of GIT_LOCATION_VARS) delete out[k]
    return out
}

/**
 * Assert git actually resolves `dir` to its own work tree before we write anything into it.
 *
 * Stripping the env above should make this unreachable, which is exactly why it is here: it is a
 * POSITIVE check on the outcome rather than a negative one on a known cause, so it also catches a
 * cause nobody has thought of. The failure it guards is silent and destructive — committing one
 * directory's contents into an unrelated repository — so it is worth one `rev-parse` per backup.
 *
 * It compares the WORK TREE (`--show-toplevel`), not the git dir, and that distinction is the whole
 * design. A vault kept as a `git worktree` has a `.git` FILE pointing at another repo's git dir,
 * which looks exactly like the redirected case — but its work tree is still the vault, so `add -A`
 * stages the vault's own files and nothing foreign is committed. Asserting on the git dir would
 * reject that legitimate setup while catching nothing extra; the env leak this exists for moves the
 * work tree, which is precisely what `--show-toplevel` reports.
 */
async function assertTargets(dir: string): Promise<void> {
    let top: string
    try {
        top = (
            await $`git -C ${dir} rev-parse --show-toplevel`.env(gitEnv()).text()
        ).trim()
    } catch {
        throw createError(
            'BACKUP_TARGET_UNRESOLVED',
            `git could not resolve a work tree for ${dir}`,
        )
    }
    // `.native` expands a Windows 8.3 short name (`RUNNER~1`) and fixes its case; git prints the
    // long, `/`-separated spelling, so the comparison treats both separators and case alike there.
    const real = (p: string) => {
        try {
            return realpathSync.native(p)
        } catch {
            return resolve(p)
        }
    }
    if (!samePathText(real(top), real(dir))) {
        throw createError(
            'BACKUP_WRONG_REPO',
            `refusing to back up: git resolved ${dir} to the repository at ${top}. ` +
                `A repo-location env var (GIT_DIR/GIT_WORK_TREE/…) or a redirected .git is pointing ` +
                `git somewhere else, and continuing would commit this vault into that repository.`,
        )
    }
}

/** Human-readable snapshot label, e.g. "vault snapshot 2026-05-27 14:30". `kind` lets the
 *  same machinery label memory/checkpoint snapshots ("memory snapshot …"). */
export function snapshotMessage(
    now: Date = new Date(),
    kind = 'vault',
): string {
    const stamp = now.toISOString().slice(0, 16).replace('T', ' ')
    return `${kind} snapshot ${stamp}`
}

// What the vault snapshot tracks under `.daemon`, expressed as an ALLOW-LIST.
//
// This used to be the blanket `['.settings', '.daemon']`. That kept runtime state out, but it also
// threw away everything worth having history for: the vault's hand-edited `.settings`, the daemon's
// `identity.md`, and the cron/process/page definitions. `.settings` is safe to track — it is
// NON-SECRET by design (schema/settingsSchema.ts: the gcal OAuth client credentials + tokens live
// at ~/.bismuth/gcal, outside the vault, never in git).
//
// ALLOW-LIST, not a deny-list, because a deny-list fails OPEN. Listing the runtime paths assumes
// every future one keeps the daemon's dot-prefix convention; the first attempt at this proved
// otherwise by committing a bare `.daemon/daemon.pid`. Excluding everything and naming what comes
// back means a new runtime file is ignored by default.
//
// ORDER IS LOAD-BEARING — git cannot re-include a file whose parent directory is excluded. So
// `.daemon/*` knocks out every direct child, each directory we want is re-included with a trailing
// slash BEFORE anything inside it can be named, and only then are its dot-entries re-excluded.
//
// `.daemon/memory/` is deliberately never re-included: it is its OWN git repo (the dream cron
// bookmarks it via `bismuth checkpoint --dir <vault>/.daemon/memory`), and nesting a repo inside
// the vault's history is exactly the mess this avoids. `logs/` and the `session-id*` pointers are
// likewise left excluded by the opening wildcard.
const EXCLUDE_LINES = [
    '.daemon/*',
    '!.daemon/identity.md',
    '!.daemon/PAGES.md',
    '!.daemon/link-fixes.jsonl',
    '!.daemon/crons/',
    '.daemon/crons/.*',
    '!.daemon/processes/',
    '.daemon/processes/.*',
    '!.daemon/pages/',
    '.daemon/pages/.*',
]

// Rules a PREVIOUS version of this file wrote that must now be removed. `ensureExclude` was
// append-only, so a vault backed up before this change still carries the blanket rules and would
// keep ignoring `.settings` and the whole brain forever. Pruning is what migrates existing vaults;
// without it the list above only affects vaults created from here on.
//
// `.ink/.daemon/` was excluded for the note-ink sidecar's own `.daemon` shadow; the sidecar is
// retired (ink now lives in fenced blocks inside notes), so the rule is pruned too.
//
// `settings.yaml` was written from d845af9c to ac3b0ca4, while that file lived at the vault root.
const STALE_EXCLUDE_LINES = [
    '.settings',
    '.daemon',
    '.ink/.daemon/',
    'settings.yaml',
]

function excludePathOf(dir: string): string {
    return join(dir, '.git', 'info', 'exclude')
}

function readExclude(dir: string): string {
    try {
        return readFileSync(excludePathOf(dir), 'utf8')
    } catch {
        return '' // file may not exist yet
    }
}

/** The rules a previous version wrote that `.git/info/exclude` in `dir` still carries (pure read;
 *  empty when the file or repo is absent). What {@link pruneExclude} would remove. */
export function staleExcludeLines(dir: string): string[] {
    const stale = new Set(STALE_EXCLUDE_LINES)
    return readExclude(dir)
        .split('\n')
        .map(line => line.trim())
        .filter(line => stale.has(line))
}

/** Rewrite `.git/info/exclude`: drop this module's stale lines, and when `add` is set append any
 *  EXCLUDE_LINES that are missing. Writes only when something changed. */
function rewriteExclude(dir: string, add: boolean): void {
    const excludePath = excludePathOf(dir)
    const lines = readExclude(dir).split('\n')
    const stale = new Set(STALE_EXCLUDE_LINES)
    const kept = lines.filter(line => !stale.has(line.trim()))
    const pruned = kept.length !== lines.length
    const have = new Set(kept.map(line => line.trim()))
    const missing = add ? EXCLUDE_LINES.filter(line => !have.has(line)) : []
    if (!pruned && missing.length === 0) return
    try {
        mkdirSync(dirname(excludePath), { recursive: true })
        const body = kept.join('\n').replace(/\n+$/, '')
        const tail = missing.length > 0 ? `${missing.join('\n')}\n` : ''
        writeFileSync(excludePath, `${body}\n${tail}`)
    } catch {
        /* non-standard .git layout (worktree, partial clone) — degrade gracefully */
    }
}

/** Remove only the stale rules (see {@link staleExcludeLines}) from `.git/info/exclude`, adding
 *  nothing. Idempotent; what `bismuth doctor --fix` runs. */
export function pruneExclude(dir: string): void {
    rewriteExclude(dir, false)
}

/** Ensure .git/info/exclude carries exactly the rules above (idempotent).
 *
 *  Two halves, and the second is what migrates an existing vault:
 *   - ADD any rule that is missing, so a vault picks up a newly-added one on its next backup.
 *   - PRUNE any rule a previous version wrote that is no longer wanted. Append-only was fine while
 *     the list only grew; the moment a path stops being excluded, a vault that already holds the
 *     old blanket line keeps honouring it and never starts tracking the file.
 *
 *  Only lines this module owns are touched — anything the user added by hand is preserved. */
function ensureExclude(dir: string): void {
    rewriteExclude(dir, true)
}

/** git init if needed + set a local identity so commits never block. Never adds a remote. */
export async function ensureRepo(dir: string): Promise<void> {
    // Whether WE created this repo. The identity below is only for repos Bismuth made, so a user's
    // own git repo used as a vault keeps their name on its commits.
    const created = !existsSync(join(dir, '.git'))
    if (created) await $`git -C ${dir} init -q`.env(gitEnv()).quiet()

    // Prove git agrees this directory is its own work tree BEFORE writing anything into it. The
    // `config` pair below is exactly what stamped this repository, which is why the check sits
    // here and not only in commitVault: `git config` writes to whatever repo git RESOLVED, so a
    // misdirected pair poisons a repository the user never named — silently, and permanently,
    // because nothing ever re-reads it to notice.
    await assertTargets(dir)

    if (created) {
        await $`git -C ${dir} config user.email "vault@local"`.env(gitEnv()).quiet()
        await $`git -C ${dir} config user.name "Bismuth"`.env(gitEnv()).quiet()
    }
    // .git/info/exclude exists after init; ensureExclude runs every time
    // (idempotent) so existing vaults pick up the rule on their next backup.
    ensureExclude(dir)
}

/** Stage everything and commit. Returns false if there was nothing to commit. Local only. */
export async function commitVault(
    dir: string,
    message: string,
): Promise<boolean> {
    await ensureRepo(dir)
    await $`git -C ${dir} add -A`.env(gitEnv()).quiet()
    const status = (await $`git -C ${dir} status --porcelain`.env(gitEnv()).text()).trim()
    if (status === '') return false
    await $`git -C ${dir} commit -q -m ${message}`.env(gitEnv()).quiet()
    return true
}

/**
 * The vault-relative paths git actually TRACKS in `dir` — i.e. exactly what a `commitVault`
 * snapshot captured.
 *
 * This exists because a directory walk and a git snapshot do not see the same vault, and
 * nothing else notices the gap. `commitVault` is `git add -A`, which honours `.gitignore`,
 * `.git/info/exclude` and `core.excludesFile`, and which records a nested repository as a
 * gitlink rather than as its files. `files.ts`'s `listMarkdown` is `Bun.Glob('**​/*.md')`, which
 * honours none of that. So a caller about to overwrite notes ON THE STRENGTH OF a snapshot
 * cannot assume the snapshot holds them — ignoring `Archive/` or `Templates/` in a synced notes
 * vault is ordinary practice, and a file rewritten outside the snapshot is simply gone.
 *
 * It asks what git HAS rather than why a file might be missing (`check-ignore` would answer
 * only the ignore half, and not the nested-repo one at all), and it lists the whole index in
 * one call rather than passing pathspecs, because a pathspec that points inside a submodule is
 * itself an error.
 *
 * Read-only, and it still runs under {@link gitEnv} — a leaked `GIT_DIR` would otherwise answer
 * this question about some other repository entirely. A failure returns an EMPTY set, so a
 * caller using this as a safety gate holds everything back rather than proceeding blind.
 */
export async function trackedPaths(dir: string): Promise<Set<string>> {
    try {
        // -z: NUL-delimited, verbatim paths. git's default output quotes and octal-escapes
        // non-ASCII, so a note named "café.md" would come back as a string that matches nothing.
        const res = await $`git -C ${dir} ls-files -z`.env(gitEnv()).nothrow().quiet()
        if (res.exitCode !== 0) return new Set()
        return new Set(res.stdout.toString().split('\0').filter(Boolean))
    } catch {
        // `git` missing from the sidecar's PATH is the case that matters, and `.nothrow()`
        // already turns that into a non-zero exit today — the catch is here so the "empty set,
        // never a throw" contract holds whatever the shell layer decides to do with a spawn
        // failure, since the caller uses this as a safety gate and drops rejections.
        return new Set()
    }
}

// ── Coalesced autosave ────────────────────────────────────────────────────────
// Editor saves and memory file-watch events each fire a backup; uncoalesced that's dozens of
// commits PER MINUTE, which bloats `.git` (and, in an iCloud-synced vault, drives sync conflict
// forks). scheduleBackup() debounces per-repo: a burst of saves collapses into ONE commit after a
// quiet window, with a max-wait so a long continuous-editing session still snapshots periodically.
// Checkpoint commits (dream/vault-review, via commitVault directly) stay IMMEDIATE — they need an
// accurate diff base. Intervals are env-overridable for tests.
// Read at call time so tests (and runtime tuning) can override via env.
const debounceMs = (): number =>
    Number(process.env.BISMUTH_BACKUP_DEBOUNCE_MS) || 30_000 // ~30s after the last save
const maxWaitMs = (): number =>
    Number(process.env.BISMUTH_BACKUP_MAX_WAIT_MS) || 300_000 // ...but at least every 5 min

interface PendingBackup {
    timer: ReturnType<typeof setTimeout>
    first: number
    message: () => string
    /** Resolves once this burst has been handed to the commit chain. */
    fired: Promise<void>
    release: () => void
}
const pendingBackups = new Map<string, PendingBackup>()
// One in-flight commit chain per directory: the timer path and the max-wait path queue behind
// each other instead of running two `commitVault`s (and fighting over index.lock) at once.
const commitChains = new Map<string, Promise<boolean | null>>()

function chainCommit(dir: string, message: string): void {
    const next = (commitChains.get(dir) ?? Promise.resolve(null)).then(() =>
        commitVault(dir, message).catch(() => null),
    )
    commitChains.set(dir, next)
    void next.then(() => {
        if (commitChains.get(dir) === next) commitChains.delete(dir)
    })
}

function fireBackup(dir: string): void {
    const p = pendingBackups.get(dir)
    if (!p) return
    pendingBackups.delete(dir)
    chainCommit(dir, p.message())
    p.release()
}

/** Coalesce rapid autosave commits for `dir` into one (see above). `message` is a thunk so the
 *  snapshot timestamp reflects when it actually commits, not when it was first scheduled. */
export function scheduleBackup(dir: string, message: () => string): void {
    const now = Date.now()
    const existing = pendingBackups.get(dir)
    if (existing) clearTimeout(existing.timer)
    const first = existing?.first ?? now
    // Deferred too long already (continuous editing) → commit now instead of pushing it out further.
    if (now - first >= maxWaitMs()) {
        pendingBackups.delete(dir)
        chainCommit(dir, message())
        existing?.release()
        return
    }
    let release!: () => void
    const fired = existing?.fired ?? new Promise<void>(r => (release = r))
    pendingBackups.set(dir, {
        first,
        message,
        fired,
        release: existing?.release ?? release,
        timer: setTimeout(() => fireBackup(dir), debounceMs()),
    })
}

/** Resolves once every backup scheduled for `dir` has committed: `true` if the last commit made
 *  a snapshot, `false` if there was nothing to commit, `null` if none was pending or the commit
 *  failed (the chain does `.catch(() => null)`). */
export async function backupSettled(dir: string): Promise<boolean | null> {
    let result: boolean | null = null
    for (;;) {
        const pending = pendingBackups.get(dir)
        if (pending) {
            await pending.fired
            continue
        }
        const chain = commitChains.get(dir)
        if (!chain) return result
        result = await chain
    }
}

// ── Checkpoints ──────────────────────────────────────────────────────────────
// A checkpoint is a lightweight git ref (a "bookmark") under refs/bismuth/<name>
// that marks how far a periodic consumer has processed the autosave history. It is
// NOT a branch — every consumer reads the same linear history and just remembers a
// different position, so they advance independently, side by side, invisible to
// normal git (won't show in `git branch`, never pushed). Used by background jobs
// (e.g. the dream cron on the memory repo, vault-review on the vault repo) so each
// only processes "what changed since I last ran" rather than re-scanning everything.

const CHECKPOINT_NS = 'refs/bismuth'
const REF_RE = /^[a-zA-Z0-9._-]+$/

export interface ChangedFile {
    /** git name-status code: A(dded) M(odified) D(eleted) R(enamed) C(opied) … */
    status: string
    path: string
}
export interface CheckpointDelta {
    /** The checkpoint ref's SHA the diff is measured from, or null on first run (no ref yet). */
    base: string | null
    /** Current HEAD SHA, or null if the repo has no commits. */
    head: string | null
    files: ChangedFile[]
}

function refPath(ref: string): string {
    if (!REF_RE.test(ref))
        throw createError('EINVAL', `invalid checkpoint ref name: ${ref}`)
    return `${CHECKPOINT_NS}/${ref}`
}

async function headSha(dir: string): Promise<string | null> {
    const r = await $`git -C ${dir} rev-parse --verify --quiet HEAD`.env(gitEnv())
        .nothrow()
        .quiet()
    const sha = r.stdout.toString().trim()
    return sha || null
}

// Parse `git diff --name-status -z` output. `-z` is mandatory: it emits paths verbatim
// (NUL-delimited, never quoted), so non-ASCII / emoji / space paths survive intact — git's
// default output octal-escapes and quotes those (e.g. "caf\303\251.md"), yielding paths that
// don't resolve on disk. Layout per entry: <status>\0<path>\0, except renames/copies which
// carry two paths: <Rxxx>\0<oldpath>\0<newpath>\0 (we report the new path).
function parseNameStatus(out: string): ChangedFile[] {
    const tokens = out.split('\0').filter(t => t.length > 0)
    const files: ChangedFile[] = []
    for (let i = 0; i < tokens.length;) {
        const status = tokens[i++]![0]! // first char: A/M/D/R/C…
        if (status === 'R' || status === 'C') i++ // skip oldpath; the new path comes next
        const path = tokens[i++]
        if (path !== undefined) files.push({ status, path })
    }
    return files
}

/** Current SHA of a checkpoint ref, or null if it doesn't exist yet. */
export async function checkpointRef(
    dir: string,
    ref: string,
): Promise<string | null> {
    await ensureRepo(dir)
    const r = await $`git -C ${dir} rev-parse --verify --quiet ${refPath(ref)}`.env(gitEnv())
        .nothrow()
        .quiet()
    const sha = r.stdout.toString().trim()
    return sha || null
}

/**
 * Files changed in `dir` since the checkpoint ref `refs/bismuth/<ref>`. If the ref doesn't
 * exist yet (first run), every tracked file at HEAD counts as added. When `commitMessage`
 * is given, pending changes are committed first so the delta reflects the latest on-disk
 * state. Never throws on a missing/empty repo (returns an empty delta).
 */
export async function checkpointDelta(
    dir: string,
    ref: string,
    commitMessage?: string,
): Promise<CheckpointDelta> {
    await ensureRepo(dir)
    if (commitMessage !== undefined) await commitVault(dir, commitMessage)
    const full = refPath(ref)
    const head = await headSha(dir)
    if (!head) return { base: null, head: null, files: [] }

    const refExists =
        (
            await $`git -C ${dir} rev-parse --verify --quiet ${full}`.env(gitEnv())
                .nothrow()
                .quiet()
        ).exitCode === 0
    if (!refExists) {
        // -z → NUL-delimited, verbatim (unquoted) paths; see parseNameStatus for why.
        const all = (
            await $`git -C ${dir} ls-tree -r --name-only -z HEAD`.env(gitEnv()).text()
        )
            .split('\0')
            .filter(Boolean)
        return {
            base: null,
            head,
            files: all.map(path => ({ status: 'A', path })),
        }
    }

    const base = (await $`git -C ${dir} rev-parse ${full}`.env(gitEnv()).text()).trim()
    const out = await $`git -C ${dir} diff --name-status -z ${full} HEAD`.env(gitEnv()).text()
    return { base, head, files: parseNameStatus(out) }
}

/**
 * Advance the checkpoint ref to HEAD (call after successfully processing the delta). When
 * `commitMessage` is given, pending changes are committed first. Returns the new ref SHA,
 * or null if the repo has no commits.
 */
export async function advanceCheckpoint(
    dir: string,
    ref: string,
    commitMessage?: string,
): Promise<string | null> {
    await ensureRepo(dir)
    if (commitMessage !== undefined) await commitVault(dir, commitMessage)
    const full = refPath(ref)
    const head = await headSha(dir)
    if (!head) return null
    await $`git -C ${dir} update-ref ${full} HEAD`.env(gitEnv()).quiet()
    return head
}

// ── Working-tree checkpoints ─────────────────────────────────────────────────
// The daemon's incremental crons (daemon/src/daemon/incrementalCron.ts) ask "what changed since I
// last ran" BEFORE a session is started, and must not commit anything to do it: the vault's own
// autosave owns its commits. So these measure against a SNAPSHOT of the working tree (tracked +
// untracked, ignore rules respected) instead of HEAD, and never create a repo: a dir that is not one
// yet reads as empty. Same ref namespace as the checkpoints above.

export interface SnapshotDelta extends CheckpointDelta {
    /** Commit whose tree is the working tree as seen by this delta (advance the ref to it). */
    snapshot: string | null
}

async function isGitRepo(dir: string): Promise<boolean> {
    const r = await $`git -C ${dir} rev-parse --git-dir`.env(gitEnv()).nothrow().quiet()
    return r.exitCode === 0
}

/** Current SHA of a checkpoint ref, or null when it doesn't exist or `dir` isn't a repo yet. */
export async function checkpointRefSha(
    dir: string,
    ref: string,
): Promise<string | null> {
    if (!(await isGitRepo(dir))) return null
    const r = await $`git -C ${dir} rev-parse --verify --quiet ${refPath(ref)}`.env(gitEnv())
        .nothrow()
        .quiet()
    const sha = r.stdout.toString().trim()
    return r.exitCode === 0 && sha ? sha : null
}

/** ISO-8601 committer date of a commit, or null if it can't be resolved. */
export async function commitTimeIso(
    dir: string,
    sha: string,
): Promise<string | null> {
    const r = await $`git -C ${dir} log -1 --format=%cI ${sha}`.env(gitEnv())
        .nothrow()
        .quiet()
    const iso = r.stdout.toString().trim()
    return r.exitCode === 0 && iso ? iso : null
}

/**
 * A commit whose tree is the current working tree (tracked + untracked, ignore rules respected).
 * Built through a THROWAWAY index file (GIT_INDEX_FILE), so the real index, HEAD, branches and
 * `git status` are untouched; the commit is an unreferenced object. Null when `dir` is not a repo
 * or has no HEAD.
 */
export async function snapshotWorkingTree(dir: string): Promise<string | null> {
    if (!(await isGitRepo(dir))) return null
    const head = await headSha(dir)
    if (!head) return null
    const tmp = await mkdtemp(join(tmpdir(), 'bismuth-snap-'))
    try {
        const env = {
            ...gitEnv(),
            GIT_INDEX_FILE: join(tmp, 'index'),
            GIT_AUTHOR_NAME: 'bismuth',
            GIT_AUTHOR_EMAIL: 'bismuth@local',
            GIT_COMMITTER_NAME: 'bismuth',
            GIT_COMMITTER_EMAIL: 'bismuth@local',
        }
        if ((await $`git -C ${dir} read-tree HEAD`.env(env).nothrow().quiet()).exitCode)
            return null
        if ((await $`git -C ${dir} add -A -- .`.env(env).nothrow().quiet()).exitCode)
            return null
        const tree = (
            await $`git -C ${dir} write-tree`.env(env).nothrow().quiet()
        ).stdout
            .toString()
            .trim()
        if (!tree) return null
        const c = await $`git -C ${dir} commit-tree ${tree} -p ${head} -m ${'bismuth snapshot'}`
            .env(env)
            .nothrow()
            .quiet()
        const sha = c.stdout.toString().trim()
        return c.exitCode === 0 && sha ? sha : null
    } finally {
        await rm(tmp, { recursive: true, force: true })
    }
}

/**
 * Files that differ between the checkpoint's base and a snapshot of the working tree taken NOW.
 * Base = the ref, else the first existing `fallbackRefs` entry, else null (every file in the
 * snapshot counts as added). Never commits or moves anything; advance the ref to `snapshot` once
 * the delta has been consumed, so the checkpoint records exactly what was seen.
 */
export async function snapshotCheckpointDelta(
    dir: string,
    ref: string,
    opts: { fallbackRefs?: string[] } = {},
): Promise<SnapshotDelta> {
    const empty = { base: null, head: null, snapshot: null, files: [] }
    if (!(await isGitRepo(dir))) return empty
    const head = await headSha(dir)
    if (!head) return empty
    const snapshot = await snapshotWorkingTree(dir)
    if (!snapshot) return { ...empty, head }

    let base = await checkpointRefSha(dir, ref)
    for (const fb of base === null ? (opts.fallbackRefs ?? []) : []) {
        base = await checkpointRefSha(dir, fb)
        if (base !== null) break
    }

    let files: ChangedFile[]
    if (base === null) {
        const ls = await $`git -C ${dir} ls-tree -r --name-only -z ${snapshot}`.env(gitEnv())
            .nothrow()
            .quiet()
        files = ls.stdout
            .toString()
            .split('\0')
            .filter(Boolean)
            .map(path => ({ status: 'A', path }))
    } else {
        const d = await $`git -C ${dir} diff --name-status -z ${base} ${snapshot}`.env(gitEnv())
            .nothrow()
            .quiet()
        files = parseNameStatus(d.stdout.toString())
    }
    return { base, head, snapshot, files }
}

/**
 * Move the checkpoint ref to `to` (a snapshot sha from snapshotCheckpointDelta /
 * snapshotWorkingTree), or to a fresh snapshot of the working tree when omitted. Never commits to
 * a branch. No-op when `dir` isn't a repo yet or has no commits.
 */
export async function advanceCheckpointRef(
    dir: string,
    ref: string,
    to?: string,
): Promise<void> {
    const path = refPath(ref)
    if (!(await isGitRepo(dir))) return
    const target = to ?? (await snapshotWorkingTree(dir))
    if (!target) return
    await $`git -C ${dir} update-ref ${path} ${target}`.env(gitEnv()).nothrow().quiet()
}
