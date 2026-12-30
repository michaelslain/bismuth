import { homedir } from 'node:os'
import { join } from 'node:path'
import { readdir, readFile } from 'node:fs/promises'
import { readPlainSync } from '@bismuth/memory'
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process'
import { closeSync, existsSync, lstatSync, rmSync } from 'node:fs'
import { writeTrigger } from '../../../core/src/writeTrigger.ts'
import { isDaemonFolder, openLogHere } from '../../../core/src/daemonFolders.ts'
import { processStart } from '../../../core/src/processStart.ts'
import { parseFrontmatter, frontmatterValue } from '../lib/frontmatter'
import { isOwner } from '../lib/owner'
import { pidAlive, readDaemonPid } from '../lib/platform'
import { consumeTrigger, listTriggers } from '../lib/drainTriggers'
import { logActivity, type ActivityEvent } from '../lib/activityLog'
import { inOwnFolder, isOwnFolder, writeOwn } from '../lib/ownFolder'
import { putBackProcesses, readPutBack } from './leftovers'
import { noteBackground } from './commandOrigin'
import { forgetStarted, isStarted, noteStarted } from '../lib/startedProcesses'
import {
    RESTART_BACKOFF_RESET_MS,
    RESTART_BACKOFF_MAX_MS,
    TRIGGER_CHECK_INTERVAL_MS,
    type VaultContext,
} from '../lib/config.ts'

const PIDS_SUBDIR = '.pids'

// ── Per-vault state keys ──────────────────────────────────────────────────────
//
// ONE machine runtime supervises every enabled vault's processes. The `managed`
// map (and the per-vault trigger intervals) are keyed by `${ctx.root}::${name}`,
// where `name` MUST be the def's `file` (its `.md` basename, stable and
// filesystem-safe) — never its `name` (the free-text display name, which can
// differ from the file since a definition can carry `name: "Web Search"` in
// `web-search.md`). Every external caller (HTTP routes, the CLI, MCP, the
// trigger poller) already addresses a def by its file basename, so keying by
// anything else makes lookups miss.
const procKey = (ctx: VaultContext, name: string): string =>
    `${ctx.root}::${name}`

export interface ProcessDef {
    /** The display name — frontmatter `name:`, falling back to `file` when absent. Never use
     *  this for keying/paths; see `file`. */
    name: string
    /** The `.md` basename this definition was loaded from (no extension) — the stable identity
     *  used for `procKey`, the `managed` map, pid files and log files. Passed to
     *  `parseProcessFrontmatter` by every caller as the file's own basename. */
    file: string
    command: string
    args: string[]
    cwd: string
    env: Record<string, string>
    restart: 'always' | 'on-failure' | 'never'
    restartDelay: number
    enabled: boolean
}

export interface ProcessInfo {
    name: string
    pid: number | null
    running: boolean
    enabled: boolean
    restart: string
    restarts: number
    /**
     * `running`   — managed and the OS pid is alive
     * `stopped`   — managed but no live child
     * `stale`     — `mp.proc` was set but the OS pid is gone (cleared on observe)
     * `failed`    — the last spawn attempt itself failed (ENOENT, EACCES …)
     */
    status: 'running' | 'stopped' | 'stale' | 'failed'
    /** Set when the last spawn attempt itself failed (ENOENT, EACCES …). */
    error?: string
}

/**
 * Surfaced when ps shows a process matching a managed def's argv that is
 * NOT the daemon's current child for that def. Almost always an orphan from
 * a previous daemon instance; surfacing it makes the duplicate-process bug
 * visible instead of silent.
 */
export interface OrphanInfo {
    name: string
    pid: number
    command: string
}

function parseArgs(raw: string | undefined): string[] {
    if (!raw) return []
    // Handle JSON array or space-separated
    const trimmed = raw.trim()
    if (trimmed.startsWith('[')) {
        try {
            return JSON.parse(trimmed)
        } catch {}
    }
    return trimmed.split(/\s+/).filter(Boolean)
}

function parseEnv(raw: string | undefined): Record<string, string> {
    if (!raw) return {}
    const trimmed = raw.trim()
    if (trimmed.startsWith('{')) {
        try {
            return JSON.parse(trimmed)
        } catch {}
    }
    return {}
}

function parseProcessFrontmatter(
    name: string,
    frontmatter: Record<string, string>,
): ProcessDef | null {
    const command = frontmatter.command
    if (!command) return null

    const args = parseArgs(frontmatter.args)
    const cwd = frontmatter.cwd ?? homedir()
    const env = parseEnv(frontmatter.env)
    const restart = (frontmatter.restart ??
        'on-failure') as ProcessDef['restart']
    // Zero and junk take the default: the backoff doubles from here, and a 0ms or NaN delay is a
    // hot restart loop.
    const delay = parseInt(frontmatter.restartDelay ?? '', 10)
    const restartDelay = delay > 0 ? delay : 1000
    const enabled = frontmatter.enabled !== 'false'

    return {
        name: frontmatter.name ?? name,
        file: name,
        command,
        args,
        cwd,
        env,
        restart,
        restartDelay,
        enabled,
    }
}

/**
 * Load all process definitions for a vault from disk. Returns ALL defs including
 * disabled ones — callers decide what to do with `enabled`. (Boot path skips
 * spawning disabled entries; runtime API still registers them so process_start
 * works.)
 */
