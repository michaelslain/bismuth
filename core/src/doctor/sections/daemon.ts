// Daemon section: the launchd/systemd unit, the installed binary and the debris the daemon's own
// install + atomic writes + never-rotated logs leave under ~/.bismuth. Every path comes from ctx.
// Repairs return warnings and never throw. Log truncation rewrites the file IN PLACE: launchd holds
// the log open O_APPEND, so unlinking or renaming it would leave the daemon writing to a dead inode.
import {
    closeSync,
    existsSync,
    lstatSync,
    openSync,
    readdirSync,
    readFileSync,
    readSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { installDaemonFromBundle, runSetup } from '../../daemonInstall'
import { isOldHomeBismuthPath } from '../../ownership'
import { runRegistryBlocked } from '../../runRegistry'
import {
    appServiceHelper,
    BISMUTH_DAEMON_UNIT,
    removeServiceUnit,
    serviceUnitPath,
} from '../../serviceUnit'
import { itemLines } from '../format'
import type { DoctorContext, DoctorSection, Finding, Repair } from '../types'

const ATOMIC_TMP_AGE_MS = 3_600_000
const LOG_MAX_BYTES = 10 * 1024 * 1024
const LOG_KEEP_BYTES = 1024 * 1024

const BIN_REST = 'bin/bismuth-daemon'
const TEMP_BINARY = /^bismuth-daemon\.new-(\d+)$/
const ATOMIC_TMP = /\.\d+(\.\d+)?\.tmp$/
const DAEMON_LOG = /^bismuth-daemon\.(stdout|stderr)\.log$/
// every absolute path in a unit file that ends in the daemon binary, whatever home it names
const BIN_IN_UNIT = /[^\s<>"'=]*\/\.bismuth\/bin\/bismuth-daemon/g

function listDir(dir: string): string[] {
    try {
        return readdirSync(dir)
    } catch {
        return []
    }
}

function fileStat(path: string) {
    try {
        const st = statSync(path)
        return st.isFile() ? st : null
    } catch {
        return null
    }
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e))

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many)

/** A repair that removes every file in `paths`. A no-op once they are gone; one warning per failure, never a throw. */
function unlinkRepair(paths: string[], description: string): Repair {
    return {
        risk: 'safe',
        description,
        apply: async () => {
            const warnings: string[] = []
            for (const path of paths) {
                try {
                    rmSync(path, { force: true })
                } catch (e) {
                    warnings.push(`failed to remove ${path}: ${msg(e)}`)
                }
            }
            return warnings
        },
    }
}

/** Rewrite `path` in place with only its last `keep` bytes (same inode, truncating write). */
function truncateInPlace(path: string, keep: number): string[] {
    try {
        const size = statSync(path).size
        if (size <= keep) return []
        const buf = Buffer.alloc(keep)
        const fd = openSync(path, 'r')
        try {
            readSync(fd, buf, 0, keep, size - keep)
        } finally {
            closeSync(fd)
        }
        writeFileSync(path, buf)
        return []
    } catch (e) {
        return [`failed to truncate ${path}: ${msg(e)}`]
    }
}

function isLink(path: string): boolean {
    try {
        return lstatSync(path).isSymbolicLink()
    } catch {
        return false
    }
}

