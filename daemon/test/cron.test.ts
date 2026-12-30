// #51: file-change cron shape — parsing (loadCronJobs → parseCronFrontmatter, private but exercised
// through the public loader) and the catch-up guard all need to keep every existing
// schedule-based cron parsing exactly as before while accepting the new `on: file-change` + `watch` shape. No sendMessage/session
// plumbing is touched here — see fileWatch.test.ts for the debounce/matching harness.
import { test, expect, beforeEach, afterEach } from 'bun:test'
import {
    mkdirSync,
    mkdtempSync,
    rmSync,
    writeFileSync,
    readdirSync,
    readFileSync,
    symlinkSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
    loadCronJobs,
    loadLastFired,
    normalizeLastFired,
    shouldCatchUp,
    shouldFire,
    shouldFireOnTick,
    missedTickSince,
    isBackingOff,
    classifyFailure,
    nextLastFired,
    agendaPending,
    backoffCooldownMs,
    retryCooldownMs,
    getIntervalMs,
    buildCronPrompt,
    lastReportLine,
    fireFileChangeCron,
    cronSeams,
    type FailureCause,
    type LastFiredEntry,
    type ScheduleCronJob,
} from '../src/daemon/cron.ts'
import { vaultPaths, type VaultContext } from '../src/lib/config.ts'

let cronsDir: string
let ctx: VaultContext

beforeEach(() => {
    cronsDir = mkdtempSync(join(tmpdir(), 'bismuth-cron-fixture-'))
    ctx = { cronsDir } as unknown as VaultContext
})

afterEach(() => {
    rmSync(cronsDir, { recursive: true, force: true })
})

function cronFile(name: string, fm: string, body = 'do the thing'): void {
    writeFileSync(join(cronsDir, `${name}.md`), `---\n${fm}\n---\n\n${body}\n`)
}

test('loadCronJobs parses an existing schedule cron exactly as before (no `on` key at all)', async () => {
    cronFile('dream', 'name: dream\nschedule: 0 * * * *\ntimeout: 1800')
    const jobs = await loadCronJobs(ctx)
    expect(jobs).toHaveLength(1)
    const job = jobs[0]!
    expect(job.on).toBe('schedule')
    expect(job).toMatchObject({
        name: 'dream',
        schedule: '0 * * * *',
        timeout: 1800,
        catchup: true,
        enabled: true,
    })
    if (job.on === 'schedule') {
        expect(job.cron).toEqual({
            minute: '0',
            hour: '*',
            dayOfMonth: '*',
            month: '*',
            dayOfWeek: '*',
        })
    }
})

test('loadCronJobs parses an `on: file-change` cron with a `watch` glob', async () => {
    cronFile(
        'inbox-triage',
        'name: inbox-triage\non: file-change\nwatch: inbox.md\nnotify: true',
    )
    const jobs = await loadCronJobs(ctx)
    expect(jobs).toHaveLength(1)
    const job = jobs[0]!
    expect(job.on).toBe('file-change')
    expect(job).toMatchObject({
        name: 'inbox-triage',
        watch: 'inbox.md',
        notify: true,
        catchup: false,
        enabled: true,
    })
    // No cron expression / schedule on a file-change job.
    expect((job as any).schedule).toBeUndefined()
    expect((job as any).cron).toBeUndefined()
})

test('loadCronJobs skips a file-change cron missing `watch` (invalid, like a missing schedule)', async () => {
    cronFile('broken', 'name: broken\non: file-change')
    const jobs = await loadCronJobs(ctx)
    expect(jobs).toHaveLength(0)
})

test('loadCronJobs still skips a cron with neither `on: file-change` nor a schedule', async () => {
    cronFile('empty', 'name: empty')
    const jobs = await loadCronJobs(ctx)
    expect(jobs).toHaveLength(0)
})

test('loadCronJobs treats an unrecognized `on` value as schedule-based (explicit opt-in only)', async () => {
    cronFile('weird', 'name: weird\non: something-else\nschedule: 0 0 * * *')
    const jobs = await loadCronJobs(ctx)
    expect(jobs).toHaveLength(1)
    expect(jobs[0]!.on).toBe('schedule')
})

test('shouldCatchUp always returns false for a file-change cron, regardless of lastFired history', async () => {
    cronFile('watcher', 'name: watcher\non: file-change\nwatch: notes/*.md')
    const [job] = await loadCronJobs(ctx)
    const lastFired: Record<string, LastFiredEntry> = {} // never fired — a schedule cron would catch up here
    expect(shouldCatchUp(job!, lastFired)).toBe(false)

    const longAgo: Record<string, LastFiredEntry> = {
        watcher: {
            timestamp: new Date(Date.now() - 365 * 24 * 3600_000).toISOString(),
            result: 'failed',
        },
    }
    expect(shouldCatchUp(job!, longAgo)).toBe(false)
})

test('shouldCatchUp is unaffected for schedule crons (still catches up when never fired)', async () => {
    cronFile('dream', 'name: dream\nschedule: 0 * * * *')
    const [job] = await loadCronJobs(ctx)
    expect(shouldCatchUp(job!, {})).toBe(true)
})

test('shouldFire is unaffected by the new shape for a normal schedule cron', async () => {
    cronFile('hourly', 'name: hourly\nschedule: 30 14 * * *')
    const [job] = await loadCronJobs(ctx)
    if (job!.on === 'schedule') {
        expect(shouldFire(job!.cron, new Date(2026, 0, 1, 14, 30))).toBe(true)
        expect(shouldFire(job!.cron, new Date(2026, 0, 1, 14, 31))).toBe(false)
    }
})

test('loadCronJobs parses `incremental: true` + `checkpointDir: memory` frontmatter', async () => {
    cronFile(
        'dream',
        'name: dream\nschedule: 0 * * * *\nincremental: true\ncheckpointDir: memory',
    )
    const jobs = await loadCronJobs(ctx)
    expect(jobs).toHaveLength(1)
    expect(jobs[0]).toMatchObject({
        incremental: true,
        checkpointDirs: ['memory'],
    })
})

test('loadCronJobs defaults incremental to false and checkpointDirs to the vault when absent (ordinary cron unaffected)', async () => {
    cronFile('hourly', 'name: hourly\nschedule: 0 * * * *')
    const jobs = await loadCronJobs(ctx)
    expect(jobs[0]).toMatchObject({ incremental: false })
    expect(jobs[0]!.checkpointDirs).toEqual(['vault'])
})

test('loadCronJobs treats any checkpointDir value other than "memory" as the vault default', async () => {
    cronFile(
        'weird',
        'name: weird\nschedule: 0 * * * *\nincremental: true\ncheckpointDir: vault',
    )
    const jobs = await loadCronJobs(ctx)
    expect(jobs[0]).toMatchObject({ incremental: true })
    expect(jobs[0]!.checkpointDirs).toEqual(['vault'])
})

// #followup-1 (daemon page fix): a display-named cron's file is keyed by its FILE slug —
// loadCronJobs must resolve `job.file` to that slug even though `name` is the display string —
// while `name` stays the human-readable frontmatter value untouched.
test('loadCronJobs keys a display-named cron by its file slug, not its display name', async () => {
    cronFile('answer-emails', 'name: "Answer Emails!"\nschedule: 0 9 * * *')
    const jobs = await loadCronJobs(ctx)
    expect(jobs).toHaveLength(1)
    expect(jobs[0]).toMatchObject({
        file: 'answer-emails',
        name: 'Answer Emails!',
    })
})