export async function loadProcessDefs(
    ctx: VaultContext,
): Promise<ProcessDef[]> {
    putBackProcesses(ctx.root)
    let files: string[]
    try {
        files = await readdir(ctx.processesDir)
    } catch {
        return []
    }

    const defs: ProcessDef[] = []
    for (const file of files) {
        if (!file.endsWith('.md')) continue
        try {
            const content = readPutBack(ctx.root, () => readPlainSync(join(ctx.processesDir, file)), putBackProcesses)
            const { frontmatter } = parseFrontmatter(content)
            const def = parseProcessFrontmatter(
                file.replace(/\.md$/, ''),
                frontmatter,
            )
            if (def) defs.push(def)
        } catch {
            // skip unreadable files
        }
    }
    return defs
}

/**
 * Rewrite a process .md file with updated frontmatter. Preserves the body and
 * the original frontmatter field ordering (parseFrontmatter returns the keys
 * in insertion order). Used by enable/disable to flip the `enabled` flag.
 */
async function writeProcessFile(
    filePath: string,
    frontmatter: Record<string, string>,
    body: string,
): Promise<void> {
    const lines = ['---']
    for (const [key, value] of Object.entries(frontmatter)) {
        // `frontmatter` values arrive UNQUOTED (parseFrontmatter strips quotes on read), so any
        // free-text field (name, command, …) needs its own quoting re-decided before it goes
        // back to disk or a value that needs quoting (a colon, a leading dash) corrupts on the
        // very next rewrite. `frontmatterValue` re-escapes every key EXCEPT: `args`/`env`, whose
        // values are JSON literals already (`args: ["x"]`) and must pass through verbatim, and
        // `enabled`, which this module reads/writes as the bare boolean strings 'true'/'false'
        // on purpose (`frontmatterValue` would now quote a bare "true"/"false" as a numeric/
        // keyword scalar, which is correct for a real display value but wrong for this one
        // internal flag).
        const passthrough = key === 'args' || key === 'env' || key === 'enabled'
        lines.push(`${key}: ${passthrough ? value : frontmatterValue(value)}`)
    }
    lines.push('---')
    lines.push('')
    if (body) lines.push(body)
    await Bun.write(filePath, lines.join('\n') + '\n')
}

interface ManagedProcess {
    def: ProcessDef
    proc: ChildProcess | null
    restarts: number
    lastStart: number
    backoff: number
    stopping: boolean
    lastError: string | null
    /** The pending crash restart, cancelled by anything that starts or stops the process. */
    restartTimer?: ReturnType<typeof setTimeout>
    /** A spawn is under way: `proc` is still unset. */
    spawning?: boolean
    /** Not started, because its pid could not be recorded: a link leads the folder for that out of the vault. */
    waiting?: boolean
    // The vault this process belongs to. Remembered so spawnProcess (called from
    // the exit-handler restart path) and stopProcess can locate the right
    // .pids/<name>.pid file + log dir without the caller threading the ctx through,
    // and so the global stop/list passes can filter by vault.
    ctx: VaultContext
}

// Keyed by `${ctx.root}::${name}` — see procKey above.
const managed = new Map<string, ManagedProcess>()

// ── PID files ───────────────────────────────────────────────────────────────
//
// Each spawned child writes its pid and start time to <ctx.processesDir>/.pids/<name>.pid. The
// file is the link between a previous daemon's children and a fresh daemon
// boot — without it, a daemon that crashes (or is SIGKILLed by launchctl
// before its own shutdown handler runs) leaves orphans that the next daemon
// has no way to identify. Removed on confirmed exit.
//
// The record is the only thing that lets the daemon kill a process it does not hold a handle to:
// a command line that looks like a definition may well be the user's own program. The file is in the
// vault, where a script can write one too, so the daemon notes each record in its machine folder as
// well and stops nothing for one it did not note.

function pidsDirFor(ctx: VaultContext): string {
    return join(ctx.processesDir, PIDS_SUBDIR)
}

/** The folders a pid file is reached through, the outer one first. */
const pidFolders = (ctx: VaultContext) => [ctx.processesDir, pidsDirFor(ctx)]

/** Whether pid files may be written, read and deleted where these folders lead now (core/src/daemonFolders.ts). */
const arePidsOurs = (ctx: VaultContext) => isDaemonFolder(ctx.root, pidsDirFor(ctx))

/** The command line `ps` shows for `pid`; null when it cannot say. */
async function commandLine(pid: number): Promise<string | null> {
    try {
        const proc = Bun.spawn(['ps', '-ww', '-o', 'command=', '-p', String(pid)], {
            stdout: 'pipe',
            stderr: 'ignore',
        })
        const text = (await new Response(proc.stdout).text()).trim()
        await proc.exited
        return text || null
    } catch {
        return null
    }
}

interface PidRecord {
    pid: number
    start: string | null
    /** The daemon wrote it: a script can leave a file here too (startedProcesses.ts). */
    isOwn: boolean
}

async function readPidFile(
    ctx: VaultContext,
    name: string,
): Promise<PidRecord | null> {
    if (!arePidsOurs(ctx)) return null
    const file = join(pidsDirFor(ctx), `${name}.pid`)
    // a read of a pipe would wait for good
    if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return null
    const pid = readDaemonPid(file)
    if (!pid) return null
    const text = await readFile(file, 'utf-8').catch(() => '')
    return { pid, start: text.split('\n')[1]?.trim() || null, isOwn: isStarted(ctx.root, name, text) }
}