function unitFindings(ctx: DoctorContext): Finding[] {
    const unit = serviceUnitPath(ctx.platform, ctx.home, BISMUTH_DAEMON_UNIT)
    if (!unit || !existsSync(unit)) return []
    const bin = join(ctx.bismuthHome, 'bin', 'bismuth-daemon')
    if (!existsSync(bin) && isLink(bin)) {
        // The link into Bismuth.app dangles: the app was deleted while the daemon was not running
        // to remove its own service (daemon/src/lib/appRemoval.ts). Opening Bismuth again relinks.
        return [
            {
                id: 'daemon.app-removed',
                severity: 'warn',
                title: 'Bismuth.app was removed but its daemon service is still registered',
                detail: `${bin} links into an app that no longer exists, so ${unit} fails on every start; reopening Bismuth relinks it`,
                repair: {
                    risk: 'safe',
                    description: `unload and remove ${unit} and the ${bin} link`,
                    touches: [unit, bin],
                    apply: async () => {
                        const warnings = await removeServiceUnit(
                            {
                                platform: ctx.platform,
                                home: ctx.home,
                                exec: ctx.exec,
                            },
                            BISMUTH_DAEMON_UNIT,
                        )
                        try {
                            rmSync(bin, { force: true })
                        } catch (e) {
                            warnings.push(`failed to remove ${bin}: ${msg(e)}`)
                        }
                        return warnings
                    },
                },
            },
        ]
    }
    if (!existsSync(bin)) {
        return [
            {
                id: 'daemon.unit-missing-binary',
                severity: 'warn',
                title: 'daemon service points at a binary that is not installed',
                detail: `${unit} exists but ${bin} does not, so the service fails on every start`,
                repair: {
                    risk: 'destructive',
                    description: `unload and remove ${unit}`,
                    touches: [unit],
                    apply: () =>
                        removeServiceUnit(
                            {
                                platform: ctx.platform,
                                home: ctx.home,
                                exec: ctx.exec,
                            },
                            BISMUTH_DAEMON_UNIT,
                        ),
                },
            },
        ]
    }
    let text = ''
    try {
        text = readFileSync(unit, 'utf8')
    } catch {
        return []
    }
    const old = (text.match(BIN_IN_UNIT) ?? []).filter(p =>
        isOldHomeBismuthPath(p, BIN_REST, ctx.home),
    )
    if (old.length === 0) return []
    return [
        {
            id: 'daemon.unit-old-home',
            severity: 'warn',
            title: 'daemon service was written for an older home directory',
            detail: `${unit} runs ${old[0]}, not ${bin}`,
            repair: {
                risk: 'safe',
                description:
                    'rewrite the daemon service for this home (daemon --ensure-installed)',
                apply: async () => {
                    let error: string
                    try {
                        const r = await runSetup()
                        if (r.ok) return []
                        error = r.error ?? 'daemon setup failed'
                    } catch (e) {
                        error = `daemon setup failed: ${msg(e)}`
                    }
                    return [sandboxedSetupError(error, runRegistryBlocked()) ?? error]
                },
            },
        },
    ]
}

/** The setup repair every not-running finding offers: `--ensure-installed` registers the service
 *  again and fails unless the daemon comes up. */
const setupRepair: Repair = {
    risk: 'safe',
    description: 'register the daemon service again and start it (daemon setup)',
    apply: async () => {
        let error: string
        try {
            const r = await runSetup()
            if (r.ok) return []
            error = r.error ?? 'daemon setup failed'
        } catch (e) {
            error = `daemon setup failed: ${msg(e)}`
        }
        return [sandboxedSetupError(error, runRegistryBlocked()) ?? error]
    },
}

/** The `last exit code` launchd reports for a job, or null when it has not exited yet. PURE. */
export function launchdLastExit(print: string): string | null {
    // `last exit code = 78: EX_CONFIG`, or `(never exited)` for a job that has not run
    const code = /^\s*last exit code = (-?\d+)/m.exec(print)?.[1]
    return code && code !== '0' ? code : null
}

/** The pid the daemon wrote at start, or NaN when there is none. */
function daemonPid(ctx: DoctorContext): number {
    try {
        return Number(readFileSync(join(ctx.bismuthHome, 'daemon', 'daemon.pid'), 'utf8').trim())
    } catch {
        return NaN
    }
}

/** True when `pid` is alive and, where `ps` can say, is the daemon binary rather than a process that
 *  reused a stale pid. */
async function daemonRunning(ctx: DoctorContext, pid: number): Promise<boolean> {
    if (!(pid > 0) || !ctx.pidAlive(pid)) return false
    const ps = await ctx.exec(['ps', '-p', String(pid), '-o', 'comm='])
    // A shell that may not run `ps` keeps the live pid: telling a reused pid apart needs `ps`, and
    // reporting a running daemon as down is the error this check exists to stop.
    return ps.code !== 0 || /bismuth-daemon/.test(ps.stdout)
}