// Two overlapping fires of one job start it once: `fireJob` claims `runningJobs` before its first
// await, so the second of two concurrent `fireFileChangeCron` calls finds the job already running.
// The test goes through the incremental "no changes" skip (a root that is not a git repo has
// nothing to diff), which needs no Agent SDK session.
test('two overlapping fires claim the job once + the skip releases its claim', async () => {
    const vault = mkdtempSync(join(tmpdir(), 'bismuth-cron-vault-'))
    const root = join(vault, '.daemon')
    cronsDir = join(root, 'crons')
    mkdirSync(cronsDir, { recursive: true })
    try {
        const c = {
            root: vault,
            name: 'm',
            daemonDir: root,
            cronsDir,
            memoryDir: join(root, 'memory'),
            runningFile: join(root, 'running.json'),
            lastFiredFile: join(root, 'last-fired.json'),
            logsDir: join(root, 'logs'),
        } as unknown as VaultContext
        cronFile(
            'triage',
            'name: triage\non: file-change\nwatch: inbox.md\nincremental: true',
        )
        const [job] = await loadCronJobs(c)
        if (job?.on !== 'file-change') throw new Error('expected a file-change job')
        const skips = () =>
            readdirSync(join(root, 'logs'))
                .map(f => readFileSync(join(root, 'logs', f), 'utf8'))
                .join('')
                .split('skipped: no changes').length - 1
        await Promise.all([
            fireFileChangeCron(c, job, ['a.md']),
            fireFileChangeCron(c, job, ['b.md']),
        ])
        expect(skips()).toBe(1)
        await fireFileChangeCron(c, job, ['c.md'])
        expect(skips()).toBe(2)
    } finally {
        rmSync(vault, { recursive: true, force: true })
    }
})

// ── Retry backoff on consecutive failures ────────────────────────────────────
//
// Measured on the user's machine over 29 days: "dream" (schedule `0 * * * *`, 696 scheduled fires)
// actually fired 1,173 times, and "vault-review" (`0 */4 * * *`, 174 scheduled) fired 526 — 1.7x
// and 3.0x over-firing. 397 of those runs died on errors that were overwhelmingly environmental
// (207x ConnectionRefused, 113x "Connection closed mid-response", 65x FailedToOpenSocket, plus
// session-limit / 529 / ENOTFOUND): a laptop asleep or offline. The old cooldown retried EVERY
// non-success on max(5min, interval/12), so each retry inside the outage failed and re-armed the
// next one. These tests pin the fix: classify the cause, back off exponentially on the streak,
// and keep every legacy `.last-fired.json` behaving exactly as before.
//
// THE INVARIANT these tests exist to hold (a first attempt at the fix violated it, turning
// over-firing into UNDER-firing): backoff may only ever suppress the EXTRA catch-up retries layered
// on top of the schedule. A scheduled tick is the FLOOR — no cron may ever fire fewer times than
// its own cron expression would have fired it. See the parameterized replays at the bottom.

const MIN = 60_000
const HOURLY = '0 * * * *' // dream
const FOUR_HOURLY = '0 */4 * * *' // vault-review

/** Build the job the way the daemon does (through the real loader) so the tests exercise the same
 *  CronExpression → interval derivation production uses. `catchup` is written as real frontmatter
 *  because `catchup: false` is user-settable config, and it is exactly the shape the first attempt
 *  at this fix starved (no catch-up path exists to recover a suppressed scheduled tick). */
async function scheduleJob(
    name: string,
    schedule: string,
    catchup = true,
): Promise<ScheduleCronJob> {
    cronFile(
        name,
        `name: ${name}\nschedule: ${schedule}${catchup ? '' : '\ncatchup: false'}`,
    )
    const jobs = await loadCronJobs(ctx)
    const job = jobs.find(j => j.name === name)!
    if (job.on !== 'schedule') throw new Error('expected a schedule cron')
    if (job.catchup !== catchup)
        throw new Error('catchup frontmatter did not round-trip')
    return job
}

/** A lastFired map whose single entry sits `minutesAgo` in the past, relative to a fixed virtual
 *  clock — returned alongside that clock so assertions never race the real one. */
function firedAt(
    name: string,
    minutesAgo: number,
    entry: Omit<LastFiredEntry, 'timestamp'>,
) {
    const now = Date.UTC(2026, 0, 15, 12, 0, 0)
    return {
        now,
        lastFired: {
            [name]: {
                ...entry,
                timestamp: new Date(now - minutesAgo * MIN).toISOString(),
            },
        },
    }
}

test('classifyFailure tags every environment error observed in 29 days of real daemon logs', () => {
    const observed = [
        'Claude Code returned an error result: API Error: Unable to connect to API (ConnectionRefused)',
        'Claude Code returned an error result: API Error: Connection closed mid-response. The response above may be incomplete.',
        'Claude Code returned an error result: API Error: Unable to connect to API (FailedToOpenSocket)',
        "Claude Code returned an error result: You've hit your session limit · resets 11:40pm (America/Los_Angeles)",
        'Claude Code returned an error result: Request timed out',
        'Claude Code returned an error result: API Error: Unable to connect to API (ENOTFOUND)',
        'Claude Code returned an error result: API Error: 529 Overloaded. This is a server-side issue, usually temporary.',
    ]
    for (const msg of observed)
        expect(classifyFailure(new Error(msg))).toBe('environment')
    // Anything unrecognized stays in the cheaper-to-retry class rather than being silently starved.
    expect(
        classifyFailure(
            new Error("Cannot read properties of undefined (reading 'foo')"),
        ),
    ).toBe('job')
    expect(classifyFailure('Claude Code process exited with code 1')).toBe(
        'job',
    )
})

test('classifyFailure judges the DETAIL after "API Error:", not the envelope — permanent 4xx are NOT environment', () => {
    // The Agent SDK wraps EVERY provider failure as "…API Error: <detail>", so matching on the
    // envelope filed a malformed prompt and a bad API key as "environment" and handed them the
    // harshest ENVIRONMENT_BACKOFF_BIAS treatment. These are permanent, job-shaped, and have nothing
    // to do with the machine's connectivity.
    const permanent = [
        'Claude Code returned an error result: API Error: 400 invalid_request_error prompt too long',
        `Claude Code returned an error result: API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"prompt is too long: 234626 tokens > 200000 maximum"}}`,
        'Claude Code returned an error result: API Error: 401 authentication_error invalid x-api-key',
        `Claude Code returned an error result: API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}`,
        'Claude Code returned an error result: API Error: 403 permission_error',
        'Claude Code returned an error result: API Error: 404 not_found_error model not found',
    ]
    for (const msg of permanent)
        expect(classifyFailure(new Error(msg))).toBe('job')

    // ...while the genuinely transient statuses behind the same envelope still are environmental:
    // 429 is a rate limit, 5xx is the provider's own fault.
    const transient = [
        `Claude Code returned an error result: API Error: 429 {"type":"error","error":{"type":"rate_limit_error","message":"Number of request tokens has exceeded your per-minute rate limit"}}`,
        `Claude Code returned an error result: API Error: 500 {"type":"error","error":{"type":"api_error","message":"Internal server error"}}`,
        'Claude Code returned an error result: API Error: 503 service unavailable',
        'Claude Code returned an error result: API Error: 529 Overloaded',
    ]
    for (const msg of transient)
        expect(classifyFailure(new Error(msg))).toBe('environment')

    // The envelope on its own decides nothing either way.
    expect(
        classifyFailure(new Error('API Error: something we have never seen')),
    ).toBe('job')
})