async function writePidFile(
    ctx: VaultContext,
    name: string,
    pid: number,
): Promise<void> {
    const start = await processStart(pid)
    const dir = pidsDirFor(ctx)
    const record = start ? `${pid}\n${start}` : String(pid)
    try {
        noteStarted(ctx.root, name, record)
    } catch (err) {
        console.error(`[process:${ctx.name}] "${name}" could not be noted, so a crash of the daemon would leave it running: ${err}`)
    }
    writeOwn(ctx, dir, join(dir, `${name}.pid`), record)
}

async function removePidFile(ctx: VaultContext, name: string): Promise<void> {
    forgetStarted(ctx.root, name)
    const dir = pidsDirFor(ctx)
    try {
        if (existsSync(dir) && arePidsOurs(ctx))
            inOwnFolder(ctx, dir, () => rmSync(`${name}.pid`, { force: true }))
    } catch {}
}

/** Kill the child an earlier run of `def` left behind, when its pid file shows the daemon started
 *  it: the record is the daemon's own, and the pid's start time matches it, or, for a record with no
 *  start time, its command line is exactly the definition's. Returns the pid it killed. */
async function reapRecorded(
    ctx: VaultContext,
    def: ProcessDef,
): Promise<number | null> {
    const record = await readPidFile(ctx, def.file)
    if (!record || !pidAlive(record.pid)) return null
    const { pid, start, isOwn } = record
    if (managedPids().has(pid)) {
        // A copied vault carries its source's pid file; that pid is the source vault's live child.
        console.warn(
            `[process:${ctx.name}] Stale pid ${pid} for "${def.name}" belongs to another vault's supervised child, not killing`,
        )
        return null
    }
    const ours =
        isOwn &&
        (start
            ? (await processStart(pid)) === start
            : (await commandLine(pid)) === [def.command, ...def.args].join(' '))
    if (!ours) {
        console.warn(
            `[process:${ctx.name}] Pid ${pid} recorded for "${def.name}" cannot be shown to be the daemon's child, not killing`,
        )
        return null
    }
    console.warn(
        `[process:${ctx.name}] Killing orphan pid ${pid} of "${def.name}"`,
    )
    await killAndConfirm(pid)
    return pid
}

// ── ps argv scanning ────────────────────────────────────────────────────────
//
// Only for unmanaged_orphan surfacing in process_list: `ps` rows whose command line matches a
// managed def. A match is a likeness, never proof of who started it, so nothing is killed on one.

interface PsRow {
    pid: number
    command: string
}

async function scanPs(): Promise<PsRow[]> {
    try {
        const proc = Bun.spawn(['ps', '-ww', '-eo', 'pid,command'], {
            stdout: 'pipe',
            stderr: 'ignore',
        })
        const text = await new Response(proc.stdout).text()
        await proc.exited
        const rows: PsRow[] = []
        const lines = text.split('\n')
        // Skip header line ("  PID COMMAND")
        for (let i = 1; i < lines.length; i++) {
            const line = lines[i]?.trim()
            if (!line) continue
            const m = line.match(/^(\d+)\s+(.*)$/)
            if (!m) continue
            rows.push({ pid: parseInt(m[1]!, 10), command: m[2]! })
        }
        return rows
    } catch {
        return []
    }
}

function basename(path: string): string {
    const i = path.lastIndexOf('/')
    return i >= 0 ? path.slice(i + 1) : path
}

/**
 * True if the given ps command line was spawned from `def`. Tokenises the
 * command line and compares the resolved program name (basename of argv[0])
 * plus the literal arg list. Matching basenames covers `/bin/sleep` vs
 * `sleep`; requiring all args match in order avoids false positives between
 * two defs that share a binary (e.g. two different `bash` scripts).
 */
function defMatchesCommand(def: ProcessDef, cmd: string): boolean {
    const tokens = cmd.split(/\s+/).filter(Boolean)
    if (tokens.length === 0) return false
    if (tokens.length < 1 + def.args.length) return false

    const cmdBase = basename(tokens[0]!)
    const defBase = basename(def.command)
    if (cmdBase !== defBase && tokens[0] !== def.command) return false

    for (let i = 0; i < def.args.length; i++) {
        if (tokens[i + 1] !== def.args[i]) return false
    }
    return true
}

/** Live pids of EVERY vault's currently-supervised children. The `managed` map is machine-
 *  global, and ps command-lines (argv only, no cwd) can't tell apart two vaults running the
 *  same command — so a sibling vault's legitimate child must never be reaped as an "orphan". */
function managedPids(): Set<number> {
    const pids = new Set<number>()
    for (const [, mp] of managed) if (mp.proc?.pid) pids.add(mp.proc.pid)
    return pids
}

function matchOrphans(
    def: ProcessDef,
    knownPid: number | null,
    rows: PsRow[],
): PsRow[] {
    const owned = managedPids()
    return rows.filter(
        r =>
            r.pid !== knownPid &&
            r.pid !== process.pid &&
            !owned.has(r.pid) && // another vault's supervised child is not an orphan
            defMatchesCommand(def, r.command),
    )
}

