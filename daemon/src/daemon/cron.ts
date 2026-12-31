import { lstatSync } from 'node:fs'
import { join, relative } from 'node:path'
import { readdir, readFile, stat } from 'node:fs/promises'
import { readPlainSync } from '@bismuth/memory'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { sendMessage, composeBackendRefusalNote } from './session'
import { beginRun, runFields } from './runHooks'
import { guardDefinitions, restoreInterrupted } from './definitionGuard'
import { guardLeftovers, putBackLeftovers, readPutBack } from './leftovers'
import { watchSession } from './sessionWatch'
import { dropOldCopies } from './oldCopies'
import { parseJsonObj } from '../../../core/src/daemonState.ts'
import { fullAutoOf } from '../../../core/src/fullAuto.ts'
import { startRunRecorder } from '../../../core/src/daemonRuns/recorder.ts'
import { closedFiles } from '../../../core/src/closedOwnFiles.ts'
import {
    BRAIN_REPORT_PLACEHOLDER,
    resolveBrainAgenda,
    substituteBrainReport,
    type BrainAgenda,
} from './brainReport'
import { refreshSummaries } from './summaryRefresh'
import { WORTH_A_RUN_CHARS, collectNewChats, noteLearning, substituteNewChats } from './newChats'
import { isOwnFolder, writeOwn } from '../lib/ownFolder.ts'
import { startAwakeTimeout } from './awakeTimeout.ts'
import {
    afterRun,
    beforeRun,
    DEFAULT_SETTLE_SECS,
    forgetRemoved,
    noteChanges,
    takeDue,
    type ReactJob,
} from './reactCron.ts'
import { REACT_KINDS, type AgendaKind } from '../lib/corePlanFacts.js'
import { processAllTriggers } from './triggers'
import {
    buildCronPrompt,
    substituteNowFacts,
    cronMemoryInstruction,
} from './cronPrompt'
import {
    resolveIncrementalRun,
    advanceIncrementalCheckpoints,
    type CheckpointDirKind,
    type IncrementalRunPlan,
} from './incrementalCron'

const execFileAsync = promisify(execFile)

/** What a cron run calls out to; tests swap these for fakes (the real session needs the Agent SDK). */
export const cronSeams = {
    send: sendMessage,
    startRecorder: startRunRecorder,
    owner: isOwner,
    awakeTimeout: startAwakeTimeout,
    processRunning: hasMatchingProcesses,
    guardLeftovers,
    watchSession,
    waitPollMs: 5000,
}

// Moved to cronPrompt.ts; re-exported so every cron.ts export stays.
export { buildCronPrompt, substituteNowFacts, cronMemoryInstruction }
import { notify } from '../lib/platform'
import {
    announceNewPages,
    notificationsEnabled,
    seedPageNotices,
} from './pageNotices'
import { parseFrontmatter } from '../lib/frontmatter'
import { enqueueWrite } from '../lib/writeQueue'
import { consumeTrigger, listTriggers } from '../lib/drainTriggers'
import { logActivity, type ActivityEvent } from '../lib/activityLog'
import { heartbeatDevice, isOwner } from '../lib/owner'
import { eachVault } from '../lib/eachVault'
import { safeTick } from '../lib/safeTick'
import { loadAllVaults, loadEnabledVaults } from '../lib/registry.ts'
import {
    DEFAULT_CRON_TIMEOUT,
    CRON_CHECK_INTERVAL_MS,
    TRIGGER_CHECK_INTERVAL_MS,
    SHUTDOWN_POLL_MS,
    type VaultContext,
} from '../lib/config.ts'

export interface CronExpression {
    minute: string
    hour: string
    dayOfMonth: string
    month: string
    dayOfWeek: string
}

interface CronJobBase {
    /** The display name — frontmatter `name:`, falling back to `file` when absent. Never use
     *  this for keying/paths; see `file`. */
    name: string
    /** The `.md` basename this job was loaded from (no extension) — the stable identity used
     *  for `jobKey`, `runningJobs`, the abort-controller map and the self-modification guard's
     *  own-file path. Passed to `parseCronFrontmatter` by every caller as the file's own
     *  basename; `.running.json`/`.last-fired.json` and the activity log intentionally stay
     *  keyed by `name` (the display value) instead — core's snapshot reads those by name. */
    file: string
    prompt: string
    enabled: boolean
    notify: boolean
    model?: string
    effort?: string
    /** Speed/depth tier (`fast`, `balanced`, `deep`) that picks a model and effort per backend
     *  when `model`/`effort` are absent (see tier.ts). Kept as the trimmed frontmatter string. */
    tier?: string
    /** Session timeout in seconds. Default: 300 (5 min). 0 = no timeout. */
    timeout: number
    /** Process pattern to monitor after session ends (matched via pgrep -f). */
    waitFor?: string
    /** Opt-in incremental scoping (see incrementalCron.ts): before firing, the daemon diffs
     *  `refs/bismuth/cron-<name>` against the job's checkpoint repo and SKIPS the session entirely
     *  when nothing relevant changed since the last successful run, instead of spinning up a
     *  session that just re-reads everything. Off by default — an ordinary cron parses exactly as
     *  before. The seeded dream cron opts in — see defaultCrons.ts. */
    incremental: boolean
    /** Every repo an incremental run checkpoints: "vault" (ctx.root) and/or "memory"
     *  (ctx.memoryDir), from `checkpointDirs: vault, memory` (comma list). Single-value
     *  `checkpointDir: memory|vault` -> [that]; neither -> ['vault']. */
    checkpointDirs: CheckpointDirKind[]
}

/** Fires on a cron-expression schedule — the original, still-default trigger. */
export interface ScheduleCronJob extends CronJobBase {
    on: 'schedule'
    schedule: string
    cron: CronExpression
    catchup: boolean
    /** When the file was added from a template (epoch ms), from frontmatter `added:` (ISO time).
     *  A cron with no last run waits for its first scheduled time after this instead of firing at
     *  once. Absent or unreadable: a never-run cron is overdue. */
    added?: number
    /** From frontmatter `reactTo: tasks, events`: the cron also runs once the person has left the
     *  vault's dated tasks or calendar events alone for `settle` seconds after changing one
     *  (reactCron.ts). Absent: the schedule alone starts it. */
    reactTo?: AgendaKind[]
    settle: number
}

/**
 * Fires when a watched vault file (or glob) changes — see fileWatch.ts, which owns the ONE
 * per-vault fs watcher and fans debounced batches out to every enabled job of this shape.
 * `watch` is a vault-relative path or Bun.Glob pattern (e.g. `notes/inbox.md`, `journal/**`).
 * There is no time-based catch-up for these (`shouldCatchUp` short-circuits on `on`) — a change
 * missed while the daemon was down is simply not retroactively fired.
 *
 * Self-trigger hazard: if this cron's OWN prompt edits a file that matches its `watch` pattern,
 * it will refire itself on its own edit (subject only to the debounce window) — an infinite
 * loop. `.daemon/**` churn is always excluded (fileWatch.ts's `isDaemonInternalPath`), but a
 * `watch` pointing at an ordinary vault note the cron itself writes is NOT guarded — author such
 * crons carefully (write to a different file than the one watched, or make the edit idempotent
 * so a re-fire is a harmless no-op).
 */
export interface FileChangeCronJob extends CronJobBase {
    on: 'file-change'
    watch: string
    catchup: false
}

export type CronJob = ScheduleCronJob | FileChangeCronJob

// ── Per-vault state keys ──────────────────────────────────────────────────────
//
// ONE machine runtime multiplexes every enabled vault. In-memory runtime state
// (running set, abort controllers) is keyed by `${ctx.root}::${jobFile}`, where
// `jobFile` MUST be the job's `file` (its `.md` basename) — never its `name` (the
// free-text display name, which can differ from the file since a job can carry
// `name: "Web Search"` in `web-search.md`). Every external caller (HTTP routes,
// the CLI, MCP) already addresses a job by its file basename, so keying by
// anything else makes lookups miss. On-disk write queues stay keyed by absolute
// file path — each vault's last-fired/running file lives under its own .daemon,
// so the path is already vault-unique; those two files (and the activity log's
// display) intentionally stay keyed by `name` — core's snapshot reads them by name.
const jobKey = (ctx: VaultContext, name: string): string =>
    `${ctx.root}::${name}`

function parseTimeoutSecs(raw: string | undefined): number {
    if (!raw) return DEFAULT_CRON_TIMEOUT
    if (raw === 'none' || raw === '0') return 0 // explicit no-timeout
    const n = parseInt(raw, 10)
    return Number.isFinite(n) && n > 0 ? n : DEFAULT_CRON_TIMEOUT
}

function parseCheckpointDirs(
    frontmatter: Record<string, string>,
): CheckpointDirKind[] {
    const listed = (frontmatter.checkpointDirs ?? '')
        .split(',')
        .map(s => s.trim())
        .filter((s): s is CheckpointDirKind => s === 'vault' || s === 'memory')
    if (listed.length > 0) return [...new Set(listed)]
    return [frontmatter.checkpointDir?.trim() === 'memory' ? 'memory' : 'vault']
}

function parseReactTo(raw: string | undefined): AgendaKind[] {
    const listed = (raw ?? '').split(/[\s,[\]]+/)
    return REACT_KINDS.filter(k => listed.includes(k))
}

function parseSettleSecs(raw: string | undefined): number {
    const n = parseInt(raw ?? '', 10)
    return Number.isFinite(n) && n > 0 ? n : DEFAULT_SETTLE_SECS
}

/** The cron as reactCron.ts takes it, or undefined when it does not react to changes. */
const reacting = (job: CronJob): ReactJob | undefined =>
    job.on === 'schedule' && job.reactTo
        ? { file: job.file, reactTo: job.reactTo, settle: job.settle }
        : undefined