test('a permanent request error reaches a LONG backoff by the honest route — the streak, not a misclassification', async () => {
    const job = await scheduleJob('dream', HOURLY)
    const interval = getIntervalMs(job.cron)
    // No 20-minute environment first retry: these are fixed by a HUMAN editing a key or a prompt,
    // and when they do we want the retry that notices to land at the base cooldown.
    expect(backoffCooldownMs(interval, 'job', 1)).toBe(
        retryCooldownMs(interval),
    )
    expect(backoffCooldownMs(interval, 'job', 1)).toBeLessThan(
        backoffCooldownMs(interval, 'environment', 1),
    )
    // ...but a cron that can NEVER succeed keeps failing, so the streak walks it to the ceiling in
    // four failures and it stops buying extra sessions altogether.
    expect(
        [1, 2, 3, 4, 5, 9].map(
            n => backoffCooldownMs(interval, 'job', n) / MIN,
        ),
    ).toEqual([5, 10, 20, 40, 60, 60])
})

test('an hourly cron that failed once on a transient network error is NOT eligible again after 5 minutes', async () => {
    const job = await scheduleJob('dream', HOURLY)
    const entry = nextLastFired(undefined, {
        result: 'failed',
        cause: 'environment',
    })
    expect(entry.cause).toBe('environment')
    expect(entry.consecutiveFailures).toBe(1)

    // 5 min was the OLD cooldown for an hourly job — exactly the point at which the storm restarted.
    const soon = firedAt('dream', 6, entry)
    expect(isBackingOff(job, soon.lastFired, soon.now)).toBe(true)
    expect(shouldCatchUp(job, soon.lastFired, soon.now)).toBe(false)

    // ...but it is not starved either: the first environment backoff is 20 min, well inside the hour.
    const later = firedAt('dream', 21, entry)
    expect(isBackingOff(job, later.lastFired, later.now)).toBe(false)
    expect(shouldCatchUp(job, later.lastFired, later.now)).toBe(true)
})

test('a weekly cron that failed once on a transient network error is retried 30 minutes later, not 56 hours later', async () => {
    const job = await scheduleJob('weekly-reflection', '0 7 * * 0')
    const week = getIntervalMs(job.cron)
    expect(week).toBe(7 * 24 * 3600_000)
    expect(backoffCooldownMs(week, 'environment', 1)).toBe(20 * MIN)
    const entry = nextLastFired(undefined, {
        result: 'failed',
        cause: 'environment',
    })
    expect(entry.consecutiveFailures).toBe(1)
    const later = firedAt('weekly-reflection', 30, entry)
    expect(isBackingOff(job, later.lastFired, later.now)).toBe(false)
    expect(shouldCatchUp(job, later.lastFired, later.now)).toBe(true)
})

test('consecutive transient failures produce a strictly increasing cooldown', () => {
    const daily = 24 * 3600_000
    const cooldowns = [1, 2, 3].map(n =>
        backoffCooldownMs(daily, 'environment', n),
    )
    for (let i = 1; i < cooldowns.length; i++)
        expect(cooldowns[i]!).toBeGreaterThan(cooldowns[i - 1]!)
    // An environment failure starts at an absolute 20 minutes, whatever the interval.
    expect(cooldowns).toEqual([20 * MIN, 40 * MIN, 80 * MIN])
    // Growth stops only at the doubling cap or the interval ceiling, never before: 20 min x 2^6.
    expect(backoffCooldownMs(daily, 'environment', 7)).toBe(20 * MIN * 64)
    expect(backoffCooldownMs(daily, 'environment', 100)).toBe(20 * MIN * 64)
    const fourHourly = 4 * 3600_000
    expect(backoffCooldownMs(fourHourly, 'environment', 5)).toBe(fourHourly)
    // Same growth for the other causes, starting at the interval-scaled base cooldown.
    const kills = [1, 2, 3, 4, 5].map(n =>
        backoffCooldownMs(daily, 'timeout', n),
    )
    for (let i = 1; i < kills.length; i++)
        expect(kills[i]!).toBeGreaterThan(kills[i - 1]!)
    expect(kills[0]).toBe(retryCooldownMs(daily))
})

test('the backoff cooldown is clamped to max(interval, 5min): the interval for real crons, the 5-minute floor for sub-floor ones', async () => {
    // Named for what it actually guarantees. The old title claimed the cooldown "never exceeds the
    // job's own interval" while its own last assertion showed a 5-minute cooldown on a 60-second
    // interval — 5x the interval. That false claim is precisely what made it look safe to gate the
    // SCHEDULED tick on this window too; see the invariant replays below.
    const dream = await scheduleJob('dream', HOURLY)
    const review = await scheduleJob('vault-review', FOUR_HOURLY)
    for (const cron of [dream.cron, review.cron]) {
        const interval = getIntervalMs(cron)
        // For any job whose interval is at least the 5-minute base — every real cron — the ceiling IS
        // the interval, so its catch-up settles at "at most one extra per schedule cycle".
        for (const n of [1, 2, 3, 5, 10, 1000]) {
            expect(
                backoffCooldownMs(interval, 'environment', n),
            ).toBeLessThanOrEqual(interval)
        }
        expect(backoffCooldownMs(interval, 'environment', 10)).toBe(interval)
    }

    // For a SUB-5-minute cron the ceiling is the 5-minute base instead, i.e. the cooldown EXCEEDS the
    // job's own interval (5x here) — clamping down to the interval would reintroduce the hot retry
    // loop that floor exists to prevent. This is safe only because the cooldown gates catch-up ALONE:
    // the schedule still fires such a cron every single minute (proved in the replays below).
    const everyMinute = 60_000
    expect(backoffCooldownMs(everyMinute, 'environment', 10)).toBe(
        retryCooldownMs(everyMinute),
    )
    expect(backoffCooldownMs(everyMinute, 'environment', 10)).toBe(
        5 * everyMinute,
    )
})

test('a single timeout/kill still retries far sooner than the next scheduled tick', async () => {
    const job = await scheduleJob('dream', HOURLY)
    const interval = getIntervalMs(job.cron)
    const entry = nextLastFired(undefined, {
        result: 'killed',
        cause: 'timeout',
    })
    expect(entry.consecutiveFailures).toBe(1)
    // The user's invariant: "if a process was killed, that means it didn't run."
    expect(backoffCooldownMs(interval, 'timeout', 1)).toBe(
        retryCooldownMs(interval),
    )
    expect(backoffCooldownMs(interval, 'timeout', 1)).toBeLessThan(interval)

    const at6 = firedAt('dream', 6, entry)
    expect(shouldCatchUp(job, at6.lastFired, at6.now)).toBe(true)
    // ...but consecutive kills still back off instead of hot-looping every 5 minutes.
    const streak4 = firedAt('dream', 6, {
        result: 'killed',
        cause: 'timeout',
        consecutiveFailures: 4,
    })
    expect(shouldCatchUp(job, streak4.lastFired, streak4.now)).toBe(false)
})

test('a success resets the consecutive-failure counter to zero', async () => {
    const job = await scheduleJob('dream', HOURLY)
    const failed = {
        timestamp: new Date().toISOString(),
        result: 'failed',
        cause: 'environment',
        consecutiveFailures: 4,
    } as LastFiredEntry

    const ok = nextLastFired(failed, { result: 'success' })
    expect(ok.consecutiveFailures ?? 0).toBe(0)
    expect(ok.cause).toBeUndefined()

    // Behavioral proof: the NEXT failure after that success starts the ramp over at 1, so a single
    // bad night can't leave the job permanently parked at the maximum backoff.
    const restarted = nextLastFired(ok, {
        result: 'failed',
        cause: 'environment',
    })
    expect(restarted.consecutiveFailures).toBe(1)

    // And a plain success is no longer treated as overdue-with-cooldown at all.
    const fresh = firedAt('dream', 6, { result: 'success' })
    expect(isBackingOff(job, fresh.lastFired, fresh.now)).toBe(false)
    expect(shouldCatchUp(job, fresh.lastFired, fresh.now)).toBe(false)
})