/** The repair's text when a chat's sandboxed shell was refused the launch agent write or launchctl
 *  (EPERM): the error's first line, then the ways round the sandbox. Null for any other failure, and
 *  for an EPERM outside a sandbox, whose cause is elsewhere. PURE. */
export function sandboxedSetupError(error: string, sandboxed: boolean): string | null {
    if (!sandboxed || !/\bEPERM\b|operation not permitted/i.test(error)) return null
    const first = error.trim().split('\n')[0]!.trim()
    return `${first}. A chat's shell is sandboxed and cannot register the daemon: run \`bismuth doctor --fix\` through the bismuth_cli MCP tool, which runs outside the sandbox, or quit and reopen Bismuth, which registers the daemon again`
}

/** launchctl itself answered that it holds no such job (exit 113), as opposed to being refused. */
function launchdHasNoJob(print: { code: number; stdout: string; stderr: string }): boolean {
    return print.code === 113 || /could not find service/i.test(`${print.stdout}\n${print.stderr}`)
}

/**
 * Is the service macOS should be running actually running? It is expected when a written plist
 * exists or the app's bundled agent is registered. Registered but not loaded is the state an
 * update can leave the bundled agent in (SMAppService still says `enabled`); loaded but exiting
 * is a job launchd cannot start, e.g. exit 78 for a program path it cannot resolve.
 */
async function serviceFindings(ctx: DoctorContext): Promise<Finding[]> {
    if (ctx.platform !== 'darwin') return []
    const bin = join(ctx.bismuthHome, 'bin', 'bismuth-daemon')
    if (!existsSync(bin)) return []
    const unit = serviceUnitPath(ctx.platform, ctx.home, BISMUTH_DAEMON_UNIT)
    const written = !!unit && existsSync(unit)
    let registered = false
    const helper = appServiceHelper(undefined, bin)
    if (!written && helper && existsSync(helper)) {
        const r = await ctx.exec([helper, 'status'])
        registered = r.stdout.trim().split('\n').pop() === 'enabled'
    }
    if (!written && !registered) return []
    const label = BISMUTH_DAEMON_UNIT.launchdLabel
    const target = `gui/${process.getuid?.() ?? 0}/${label}`
    const print = await ctx.exec(['launchctl', 'print', target])
    const how = written ? `${unit} exists` : 'Bismuth.app registered it in Login Items'
    const pid = daemonPid(ctx)
    // A sandboxed shell (a chat's) cannot ask launchd anything, so `print` fails while the daemon
    // runs: there a live daemon process outranks launchd's silence. Outside a sandbox, launchd
    // saying it holds no job is believed even with a daemon alive (one started by hand).
    const launchdSure = !ctx.sandboxed && launchdHasNoJob(print)
    if (print.code !== 0 && !launchdSure && (await daemonRunning(ctx, pid))) return []
    if (print.code !== 0)
        return [
            {
                id: 'daemon.not-loaded',
                severity: 'error',
                title: 'daemon service is registered but launchd has not loaded it',
                detail: `${how}, but launchctl print ${target} finds no job, so the daemon is not running`,
                repair: setupRepair,
            },
        ]
    const exit = launchdLastExit(print.stdout)
    if (!exit || (pid > 0 && ctx.pidAlive(pid))) return []
    return [
        {
            id: 'daemon.not-running',
            severity: 'error',
            title: 'daemon service fails on every start',
            detail: `launchd holds ${label} but the daemon is not running; its last exit code is ${exit}${exit === '78' ? ' (EX_CONFIG: launchd could not find or run its program)' : ''}`,
            repair: setupRepair,
        },
    ]
}

function skewFindings(ctx: DoctorContext): Finding[] {
    if (!ctx.daemonBundle) return []
    const src = fileStat(join(ctx.daemonBundle, 'bin', 'bismuth-daemon'))
    if (!src) return []
    const sig = `${src.size}:${Math.floor(src.mtimeMs)}`
    let prev = ''
    try {
        prev = readFileSync(
            join(ctx.bismuthHome, '.daemon-installed'),
            'utf8',
        ).trim()
    } catch {
        /* never installed from a bundle */
    }
    if (prev === sig) return []
    return [
        {
            id: 'daemon.binary-skew',
            severity: 'warn',
            title: 'installed daemon is older than the bundled one',
            detail: `bundle ${sig}, installed marker ${prev || 'none'}`,
            repair: {
                risk: 'safe',
                description: 'install the bundled daemon over the installed one',
                apply: async () => {
                    try {
                        await installDaemonFromBundle()
                        return []
                    } catch (e) {
                        return [`daemon install failed: ${msg(e)}`]
                    }
                },
            },
        },
    ]
}

