/**
 * core/src/appErrors.ts — the log of every error the app hit.
 *
 * The window reports every uncaught error and unhandled promise rejection, and every error it
 * caught and showed or swallowed (a failed preview, a failure toast), to `POST /app-errors`
 * (app/src/errorReport.ts, app/src/recordError.ts). Core adds every request it answered with a
 * 5xx (`server.ts`). Each lands as one JSON line in `~/.bismuth/logs/app-errors.jsonl`. The log is
 * machine-wide, so each entry names the vault its window had open, and each names the build that hit
 * it (appBuild.ts), so an error from a build older than its fix reads as fixed. `bismuth errors` reads it,
 * which is how a person or an agent finds out what broke.
 *
 * Appending a whole line per entry keeps concurrent windows from corrupting each other. Once the
 * file passes `MAX_BYTES` it is rewritten with its newest lines, at most `KEEP_ENTRIES` and no more
 * than fit in half of `MAX_BYTES`, so a window that throws in a loop cannot fill the disk. The reader never throws: a missing file or a malformed
 * line degrades to fewer entries.
 *
 * An entry of a vault that hides something goes to `app-errors-hidden.jsonl`, which no agent's shell reads. One that neither
 * names nor quotes a hidden note then moves to the open log (oldCopies/errors.ts). The reader reads both.
 */
import {
    appendFileSync,
    existsSync,
    mkdirSync,
    readFileSync,
    statSync,
    writeFileSync,
} from 'node:fs'
import { writeFileAtomicSync } from './atomicWrite'
import { dirname } from 'node:path'
import { withoutSignatures } from './urlSignature'
import { bismuthHome } from './bismuthHome'
import { appBuild, type AppBuild } from './appBuild'
import { hiddenErrorsPath } from './oldCopies/places'
import { hidesSomething } from './oldCopies/known'
import { FEEDBACK_ERROR_LIMITS, type FeedbackError } from './feedbackContract'

/** `error` / `rejection`: thrown and nothing caught. `caught`: the app caught it and showed or
 *  swallowed it. `server`: core answered a request with a 5xx. */
export type AppErrorKind = 'error' | 'rejection' | 'caught' | 'server'

/** The kinds a window may report; `server` is core's own. */
const REPORTABLE: AppErrorKind[] = ['error', 'rejection', 'caught']

export type AppErrorEntry = {
    ts: string
    kind: AppErrorKind
    message: string
    stack?: string
    /** `file:line:col` of the throw, when the browser reported one. */
    source?: string
    /** What was happening, for a caught or server error: `preview: image`, `POST /file`. */
    where?: string
    /** The vault the reporting window had open. */
    vault?: string
    /** The build that hit it (appBuild.ts). An entry logged before builds were stamped has none. */
    build?: AppBuild
}

const MAX_MESSAGE = 2_000
const MAX_STACK = 8_000
const MAX_SOURCE = 500
const MAX_WHERE = 200
export const MAX_BYTES = 512 * 1024
export const KEEP_ENTRIES = 500

export function appErrorsPath(): string {
    return bismuthHome('logs', 'app-errors.jsonl')
}

const clip = (s: string, n: number) => {
    const t = withoutSignatures(s)
    return t.length > n ? t.slice(0, n) + '…' : t
}
/** Like `clip`, but the result, ellipsis included, is at most `n` long (a limit the relay checks). */
const fit = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

/** Validate a report body from the window; null when it is not a report. */
export function parseAppErrorReport(
    body: unknown,
): Omit<AppErrorEntry, 'ts' | 'vault'> | null {
    if (typeof body !== 'object' || body === null) return null
    const b = body as Record<string, unknown>
    if (!REPORTABLE.includes(b.kind as AppErrorKind)) return null
    if (typeof b.message !== 'string' || !b.message.trim()) return null
    const out: Omit<AppErrorEntry, 'ts' | 'vault'> = {
        kind: b.kind as AppErrorKind,
        message: clip(b.message, MAX_MESSAGE),
    }
    if (typeof b.stack === 'string' && b.stack.trim())
        out.stack = clip(b.stack, MAX_STACK)
    if (typeof b.source === 'string' && b.source.trim())
        out.source = clip(b.source, MAX_SOURCE)
    if (typeof b.where === 'string' && b.where.trim())
        out.where = clip(b.where, MAX_WHERE)
    return out
}

/** Append one entry, trimming the file to its newest entries once it grows past `MAX_BYTES`.
 *  `now` and `file` are injectable for tests. */