test('nextLastFired carries a streak across mixed failure kinds and leaves non-failures clean', () => {
    let entry = nextLastFired(undefined, {
        result: 'failed',
        cause: 'environment',
    })
    entry = nextLastFired(entry, { result: 'killed', cause: 'timeout' })
    entry = nextLastFired(entry, { result: 'failed', cause: 'job' })
    expect(entry.consecutiveFailures).toBe(3)
    expect(entry.cause).toBe('job')

    // A skip means the incremental gate ran fine — it breaks the streak and keeps its detail.
    const skipped = nextLastFired(entry, {
        result: 'skipped',
        detail: 'skipped: no changes since X',
    })
    expect(skipped.consecutiveFailures ?? 0).toBe(0)
    expect(skipped.detail).toBe('skipped: no changes since X')
})

// ── Legacy .last-fired.json compatibility ────────────────────────────────────

test('a legacy .last-fired.json (plain strings + objects with no new fields) loads unchanged', async () => {
    const legacy = normalizeLastFired({
        ancient: '2026-01-01T00:00:00.000Z', // the very first on-disk format
        dream: { timestamp: '2026-01-15T11:54:00.000Z', result: 'failed' },
        'vault-review': {
            timestamp: '2026-01-15T08:00:00.000Z',
            result: 'success',
        },
        'deleted-cron': {
            timestamp: '2025-11-02T03:00:00.000Z',
            result: 'killed',
        }, // no such .md any more
    })
    expect(Object.keys(legacy).sort()).toEqual([
        'ancient',
        'deleted-cron',
        'dream',
        'vault-review',
    ])
    expect(legacy['ancient']).toEqual({
        timestamp: '2026-01-01T00:00:00.000Z',
        result: 'success',
    })
    expect(legacy['dream']!.cause).toBeUndefined()
    expect(legacy['dream']!.consecutiveFailures).toBeUndefined()

    // ...and behaves EXACTLY as before the backoff existed: base cooldown, nothing more.
    const job = await scheduleJob('dream', HOURLY)
    const interval = getIntervalMs(job.cron)
    const before = firedAt('dream', 4, { result: 'failed' })
    const after = firedAt('dream', 6, { result: 'failed' })
    expect(retryCooldownMs(interval)).toBe(5 * MIN)
    expect(shouldCatchUp(job, before.lastFired, before.now)).toBe(false)
    expect(shouldCatchUp(job, after.lastFired, after.now)).toBe(true)
})

test('loadLastFired reads a real legacy file off disk and drops only garbage in the NEW fields', async () => {
    const lastFiredFile = join(cronsDir, '.last-fired.json')
    writeFileSync(
        lastFiredFile,
        JSON.stringify({
            ancient: '2026-01-01T00:00:00.000Z',
            dream: { timestamp: '2026-01-15T11:54:00.000Z', result: 'failed' },
            'bogus-cause': {
                timestamp: '2026-01-15T11:54:00.000Z',
                result: 'failed',
                cause: 'wat',
            },
            'bogus-streak': {
                timestamp: '2026-01-15T11:54:00.000Z',
                result: 'failed',
                consecutiveFailures: -3,
            },
            'from-the-future': {
                timestamp: '2026-01-15T11:54:00.000Z',
                result: 'failed',
                somethingNew: 7,
            },
        }),
    )
    const loaded = await loadLastFired({
        ...ctx,
        lastFiredFile,
    } as unknown as VaultContext)
    expect(loaded['ancient']).toEqual({
        timestamp: '2026-01-01T00:00:00.000Z',
        result: 'success',
    })
    expect(loaded['bogus-cause']!.cause).toBeUndefined()
    expect(loaded['bogus-streak']!.consecutiveFailures).toBeUndefined()
    // A field written by a NEWER daemon survives the round-trip instead of being stripped.
    expect(
        (loaded['from-the-future'] as unknown as Record<string, unknown>)[
            'somethingNew'
        ],
    ).toBe(7)
})

test('a garbage .last-fired.json value is inert — it must never CAUSE a fire', async () => {
    // Dropping an uninterpretable value looks conservative and is the opposite: shouldCatchUp opens
    // with `if (!last) return true` ("never fired ⇒ catch up"), so a deleted key turns a garbage byte
    // on disk into a real session. This is the contrast that makes it concrete:
    const job = await scheduleJob('dream', HOURLY)
    const notAtScheduledMinute = new Date(Date.UTC(2026, 0, 15, 12, 37, 0))
    expect(shouldFire(job.cron, notAtScheduledMinute)).toBe(false)
    expect(shouldFireOnTick(job, {}, notAtScheduledMinute)).toBe('catch-up') // what DROPPING the key does

    const lastFiredFile = join(cronsDir, '.last-fired.json')
    writeFileSync(
        lastFiredFile,
        JSON.stringify({
            dream: 12345, // a number
            'bool-cron': true, // a boolean
            'null-cron': null, // JSON null
            'array-cron': [1, 2], // an array (typeof "object", but not an entry)
        }),
    )
    const loaded = await loadLastFired({
        ...ctx,
        lastFiredFile,
    } as unknown as VaultContext)

    // Every key is RETAINED (not dropped) ...
    expect(Object.keys(loaded).sort()).toEqual([
        'array-cron',
        'bool-cron',
        'dream',
        'null-cron',
    ])
    // ... and retained inertly: no parseable timestamp ⇒ never overdue, never inside a backoff
    // window, so the schedule alone drives the job.
    expect(shouldCatchUp(job, loaded, notAtScheduledMinute.getTime())).toBe(
        false,
    )
    expect(isBackingOff(job, loaded, notAtScheduledMinute.getTime())).toBe(
        false,
    )
    expect(shouldFireOnTick(job, loaded, notAtScheduledMinute)).toBe(null)

    // ...and it does not SUPPRESS the schedule either: the cron still fires at its scheduled minute.
    expect(
        shouldFireOnTick(
            job,
            loaded,
            new Date(Date.UTC(2026, 0, 15, 13, 0, 0)),
        ),
    ).toBe('schedule')
})