async function killAndConfirm(
    pid: number,
    timeoutMs: number = 2000,
): Promise<void> {
    if (!pidAlive(pid)) return
    // Try the process group first (children of `detached: true` are in their
    // own group); fall back to the bare pid for processes we didn't spawn.
    try {
        process.kill(-pid, 'SIGTERM')
    } catch {
        try {
            process.kill(pid, 'SIGTERM')
        } catch {}
    }
    const softDeadline = Date.now() + timeoutMs
    while (Date.now() < softDeadline) {
        if (!pidAlive(pid)) return
        await new Promise(r => setTimeout(r, 50))
    }
    try {
        process.kill(-pid, 'SIGKILL')
    } catch {}
    try {
        process.kill(pid, 'SIGKILL')
    } catch {}
    const hardDeadline = Date.now() + 1000
    while (Date.now() < hardDeadline) {
        if (!pidAlive(pid)) return
        await new Promise(r => setTimeout(r, 25))
    }
}

function killProcessGroup(mp: ManagedProcess): void {
    const pid = mp.proc?.pid
    if (!pid) return
    // Try the process group first (detached: true gives each child its own).
    // Fall back to direct pid if the group-kill fails (EPERM, ESRCH, etc.) —
    // belt-and-suspenders so a single errno doesn't orphan the child.
    try {
        process.kill(-pid, 'SIGTERM')
    } catch {
        try {
            process.kill(pid, 'SIGTERM')
        } catch {}
    }
    // Note: intentionally do NOT clear mp.proc here. The exit handler needs it,
    // and stopProcesses polls mp.proc.pid to confirm actual exit before SIGKILL.
}

function forceKill(mp: ManagedProcess): void {
    const pid = mp.proc?.pid
    if (!pid) return
    try {
        process.kill(-pid, 'SIGKILL')
    } catch {}
    try {
        process.kill(pid, 'SIGKILL')
    } catch {}
}

/**
 * Project one process lifecycle moment onto an activity-log event. Pure and exported because
 * spawnProcess/stopProcess drive real children and have no test harness in this repo — this is
 * the half that can be pinned by a test.
 *
 * A signal beats a code when both are present, matching the exit handler's own `exitInfo`.
 */
export function processActivityEvent(
    name: string,
    ev: {
        event: 'started' | 'exited' | 'restarting' | 'reaped' | 'spawn-failed'
        pid?: number
        code?: number | null
        signal?: string | null
        backoffMs?: number
        restarts?: number
        detail?: string
    },
): Omit<ActivityEvent, 'ts'> {
    const out: Omit<ActivityEvent, 'ts'> = {
        kind: 'process',
        name,
        event: ev.event,
    }
    if (ev.event === 'started') {
        out.detail = `pid ${ev.pid}`
    } else if (ev.event === 'exited') {
        if (ev.signal) {
            out.outcome = 'killed'
            out.detail = `signal ${ev.signal}`
        } else {
            out.outcome = ev.code === 0 ? 'success' : 'failed'
            out.detail = `code ${ev.code}`
        }
    } else if (ev.event === 'restarting') {
        out.detail = `in ${ev.backoffMs}ms (restart #${ev.restarts})`
    } else if (ev.event === 'spawn-failed') {
        out.outcome = 'failed'
        out.detail = ev.detail
    } else {
        out.detail = `pid ${ev.pid} (${ev.detail})`
    }
    return out
}

/**
 * Record a spawn failure (ENOENT for a command that does not exist, EACCES for one that is not
 * executable) and stop treating it as a running process. Node reports this either as a thrown
 * error out of `spawn(...)` (observed under Bun) or as an `'error'` event on the child (Node's
 * documented path) — both funnel through here so the failure is handled identically either way.
 * An unhandled `'error'` event with no listener is an uncaught exception: it took the whole
 * daemon down, launchd relaunched it, the same file failed again, and every vault's crons stayed
 * dead for a week (2026-08-27 → 09-04, a process file still naming a pre-rename home directory).
 * A missing binary does not fix itself, so this is terminal: no restart, no backoff.
 */
function markSpawnFailed(mp: ManagedProcess, err: unknown): void {
    const { def, ctx } = mp
    void removePidFile(ctx, def.file)
    mp.proc = null
    const code = (err as NodeJS.ErrnoException).code ?? 'error'
    const message = err instanceof Error ? err.message : String(err)
    mp.lastError = `${code}: ${message}`
    console.error(`[process:${ctx.name}] Failed to start "${def.name}": ${mp.lastError}`)
    void logActivity(
        mp.ctx,
        processActivityEvent(def.name, {
            event: 'spawn-failed',
            detail: mp.lastError,
        }),
    )
}

function cancelRestart(mp: ManagedProcess): void {
    clearTimeout(mp.restartTimer)
    mp.restartTimer = undefined
}

async function spawnProcess(mp: ManagedProcess): Promise<void> {
    if (mp.spawning) return
    mp.spawning = true
    try {
        await spawnChild(mp)
    } finally {
        mp.spawning = false
    }
}

/** The file that takes what `def` prints, open to be added to. A process runs without it where it cannot be opened, such
 *  as in a folder that a link leads out of the vault, or with a link in its own place. */
function openLog(ctx: VaultContext, def: ProcessDef, stream: 'stdout' | 'stderr'): number | 'ignore' {
    const name = `${def.file}.${stream}.log`
    try {
        return inOwnFolder(ctx, ctx.logsDir, () => openLogHere(name))
    } catch (err) {
        console.error(`[process:${ctx.name}] The ${stream} of "${def.name}" is not kept: ${err}`)
        return 'ignore'
    }
}