export function recordAppError(
    report: Omit<AppErrorEntry, 'ts'>,
    now: Date = new Date(),
    file: string = report.vault && hidesSomething(report.vault) ? hiddenErrorsPath() : appErrorsPath(),
): AppErrorEntry {
    const entry: AppErrorEntry = { ts: now.toISOString(), ...report }
    if (!entry.vault) delete entry.vault
    if (!entry.build) entry.build = appBuild()
    mkdirSync(dirname(file), { recursive: true })
    appendFileSync(file, JSON.stringify(entry) + '\n')
    let size = 0
    try {
        size = statSync(file).size
    } catch {}
    if (size > MAX_BYTES) {
        const lines = readFileSync(file, 'utf8')
            .split('\n')
            .filter(l => l.trim())
            .slice(-KEEP_ENTRIES)
        // Newest first, keep what fits in half the cap, so the next appends do not trim again.
        let bytes = 0
        let from = lines.length
        while (from > 0 && bytes + Buffer.byteLength(lines[from - 1]!) + 1 <= MAX_BYTES / 2) {
            from--
            bytes += Buffer.byteLength(lines[from]!) + 1
        }
        writeFileSync(file, lines.slice(from).join('\n') + '\n')
    }
    return entry
}

/** Record a request core answered with a 5xx. Never throws: logging a failure must not turn
 *  into a second one. `file` is injectable for tests. */
export function recordServerError(
    where: string,
    message: string,
    opts: { stack?: string; vault?: string } = {},
    file?: string,
): void {
    try {
        const report: Omit<AppErrorEntry, 'ts'> = {
            kind: 'server',
            message: clip(message.trim() || 'server error', MAX_MESSAGE),
            where: clip(where, MAX_WHERE),
        }
        if (opts.stack) report.stack = clip(opts.stack, MAX_STACK)
        if (opts.vault) report.vault = opts.vault
        recordAppError(report, new Date(), file)
    } catch {}
}

const textIn = (file: string): string => {
    try {
        return readFileSync(file, 'utf8')
    } catch {
        return ''
    }
}

/** Both logs as one text. A line that is being moved is in both, and counts once. */
function bothLogs(): string {
    const open = textIn(appErrorsPath())
    const lines = new Set(open.split('\n'))
    return [open, ...textIn(hiddenErrorsPath()).split('\n').filter(l => !lines.has(l))].join('\n')
}

/** Take whole lines out of a log and add them to another one, or to none. They are in the other before they leave. */
export function moveErrorLines(from: string, to: string | null, lines: Set<string>): void {
    if (lines.size === 0) return
    const all = textIn(from).split('\n').filter(Boolean)
    const moved = all.filter(l => lines.has(l))
    if (moved.length === 0) return
    if (to) {
        mkdirSync(dirname(to), { recursive: true })
        appendFileSync(to, `${moved.join('\n')}\n`)
    }
    const left = textIn(from).split('\n').filter(l => l && !lines.has(l))
    writeFileAtomicSync(from, left.length > 0 ? `${left.join('\n')}\n` : '')
}

/** Every entry, oldest first. `since` (an ISO instant) keeps only later entries; `vault` keeps
 *  only that vault's; `limit` keeps the newest `limit`. */
export function readAppErrors(
    opts: { since?: string; vault?: string; limit?: number } = {},
    file?: string,
): AppErrorEntry[] {
    const text = file ? textIn(file) : bothLogs()
    const floor = opts.since ? Date.parse(opts.since) : NaN
    const out: AppErrorEntry[] = []
    for (const line of text.split('\n')) {
        if (!line.trim()) continue
        let e: unknown
        try {
            e = JSON.parse(line)
        } catch {
            continue
        }
        if (typeof e !== 'object' || e === null) continue
        const entry = e as AppErrorEntry
        if (typeof entry.ts !== 'string' || typeof entry.message !== 'string')
            continue
        if (!Number.isNaN(floor) && !(Date.parse(entry.ts) > floor)) continue
        if (opts.vault && entry.vault !== opts.vault) continue
        out.push(entry)
    }
    if (!file) out.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0))
    return opts.limit && opts.limit > 0 ? out.slice(-opts.limit) : out
}

/** Empty the log; returns how many entries it held. */
export function clearAppErrors(file?: string): number {
    const n = readAppErrors({}, file).length
    for (const f of file ? [file] : [appErrorsPath(), hiddenErrorsPath()].filter(p => existsSync(p)))
        try {
            writeFileSync(f, '')
        } catch {}
    return n
}

/** The newest saved errors as a feedback report attaches them (feedbackContract.ts): at most
 *  `FEEDBACK_ERROR_LIMITS.count`, newest first, with no vault (a folder path names the person's
 *  files) and each field clipped to the relay's limits. The feedback page shows exactly this list
 *  before the person ticks it on, so what they read is what is sent. `file` is the test seam. */
export function feedbackErrors(file?: string): FeedbackError[] {
    const L = FEEDBACK_ERROR_LIMITS
    return readAppErrors({ limit: L.count }, file)
        .reverse()
        .map(e => {
            const out: FeedbackError = {
                ts: e.ts,
                kind: e.kind,
                message: fit(e.message, L.message),
            }
            if (e.stack) out.stack = fit(e.stack, L.stack)
            if (e.source) out.source = fit(e.source, L.source)
            if (e.where) out.where = fit(e.where, L.where)
            if (e.build?.version) {
                out.build = { version: e.build.version.slice(0, L.field) }
                if (e.build.sha) out.build.sha = e.build.sha.slice(0, L.field)
                if (e.build.builtAt) out.build.builtAt = e.build.builtAt.slice(0, L.field)
            }
            return out
        })
}