test('an entry-shaped object with a NON-STRING timestamp is inert too', async () => {
    // The sibling test above covers values that aren't entry-shaped at all. This is the subtler
    // hole: a well-formed OBJECT whose `timestamp` is a number survives the spread, and unlike an
    // absent timestamp it does NOT produce NaN — `new Date(5)` is a valid 1970 date, so `elapsed`
    // comes out at ~56 years and the job reads as catastrophically overdue. Garbage on disk would
    // fire a real session exactly once, which is the failure mode INERT_ENTRY exists to prevent.
    const job = await scheduleJob('dream', HOURLY)
    const notAtScheduledMinute = new Date(Date.UTC(2026, 0, 15, 12, 37, 0))

    const lastFiredFile = join(cronsDir, '.last-fired.json')
    writeFileSync(
        lastFiredFile,
        JSON.stringify({
            dream: { timestamp: 5, result: 'success' }, // epoch-ms number, not a string
            'obj-cron': { timestamp: null, result: 'failed' }, // explicit null
            'nested-cron': { timestamp: { iso: '2026-01-15' } }, // an object
        }),
    )
    const loaded = await loadLastFired({
        ...ctx,
        lastFiredFile,
    } as unknown as VaultContext)

    expect(Object.keys(loaded).sort()).toEqual([
        'dream',
        'nested-cron',
        'obj-cron',
    ])
    expect(shouldCatchUp(job, loaded, notAtScheduledMinute.getTime())).toBe(
        false,
    )
    expect(shouldFireOnTick(job, loaded, notAtScheduledMinute)).toBe(null)
    // Still fires on schedule — inert must not mean suppressed.
    expect(
        shouldFireOnTick(
            job,
            loaded,
            new Date(Date.UTC(2026, 0, 15, 13, 0, 0)),
        ),
    ).toBe('schedule')

    // A STRING timestamp is of course still honored — this is the contrast that proves the guard
    // discriminates on type rather than just zeroing everything out.
    writeFileSync(
        lastFiredFile,
        JSON.stringify({
            dream: {
                timestamp: new Date(
                    Date.UTC(2026, 0, 15, 11, 0, 0),
                ).toISOString(),
                result: 'success',
            },
        }),
    )
    const real = await loadLastFired({
        ...ctx,
        lastFiredFile,
    } as unknown as VaultContext)
    expect(real.dream?.timestamp).toBe('2026-01-15T11:00:00.000Z')
})

// ── Replay of the measured outage ────────────────────────────────────────────

/**
 * Tick the scheduler's REAL decision path — `shouldFireOnTick`, the exact function
 * startCronScheduler calls per job — once per minute over an offline window, failing every attempt,
 * and count the sessions burned alongside what the bare cron expression alone would have fired.
 *
 * Driving the production function rather than re-implementing the tick is the point: the earlier
 * regression lived in the tick's own gating, which a hand-rolled simulation could reproduce OR miss
 * depending on how it was written. Anything added to that decision now shows up here.
 *
 * `mode: "legacy"` writes the pre-fix on-disk entry shape (no cause, no streak) and therefore
 * reproduces the old flat-cooldown behavior exactly — the storm baseline.
 */
function replayFailing(
    job: ScheduleCronJob,
    hours: number,
    mode: 'legacy' | 'classified',
    cause: 'environment' | 'job' = 'environment',
): { fires: number; scheduled: number } {
    const start = Date.UTC(2026, 0, 15, 0, 0, 0)
    let entry: LastFiredEntry | undefined
    let fires = 0
    let scheduled = 0
    for (let minute = 0; minute <= hours * 60; minute++) {
        const now = new Date(start + minute * MIN)
        // The floor we are measuring against: what this cron expression fires with no backoff, no
        // catch-up and no failures in the picture at all.
        if (shouldFire(job.cron, now)) scheduled++

        const lastFired: Record<string, LastFiredEntry> = entry
            ? { [job.name]: entry }
            : {}
        if (!shouldFireOnTick(job, lastFired, now)) continue
        fires++
        entry =
            mode === 'legacy'
                ? { timestamp: now.toISOString(), result: 'failed' }
                : nextLastFired(entry, { result: 'failed', cause }, now)
    }
    return { fires, scheduled }
}

/** Every shape the invariant has to hold for, including the sub-5-minute ones whose interval is
 *  SHORTER than the backoff floor and the slow ones where a single cycle spans days. */
const SHAPES: { name: string; schedule: string; hours: number }[] = [
    { name: 'every-minute', schedule: '* * * * *', hours: 4 },
    { name: 'every-2-minutes', schedule: '*/2 * * * *', hours: 4 },
    { name: 'every-5-minutes', schedule: '*/5 * * * *', hours: 4 },
    { name: 'every-30-minutes', schedule: '*/30 * * * *', hours: 4 },
    { name: 'hourly', schedule: HOURLY, hours: 24 },
    { name: 'four-hourly', schedule: FOUR_HOURLY, hours: 72 },
    { name: 'daily-3am', schedule: '0 3 * * *', hours: 24 * 14 },
]

test('INVARIANT replay: under a persistent failure, no shape fires fewer times than its bare schedule', async () => {
    // The acceptance bar. A first attempt at the backoff gated the scheduled tick as well as the
    // catch-up, and this exact replay measured the damage: every-minute 241 → 41 fires over 4h,
    // every-2-minutes 121 → 41, every-5-minutes 49 → 41. Backoff may throttle the EXTRA retries only.
    // (241/121/49 are this replay's own counts — it ticks both endpoints, so 4h is 241 minutes.)
    for (const shape of SHAPES) {
        const job = await scheduleJob(shape.name, shape.schedule)
        const { fires, scheduled } = replayFailing(
            job,
            shape.hours,
            'classified',
        )
        expect(scheduled).toBeGreaterThan(0) // the replay window actually covers the schedule
        expect({ shape: shape.name, ok: fires >= scheduled }).toEqual({
            shape: shape.name,
            ok: true,
        })
        // Sub-floor shapes are the ones that broke: their whole schedule must survive intact.
        if (shape.schedule === '* * * * *') expect(fires).toBe(241)
        if (shape.schedule === '*/2 * * * *') expect(fires).toBe(121)
        if (shape.schedule === '*/5 * * * *') expect(fires).toBe(49)
    }
})

test('INVARIANT replay with `catchup: false`: the schedule is served exactly, never throttled', async () => {
    // With catch-up disabled there is NO path that recovers a suppressed scheduled tick, so gating
    // the tick starved these outright (measured: hourly 14 fires vs 25 scheduled over 24h;
    // daily-3am 8 vs 14 over 14 days). `catchup` is real user-settable frontmatter (see scheduleJob),
    // so this is reachable config, not a hypothetical.
    for (const shape of SHAPES) {
        const job = await scheduleJob(
            `${shape.name}-nocatchup`,
            shape.schedule,
            false,
        )
        const { fires, scheduled } = replayFailing(
            job,
            shape.hours,
            'classified',
        )
        expect(scheduled).toBeGreaterThan(0)
        // Exactly equal, not merely >=: with catchup off, the schedule is the ONLY fire path, so any
        // deviation in either direction is a bug.
        expect({ shape: shape.name, fires }).toEqual({
            shape: shape.name,
            fires: scheduled,
        })
    }
})

test('INVARIANT stated structurally: when the schedule matches, the tick fires in EVERY backoff state', async () => {
    // The two replays above measure the invariant on seven shapes over one failure trajectory each.
    // This states the property itself — `shouldFire ⇒ shouldFireOnTick` — across the full cross
    // product of on-disk failure states, including a saturated 50-deep streak and the sub-5-minute
    // shapes whose cooldown EXCEEDS their own interval (the exact case that broke). A future gate
    // added ahead of the schedule fails this for every shape at once, not just an enumerated few.
    const states: Omit<LastFiredEntry, 'timestamp'>[] = []
    for (const result of ['failed', 'killed'] as const)
        for (const cause of ['environment', 'timeout', 'job', undefined] as (
            FailureCause | undefined
        )[])
            for (const consecutiveFailures of [1, 2, 5, 50, undefined])
                states.push({ result, cause, consecutiveFailures })

    const agos = [0, 1, 4, 6, 21, 61, 60 * 25] // inside the window, at its edge, and long past it
    let checked = 0
    for (const shape of SHAPES) {
        for (const catchup of [true, false]) {
            const job = await scheduleJob(
                `${shape.name}-prop-${catchup}`,
                shape.schedule,
                catchup,
            )
            // A minute this shape's expression actually matches, so the premise is never vacuous.
            const base = Date.UTC(2026, 0, 15, 0, 0, 0)
            let fireAt: Date | undefined
            for (let m = 0; m < 60 * 24 * 40 && !fireAt; m++) {
                const t = new Date(base + m * MIN)
                if (shouldFire(job.cron, t)) fireAt = t
            }
            expect(fireAt).toBeDefined()
            for (const state of states) {
                for (const minutesAgo of agos) {
                    const lastFired = {
                        [job.name]: {
                            ...state,
                            timestamp: new Date(
                                fireAt!.getTime() - minutesAgo * MIN,
                            ).toISOString(),
                        },
                    }
                    checked++
                    // Reported as an object so a failure names the exact shape/state rather than "false".
                    expect({
                        shape: shape.name,
                        catchup,
                        state,
                        minutesAgo,
                        fires: shouldFireOnTick(job, lastFired, fireAt!),
                    }).toEqual({
                        shape: shape.name,
                        catchup,
                        state,
                        minutesAgo,
                        fires: 'schedule',
                    })
                }
            }
        }
    }
    expect(checked).toBe(SHAPES.length * 2 * states.length * agos.length)
})