async function spawnChild(mp: ManagedProcess): Promise<void> {
    const { def, ctx } = mp

    // With no record of its pid, a daemon that starts after a crash would run a second copy beside it.
    // processProcessTriggers tries again.
    mp.waiting = !pidFolders(ctx).every(dir => isOwnFolder(ctx, dir))
    if (mp.waiting) {
        mp.lastError = 'waits: a link leads the folder of its pid file out of the vault'
        return
    }

    // Before forking: a previous daemon's child of this def may still be running, and a second
    // copy would run beside it.
    await reapRecorded(ctx, def)
    await removePidFile(ctx, def.file)
    // Stopped while the above was awaited.
    if (mp.stopping) return

    const stdoutFd = openLog(ctx, def, 'stdout')
    const stderrFd = openLog(ctx, def, 'stderr')
    const closeLogs = () => {
        for (const fd of [stdoutFd, stderrFd]) if (fd !== 'ignore') closeSync(fd)
    }

    mp.lastError = null
    try {
        mp.proc = nodeSpawn(def.command, def.args, {
            cwd: def.cwd,
            env: { ...process.env, ...def.env },
            stdio: ['ignore', stdoutFd, stderrFd],
            detached: true,
        })
    } catch (err) {
        closeLogs()
        markSpawnFailed(mp, err)
        return
    }

    // Parent's copies of the fds — child inherited its own via spawn
    closeLogs()

    mp.proc.unref()
    mp.lastStart = Date.now()
    const spawnedPid = mp.proc.pid
    if (spawnedPid) {
        mp.proc.once('exit', noteBackground(spawnedPid))
        console.log(`[process:${ctx.name}] Started "${def.name}" (PID ${spawnedPid})`)
        void logActivity(
            mp.ctx,
            processActivityEvent(def.name, { event: 'started', pid: spawnedPid }),
        )
        void writePidFile(ctx, def.file, spawnedPid).catch(err => {
            console.error(
                `[process:${ctx.name}] Failed to write pid file for "${def.name}": ${err}`,
            )
        })
    }

    mp.proc.on('error', err => {
        markSpawnFailed(mp, err)
    })

    // Watch for exit
    mp.proc.on('exit', (code, signal) => {
        void removePidFile(ctx, def.file)
        if (mp.stopping || mp.lastError) return
        const exitInfo = signal ? `signal ${signal}` : `code ${code}`
        console.log(`[process:${ctx.name}] "${def.name}" exited with ${exitInfo}`)
        void logActivity(
            mp.ctx,
            processActivityEvent(def.name, { event: 'exited', code, signal }),
        )
        mp.proc = null

        const exitCode = signal ? 1 : (code ?? 0)
        const shouldRestart =
            def.restart === 'always' ||
            (def.restart === 'on-failure' && exitCode !== 0)

        if (!shouldRestart) return

        mp.restarts++

        // Reset backoff after 5 min of stable running
        const uptime = Date.now() - mp.lastStart
        if (uptime >= RESTART_BACKOFF_RESET_MS) {
            mp.backoff = def.restartDelay
        } else {
            mp.backoff = Math.min(mp.backoff * 2, RESTART_BACKOFF_MAX_MS)
        }

        console.log(
            `[process:${ctx.name}] Restarting "${def.name}" in ${mp.backoff}ms (restart #${mp.restarts})`,
        )
        void logActivity(
            mp.ctx,
            processActivityEvent(def.name, {
                event: 'restarting',
                backoffMs: mp.backoff,
                restarts: mp.restarts,
            }),
        )
        mp.restartTimer = setTimeout(() => {
            mp.restartTimer = undefined
            if (!mp.stopping && !mp.proc) void spawnProcess(mp)
        }, mp.backoff)
    })
}

function registerDef(def: ProcessDef, ctx: VaultContext): ManagedProcess {
    const key = procKey(ctx, def.file)
    const existing = managed.get(key)
    if (existing) {
        existing.def = def
        existing.ctx = ctx
        return existing
    }
    const mp: ManagedProcess = {
        def,
        proc: null,
        restarts: 0,
        lastStart: 0,
        backoff: def.restartDelay,
        stopping: false,
        lastError: null,
        ctx,
    }
    managed.set(key, mp)
    return mp
}

export async function startProcesses(ctx: VaultContext): Promise<void> {
    const defs = await loadProcessDefs(ctx)
    for (const def of defs) {
        const wasRegistered = managed.has(procKey(ctx, def.file))
        const mp = registerDef(def, ctx)
        // Only auto-spawn if enabled. Disabled defs sit in `managed` ready for
        // a runtime process_start; re-running startProcesses doesn't relaunch
        // already-running children.
        if (def.enabled && !wasRegistered) await spawnProcess(mp)
    }
}

/**
 * Reap a vault's processes left behind by a previous daemon instance. Run on
 * daemon boot BEFORE startProcesses(): the new daemon's `managed` map is empty,
 * so if we don't reap first, startProcesses() forks fresh children alongside
 * the orphans. Only what a pid file proves the daemon started is killed.
 */
export async function reapOrphans(ctx: VaultContext): Promise<void> {
    for (const def of await loadProcessDefs(ctx)) {
        const pid = await reapRecorded(ctx, def)
        if (pid)
            void logActivity(
                ctx,
                processActivityEvent(def.name, {
                    event: 'reaped',
                    pid,
                    detail: 'stale pid file',
                }),
            )
        await removePidFile(ctx, def.file)
    }
}