function tempBinaryFindings(ctx: DoctorContext): Finding[] {
    const dir = join(ctx.bismuthHome, 'bin')
    const paths: string[] = []
    for (const name of listDir(dir)) {
        const m = TEMP_BINARY.exec(name)
        if (!m) continue
        // a live installer may still be copying it
        if (ctx.pidAlive(Number(m[1]))) continue
        paths.push(join(dir, name))
    }
    if (paths.length === 0) return []
    const n = paths.length
    return [
        {
            id: 'daemon.temp-binary',
            severity: 'warn',
            title: `${n} leftover daemon ${plural(n, 'binary', 'binaries')} from a failed install`,
            detail: itemLines(paths),
            repair: unlinkRepair(
                paths,
                `remove ${n} leftover daemon ${plural(n, 'binary', 'binaries')}`,
            ),
        },
    ]
}

function atomicTmpFindings(ctx: DoctorContext): Finding[] {
    const dir = join(ctx.bismuthHome, 'daemon')
    const paths: string[] = []
    for (const name of listDir(dir)) {
        if (!ATOMIC_TMP.test(name)) continue
        const st = fileStat(join(dir, name))
        if (!st || ctx.now - st.mtimeMs < ATOMIC_TMP_AGE_MS) continue
        paths.push(join(dir, name))
    }
    if (paths.length === 0) return []
    const n = paths.length
    return [
        {
            id: 'daemon.atomic-tmp',
            severity: 'info',
            title: `${n} leftover temp ${plural(n, 'file', 'files')} from interrupted writes`,
            detail: itemLines(paths),
            repair: unlinkRepair(
                paths,
                `remove ${n} leftover temp ${plural(n, 'file', 'files')}`,
            ),
        },
    ]
}

function logFindings(ctx: DoctorContext): Finding[] {
    const dir = join(ctx.bismuthHome, 'daemon', 'logs')
    const paths: string[] = []
    const lines: string[] = []
    for (const name of listDir(dir)) {
        if (!DAEMON_LOG.test(name)) continue
        const path = join(dir, name)
        const st = fileStat(path)
        if (!st || st.size <= LOG_MAX_BYTES) continue
        paths.push(path)
        lines.push(`${path} (${Math.round(st.size / (1024 * 1024))} MB)`)
    }
    if (paths.length === 0) return []
    const n = paths.length
    const keep = LOG_KEEP_BYTES / (1024 * 1024)
    return [
        {
            id: 'daemon.log-size',
            severity: 'info',
            title: `${n} daemon ${plural(n, 'log', 'logs')} over ${LOG_MAX_BYTES / (1024 * 1024)} MB`,
            detail: itemLines(lines),
            repair: {
                risk: 'safe',
                description: `keep the last ${keep} MiB of ${n} daemon ${plural(n, 'log', 'logs')}, in place`,
                apply: async () =>
                    paths.flatMap(p => truncateInPlace(p, LOG_KEEP_BYTES)),
            },
        },
    ]
}

export const daemonSection: DoctorSection = {
    id: 'daemon',
    title: 'daemon',
    // Windows has no daemon (core/src/daemonInstall.ts): nothing to find, nothing to repair.
    // The service, and placing the daemon that registers it, are the machine's: a moved folder leaves
    // both alone.
    check: async ctx => ctx.platform === 'win32' || ctx.shared ? [] : [
        ...(ctx.moved ? [] : [...unitFindings(ctx), ...(await serviceFindings(ctx)), ...skewFindings(ctx)]),
        ...tempBinaryFindings(ctx),
        ...atomicTmpFindings(ctx),
        ...logFindings(ctx),
    ],
}