test('replay: an 8-hour offline window costs an hourly cron 10 attempts (9 scheduled + 1 retry), not 81', async () => {
    const dream = await scheduleJob('dream', HOURLY)
    // What the old code did: retry every 5 minutes for the whole outage — 81 sessions burned to serve
    // 9 scheduled fires, the mechanism behind the measured 1.7x over-firing.
    const legacy = replayFailing(dream, 8, 'legacy')
    expect(legacy).toEqual({ fires: 81, scheduled: 9 })

    const after = replayFailing(dream, 8, 'classified')
    expect(after).toEqual({ fires: 10, scheduled: 9 })
    // Named honestly: the suppression is of EXTRA retries. 72 of the old 81 attempts are gone; the
    // one surviving retry lands 20 minutes into the outage, so a one-off blip is still caught well
    // inside the hour rather than waiting for the next tick.
    expect(after.fires - after.scheduled).toBe(1)
})

test('replay: the number of EXTRA retries is a small constant — it does not grow with the outage', async () => {
    // The real shape of "backoff still works": because the cooldown doubles until it saturates the
    // ceiling, the extra attempts all happen during the ramp. A 60-day outage costs no more extra
    // sessions than an 8-hour one — which is what turns the measured 1.7x/3.0x into ~1.04x.
    const dream = await scheduleJob('dream', HOURLY)
    const review = await scheduleJob('vault-review', FOUR_HOURLY)
    // The environment ramp starts at an absolute 20 minutes, so a slower cron spends more doublings
    // reaching its ceiling: hourly 20 → 40 → 60 min (1 extra), 4-hourly 20 → 40 → 80 → 160 → 240 min
    // (3 extras). Either way the count is fixed by the ramp, not by the outage's length.
    for (const [job, perRamp] of [
        [dream, 1],
        [review, 3],
    ] as const) {
        const extras = [8, 24, 72, 24 * 14, 24 * 60].map(hours => {
            const { fires, scheduled } = replayFailing(job, hours, 'classified')
            expect(fires).toBeGreaterThanOrEqual(scheduled) // the invariant, at every duration
            return fires - scheduled
        })
        expect(extras).toEqual([perRamp, perRamp, perRamp, perRamp, perRamp])
        // The old path's extras grew without bound instead: 72 for 8h, 216 for 24h on the hourly cron.
        expect(replayFailing(job, 24, 'legacy').fires).toBeGreaterThan(
            replayFailing(job, 8, 'legacy').fires * 2,
        )
    }

    // A permanently broken job (a 400 that will never succeed) pays a slightly longer ramp because its
    // ramp starts at the 5-minute base — 3 extra sessions — and then also stops, for good.
    const permanentExtras = [8, 24, 72, 24 * 14].map(hours => {
        const { fires, scheduled } = replayFailing(
            dream,
            hours,
            'classified',
            'job',
        )
        expect(fires).toBeGreaterThanOrEqual(scheduled)
        return fires - scheduled
    })
    expect(permanentExtras).toEqual([3, 3, 3, 3])
})

// ── The memory instruction the DAEMON appends to every cron prompt ──────────────────────────────
//
// Bug (observed 2026-08-06, a real vault): a cron run left two plain, frontmatter-less markdown
// files in `<vault>/memory/` instead of the memory graph at `<vault>/.daemon/memory`. A cron session
// runs with cwd = the VAULT ROOT, so an agent told to record something in memory, given no location,
// resolved a path against cwd.
//
// The prompt-side fix (defaultCrons.ts's vault-review) cannot close this on its own: `seeds.ts`
// deliberately never refreshes a cron file the user has edited, so a template change reaches stock
// vaults and NO others — every hand-edited or user-authored cron stays uninformed. These tests pin
// the runtime-side guarantee instead: the instruction is appended by `buildCronPrompt`, so it is
// present no matter what a cron's body says or who wrote it.
test('buildCronPrompt appends the memory location to a cron whose body never mentions memory', () => {
    const p = buildCronPrompt({
        jobName: 'whatever',
        body: 'Do a thing.',
        memoryDir: '/vault/.daemon/memory',
        notify: false,
    })
    expect(p).toContain('Do a thing.')
    expect(p).toContain('/vault/.daemon/memory')
    expect(p).toContain('$BISMUTH_MEMORY_DIR')
    expect(p).toContain('Write memory notes ONLY through the `remember` tool')
    expect(p).toContain('never at a path relative to your cwd')
})

// The half that matters when session.ts's mcpBin() gate omits the MCP block entirely: with no
// `remember` tool, naming the directory alone would tell the model exactly where to aim a Write.
// "No tool ⇒ write nothing" is the only safe instruction, so it must survive every edit here.
test('buildCronPrompt tells a tool-less session to write nothing rather than improvise a location', () => {
    const p = buildCronPrompt({
        jobName: 'j',
        body: 'b',
        memoryDir: '/v/.daemon/memory',
        notify: false,
    })
    expect(p).toContain('If `remember` is not among your available tools')
    expect(p).toContain('Do not improvise a location')
    expect(p).toContain('write nothing')
})

// Per-vault, never process-global: ONE runtime multiplexes every enabled vault, so two vaults'
// prompts must name their own brains. A hardcoded path passes the tests above and fails this one.
test("buildCronPrompt names the firing vault's own memory dir", () => {
    const a = buildCronPrompt({
        jobName: 'j',
        body: 'b',
        memoryDir: '/vault-a/.daemon/memory',
        notify: false,
    })
    const b = buildCronPrompt({
        jobName: 'j',
        body: 'b',
        memoryDir: '/vault-b/.daemon/memory',
        notify: false,
    })
    expect(a).toContain('/vault-a/.daemon/memory')
    expect(a).not.toContain('/vault-b/.daemon/memory')
    expect(b).toContain('/vault-b/.daemon/memory')
})

// CRON_RESULT_INSTRUCTION's own text claims "This must be the last thing you print", which is only
// true if nothing is appended after it. The memory block must therefore precede it — and the notify
// block, which asks for a line "just before the [CRON_RESULT:...] marker", must follow it.
test('buildCronPrompt orders the appended blocks so the result marker stays last', () => {
    const p = buildCronPrompt({
        jobName: 'j',
        body: 'b',
        memoryDir: '/v/.daemon/memory',
        notify: true,
    })
    const memory = p.indexOf('where your memory lives')
    const result = p.indexOf('[CRON_RESULT:SUCCESS]')
    const notify = p.indexOf('[NOTIFY:')
    expect(memory).toBeGreaterThan(-1)
    expect(result).toBeGreaterThan(memory)
    expect(notify).toBeGreaterThan(result)
})