/**
 * Stop a set of managed children: SIGTERM all, wait up to `timeoutMs` for them to
 * exit, then SIGKILL any survivor, confirm they're gone, and drop them from
 * `managed`. Without this, a daemon shutdown that completes before the kernel
 * delivers SIGTERM can orphan the child — it reparents to PID 1 and keeps running.
 * Shared by the global stopProcesses() and the per-vault stopProcessesForVault().
 */
async function stopAndClear(
    entries: Array<[string, ManagedProcess]>,
    timeoutMs: number,
): Promise<void> {
    // Mark EVERY entry stopping first — including ones with no live proc that are mid restart-
    // backoff. Their pending restart timer guards on `!mp.stopping`, so without this a disabled
    // or deregistered vault's crash-looping process would re-spawn AFTER we delete it from
    // `managed` (line below) and run forever as an untracked orphan.
    for (const [, mp] of entries) {
        mp.stopping = true
        cancelRestart(mp)
    }

    const active = entries.filter(([, mp]) => mp.proc?.pid)

    for (const [, mp] of active) {
        killProcessGroup(mp)
    }

    // Poll until all children exit, or timeout hits
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
        const stillAlive = active.filter(
            ([, mp]) => mp.proc?.pid && pidAlive(mp.proc.pid),
        )
        if (stillAlive.length === 0) break
        await new Promise(resolve => setTimeout(resolve, 100))
    }

    // Escalate to SIGKILL for any survivors
    for (const [, mp] of active) {
        if (mp.proc?.pid && pidAlive(mp.proc.pid)) {
            console.warn(
                `[process:${mp.ctx.name}] "${mp.def.name}" (PID ${mp.proc.pid}) did not exit on SIGTERM — sending SIGKILL`,
            )
            forceKill(mp)
        }
    }

    // Final confirmation: poll until SIGKILL'd children are actually gone
    // before clearing in-memory state. "Signal sent" ≠ "process dead"; if we
    // clear too eagerly the next daemon boot can't tie pid file → managed.
    const hardDeadline = Date.now() + 2000
    while (Date.now() < hardDeadline) {
        const stillAlive = active.filter(
            ([, mp]) => mp.proc?.pid && pidAlive(mp.proc.pid),
        )
        if (stillAlive.length === 0) break
        await new Promise(resolve => setTimeout(resolve, 50))
    }

    for (const [, mp] of active) {
        await removePidFile(mp.ctx, mp.def.file)
    }

    for (const [key] of entries) managed.delete(key)
}

/** Stop EVERY managed child across all vaults. Used during full daemon shutdown. */
export async function stopProcesses(timeoutMs: number = 3000): Promise<void> {
    await stopAndClear(Array.from(managed.entries()), timeoutMs)
}

/**
 * Stop only ONE vault's managed children (e.g. that vault's daemon was disabled
 * at runtime). NEVER deletes on-disk state — just tears down the live processes.
 */
export async function stopProcessesForVault(
    ctx: VaultContext,
    timeoutMs: number = 3000,
): Promise<void> {
    const entries = Array.from(managed.entries()).filter(
        ([, mp]) => mp.ctx.root === ctx.root,
    )
    await stopAndClear(entries, timeoutMs)
}

export function startProcess(
    name: string,
    ctx: VaultContext,
): { ok: boolean; error?: string } {
    const mp = managed.get(procKey(ctx, name))
    if (!mp)
        return { ok: false, error: `No process definition found for "${name}"` }
    if (mp.proc) return { ok: false, error: `"${name}" is already running` }

    cancelRestart(mp)
    mp.stopping = false
    mp.backoff = mp.def.restartDelay
    void spawnProcess(mp)
    return { ok: true }
}

/**
 * Send SIGTERM, poll for actual exit, then escalate to SIGKILL on timeout.
 * Returns only after the kernel confirms the pid is gone, then clears
 * `mp.proc` and the pid file so a subsequent process_start works.
 *
 * Async because the previous sync version returned the moment SIGTERM was
 * sent — callers (notably disableProcess) then proceeded as if the child
 * were dead while in reality it kept running for seconds.
 */
export async function stopProcess(
    name: string,
    ctx: VaultContext,
    timeoutMs: number = 3000,
): Promise<{ ok: boolean; error?: string }> {
    const mp = managed.get(procKey(ctx, name))
    if (!mp)
        return { ok: false, error: `No process definition found for "${name}"` }
    cancelRestart(mp)
    const proc = mp.proc
    if (!proc) return { ok: false, error: `"${name}" is not running` }
    const pid = proc.pid
    if (!pid) {
        mp.proc = null
        return { ok: true }
    }

    mp.stopping = true
    killProcessGroup(mp)

    const softDeadline = Date.now() + timeoutMs
    while (Date.now() < softDeadline) {
        if (!pidAlive(pid)) break
        await new Promise(r => setTimeout(r, 100))
    }

    if (pidAlive(pid)) {
        console.warn(
            `[process:${ctx.name}] "${name}" (PID ${pid}) did not exit on SIGTERM — sending SIGKILL`,
        )
        forceKill(mp)
        const hardDeadline = Date.now() + 2000
        while (Date.now() < hardDeadline) {
            if (!pidAlive(pid)) break
            await new Promise(r => setTimeout(r, 50))
        }
    }

    mp.proc = null
    await removePidFile(ctx, name)
    return { ok: true }
}