function parseCronFrontmatter(
    name: string,
    frontmatter: Record<string, string>,
    body: string,
): CronJob | null {
    const base = {
        name: frontmatter.name ?? name,
        file: name,
        prompt: body,
        enabled: frontmatter.enabled !== 'false',
        notify: frontmatter.notify === 'true',
        model: frontmatter.model,
        effort: frontmatter.effort,
        tier: frontmatter.tier,
        timeout: parseTimeoutSecs(frontmatter.timeout),
        waitFor: frontmatter.waitFor,
        incremental: frontmatter.incremental === 'true',
        checkpointDirs: parseCheckpointDirs(frontmatter),
    }

    // `on: file-change` is opt-in and explicit — everything else (including the absence of `on`)
    // keeps the original schedule-based behavior unchanged, so every existing cron on disk parses
    // exactly as before.
    if (frontmatter.on?.trim() === 'file-change') {
        const watch = frontmatter.watch?.trim()
        if (!watch) return null // file-change crons require a "watch" path/glob
        return { ...base, on: 'file-change', watch, catchup: false }
    }

    const schedule = frontmatter.schedule
    if (!schedule) return null
    const cron = parseCronExpression(schedule)
    if (!cron) return null
    const added = Date.parse(frontmatter.added?.trim() ?? '')
    const reactTo = parseReactTo(frontmatter.reactTo)
    return {
        ...base,
        on: 'schedule',
        schedule,
        cron,
        catchup: frontmatter.catchup !== 'false',
        ...(Number.isFinite(added) ? { added } : {}),
        ...(reactTo.length > 0 ? { reactTo } : {}),
        settle: parseSettleSecs(frontmatter.settle),
    }
}

// Cron job names become filenames in the vault's crons dir. Reject anything that
// could escape the directory or produce surprising filesystem entries.
const CRON_NAME_RE = /^[a-zA-Z0-9_-][a-zA-Z0-9_.\-]*$/
function validateCronName(
    name: string,
    ctx: VaultContext,
): { ok: boolean; error?: string } {
    if (!name) return { ok: false, error: 'Cron name is required' }
    if (name.length > 100)
        return { ok: false, error: 'Cron name too long (max 100)' }
    if (!CRON_NAME_RE.test(name)) {
        return {
            ok: false,
            error: `Invalid cron name "${name}" — use only [a-zA-Z0-9_.-], no path separators`,
        }
    }
    // Defense-in-depth: confirm the resolved path stays inside the vault's crons dir.
    const candidate = join(ctx.cronsDir, `${name}.md`)
    if (
        !candidate.startsWith(ctx.cronsDir + '/') &&
        !candidate.startsWith(ctx.cronsDir + '\\')
    ) {
        return { ok: false, error: `Invalid cron name "${name}"` }
    }
    return { ok: true }
}

export function parseCronExpression(expr: string): CronExpression | null {
    const fields = expr.trim().split(/\s+/)
    if (fields.length !== 5) return null

    const minute = fields[0]!
    const hour = fields[1]!
    const dayOfMonth = fields[2]!
    const month = fields[3]!
    const dayOfWeek = fields[4]!
    return { minute, hour, dayOfMonth, month, dayOfWeek }
}

function matchesField(field: string, value: number): boolean {
    if (field === '*') return true

    // Step: */N
    if (field.startsWith('*/')) {
        const step = parseInt(field.slice(2), 10)
        if (isNaN(step) || step <= 0) return false
        return value % step === 0
    }

    // Range: 1-5 (reject malformed like 1-2-3)
    if (field.includes('-') && !field.includes(',')) {
        const parts = field.split('-')
        if (parts.length !== 2) return false
        const start = Number(parts[0])
        const end = Number(parts[1])
        if (isNaN(start) || isNaN(end)) return false
        return value >= start && value <= end
    }

    // List: 1,5,10
    if (field.includes(',')) {
        return field.split(',').some(part => {
            const num = parseInt(part.trim(), 10)
            return !isNaN(num) && num === value
        })
    }

    // Exact number
    const num = parseInt(field, 10)
    if (isNaN(num)) return false
    return num === value
}

export function shouldFire(cron: CronExpression, now: Date): boolean {
    return (
        matchesField(cron.minute, now.getMinutes()) &&
        matchesField(cron.hour, now.getHours()) &&
        matchesField(cron.dayOfMonth, now.getDate()) &&
        matchesField(cron.month, now.getMonth() + 1) &&
        matchesField(cron.dayOfWeek, now.getDay())
    )
}

/** The linked cron files already said to be passed by. */
const passedBy = new Set<string>()

/** Those of `files`, names in the crons folder, that are a link to something hidden from the daemon: such
 *  a file is no cron, and what it leads to no prompt. Each is said once, without naming what that is. */
async function linkedCrons(ctx: VaultContext, files: string[]): Promise<Set<string>> {
    const rel = (file: string) => relative(ctx.root, join(ctx.cronsDir, file)).replaceAll('\\', '/')
    const links = files.filter(file => lstatSync(join(ctx.cronsDir, file), { throwIfNoEntry: false })?.isSymbolicLink())
    if (links.length === 0) return new Set()
    const closed = new Set(await closedFiles(ctx.root, links.map(rel), 'daemon'))
    const out = new Set<string>()
    for (const file of links) {
        const key = `${ctx.root}\0${file}`
        if (!closed.has(rel(file))) {
            passedBy.delete(key)
            continue
        }
        if (!passedBy.has(key)) console.warn(`[cron:${ctx.name}] ${rel(file)} is a link to a hidden file and is passed by`)
        passedBy.add(key)
        out.add(file)
    }
    return out
}

export async function loadCronJobs(ctx: VaultContext): Promise<CronJob[]> {
    // the scheduler can come to a vault before its brain has started
    restoreInterrupted(ctx.root)
    putBackLeftovers(ctx.root)
    let files: string[]
    try {
        files = await readdir(ctx.cronsDir)
    } catch {
        return []
    }

    const jobs: CronJob[] = []
    const definitions = files.filter(file => file.endsWith('.md'))
    const linked = await linkedCrons(ctx, definitions)
    for (const file of definitions) {
        if (linked.has(file)) continue
        try {
            const content = readPutBack(ctx.root, () => readPlainSync(join(ctx.cronsDir, file)))
            const { frontmatter, body } = parseFrontmatter(content)
            const job = parseCronFrontmatter(
                file.replace(/\.md$/, ''),
                frontmatter,
                body,
            )
            if (job) jobs.push(job)
        } catch {
            // skip unreadable files
        }
    }
    return jobs
}

let cronInterval: ReturnType<typeof setInterval> | null = null
let triggerInterval: ReturnType<typeof setInterval> | null = null
// Keyed by `${ctx.root}::${jobName}` — see jobKey above.
const runningJobs = new Set<string>()
const jobAbortControllers = new Map<string, AbortController>()

/**
 * WHY a failed run needs a cause, not just a "it failed" bit: over 29 days of real logs the two
 * seeded crons fired 1.7x and 3.0x their schedule, and 397 of those extra runs died on errors that
 * had nothing to do with the job — 207x "Unable to connect to API (ConnectionRefused)", 113x
 * "Connection closed mid-response", 65x FailedToOpenSocket, plus session-limit/529/ENOTFOUND. That
 * is a laptop asleep or offline, or a temporary API outage. Retrying those on the same short
 * cooldown as a job-level bug turns one outage into a retry storm, because every retry inside the
 * outage also fails and immediately re-arms the next one.
 *
 *  - "environment" — the run never got to do work: network/API unreachable, connection dropped
 *    mid-response, provider overloaded, usage/session limit, request timed out. First retry 20 min
 *    later on any schedule (see ENVIRONMENT_FIRST_RETRY_MS): nothing we do fixes an offline machine sooner.
 *  - "timeout"     — WE killed a session that was running fine, on its own wall-clock deadline (or
 *    via cron_stop). The user's invariant is "if a process was killed, that means it didn't run",
 *    so this still earns a retry well before the next scheduled tick — just not a hot loop.
 *  - "job"         — anything else: the job's own work errored. Treated like a timeout for backoff
 *    purposes (it produced a real session), but the streak still grows so a permanently broken
 *    cron stops burning a session every cooldown.
 */
export type FailureCause = 'environment' | 'timeout' | 'job'

const FAILURE_CAUSES = new Set<string>([
    'environment',
    'timeout',
    'job',
] satisfies FailureCause[])

export interface LastFiredEntry {
    timestamp: string
    /** "skipped" = an `incremental` cron's pre-fire checkpoint diff found nothing relevant changed
     *  since the last successful run — no session was ever started. See `detail`. */
    result: 'success' | 'failed' | 'unknown' | 'killed' | 'skipped'
    /** Present only when `result === "skipped"`: the human-readable reason (e.g. "skipped: no
     *  changes since 2026-07-20T10:00:00Z"), surfaced verbatim as the daemon graph's `lastResult`
     *  so a skip is visible in `bismuth daemon graph` / the sidebar, not silent. */
    detail?: string
    /** Why the last run did not succeed. Present only on "failed"/"killed". ABSENT on every entry
     *  written before this field existed — an old `.last-fired.json` therefore takes the base-cooldown
     *  backoff path, which reproduces the pre-backoff cooldown exactly (see backoffCooldownMs). */
    cause?: FailureCause
    /** How many runs IN A ROW have now ended in "failed"/"killed"; drives the exponential backoff.
     *  Reset (omitted) by any non-failure outcome. Absent on legacy entries → treated as 1, i.e. the
     *  original single-cooldown behavior. */
    consecutiveFailures?: number
    /** Fingerprint of the brain-report agenda the last SESSION started from (brainReport.ts's
     *  agendaKey). Carried across skips; absent when that run's graph was healthy. The incremental
     *  gate runs a job with nothing changed only while its agenda differs from this one. */
    agenda?: string
}

/**
 * Project one cron outcome onto an activity-log event. Pure and exported so the mapping is
 * testable without driving fireJob (which needs the Agent SDK) — the same "pure decision, thin
 * impure caller" split incrementalCron.ts uses for decideIncrementalRun vs resolveIncrementalRun.
 *
 * A "skipped" run never started, so it reports no duration; every other outcome does.
 */