test('buildCronPrompt omits the notify block when the cron has notifications off', () => {
    const p = buildCronPrompt({
        jobName: 'j',
        body: 'b',
        memoryDir: '/v/.daemon/memory',
        notify: false,
    })
    expect(p).not.toContain('[NOTIFY:')
    // ...while everything unconditional still holds.
    expect(p).toContain('[CRON_RESULT:SUCCESS]')
    expect(p).toContain('/v/.daemon/memory')
})

test('buildCronPrompt keeps the file-change trigger context, and still appends the memory block', () => {
    const p = buildCronPrompt({
        jobName: 'j',
        body: 'b',
        memoryDir: '/v/.daemon/memory',
        notify: false,
        triggerContext: 'notes/inbox.md',
    })
    expect(p).toContain('Triggered by change to: notes/inbox.md')
    expect(p).toContain('/v/.daemon/memory')
})

// ── checkpointDirs, report line, page notifications ───────────────────────────

test('checkpointDirs: comma list parses; legacy checkpointDir maps to [that]; neither -> [vault]', async () => {
    cronFile(
        'a',
        'name: a\nschedule: 0 * * * *\nincremental: true\ncheckpointDirs: vault, memory',
    )
    cronFile(
        'b',
        'name: b\nschedule: 0 * * * *\nincremental: true\ncheckpointDir: memory',
    )
    cronFile('c', 'name: c\nschedule: 0 * * * *\nincremental: true')
    cronFile(
        'd',
        'name: d\nschedule: 0 * * * *\nincremental: true\ncheckpointDirs: memory, bogus, memory',
    )
    const jobs = Object.fromEntries(
        (await loadCronJobs(ctx)).map(j => [j.file, j]),
    )
    expect(jobs.a!.checkpointDirs).toEqual(['vault', 'memory'])
    expect(jobs.b!.checkpointDirs).toEqual(['memory'])
    expect(jobs.c!.checkpointDirs).toEqual(['vault'])
    expect(jobs.d!.checkpointDirs).toEqual(['memory'])
})

test('lastReportLine: last non-empty line, trimmed, capped, ignoring the CRON_RESULT marker', () => {
    expect(
        lastReportLine(
            'work\n\n  vault=3 memory=1  \n[CRON_RESULT: success]\n',
        ),
    ).toBe('vault=3 memory=1')
    expect(lastReportLine('')).toBeUndefined()
    expect(lastReportLine('x'.repeat(500))!.length).toBe(300)
})

test('lastReportLine: prefers the key=value report line over prose printed after it', () => {
    const out = [
        'Fixed two hubs.',
        'vault=5 memory=1 transcripts=0 notes=143 size=548KB agenda=2/26',
        '',
        '- **Transcripts:** no `auto-*` notes were present.',
        '[CRON_RESULT:SUCCESS]',
    ].join('\n')
    expect(lastReportLine(out)).toBe(
        'vault=5 memory=1 transcripts=0 notes=143 size=548KB agenda=2/26',
    )
    expect(lastReportLine('`vault=1 memory=2 agenda=0/0`\nbye')).toBe(
        'vault=1 memory=2 agenda=0/0',
    )
    expect(lastReportLine('a=1 b=2\nbye')).toBe('bye')
})

test('agendaPending: runs while the agenda has items and differs from the last session start', () => {
    expect(agendaPending(null, undefined)).toBe(false)
    expect(agendaPending(null, 'k1')).toBe(false)
    expect(agendaPending('k1', undefined)).toBe(true)
    expect(agendaPending('k2', 'k1')).toBe(true)
    expect(agendaPending('k1', 'k1')).toBe(false)
})

test('nextLastFired: a session records its agenda key, a skip carries it, null clears it', () => {
    const ran = nextLastFired(undefined, { result: 'success', agenda: 'k1' })
    expect(ran.agenda).toBe('k1')
    const skipped = nextLastFired(ran, { result: 'skipped', detail: 'skipped: x' })
    expect(skipped.agenda).toBe('k1')
    const failed = nextLastFired(skipped, { result: 'failed', cause: 'job', agenda: 'k2' })
    expect(failed.agenda).toBe('k2')
    expect(nextLastFired(failed, { result: 'success', agenda: null }).agenda).toBeUndefined()
})

test('nextLastFired: an environment failure keeps the previous agenda pending; a job failure or success records the new one', () => {
    const prev = { timestamp: '2026-11-27T00:00:00.000Z', result: 'success' as const, agenda: 'A' }
    const env = nextLastFired(prev, { result: 'failed', cause: 'environment', agenda: 'B' })
    expect(env.agenda).toBe('A')
    expect(agendaPending('B', env.agenda)).toBe(true)
    const job = nextLastFired(prev, { result: 'failed', cause: 'job', agenda: 'B' })
    expect(job.agenda).toBe('B')
    expect(agendaPending('B', job.agenda)).toBe(false)
    const ok = nextLastFired(prev, { result: 'success', agenda: 'B' })
    expect(ok.agenda).toBe('B')
})

test('loadCronJobs reads a `tier` key as a trimmed string, and an absent one stays undefined', async () => {
    cronFile('tiered', 'name: tiered\nschedule: 0 * * * *\ntier:   balanced  ')
    cronFile('plain', 'name: plain\nschedule: 0 * * * *')
    const jobs = await loadCronJobs(ctx)
    expect(jobs.find(j => j.file === 'tiered')!.tier).toBe('balanced')
    expect(jobs.find(j => j.file === 'plain')!.tier).toBeUndefined()
})

// ── A missed tick after a late run ───────────────────────────────────────────

const WEEKLY_SUNDAY_7 = '0 7 * * 0'
// Local time throughout: shouldFire reads local fields. 2026-10-20 is a Tuesday.
const TUE_2337 = new Date(2026, 9, 20, 23, 37, 58)
const SAT_1308 = new Date(2026, 9, 24, 13, 8, 0)
const SUN_1308 = new Date(2026, 9, 25, 13, 8, 0)

const succeededAt = (name: string, at: Date): Record<string, LastFiredEntry> => ({
    [name]: { timestamp: at.toISOString(), result: 'success' },
})

test('a weekly cron whose Sunday tick passed after a late Tuesday run catches up on wake', async () => {
    const job = await scheduleJob('weekly-reflection', WEEKLY_SUNDAY_7)
    const last = succeededAt(job.name, TUE_2337)
    expect(shouldCatchUp(job, last, SUN_1308.getTime())).toBe(true)
    expect(shouldCatchUp(job, last, SAT_1308.getTime())).toBe(false)
})

test('a daily cron that already ran today is not caught up later that day', async () => {
    const job = await scheduleJob('daily-digest', '0 3 * * *')
    const last = succeededAt(job.name, new Date(2026, 9, 20, 3, 1, 0))
    expect(shouldCatchUp(job, last, new Date(2026, 9, 20, 23, 0, 0).getTime())).toBe(false)
})

test('missedTickSince excludes the last run minute and the current minute', async () => {
    const job = await scheduleJob('weekly-edge', WEEKLY_SUNDAY_7)
    const tick = new Date(2026, 9, 25, 7, 0, 0)
    // A run that finished inside the tick minute already covered it.
    expect(missedTickSince(job.cron, tick.getTime() + 30_000, tick.getTime() + 10 * MIN)).toBe(false)
    // The tick is the current minute: shouldFire owns it, not catch-up.
    expect(missedTickSince(job.cron, TUE_2337.getTime(), tick.getTime() + 30_000)).toBe(false)
    // One minute later it has passed unfired.
    expect(missedTickSince(job.cron, TUE_2337.getTime(), tick.getTime() + 60_000)).toBe(true)
})