/**
 * Returns one vault's view of managed processes plus any unmanaged orphans
 * matching that vault's managed def's argv. Cross-references the in-memory
 * `managed` map (filtered to this vault) against `ps` so:
 *   - a `mp.proc` entry whose pid is dead reports `status: "stale"` and
 *     gets cleared (so the next process_start can succeed)
 *   - a process in `ps` that matches a def's argv but isn't `mp.proc.pid`
 *     surfaces as an unmanaged_orphan, making the duplicate-process bug
 *     visible to operators instead of silent.
 */
export async function listProcesses(
    ctx: VaultContext,
): Promise<{ processes: ProcessInfo[]; orphans: OrphanInfo[] }> {
    const psRows = await scanPs()
    const processes: ProcessInfo[] = []
    const orphans: OrphanInfo[] = []

    for (const mp of managed.values()) {
        if (mp.ctx.root !== ctx.root) continue
        let pid: number | null = null
        let running = false
        let status: ProcessInfo['status'] = 'stopped'

        if (mp.proc?.pid) {
            if (pidAlive(mp.proc.pid)) {
                pid = mp.proc.pid
                running = true
                status = 'running'
            } else {
                // Child died but exit handler hasn't fired (or was missed). Clear
                // the stale ref so process_start can succeed.
                console.warn(
                    `[process:${mp.ctx.name}] "${mp.def.name}" pid ${mp.proc.pid} no longer alive — clearing stale ref`,
                )
                mp.proc = null
                status = 'stale'
                await removePidFile(mp.ctx, mp.def.file)
            }
        }

        if (!running && mp.lastError) status = 'failed'

        processes.push({
            name: mp.def.name,
            pid,
            running,
            enabled: mp.def.enabled,
            restart: mp.def.restart,
            restarts: mp.restarts,
            status,
            ...(mp.lastError ? { error: mp.lastError } : {}),
        })

        for (const o of matchOrphans(mp.def, pid, psRows)) {
            orphans.push({ name: mp.def.name, pid: o.pid, command: o.command })
        }
    }

    return { processes, orphans }
}

/** Read + parse one process definition by file basename. Shared by enable/disable and the
 *  trigger reconciler; `error` carries the exact user-facing message when there is no def. */
async function loadProcessDef(
    name: string,
    ctx: VaultContext,
): Promise<
    | {
          ok: true
          filePath: string
          def: ProcessDef
          frontmatter: Record<string, string>
          body: string
      }
    | { ok: false; error: string; missing?: true; isUnread?: true }
> {
    const filePath = join(ctx.processesDir, `${name}.md`)
    let content: string
    try {
        content = readPutBack(ctx.root, () => readPlainSync(filePath), putBackProcesses)
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code === undefined) return { ok: false, error: `Process "${name}" was not read: ${e}`, isUnread: true }
        return {
            ok: false,
            error: `No process definition found for "${name}"`,
            missing: true,
        }
    }
    const { frontmatter, body } = parseFrontmatter(content)
    const def = parseProcessFrontmatter(name, frontmatter)
    if (!def)
        return {
            ok: false,
            error: `Process "${name}" is missing required "command" field`,
        }
    return { ok: true, filePath, def, frontmatter, body }
}

/**
 * Flip `enabled: true` on disk and register the process if not already known
 * to the daemon. Does NOT spawn — caller must call startProcess to actually
 * run it. Idempotent: succeeds even if already enabled.
 */
export async function enableProcess(
    name: string,
    ctx: VaultContext,
): Promise<{ ok: boolean; error?: string }> {
    const loaded = await loadProcessDef(name, ctx)
    if (!loaded.ok) return loaded
    const { filePath, def, frontmatter, body } = loaded

    // Must mirror parseProcessFrontmatter's `enabled !== "false"` default: a definition with NO
    // `enabled:` key is already ENABLED, so treating a missing key as disabled (=== "true") made a
    // no-op enable rewrite the file, contradicting this function's own idempotency contract.
    // disableProcess's `=== "false"` check is the correct mirror of this and stays as-is.
    const isEnabled = frontmatter.enabled !== 'false'
    if (!isEnabled) {
        frontmatter.enabled = 'true'
        await writeProcessFile(filePath, frontmatter, body)
    }

    registerDef({ ...def, enabled: true }, ctx)
    return { ok: true }
}

/**
 * Flip `enabled: false` on disk. If the process is currently running, stop it
 * first. Keeps the entry in `managed` so process_start still works at runtime.
 * Idempotent: succeeds even if already disabled.
 */
export async function disableProcess(
    name: string,
    ctx: VaultContext,
): Promise<{ ok: boolean; error?: string }> {
    const loaded = await loadProcessDef(name, ctx)
    if (!loaded.ok) return loaded
    const { filePath, def, frontmatter, body } = loaded

    // Stop first if running. stopProcess only works for entries in `managed`,
    // so register the def before stopping (no-op if already registered).
    // CRITICAL: must `await` — the previous sync version sent SIGTERM and
    // returned, leaving the bash child to outlive the disable call (and keep
    // firing its inner loop) until something else killed it.
    registerDef({ ...def, enabled: false }, ctx)
    const mp = managed.get(procKey(ctx, def.file))
    // Mark stopping even when there's no live proc — a process mid restart-backoff has a pending
    // timer that re-spawns it unless `stopping` is set (stopProcess only covers the live case).
    if (mp) {
        mp.stopping = true
        cancelRestart(mp)
    }
    if (mp?.proc) await stopProcess(def.file, ctx)

    const isDisabled = frontmatter.enabled === 'false'
    if (!isDisabled) {
        frontmatter.enabled = 'false'
        await writeProcessFile(filePath, frontmatter, body)
    }

    return { ok: true }
}