export function cronActivityEvent(
    name: string,
    outcome: {
        result: LastFiredEntry['result']
        cause?: FailureCause
        detail?: string
        summary?: string
        startedAt?: number
        endedAt?: number
        /** The run's record, and how many files it changed (carried only when above 0). */
        run?: string
        files?: number
    },
): Omit<ActivityEvent, 'ts'> {
    const event: Omit<ActivityEvent, 'ts'> = {
        kind: 'cron',
        name,
        event: outcome.result === 'skipped' ? 'skipped' : 'finished',
        outcome: outcome.result,
    }
    if (outcome.cause !== undefined) event.cause = outcome.cause
    if (outcome.detail !== undefined) event.detail = outcome.detail
    if (outcome.summary) event.summary = outcome.summary
    if (outcome.result !== 'skipped') {
        if (outcome.run) event.run = outcome.run
        if (outcome.files) event.files = outcome.files
    }
    if (
        outcome.result !== 'skipped' &&
        outcome.startedAt !== undefined &&
        outcome.endedAt !== undefined
    )
        event.durationMs = outcome.endedAt - outcome.startedAt
    return event
}

/**
 * What an uninterpretable on-disk value becomes: an entry with NO parseable timestamp, so `elapsed`
 * computes to NaN and every comparison against it is false. The job is therefore neither overdue
 * nor inside a backoff window — the schedule alone drives it. Fresh object per call; entries are
 * mutated in place elsewhere.
 */
const INERT_ENTRY = (): LastFiredEntry => ({ timestamp: '', result: 'unknown' })

/**
 * Pure half of `loadLastFired` — kept separate so the on-disk compatibility contract is directly
 * testable without touching a filesystem.
 *
 * Real `.last-fired.json` files in the wild contain a mix of shapes: plain string timestamps from
 * the very first format, `{timestamp, result}` objects with none of the fields added since, and
 * entries for crons that were deleted long ago. All of them must keep loading and behaving exactly
 * as before, so unknown keys are preserved verbatim and only the two NEW fields are validated —
 * a garbage `cause`/`consecutiveFailures` is dropped rather than allowed to poison the backoff math.
 *
 * A value we cannot interpret AT ALL (a number, a boolean, `null`) is RETAINED as an INERT_ENTRY
 * rather than skipped. Skipping it looks conservative and is the exact opposite: `shouldCatchUp`
 * opens with `if (!last) return true` ("never fired ⇒ catch up"), so dropping the key promotes a
 * garbage byte on disk from inert to catch-up-eligible — i.e. it makes garbage FIRE a session.
 */
export function normalizeLastFired(
    parsed: unknown,
): Record<string, LastFiredEntry> {
    const out: Record<string, LastFiredEntry> = {}
    if (!parsed || typeof parsed !== 'object') return out
    for (const [key, value] of Object.entries(
        parsed as Record<string, unknown>,
    )) {
        // Migrate the oldest format (plain string timestamps) to the entry shape.
        if (typeof value === 'string') {
            out[key] = { timestamp: value, result: 'success' }
            continue
        }
        if (!value || typeof value !== 'object') {
            out[key] = INERT_ENTRY()
            continue
        }
        const v = value as Record<string, unknown>
        // Spread first: anything a NEWER daemon wrote survives a round-trip through an older one.
        const entry = { ...v } as unknown as LastFiredEntry
        // `timestamp` is the one field the spread cannot be trusted with. Everything downstream does
        // `Date.now() - new Date(entry.timestamp).getTime()`, and a NUMBER survives that arithmetic
        // instead of producing NaN: `{"timestamp": 5}` parses as 5ms after the epoch, so `elapsed`
        // comes out at ~56 years and the job reads as catastrophically overdue — a garbage byte on
        // disk fires a session. Only a string can be a timestamp; anything else degrades the whole
        // entry to INERT_ENTRY, which is the shape whose NaN comparisons are false in both directions
        // (neither overdue nor inside a backoff window), leaving the schedule alone to drive the job.
        if (typeof v.timestamp !== 'string') {
            out[key] = INERT_ENTRY()
            continue
        }
        if (typeof v.cause !== 'string' || !FAILURE_CAUSES.has(v.cause))
            delete entry.cause
        const streak =
            typeof v.consecutiveFailures === 'number'
                ? Math.floor(v.consecutiveFailures)
                : NaN
        if (Number.isFinite(streak) && streak > 0)
            entry.consecutiveFailures = streak
        else delete entry.consecutiveFailures
        out[key] = entry
    }
    return out
}

export async function loadLastFired(
    ctx: VaultContext,
): Promise<Record<string, LastFiredEntry>> {
    let savedAt: Date
    try {
        savedAt = (await stat(ctx.lastFiredFile)).mtime
    } catch {
        return {}
    }
    const parsed = parseJsonObj(await readFile(ctx.lastFiredFile, 'utf-8').catch(() => ''))
    return parsed ? normalizeLastFired(parsed) : lastFiredUnread(ctx, savedAt)
}

/**
 * What stands in for a `.last-fired.json` that holds no table of runs. With no entry a cron counts as never run, so
 * all of them would start at once. The file was last saved when a run was noted, so each cron is taken to have
 * run then: one that missed a time since catches up, the others wait for their next. The next save makes the file whole.
 */
async function lastFiredUnread(
    ctx: VaultContext,
    savedAt: Date,
): Promise<Record<string, LastFiredEntry>> {
    const timestamp = new Date(Math.min(savedAt.getTime(), Date.now())).toISOString()
    const jobs = await loadCronJobs(ctx)
    return Object.fromEntries(
        jobs.map(j => [j.name, { timestamp, result: 'unknown' as const }]),
    )
}

/**
 * The Agent SDK wraps essentially EVERY provider failure — a dead socket, a 400 with a malformed
 * request, an expired key — into the same envelope:
 *   `Claude Code returned an error result: API Error: <detail>`
 * so the literal substring "API Error" carries ZERO classification signal. An earlier revision
 * matched on it and therefore filed "400 invalid_request_error prompt too long" and
 * "401 authentication_error invalid x-api-key" as "environment", handing permanent, job-shaped,
 * entirely non-environmental errors the environment backoff's delayed first retry and collapsing
 * a three-way enum into a two-way one. Everything below therefore classifies the DETAIL that
 * follows the prefix, never the prefix.
 */
const API_ERROR_PREFIX = /api error:\s*/i

/** Detail patterns that mean "this request could never have succeeded, network or no network":
 *  the Anthropic API's own permanent error `type` names. Checked BEFORE the environment patterns so
 *  a 4xx whose message happens to contain an environment-ish word (a validation message quoting a
 *  URL, say) can't be mistaken for an outage. */
const PERMANENT_REQUEST_ERROR_TYPES =
    /\b(invalid_request_error|authentication_error|permission_error|not_found_error|request_too_large)\b/i

/** 4xx codes that ARE transient despite being client-class — checked before the "any other 4xx is
 *  permanent" rule below. 429 is the rate limit (the single most common one on this machine's
 *  logs), 408/425 are timing, 409 is a retryable conflict. */
const TRANSIENT_4XX = new Set([408, 409, 425, 429])

/** Substrings/codes that mark a failure as environmental rather than the job's fault. Every entry
 *  is drawn from an error string actually observed in the daemon's 29 days of logs (or is its
 *  obvious sibling). Matched against the DETAIL (see API_ERROR_PREFIX), or against the whole string
 *  when there is no SDK envelope (a bare "Request timed out", a session-limit notice, a raw errno). */
const ENVIRONMENT_ERROR_PATTERNS: RegExp[] = [
    /unable to connect/i,
    /connection (refused|closed|reset|error)/i,
    /socket hang up|failedtoopensocket|fetch failed|network (error|is unreachable)/i,
    /\b(ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ENETDOWN|ENETUNREACH|EHOSTUNREACH|EPIPE)\b/i,
    // `rate_limit_error` (underscored) is the API's own type name; "session limit" / "usage limit" are
    // the plan-limit notices the CLI prints. All three are "come back later", i.e. environmental.
    /(session|usage|rate)[ _-]?limit/i,
    /\boverloaded\b|\bapi_error\b/i,
    /request timed out/i,
]

/**
 * Classify a thrown session error. PURE — string matching only, deliberately no probing/DNS/ping:
 * an outage must cost us LESS I/O, not more, and any new network call here would itself hang on
 * exactly the offline machine we're trying to detect.
 *
 * WHY a permanent 4xx is "job" and not "environment" — this is a deliberate choice, not a fallthrough:
 *  - It is genuinely not the environment. A 400 "prompt is too long" or a 401 "invalid x-api-key"
 *    says the machine reached the API perfectly well and the REQUEST was wrong. Filing it under
 *    "environment" would be a lie in the on-disk record a post-mortem reads.
 *  - It still earns a long backoff, but reached by the honest path: the streak. A permanently
 *    broken cron fails every attempt, so `consecutiveFailures` climbs and backoffCooldownMs doubles
 *    each time until it saturates at the job's interval — an hourly cron is down to "no extra
 *    retries at all, just its schedule" after four failures. The cost of a permanently broken cron
 *    is therefore a handful of sessions ONCE, then nothing.
 *  - It deliberately does NOT get the environment cause's 20-minute first retry, because these errors
 *    are fixed by a HUMAN editing a key or a prompt — and when they do, we want the retry that
 *    notices to land at the base cooldown (5 min for an hourly job) rather than 20 minutes later.
 *    An offline laptop, by contrast, fixes itself on its own schedule and gains nothing from a
 *    fast first retry.
 *
 * Errs toward "job" (the cheaper-to-retry class) when nothing matches, so an unrecognized error
 * keeps the pre-existing cooldown rather than being silently starved.
 */