test('the tick names a catch-up fire as catch-up and a matching minute as schedule', async () => {
    const job = await scheduleJob('weekly-reason', WEEKLY_SUNDAY_7)
    const last = succeededAt(job.name, TUE_2337)
    expect(shouldFireOnTick(job, last, SUN_1308)).toBe('catch-up')
    expect(shouldFireOnTick(job, last, new Date(2026, 9, 25, 7, 0, 0))).toBe('schedule')
    expect(shouldFireOnTick(job, last, SAT_1308)).toBe(null)
})

// ── a cron added from a template waits for its first scheduled time ──────────

async function addedJob(schedule: string, added: Date) {
    cronFile('tpl', `name: tpl\nschedule: ${schedule}\nadded: ${added.toISOString()}`)
    const [job] = await loadCronJobs(ctx)
    return job!
}

test('a template cron added on a Wednesday does not fire before Sunday 18:00, fires then, and catches up after a sleep', async () => {
    const job = await addedJob('0 18 * * 0', new Date(2026, 11, 16, 12, 0))
    expect(shouldCatchUp(job, {}, new Date(2026, 11, 16, 12, 1).getTime())).toBe(false)
    expect(shouldCatchUp(job, {}, new Date(2026, 11, 20, 17, 59).getTime())).toBe(false)
    if (job.on === 'schedule') expect(shouldFire(job.cron, new Date(2026, 11, 20, 18, 0))).toBe(true)
    // the machine slept through Sunday 18:00: overdue by Monday
    expect(shouldCatchUp(job, {}, new Date(2026, 11, 21, 9, 0).getTime())).toBe(true)
})

test('a monthly template cron waits for the 1st and catches up after it', async () => {
    const job = await addedJob('0 9 1 * *', new Date(2026, 11, 16, 12, 0))
    expect(shouldCatchUp(job, {}, new Date(2026, 11, 31, 23, 0).getTime())).toBe(false)
    expect(shouldCatchUp(job, {}, new Date(2027, 0, 1, 10, 0).getTime())).toBe(true)
})

test('an unreadable added value is absent, so a never-run cron is overdue as before', async () => {
    cronFile('tpl', 'name: tpl\nschedule: 0 18 * * 0\nadded: soon')
    const [job] = await loadCronJobs(ctx)
    expect(shouldCatchUp(job!, {}, new Date(2026, 11, 16, 12, 1).getTime())).toBe(true)
})

test('a last run still decides catch-up when the cron carries added', async () => {
    const job = await addedJob('0 18 * * 0', new Date(2026, 11, 1, 12, 0))
    const last = { tpl: { timestamp: new Date(2026, 11, 6, 18, 0).toISOString(), result: 'success' } } as never
    expect(shouldCatchUp(job, last, new Date(2026, 11, 14, 10, 0).getTime())).toBe(true)
})

// ── missed means a scheduled minute passed, however long ago the last run was ──

test('a weekday-hours cron is not caught up through the night or the weekend', async () => {
    const job = await scheduleJob('work', '*/30 9-17 * * 1-5')
    const friday = succeededAt(job.name, new Date(2026, 9, 23, 17, 30, 40))
    for (const now of [new Date(2026, 9, 24, 3, 0), new Date(2026, 9, 26, 8, 59)])
        expect(shouldCatchUp(job, friday, now.getTime())).toBe(false)
    expect(shouldCatchUp(job, friday, new Date(2026, 9, 26, 9, 5).getTime())).toBe(true)
})

test('a yearly cron is not caught up weeks after it ran, and is once its date passes unfired', async () => {
    const job = await scheduleJob('yearly', '0 0 1 1 *')
    const ran = succeededAt(job.name, new Date(2026, 0, 1, 0, 0, 30))
    expect(shouldCatchUp(job, ran, new Date(2026, 1, 5, 12, 0).getTime())).toBe(false)
    expect(shouldCatchUp(job, ran, new Date(2027, 0, 1, 10, 0).getTime())).toBe(true)

    const march = await scheduleJob('march', '0 9 15 3 *')
    const spring = succeededAt(march.name, new Date(2026, 2, 15, 9, 0, 30))
    expect(shouldCatchUp(march, spring, new Date(2026, 3, 20, 12, 0).getTime())).toBe(false)
})

test('a template cron for a yearly date added weeks ago waits for that date', async () => {
    const job = await addedJob('0 0 1 1 *', new Date(2026, 0, 2, 12, 0))
    expect(shouldCatchUp(job, {}, new Date(2026, 2, 20, 12, 0).getTime())).toBe(false)
})

test('a 29 February cron is found missed across the four years between its dates', async () => {
    const job = await scheduleJob('leap', '0 0 29 2 *')
    const ran = succeededAt(job.name, new Date(2028, 1, 29, 0, 0, 30))
    expect(shouldCatchUp(job, ran, new Date(2031, 11, 31).getTime())).toBe(false)
    expect(shouldCatchUp(job, ran, new Date(2032, 2, 1).getTime())).toBe(true)
})

test('a file change fires nothing on a device that is not the owner', async () => {
    cronFile('watch', 'on: file-change\nwatch: a.md')
    const [job] = await loadCronJobs(ctx)
    const vault = vaultPaths(cronsDir)
    const real = { ...cronSeams }
    let sent = 0
    cronSeams.owner = async () => false
    cronSeams.send = (async () => {
        sent++
        return { result: '[CRON_RESULT:SUCCESS]', sessionId: 's' }
    }) as typeof cronSeams.send
    try {
        if (job?.on === 'file-change') await fireFileChangeCron(vault, job, ['a.md'])
        await new Promise(r => setTimeout(r, 300))
        expect(sent).toBe(0)
        expect(await loadLastFired(vault)).toEqual({})
    } finally {
        Object.assign(cronSeams, real)
    }
})

test('a cron that is a link to a hidden note is passed by, said once, and the others run', async () => {
    const root = mkdtempSync(join(tmpdir(), 'bismuth-cron-linked-'))
    const crons = join(root, '.daemon', 'crons')
    mkdirSync(crons, { recursive: true })
    writeFileSync(join(root, 'zebra.md'), '---\nvisibility: hidden\nschedule: 0 * * * *\n---\n\nsecret words\n')
    writeFileSync(join(root, 'open.md'), '---\nschedule: 0 * * * *\n---\n\nopen words\n')
    writeFileSync(join(crons, 'good.md'), '---\nschedule: 0 * * * *\n---\n\ndo it\n')
    symlinkSync(join(root, 'zebra.md'), join(crons, 'bad.md'))
    // a link to a note anyone may read stays a cron
    symlinkSync(join(root, 'open.md'), join(crons, 'fine.md'))
    const said: string[] = []
    const warn = console.warn
    console.warn = (...args: unknown[]) => void said.push(args.join(' '))
    try {
        const linked = { root, cronsDir: crons, name: 'v' } as unknown as VaultContext
        for (let i = 0; i < 2; i++)
            expect((await loadCronJobs(linked)).map(j => j.file).sort()).toEqual(['fine', 'good'])
        expect(said).toEqual(['[cron:v] .daemon/crons/bad.md is a link to a hidden file and is passed by'])
    } finally {
        console.warn = warn
        rmSync(root, { recursive: true, force: true })
    }
})