// ── Process trigger port ──────────────────────────────────────────────────────
//
// The symmetric counterpart of the cron trigger port (cron.ts's processTriggers; the writing side
// is core/src/daemon.ts's writeTrigger). A generic on-disk control surface: an external program flips
// a process's frontmatter (enabled: true|false) and drops a trigger file named
// by the process's FILE BASENAME; the daemon reconciles that one process's live
// runtime to match its (already-updated) on-disk frontmatter, then deletes the
// trigger. Reuses the existing enable/disable/start functions — no duplicate
// spawn/stop logic.

// One interval per vault, keyed by ctx.root, so a single vault's trigger loop can
// be torn down (on disable) without stopping the others.
const triggerIntervals = new Map<string, ReturnType<typeof setInterval>>()

/** True when a managed process with this name (in this vault) has a live OS child. */
function isRunning(ctx: VaultContext, name: string): boolean {
    const mp = managed.get(procKey(ctx, name))
    return !!(mp?.proc?.pid && pidAlive(mp.proc.pid))
}

/**
 * Check for trigger files dropped by an external program for one vault and
 * reconcile each named process's runtime to its on-disk frontmatter. Symmetric
 * counterpart of cron's processTriggers: owner-gated (non-owner consumes triggers
 * without acting), unlinks each trigger before acting, and never throws out of
 * the loop.
 */
export async function processProcessTriggers(ctx: VaultContext): Promise<void> {
    for (const mp of managed.values())
        if (mp.waiting && !mp.stopping && !mp.proc && mp.ctx.root === ctx.root && arePidsOurs(ctx)) {
            // It may have been changed, turned off or deleted since. One that is missing may still be moved back.
            const loaded = await loadProcessDef(mp.def.file, ctx)
            if (!loaded.ok) continue
            mp.waiting = false
            if (registerDef(loaded.def, ctx).def.enabled) await spawnProcess(mp)
        }

    const triggers = await listTriggers(ctx.processTriggerDir, isOwner)

    for (const name of triggers) {
        await consumeTrigger(ctx.processTriggerDir, name)

        // Defense-in-depth: the trigger filename addresses a .md file by basename,
        // so reject anything with path separators that could escape the dir.
        if (name.includes('/') || name.includes('\\')) {
            console.warn(
                `[process:${ctx.name}] Trigger with invalid name "${name}" — skipping`,
            )
            continue
        }

        // Resolve the basename to a def by reading its .md directly (reload from
        // disk so we see the fresh `enabled`). Tolerate unknown/removed defs.
        const loaded = await loadProcessDef(name, ctx)
        if (!loaded.ok) {
            if (loaded.isUnread) {
                // a script changes it all the time: asked again at the next look
                try {
                    writeTrigger(ctx.processesDir, name)
                } catch (e) {
                    console.warn(`[process:${ctx.name}] ${loaded.error}, and it is not tried again: ${e}`)
                }
                continue
            }
            if (!loaded.missing) {
                console.warn(
                    `[process:${ctx.name}] Trigger for "${name}" missing required "command" — skipping`,
                )
                continue
            }
            const mp = managed.get(procKey(ctx, name))
            if (mp) {
                mp.stopping = true
                cancelRestart(mp)
                if (mp.proc) await stopProcess(name, ctx)
                console.log(
                    `[process:${ctx.name}] Trigger for deleted process "${name}" — stopped`,
                )
            } else {
                console.warn(
                    `[process:${ctx.name}] Trigger for unknown process "${name}" — skipping`,
                )
            }
            continue
        }
        const { def } = loaded

        // Reconcile runtime ↔ disk using the existing enable/disable/start funcs.
        const running = isRunning(ctx, def.file)
        if (def.enabled && !running) {
            console.log(`[process:${ctx.name}] Trigger starting: ${name}`)
            await enableProcess(name, ctx)
            startProcess(def.file, ctx)
        } else if (!def.enabled && running) {
            console.log(`[process:${ctx.name}] Trigger stopping: ${name}`)
            await disableProcess(name, ctx)
        }
        // else: runtime already matches disk — no-op
    }
}

/**
 * Start polling for one vault's process trigger files. Mirror of the cron trigger
 * loop in startCronScheduler — a single interval per vault that reconciles
 * triggered processes. Idempotent per vault.
 */
export function startProcessTriggers(ctx: VaultContext): void {
    if (triggerIntervals.has(ctx.root)) return
    const interval = setInterval(() => {
        void processProcessTriggers(ctx)
    }, TRIGGER_CHECK_INTERVAL_MS)
    triggerIntervals.set(ctx.root, interval)
}

/** Stop ALL process trigger poll loops. Mirror of stopCronScheduler's clear. */
export function stopProcessTriggers(): void {
    for (const interval of triggerIntervals.values()) clearInterval(interval)
    triggerIntervals.clear()
}

/** Stop just ONE vault's process trigger poll loop (e.g. that vault was disabled). */
export function stopProcessTriggersForVault(ctx: VaultContext): void {
    const interval = triggerIntervals.get(ctx.root)
    if (interval) {
        clearInterval(interval)
        triggerIntervals.delete(ctx.root)
    }
}