export function classifyFailure(
    err: unknown,
): Exclude<FailureCause, 'timeout'> {
    const text =
        err instanceof Error
            ? `${err.name}: ${err.message} ${String(err.cause ?? '')}`
            : String(err)
    const envelope = API_ERROR_PREFIX.exec(text)
    const detail = envelope
        ? text.slice(envelope.index + envelope[0].length)
        : text

    if (PERMANENT_REQUEST_ERROR_TYPES.test(detail)) return 'job'

    // The SDK's detail almost always leads with the HTTP status ("400 {…}", "529 Overloaded…").
    // Anchored so a three-digit number elsewhere in a message can't be misread as a status.
    const status = /^\s*([45]\d\d)\b/.exec(detail)
    if (status) {
        const code = Number(status[1])
        if (code >= 500 || TRANSIENT_4XX.has(code)) return 'environment' // server-side / come-back-later
        return 'job' // every other 4xx: we asked for something the API will keep refusing
    }

    return ENVIRONMENT_ERROR_PATTERNS.some(re => re.test(detail))
        ? 'environment'
        : 'job'
}

/**
 * Build the entry to record for a finished run, carrying the consecutive-failure streak forward.
 * PURE (the clock is injectable) so the streak arithmetic is testable without a session.
 *
 * Any non-failure outcome breaks the streak — a success/unknown means a session actually ran to
 * completion, and a "skipped" means the incremental gate did its bookkeeping fine; in neither case
 * is the environment still broken. A legacy failed entry with no counter counts as a streak of 1.
 */
export function nextLastFired(
    prev: LastFiredEntry | undefined,
    outcome: {
        result: LastFiredEntry['result']
        cause?: FailureCause
        detail?: string
        /** The agenda key this session started from; `null` clears it. Omitted → carried from
         *  `prev` (a skip starts no session, so the last session's agenda still stands). Ignored
         *  on an `environment` failure, which carries `prev`'s key: that run did no work. */
        agenda?: string | null
    },
    now: Date = new Date(),
): LastFiredEntry {
    const entry: LastFiredEntry = {
        timestamp: now.toISOString(),
        result: outcome.result,
    }
    if (outcome.detail !== undefined) entry.detail = outcome.detail
    // An environment failure never got to do work, so its agenda is still owed: keep the previous
    // key so `agendaPending` sees the agenda as unworked and the next tick or retry runs it.
    const keepPrevAgenda =
        outcome.agenda === undefined ||
        (outcome.result === 'failed' && outcome.cause === 'environment')
    const agenda = keepPrevAgenda ? prev?.agenda : outcome.agenda
    if (agenda) entry.agenda = agenda
    if (outcome.result !== 'failed' && outcome.result !== 'killed') return entry

    if (outcome.cause) entry.cause = outcome.cause
    const prevStreak =
        prev && (prev.result === 'failed' || prev.result === 'killed')
            ? Math.max(1, Math.floor(prev.consecutiveFailures ?? 1) || 1)
            : 0
    entry.consecutiveFailures = prevStreak + 1
    return entry
}

/** Write one of the state files of the crons, whole or not at all. */
const writeState = (ctx: VaultContext, file: string, data: unknown): void =>
    writeOwn(ctx, ctx.cronsDir, file, JSON.stringify(data, null, 2))

/**
 * Read-modify-write a vault's last-fired file under that file's serial queue.
 * Always uses fresh on-disk state so concurrent updates merge instead of clobbering.
 *
 * Takes a BUILDER rather than a finished entry because the consecutive-failure streak has to be
 * derived from the freshest on-disk predecessor: a cron session can run for half an hour, by which
 * time the in-memory `lastFired` snapshot the tick loaded is long stale, and computing the streak
 * from that snapshot would silently reset the backoff on every long-running job.
 */
async function updateLastFired(
    ctx: VaultContext,
    name: string,
    build: (prev: LastFiredEntry | undefined) => LastFiredEntry,
): Promise<LastFiredEntry> {
    return enqueueWrite(ctx.lastFiredFile, async () => {
        const data = await loadLastFired(ctx)
        const entry = build(data[name])
        data[name] = entry
        try {
            writeState(ctx, ctx.lastFiredFile, data)
        } catch (err) {
            // led out of the vault during the run: its end is still logged, and no cron starts there (startJob)
            if (isOwnFolder(ctx, ctx.cronsDir)) throw err
        }
        return entry
    })
}

// ── Running crons tracking ──────────────────────────────────────────────────

export interface RunningEntry {
    startedAt: string
}

export async function loadRunning(
    ctx: VaultContext,
): Promise<Record<string, RunningEntry>> {
    try {
        const raw = await readFile(ctx.runningFile, 'utf-8')
        // Each entry is looked at with care where it is used: one that is not an object names no start.
        return (parseJsonObj(raw) ?? {}) as Record<string, RunningEntry>
    } catch {
        return {}
    }
}

async function markRunning(
    ctx: VaultContext,
    name: string,
    startedAt: string,
): Promise<void> {
    await enqueueWrite(ctx.runningFile, async () => {
        const data = await loadRunning(ctx)
        data[name] = { startedAt }
        writeState(ctx, ctx.runningFile, data)
    })
}

/** Drop a job's running entry, only while the entry is still the run's that started at `startedAt`. */
async function markDone(
    ctx: VaultContext,
    name: string,
    startedAt: string | undefined,
): Promise<void> {
    await enqueueWrite(ctx.runningFile, async () => {
        const data = await loadRunning(ctx)
        if (!(name in data)) return
        if (data[name]?.startedAt !== startedAt) return
        delete data[name]
        writeState(ctx, ctx.runningFile, data)
    })
}

export function getIntervalMs(cron: CronExpression): number {
    // Estimate the interval from the cron expression for catch-up decisions
    if (cron.minute.startsWith('*/'))
        return parseInt(cron.minute.slice(2), 10) * 60_000
    if (cron.hour.startsWith('*/'))
        return parseInt(cron.hour.slice(2), 10) * 3600_000

    // Weekly: specific day-of-week with wildcard day-of-month
    if (cron.dayOfWeek !== '*' && cron.dayOfMonth === '*')
        return 7 * 24 * 3600_000

    // Monthly: specific day-of-month
    if (cron.dayOfMonth !== '*') return 30 * 24 * 3600_000

    // Daily: specific hour with wildcard days
    if (cron.hour !== '*') return 24 * 3600_000

    // Hourly: specific minute with wildcard hour
    if (cron.minute !== '*') return 3600_000

    // Default: assume every minute
    return 60_000
}

/** The 5-minute floor every cooldown keeps, so no failing cron retries in a hot loop. */
const COOLDOWN_FLOOR_MS = 5 * 60_000

/**
 * BASE catchup cooldown for non-success results (killed/failed) — the cooldown after the FIRST
 * failure in a streak. A killed run means the work didn't complete, so we want to retry — but with
 * a floor to avoid hot-loops on persistently-broken crons. Scales with interval:
 * daily → 2h, hourly → 5min, weekly → 14h.
 */
export function retryCooldownMs(intervalMs: number): number {
    return Math.max(COOLDOWN_FLOOR_MS, Math.floor(intervalMs / 12))
}

/** Ceiling on the doublings, so an ancient streak can't overflow into an absurd exponent. The
 *  interval clamp below almost always binds first; this only guards the arithmetic. */
const BACKOFF_MAX_DOUBLINGS = 6

/**
 * The first catch-up after an "environment" failure lands 20 minutes later, whatever the job's
 * interval, and each further environment failure in the streak doubles it (20, 40, 80 min …), up to
 * the job's interval.
 *
 * WHY an absolute span and not a multiple of the interval: an unreachable API means the machine is
 * asleep, offline, or the provider is down, and those states last tens of minutes on the wall
 * clock, however often the job is scheduled. Five minutes is too soon (the retry lands inside the
 * outage, fails and re-arms), so the first retry waits 20 minutes. A multiple of the interval would
 * hold a weekly cron back for days after one blip, past the whole window it was meant for; 20
 * minutes retries it inside the same awake spell. For an hourly cron the doubling reaches the
 * interval on the third failure, so an 8-hour offline window costs it its scheduled ticks plus about
 * one catch-up retry.
 */
const ENVIRONMENT_FIRST_RETRY_MS = 20 * 60_000

/**
 * Exponential backoff on CONSECUTIVE failures. PURE.
 *
 * SCOPE — read this before changing anything: this value gates ONLY the catch-up retries a failing
 * job layers ON TOP of its schedule (see shouldCatchUp). It is NOT, and must never become, a gate
 * on the scheduled tick itself; see shouldFireOnTick for why that distinction is load-bearing.
 *
 * The clamps, stated exactly (the previous wording claimed the ceiling was always the interval,
 * which is false for sub-5-minute schedules and is what let a regression through):
 *  - Ceiling = `max(intervalMs, base)`. For every job whose interval is at least the 5-minute base
 *    — every-5-minutes and slower, i.e. all the real ones (hourly, 4-hourly, daily, weekly) — that
 *    IS the interval: a persistent failure settles at "at most one catch-up per schedule cycle",
 *    never slower than the schedule.
 *  - For a SUB-5-minute job (every-minute, every-2-minutes) the interval is SHORTER than the base,
 *    so the ceiling is the base (5 min) and the returned cooldown can exceed the job's own interval
 *    by up to 5x. Clamping down to the interval instead would reintroduce the hot retry loop the
 *    5-minute floor exists to prevent. This costs such a job nothing, because its catch-up is the
 *    only thing suppressed — its schedule still fires it every single minute.
 *  - Growth stops at BACKOFF_MAX_DOUBLINGS or the ceiling, whichever binds first (the ceiling
 *    almost always does).
 *
 * Two starting points: an "environment" failure starts at ENVIRONMENT_FIRST_RETRY_MS, an absolute
 * span; "timeout" and "job" start at the interval-scaled base cooldown. Both double per streak step
 * under the same clamps.
 *
 * A legacy entry (no `cause`, no `consecutiveFailures`) resolves to streak 1 / exponent 0
 * — i.e. the base cooldown, byte-for-byte the pre-backoff behavior.
 */
export function backoffCooldownMs(
    intervalMs: number,
    cause: FailureCause | undefined,
    consecutiveFailures: number | undefined,
): number {
    const base = retryCooldownMs(intervalMs)
    const ceiling = Math.max(intervalMs, base)
    const streak = Math.max(1, Math.floor(consecutiveFailures ?? 1) || 1)
    const doublings = Math.min(streak - 1, BACKOFF_MAX_DOUBLINGS)
    if (cause === 'environment')
        return Math.min(
            ceiling,
            Math.max(COOLDOWN_FLOOR_MS, ENVIRONMENT_FIRST_RETRY_MS * 2 ** doublings),
        )
    return Math.min(ceiling, base * 2 ** doublings)
}

/** The backoff window a schedule cron is currently serving, or null when its last run didn't fail
 *  (or it has never run / isn't schedule-based). */
function backoffWindow(
    job: CronJob,
    lastFired: Record<string, LastFiredEntry>,
    now: number,
): { elapsed: number; cooldown: number } | null {
    if (job.on !== 'schedule') return null
    const last = lastFired[job.name]
    if (!last) return null
    if (last.result !== 'killed' && last.result !== 'failed') return null
    return {
        elapsed: now - new Date(last.timestamp).getTime(),
        cooldown: backoffCooldownMs(
            getIntervalMs(job.cron),
            last.cause,
            last.consecutiveFailures,
        ),
    }
}

/** The single definition of "inside the window". A NaN elapsed (unparseable timestamp — see
 *  INERT_ENTRY) compares false, matching the pre-backoff behavior of letting the schedule drive
 *  such an entry. */
const inBackoffWindow = (w: { elapsed: number; cooldown: number }): boolean =>
    w.elapsed <= w.cooldown

/**
 * True while a schedule cron is still serving the backoff window from its last FAILED run —
 * i.e. while its EXTRA catch-up retry is suppressed.
 *
 * This is the catch-up gate and nothing more. Stated exactly, because "who calls this" is the whole
 * safety argument: it has NO production caller at all. `shouldCatchUp` does not delegate to it — it
 * applies the same `inBackoffWindow` predicate to the same `backoffWindow` inline — so this function
 * exists to give that predicate a name the tests and any future reader can assert against. Nothing
 * on the scheduled-fire path consults it, and `shouldFireOnTick` must never start.
 *
 * An earlier revision DID gate the scheduled tick on it, reasoning that "an offline machine's hourly
 * tick is just as pointless as an offline machine's retry"; that reasoning is wrong twice over — the
 * cooldown can exceed the interval for sub-5-minute jobs, and a `catchup: false` job has no catch-up
 * path to recover a suppressed tick — and it measurably starved crons below their own schedules.
 * See shouldFireOnTick.
 */
export function isBackingOff(
    job: CronJob,
    lastFired: Record<string, LastFiredEntry>,
    now: number = Date.now(),
): boolean {
    const w = backoffWindow(job, lastFired, now)
    return w !== null && inBackoffWindow(w)
}

/** `now` is injectable (epoch ms) purely so the decision stays testable against a virtual clock;
 *  every production caller uses the default. */
export function shouldCatchUp(
    job: CronJob,
    lastFired: Record<string, LastFiredEntry>,
    now: number = Date.now(),
): boolean {
    // File-change crons have no time-based schedule to be "overdue" against — they only fire
    // when their watched path actually changes. A change missed while the daemon was down is
    // simply not retroactively fired (unlike a missed schedule tick).
    if (job.on === 'file-change') return false
    if (!job.catchup) return false
    const last = lastFired[job.name]
    if (!last) {
        // Never fired. A cron added from a template waits for its first scheduled time, and
        // still catches up if the machine slept through it.
        if (job.added === undefined) return true
        return missedTickSince(job.cron, job.added, now)
    }
    // Killed/failed = the run didn't complete. The user's invariant:
    // "if a process was killed, that means it didn't run" — so retry sooner
    // than the next scheduled tick, but on a cooldown that GROWS with the
    // consecutive-failure streak, so a persistent outage backs off toward the
    // job's own interval instead of hot-looping at the base cooldown.
    // This is the ONLY place the backoff suppresses anything: what it holds back is this EXTRA
    // retry, never the scheduled fire (see shouldFireOnTick).
    const w = backoffWindow(job, lastFired, now)
    if (w) return !inBackoffWindow(w)

    // Successful (or unknown) runs: missed only when a minute the schedule names passed since the
    // last run without firing. A length of time says nothing: a weekday-hours or yearly schedule
    // is silent for far longer than the gap between two of its ticks.
    return missedTickSince(job.cron, new Date(last.timestamp).getTime(), now)
}

/** How far `missedTickSince` walks. Past the longest gap a real schedule has (29 February, 8 years
 *  across a century), so only an expression that never matches reaches it. */
const MISSED_WALK_MS = 9 * 366 * 24 * 3600_000

/**
 * Whether a minute matched by `cron` lies in `(sinceMs, nowMs - 60 s]`: a scheduled tick passed
 * after the last run and was not fired. The current minute is excluded, since `shouldFire` owns it.
 * The walk stops at the first match and skips whole days and hours whose fields cannot match, so
 * even a yearly schedule costs a few hundred steps.
 */
export function missedTickSince(
    cron: CronExpression,
    sinceMs: number,
    nowMs: number,
): boolean {
    if (!Number.isFinite(sinceMs)) return false
    // A minute or hour field nothing matches would be walked minute by minute to the very end.
    const matchable = (field: string, values: number) =>
        Array.from({ length: values }, (_, v) => v).some(v =>
            matchesField(field, v),
        )
    if (!matchable(cron.minute, 60) || !matchable(cron.hour, 24)) return false
    const end = Math.min(nowMs - 60_000, sinceMs + MISSED_WALK_MS)
    const t = new Date(sinceMs)
    t.setSeconds(0, 0)
    t.setMinutes(t.getMinutes() + 1)
    while (t.getTime() <= end) {
        if (
            !matchesField(cron.dayOfMonth, t.getDate()) ||
            !matchesField(cron.month, t.getMonth() + 1) ||
            !matchesField(cron.dayOfWeek, t.getDay())
        ) {
            t.setHours(24, 0, 0, 0)
            continue
        }
        if (!matchesField(cron.hour, t.getHours())) {
            t.setMinutes(60, 0, 0)
            continue
        }
        // Local minutes repeat when clocks go back, so a match can lie before `since`.
        if (shouldFire(cron, t) && t.getTime() > sinceMs) return true
        t.setMinutes(t.getMinutes() + 1, 0, 0)
    }
    return false
}

/**
 * THE per-job decision the scheduler tick makes, extracted so the invariant below is provable
 * against a virtual clock instead of only being asserted in a comment (it was, and it was false).
 *
 * THE INVARIANT: backoff may only ever SUPPRESS EXTRA RETRIES. It must never make a cron fire fewer
 * times than its own cron expression would have fired it. A scheduled tick is the FLOOR; catch-up
 * is the throttled layer on top. That is why `shouldFire` is short-circuited FIRST here and no
 * backoff gate precedes it — the property holds structurally, not by arithmetic that happens to
 * work out.
 *
 * WHY it is spelled out this loudly: a previous revision added `if (isBackingOff(job, lastFired))
 * continue` ahead of this decision in the tick, to stop a persistent outage burning one session per
 * interval on top of its retries. Replaying the real decision path minute by minute under a
 * persistent failure measured what that actually cost:
 * (Counts below are what THIS repo's replay measures — cron.test.ts's `replayFailing`, which ticks
 * both endpoints of the window inclusively, so a 4h window is 241 ticks, not 240. They are the
 * numbers the tests next to it assert; re-run that replay before editing any of them.)
 *   - every-minute over 4h: 241 scheduled fires collapsed to 41 — the backoff window's 5-minute
 *     floor is LONGER than the interval, so the gate ate 5 ticks out of every 6.
 *   - every-2-minutes over 4h: 121 → 41. Every-5-minutes: 49 → 41.
 *   - hourly + `catchup: false` over 24h: 14 fires vs 25 scheduled; a daily 3am cron with
 *     `catchup: false` over 14 days: 8 vs 14. With catch-up disabled (real, user-settable
 *     frontmatter) there is no path that recovers a suppressed tick at all — the fire is lost.
 * Over-firing became under-firing. The correct target for the extra sessions is the catch-up path,
 * which is where the backoff now lives exclusively — `shouldCatchUp` applies `inBackoffWindow` to
 * `backoffWindow` inline (`isBackingOff` is that same predicate under a name, for tests to assert
 * against; it has no production caller).
 */
export function shouldFireOnTick(
    job: CronJob,
    lastFired: Record<string, LastFiredEntry>,
    now: Date,
): 'schedule' | 'catch-up' | null {
    // file-change crons never fire off the tick — fileWatch.ts's per-vault watcher fires them
    // directly (via fireFileChangeCron) when their watched path actually changes.
    if (job.on === 'file-change') return null
    // The schedule floor. Ungated, unconditionally.
    if (shouldFire(job.cron, now)) return 'schedule'
    // ...and the throttled extra: without this, a missed/failed/killed run would wait until the next
    // daemon restart to be retried. Returned as its own reason so the activity log says so.
    return shouldCatchUp(job, lastFired, now.getTime()) ? 'catch-up' : null
}

/** The session's verdict from its last `[CRON_RESULT:…]` marker, plus the reason a FAILURE marker
 *  carries on its own line (`[CRON_RESULT:FAILURE] the vault was locked`). Exported for tests. */
export function parseCronResult(output: string): {
    result: 'success' | 'failed' | 'unknown'
    reason?: string
} {
    const successIdx = output.lastIndexOf('[CRON_RESULT:SUCCESS]')
    const failureIdx = output.lastIndexOf('[CRON_RESULT:FAILURE]')
    if (successIdx === -1 && failureIdx === -1) return { result: 'unknown' }
    if (successIdx > failureIdx) return { result: 'success' }
    const rest = output
        .slice(failureIdx + '[CRON_RESULT:FAILURE]'.length)
        .split(/\r?\n/)[0]!
        .trim()
    return rest
        ? { result: 'failed', reason: rest.slice(0, 300) }
        : { result: 'failed' }
}

/** What set a cron run off. Only the start line of the activity log shows it. */
export type FireReason =
    | 'schedule'
    | 'catch-up'
    | 'trigger'
    | 'file-change'
    | 'change'
    | 'recovery'

/** The `started` event's detail: why the run began, then the model it asked for (when the cron
 *  names one), joined with ` // `. Pure, so the wording is pinned by a test. */
export function cronStartDetail(
    reason: FireReason,
    job: { model?: string; tier?: string; effort?: string },
    changedPaths?: string[],
): string {
    const why =
        reason === 'schedule'
            ? 'on schedule'
            : reason === 'catch-up'
              ? 'catching up on a missed run'
              : reason === 'trigger'
                ? 'run on request'
                : reason === 'recovery'
                  ? 'resumed after a daemon restart'
                  : reason === 'change'
                    ? 'a task or an event changed'
                    : `file changed: ${(changedPaths ?? []).join(', ')}`
    const parts = [why]
    if (job.model) parts.push(job.model)
    else if (job.tier) parts.push(`tier ${job.tier}`)
    if (job.effort) parts.push(`${job.effort} effort`)
    return parts.join(' // ')
}

/** The activity log's detail for a run the session itself graded: the failure's own reason, or a
 *  plain statement of what was missing. Undefined on success, where `summary` says enough. */
export function cronResultDetail(parsed: {
    result: 'success' | 'failed' | 'unknown'
    reason?: string
}): string | undefined {
    if (parsed.result === 'failed')
        return parsed.reason ?? 'the run reported failure without a reason'
    if (parsed.result === 'unknown')
        return 'the run ended without a [CRON_RESULT] marker'
    return undefined
}

/** `12s` / `3m 4s` — the service log's run length. */
function secondsLabel(ms: number): string {
    const s = Math.round(ms / 1000)
    return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`
}

function parseNotifyMessage(output: string): string | null {
    // Match the last [NOTIFY: ...] line in the output. Non-greedy, single-line.
    const matches = [...output.matchAll(/\[NOTIFY:\s*([^\]\n]+?)\s*\]/g)]
    if (matches.length === 0) return null
    return matches[matches.length - 1]?.[1]?.trim() || null
}

// ── Process pattern monitoring ─────────────────────────────────────────────
// After a cron session ends, if `waitFor` is set, poll for matching processes
// via pgrep -f. This catches orphaned processes that get reparented to PID 1.

async function hasMatchingProcesses(pattern: string): Promise<boolean> {
    try {
        await execFileAsync('pgrep', ['-f', pattern], { timeout: 5000 })
        return true
    } catch (err) {
        // A look cut off by its own limit (the machine slept through it) says nothing about the
        // process: it counts as still there, so the next poll looks again.
        return (err as { killed?: boolean }).killed === true
    }
}

async function waitForProcessPattern(
    pattern: string,
    /** True once the cron's `timeout` is used up. */
    expired: () => boolean,
    jobName: string,
): Promise<void> {
    while (!expired()) {
        if (!(await cronSeams.processRunning(pattern))) return
        console.log(
            `[cron] "${jobName}": waiting for processes matching "${pattern}"`,
        )
        await new Promise(resolve => setTimeout(resolve, cronSeams.waitPollMs))
    }

    if (await cronSeams.processRunning(pattern)) {
        console.warn(
            `[cron] "${jobName}": timed out waiting for processes matching "${pattern}"`,
        )
    }
}

/** A line made only of `key=value` pairs, three or more of them (dream's `vault=N memory=N …`),
 *  optionally wrapped in backticks. */
const KEY_VALUE_REPORT = /^`?(?:[\w-]+=\S+\s+){2,}[\w-]+=[^\s`]+`?$/

/** A session's closing report, trimmed and capped at 300 chars: the last `key=value` report line
 *  when the output has one (a model often adds prose after it), else the last non-empty line. The
 *  `[CRON_RESULT:...]` marker line is not a report, so it is skipped. */
export function lastReportLine(output: string): string | undefined {
    const lines = output
        .split(/\r?\n/)
        .map(l => l.trim())
        .filter(l => l && !/^\[CRON_RESULT:/.test(l))
    const report = lines.findLast(l => KEY_VALUE_REPORT.test(l))
    const last = report?.replace(/^`|`$/g, '') ?? lines[lines.length - 1]
    return last ? last.slice(0, 300) : undefined
}

/** Does a brain-report agenda keep an otherwise unchanged incremental cron running? Yes while it
 *  has items and differs from the agenda the last session started from: a run that fixed some
 *  items changes the agenda, so the next hour carries on; a run that fixed none leaves it equal,
 *  so the job waits for a real change instead of repeating the same session every hour. Pure. */
export function agendaPending(
    key: string | null,
    lastKey: string | undefined,
): boolean {
    return key !== null && key !== lastKey
}

/** {@link notify}, unless this vault turned desktop notifications off. */
async function notifyVault(
    ctx: VaultContext,
    title: string,
    body: string,
): Promise<void> {
    if (await notificationsEnabled(ctx.root)) notify(title, body)
}

/** True when the vault's cron `file` posts its own per-run notice (`notify: true`), so a page it
 *  files names it in `source` and is not announced a second time. */
export async function cronNotifiesItself(
    ctx: VaultContext,
    file: string,
): Promise<boolean> {
    const jobs = await loadCronJobs(ctx).catch(() => [] as CronJob[])
    return jobs.some(j => j.file === file && j.notify)
}

/** {@link announceNewPages} with this vault's self-notifying crons left to their own notice. */
export function announceVaultPages(ctx: VaultContext): Promise<string[]> {
    return announceNewPages(ctx, {
        selfNotifyingCron: file => cronNotifiesItself(ctx, file),
    })
}

/**
 * Start a cron job for a vault: marks it as running (in-memory + on-disk)
 * synchronously, then runs the session in the background. Callers should await
 * this to ensure .running.json is written before proceeding.
 *
 * `incremental` crons get an extra pre-fire gate (see incrementalCron.ts): the daemon diffs the
 * job's checkpoint ref against its repo BEFORE any of the running-state bookkeeping below, and
 * when there's nothing relevant to look at, returns immediately having only updated `lastFired`
 * (result "skipped") — no session, no PTY, no cost, and the running-jobs claim released. When
 * there IS something to review (or this is the first run), the job's `{{changedSinceLastRun}}`
 * placeholder is resolved before the prompt is sent, and — only after the session reports
 * SUCCESS — the checkpoint ref is advanced to a working-tree snapshot (vault: start of run, memory:
 * end of run) so the next run only sees newer changes.
 */
async function fireJob(
    ctx: VaultContext,
    job: CronJob,
    lastFired: Record<string, LastFiredEntry>,
    opts: { reason: FireReason; changedPaths?: string[] },
): Promise<void> {
    // Claimed before the first await: every caller's `runningJobs.has` check runs before this
    // call, so a claim taken after the pre-fire awaits lets overlapping ticks each fire the job.
    const key = jobKey(ctx, job.file)
    if (runningJobs.has(key)) {
        console.log(
            `[cron:${ctx.name}] "${job.name}" already running — fire ignored`,
        )
        return
    }
    runningJobs.add(key)
    let started = false
    // When the job was listed in .running.json, once it is.
    let listedAt: string | undefined
    try {
        started = await startJob(ctx, job, lastFired, opts, key, at => {
            listedAt = at
        })
    } finally {
        // A started session releases the claim in its own `finally`. A recovery that threw keeps its
        // entry: it is what the next boot recovers the interrupted run by.
        if (!started)
            await releaseJob(ctx, job, key, opts.reason === 'recovery' ? undefined : listedAt)
    }
}

/** The end of a fire: the `.running.json` entry it made at `listedAt`, if any, goes first, then the claim,
 *  which is let go even when the entry cannot be cleared. */
async function releaseJob(
    ctx: VaultContext,
    job: CronJob,
    key: string,
    listedAt: string | undefined,
): Promise<void> {
    jobAbortControllers.delete(key)
    if (listedAt !== undefined)
        await markDone(ctx, job.name, listedAt).catch(err =>
            console.error(`[cron:${ctx.name}] "${job.name}" running entry not cleared:`, err),
        )
    runningJobs.delete(key)
}

/** The body of `fireJob`, run under its claim; true once the background session has started. */
async function startJob(
    ctx: VaultContext,
    job: CronJob,
    lastFired: Record<string, LastFiredEntry>,
    opts: { reason: FireReason; changedPaths?: string[] },
    key: string,
    /** Told the start time of the `.running.json` entry, once it is written. */
    onListed: (startedAt: string) => void,
): Promise<boolean> {
    const tag = `[cron:${ctx.name}] "${job.name}"`
    // a run whose time cannot be saved would be due again at the next look, and at each one after it
    if (!isOwnFolder(ctx, ctx.cronsDir)) return false
    const triggerContext = opts.changedPaths?.join(', ')
    let promptOverride: string | undefined
    let checkpoint: IncrementalRunPlan | undefined
    // Measured once, before the gate: the agenda decides whether an unchanged vault still runs, and
    // the same text is what the session's {{brainReport}} shows.
    const agenda: BrainAgenda | undefined = job.prompt.includes(
        BRAIN_REPORT_PLACEHOLDER,
    )
        ? await resolveBrainAgenda(ctx)
        : undefined
    const agendaKey = agenda ? agenda.key : undefined
    // Only the dream learns: two readers would share one place in each chat.
    let chats = job.file === 'dream' ? await collectNewChats(ctx) : undefined
    if (job.incremental) {
        const pendingAgenda = agendaPending(
            agendaKey ?? null,
            lastFired[job.name]?.agenda,
        )
        const newChats = (chats?.chars ?? 0) >= WORTH_A_RUN_CHARS
        const plan = await resolveIncrementalRun(ctx, job, { pendingAgenda, newChats })
        if (plan.skip) {
            const note =
                agendaKey && plan.note?.startsWith('skipped: no changes')
                    ? `${plan.note}; the agenda is the one the last run started from`
                    : plan.note
            lastFired[job.name] = await updateLastFired(ctx, job.name, prev =>
                nextLastFired(prev, { result: 'skipped', detail: note }),
            )
            await logActivity(
                ctx,
                cronActivityEvent(job.name, {
                    result: 'skipped',
                    detail: note,
                }),
            )
            console.log(`${tag} ${note}`)
            return false
        }
        promptOverride = plan.prompt
        checkpoint = plan
        // The run looks at changed vault notes: summarise them too, beside the session, never
        // blocking it (summaryRefresh.ts; a vault without summaries is left alone).
        if (job.checkpointDirs.includes('vault'))
            void refreshSummaries(ctx.root).catch(e => console.error(`${tag} summaries: ${e instanceof Error ? e.message : String(e)}`))
    }

    fullAutoOf(ctx.root)
    // before the run is recorded, so that none of them is listed as its doing
    dropOldCopies(ctx)
    const ac = new AbortController()
    jobAbortControllers.set(key, ac)
    const startedAt = Date.now()
    const listedAt = new Date(startedAt).toISOString()
    await markRunning(ctx, job.name, listedAt)
    onListed(listedAt)
    const startDetail = cronStartDetail(opts.reason, job, opts.changedPaths)
    // Seeded before the run, so a page the run files is new to the announcer however it got there.
    await seedPageNotices(ctx)

    // Only the running cron's own definition is held, not its siblings, which the person may edit
    // while this one runs. Process definitions are rarely edited, so all of them are.
    const ownCronFile = join(ctx.cronsDir, `${job.file}.md`)
    const guarded = { vault: ctx.root, cronFile: ownCronFile, processesDir: ctx.processesDir, tag }
    // Before the recording: what it puts back of a run that goes on is no change of this one's.
    const guard = await guardDefinitions(guarded)
    // Recording starts before the `started` event so the event can name the run. A skipped run
    // returned above and records nothing.
    const run = await beginRun(
        ctx,
        { kind: 'cron', name: job.name },
        cronSeams.startRecorder,
    )
    await logActivity(ctx, {
        kind: 'cron',
        name: job.name,
        event: 'started',
        detail: startDetail,
        ...(run.id ? { run: run.id } : {}),
    })
    console.log(`${tag} started (${startDetail})`)

    const watch = cronSeams.watchSession(ctx.root)
    // The recorder sees what the guard puts back as a tool call of the run's own, so it cancels the
    // edits it undoes and the files it restored are not listed. Opened lazily: a run that touched
    // no definition pays for no snapshot.
    let guardOpen = false
    const beforeGuardChange = async () => {
        if (guardOpen) return
        guardOpen = true
        await run.recorder?.toolStarted('guard', {
            paths: [ownCronFile, ctx.processesDir],
            putsBack: true,
        })
    }
    const restoreGuards = async () => {
        await guard.putRight(beforeGuardChange)
        await cronSeams.guardLeftovers(guarded, startedAt, guard, beforeGuardChange, watch)
        if (guardOpen) await run.recorder?.toolFinished('guard')
    }
    // The end of the run, once, on every path: the guards put things back first, then the record is
    // closed, so it holds what the run left and not its own clean-up. It is closed before the
    // `finished` event is logged, which carries its `run` and `files`.
    let closing: ReturnType<typeof run.finish> | undefined
    const closeRun = () =>
        (closing ??= (async () => {
            await restoreGuards()
            return run.finish()
        })())
    // Read right before the session, so a change from here on is one the run may have missed.
    const react = reacting(job)
    const factsAtStart = react ? await beforeRun(ctx, react) : undefined
    // Run the actual session in the background (not awaited by caller)
    let failed = true
    const sessionPromise = (async () => {
        // The cron's `timeout` as the wait for its launched process spends it: from here, through the
        // session, in awake time like the session's own limit. `timeout: 0` never runs out.
        let expired = false
        const stopBudget =
            job.waitFor && job.timeout > 0
                ? cronSeams.awakeTimeout(job.timeout * 1000, () => {
                      expired = true
                  })
                : () => {}
        try {
            const body = await substituteNowFacts(
                agenda
                    ? substituteBrainReport(
                          promptOverride ?? job.prompt,
                          agenda.text,
                      )
                    : (promptOverride ?? job.prompt),
                ctx,
            )
            // looked at again: a chat made private or hidden since is not sent, and none is when it was switched off
            if (chats?.chars) {
                const known = (await loadAllVaults()).find(v => v.ctx.root === ctx.root)
                chats = await collectNewChats(known ? { ...ctx, learnsFromChats: known.enabled && known.ctx.learnsFromChats === true } : ctx)
            }
            const prompt = buildCronPrompt({
                jobName: job.name,
                body: chats ? substituteNewChats(body, chats) : body,
                memoryDir: ctx.memoryDir,
                triggerContext,
                notify: job.notify,
            })
            const response = await cronSeams.send(prompt, ctx, {
                model: job.model,
                effort: job.effort,
                tier: job.tier,
                abortController: ac,
                timeoutSecs: job.timeout,
                newSession: true,
                recorder: run.recorder,
            })

            if (job.waitFor)
                await waitForProcessPattern(job.waitFor, () => expired, job.name)

            const closed = await closeRun()
            const parsed = parseCronResult(response.result)
            const result = parsed.result
            failed = result === 'failed'
            const detail = cronResultDetail(parsed)
            const endedAt = Date.now()
            lastFired[job.name] = await updateLastFired(ctx, job.name, prev =>
                nextLastFired(prev, { result, agenda: agendaKey }),
            )
            await logActivity(
                ctx,
                cronActivityEvent(job.name, {
                    result,
                    // A failure the session reported is the job's own, never the environment's.
                    cause: result === 'failed' ? 'job' : undefined,
                    detail,
                    startedAt,
                    endedAt,
                    summary: lastReportLine(response.result),
                    ...runFields(closed),
                }),
            )
            console.log(
                `${tag} finished ${result} in ${secondsLabel(endedAt - startedAt)}` +
                    (detail ? ` — ${detail}` : ''),
            )

            // Advance the checkpoint ONLY on a reported success — not "unknown" (the model may not have
            // actually finished reviewing) and not failed/killed (see the catch branch below). A missed
            // advance just means the next run re-diffs from the same base: over-inclusive, never lossy.
            if (checkpoint && result === 'success') {
                await advanceIncrementalCheckpoints(ctx, checkpoint)
            }
            if (result === 'success') chats?.advance()
            if (job.notify) {
                const status =
                    result === 'success'
                        ? 'completed'
                        : result === 'failed'
                          ? 'failed'
                          : 'completed (unknown result)'
                const notifyMsg =
                    parseNotifyMessage(response.result) || `Cron job ${status}.`
                // composeBackendRefusalNote: this cron's own OS notification is the only place a silent
                // settings.daemon.backend downgrade (hidden notes forced this run onto Claude) would ever
                // reach the user — see session.ts's resolveDaemonBackend.
                await notifyVault(
                    ctx,
                    `${ctx.name}: ${job.name}`,
                    composeBackendRefusalNote(
                        notifyMsg,
                        response.backendRefusal,
                    ),
                )
            }
        } catch (err) {
            const closed = await closeRun()
            if (ac.signal.aborted) {
                // Always record the kill with the current timestamp, even if the
                // previous result was also "killed". Without this, consecutive kills
                // leave lastFired stuck at the first kill's timestamp, which breaks
                // catchup (elapsed computed from a stale timestamp).
                lastFired[job.name] = await updateLastFired(
                    ctx,
                    job.name,
                    prev =>
                        nextLastFired(prev, {
                            result: 'killed',
                            cause: 'timeout',
                            agenda: agendaKey,
                        }),
                )
                await logActivity(
                    ctx,
                    cronActivityEvent(job.name, {
                        result: 'killed',
                        cause: 'timeout',
                        startedAt,
                        endedAt: Date.now(),
                        detail: `aborted after ${job.timeout ?? 'default'}s`,
                        ...runFields(closed),
                    }),
                )
                console.warn(
                    `${tag} killed after ${secondsLabel(Date.now() - startedAt)} (timeout ${job.timeout ?? 'default'}s)`,
                )
                return
            }
            // The cause is logged, not just stored: the on-disk entry only keeps the LATEST outcome, so
            // the log is the only place a post-mortem can see which class of failure drove a backoff.
            const cause = classifyFailure(err)
            console.error(`${tag} failed to run (${cause}):`, err)
            lastFired[job.name] = await updateLastFired(ctx, job.name, prev =>
                nextLastFired(prev, {
                    result: 'failed',
                    cause,
                    agenda: agendaKey,
                }),
            )
            await logActivity(
                ctx,
                cronActivityEvent(job.name, {
                    result: 'failed',
                    cause,
                    startedAt,
                    endedAt: Date.now(),
                    detail: err instanceof Error ? err.message : String(err),
                    ...runFields(closed),
                }),
            )
            if (job.notify) {
                await notifyVault(
                    ctx,
                    `${ctx.name}: ${job.name}`,
                    `Failed: ${err}`,
                ).catch(() => {})
            }
        } finally {
            stopBudget()
            // Inbox pages filed during the run notify whatever the outcome. The vault's file watcher
            // usually got there first; the shared seen set keeps it to one notice per page.
            await announceVaultPages(ctx).catch(() => {})
            // Normally already done by the path above; this covers a throw before it got there.
            await closeRun()
            await releaseJob(ctx, job, key, listedAt)
            // Once the claim is let go, so a run that this finds due can start.
            if (react)
                await afterRun(ctx, react, factsAtStart, run.id, failed).catch(err =>
                    console.error(`${tag} changes made during the run not looked at:`, err),
                )
        }
    })()

    // Catch unhandled rejections from the background session
    sessionPromise.catch(err =>
        console.error(`${tag} unhandled error:`, err),
    )
    return true
}

/**
 * Fire a `file-change` cron in response to a debounced batch of matching path changes —
 * called by fileWatch.ts's per-vault watcher, never by the schedule tick. Runs the job
 * through the exact same `fireJob` plumbing as a scheduled fire (same session/model/timeout/
 * notify handling), with the changed paths appended to the prompt as trigger context. Skips
 * (rather than queues) if the job is disabled or already running — a burst that arrives mid-run
 * is not replayed; the next fs change after this run finishes will fire it fresh.
 */
export async function fireFileChangeCron(
    ctx: VaultContext,
    job: FileChangeCronJob,
    changedPaths: string[],
): Promise<void> {
    // The watcher runs on every device, and only the owner fires.
    if (!job.enabled || !(await cronSeams.owner())) return
    const key = jobKey(ctx, job.file)
    if (runningJobs.has(key)) {
        console.log(
            `[cron:${ctx.name}] "${job.name}" file change ignored — already running`,
        )
        return
    }
    const lastFired = await loadLastFired(ctx)
    await fireJob(ctx, job, lastFired, {
        reason: 'file-change',
        changedPaths,
    })
}

/** Let every enabled `reactTo` cron of the vault look at a burst of changed paths, or at the whole vault. */
export async function noteCronChanges(ctx: VaultContext, paths?: string[]): Promise<void> {
    if (!paths) await forgetRemoved(ctx).catch(() => {})
    for (const job of await loadCronJobs(ctx)) {
        const react = reacting(job)
        if (!job.enabled || !react) continue
        await noteChanges(ctx, react, paths).catch(err =>
            console.error(`[cron:${ctx.name}] "${job.name}" changes not read:`, err),
        )
    }
}

/**
 * Fire a `reactTo` cron whose wait after a change has ended, when a task or an event is still other than when it last
 * started. One that is running is left alone: the end of a run looks for what changed during it (afterRun).
 */
export async function fireReactingCron(ctx: VaultContext, file: string): Promise<void> {
    const job = await loadCronJob(file, ctx)
    const react = job && reacting(job)
    if (!react || !job.enabled || !(await cronSeams.owner())) return
    if (runningJobs.has(jobKey(ctx, job.file)) || !(await takeDue(ctx, react))) return
    await fireJob(ctx, job, await loadLastFired(ctx), { reason: 'change' })
}

/**
 * Re-fire any of a vault's crons that were still in .running.json when the previous daemon died:
 * the entries started before `before` (when this daemon booted). At boot it runs before
 * startCronScheduler(), so the scheduler's catch-up pass finds these jobs running and skips them.
 * A vault enabled later is recovered while the scheduler ticks, with `refire` false: the entries are
 * only cleared, and the schedule decides what is due. A job the live tick has fired is left to it:
 * its claim is in runningJobs, and its entry carries a newer start.
 */
export async function recoverInterruptedCrons(
    ctx: VaultContext,
    { before = Infinity, refire = true }: { before?: number; refire?: boolean } = {},
): Promise<void> {
    // Not the owner device — idle. Don't re-fire interrupted crons; the owner
    // owns the work. (Unclaimed => isOwner true => behaves exactly as before.)
    if (!(await isOwner())) return
    if (!isOwnFolder(ctx, ctx.cronsDir)) return

    const running = await loadRunning(ctx)
    const stale = Object.entries(running).filter(
        ([, e]) => !(Date.parse(e?.startedAt) >= before),
    )
    if (stale.length === 0) return

    console.log(
        `[cron] Recovering interrupted crons for ${ctx.name}: ${stale.map(([n]) => n).join(', ')}`,
    )
    const [jobs, lastFired] = await Promise.all([
        loadCronJobs(ctx),
        loadLastFired(ctx),
    ])
    const jobMap = new Map(jobs.map(j => [j.name, j]))

    for (const [name, entry] of stale) {
        const startedAt = entry?.startedAt
        const job = jobMap.get(name)
        // The live tick fired it since: the entry is that run's to clear.
        if (job && runningJobs.has(jobKey(ctx, job.file))) continue
        const now = (await loadRunning(ctx))[name]
        if (now?.startedAt !== startedAt) continue
        if (refire && job && job.enabled) {
            // Await fireJob to ensure .running.json + in-memory state are set before continuing
            await fireJob(ctx, job, lastFired, { reason: 'recovery' })
        }
        // Not re-fired here, gone, disabled, or nothing to do: clean up the stale entry. One that was
        // re-fired carries the new run's start and stays.
        await markDone(ctx, name, startedAt)
    }
}

export function startCronScheduler(): void {
    if (cronInterval !== null) return

    // Run catch-up check immediately on start, across every enabled vault.
    void safeTick('cron-catchup', async () => {
        // Heartbeat even on a non-owner device so it stays selectable.
        await heartbeatDevice()
        if (!(await isOwner())) return
        await eachVault('cron-catchup', await loadEnabledVaults(), async ctx => {
            fullAutoOf(ctx.root)
            const [jobs, lastFired] = await Promise.all([
                loadCronJobs(ctx),
                loadLastFired(ctx),
            ])
            for (const job of jobs) {
                if (
                    job.enabled &&
                    shouldCatchUp(job, lastFired) &&
                    !runningJobs.has(jobKey(ctx, job.file))
                ) {
                    await fireJob(ctx, job, lastFired, {
                        reason: 'catch-up',
                    }) // await ensures .running.json is written before next iteration
                }
            }
        })
    })

    // Check for MCP trigger files every 5 seconds for fast response (all vaults)
    triggerInterval = setInterval(() => {
        void safeTick('cron-triggers', () =>
            processAllTriggers(processTriggers),
        )
    }, TRIGGER_CHECK_INTERVAL_MS)

    cronInterval = setInterval(
        () =>
            void safeTick('cron', async () => {
                // Heartbeat every tick — even when idle / not owner — so this device stays
                // selectable in devices.json.
                await heartbeatDevice()
                // Not the owner device: idle. Skip firing crons entirely (still heartbeats).
                // Unclaimed (no owner.json) => isOwner true => normal behavior unchanged.
                if (!(await isOwner())) return
                const now = new Date()
                // One tick fans out across every enabled vault — the multiplex.
                for (const { ctx, enabled } of await loadAllVaults()) noteLearning(enabled || ctx.learnsFromChats === undefined ? ctx : { ...ctx, learnsFromChats: false })
                await eachVault('cron', await loadEnabledVaults(), async ctx => {
                    // the person may turn it off in another editor: known here, no agent can turn it on again
                    fullAutoOf(ctx.root)
                    const [jobs, lastFired] = await Promise.all([
                        loadCronJobs(ctx),
                        loadLastFired(ctx),
                    ])
                    for (const job of jobs) {
                        if (
                            !job.enabled ||
                            runningJobs.has(jobKey(ctx, job.file))
                        )
                            continue
                        // Fire on schedule OR when overdue (catchup). The whole decision — including where the
                        // backoff is and, crucially, is NOT applied — lives in shouldFireOnTick, which the replay
                        // tests drive directly; do not re-add gates here.
                        const reason = shouldFireOnTick(job, lastFired, now)
                        if (reason) fireJob(ctx, job, lastFired, { reason })
                    }
                })
            }),
        CRON_CHECK_INTERVAL_MS,
    )
}

export function stopCronScheduler(): void {
    if (cronInterval !== null) {
        clearInterval(cronInterval)
        cronInterval = null
    }
    if (triggerInterval !== null) {
        clearInterval(triggerInterval)
        triggerInterval = null
    }
}

/**
 * Returns a promise that resolves when all currently running cron jobs (across
 * every vault) finish. Used during graceful shutdown. Resolves after a timeout
 * to prevent hanging.
 */
export async function waitForRunningJobs(
    timeoutMs: number = 10_000,
): Promise<void> {
    if (runningJobs.size === 0) return

    console.log(
        `[cron] Waiting for ${runningJobs.size} running job(s) to finish (timeout: ${timeoutMs}ms)...`,
    )

    const start = Date.now()
    while (runningJobs.size > 0 && Date.now() - start < timeoutMs) {
        await new Promise(resolve => setTimeout(resolve, SHUTDOWN_POLL_MS))
    }

    if (runningJobs.size > 0) {
        console.warn(
            `[cron] Shutdown timeout — ${runningJobs.size} job(s) still running, aborting`,
        )
        for (const [, ac] of jobAbortControllers) {
            ac.abort()
        }
    }
}

// ── Cron CRUD helpers ────────────────────────────────────────────────────────

async function loadCronJob(
    name: string,
    ctx: VaultContext,
): Promise<CronJob | null> {
    if (!validateCronName(name, ctx).ok) return null
    if ((await linkedCrons(ctx, [`${name}.md`])).size > 0) return null
    try {
        const content = await readFile(
            join(ctx.cronsDir, `${name}.md`),
            'utf-8',
        )
        const { frontmatter, body } = parseFrontmatter(content)
        return parseCronFrontmatter(name, frontmatter, body)
    } catch {
        return null
    }
}

/**
 * Check for trigger files written by the MCP server for one vault and fire those jobs.
 */
async function processTriggers(ctx: VaultContext): Promise<void> {
    // they wait: no cron starts there
    if (!isOwnFolder(ctx, ctx.cronsDir)) return
    const triggers = await listTriggers(ctx.triggerDir, isOwner)
    if (triggers.length === 0) return

    const lastFired = await loadLastFired(ctx)
    for (const name of triggers) {
        await consumeTrigger(ctx.triggerDir, name)

        if (runningJobs.has(jobKey(ctx, name))) {
            console.log(
                `[cron:${ctx.name}] "${name}" run request ignored — already running`,
            )
            continue
        }

        const job = await loadCronJob(name, ctx)
        if (!job) {
            console.warn(
                `[cron:${ctx.name}] run request for unknown cron "${name}" — skipping`,
            )
            continue
        }

        await fireJob(ctx, job, lastFired, { reason: 'trigger' })
    }
}
