// core/src/daemonInstall.ts
// Installs the bundled @bismuth/daemon runtime as a launchd/systemd SERVICE so it keeps
// running while the Bismuth app is closed. Replaces the old claude-bot git-clone provisioning:
// the app stages the compiled daemon at resources/daemon (path in BISMUTH_DAEMON_BUNDLE); on
// boot, core places it at ~/.bismuth/bin and runs `<bin> --ensure-installed` (which writes the
// plist/unit pointing at that stable path). On macOS the placement is a symlink into the .app, not
// a copy: TCC attributes a process to the bundle its executable lives in, so a daemon run through
// the link asks for folder access as Bismuth and shares the app's grants, where a copy outside the
// bundle is its own "bismuth-daemon" client with its own prompts. A linked daemon also removes its
// own service when the app is deleted (daemon/src/lib/appRemoval.ts). Every function is best-effort and never throws —
// a failed daemon install must never block the app.
import { bismuthHome } from './bismuthHome'
import { claimMachineFiles, machineFolder } from './bismuthInstall'
import { BISMUTH_DAEMON_UNIT, serviceRuns, serviceUnitPath } from './serviceUnit'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import {
    appendFileSync,
    mkdirSync,
    copyFileSync,
    chmodSync,
    existsSync,
    readFileSync,
    writeFileSync,
    statSync,
    renameSync,
    readlinkSync,
    symlinkSync,
    lstatSync,
    rmSync,
} from 'node:fs'
import { execFile } from 'node:child_process'

/** Said wherever the daemon would install or start on Windows, which has no service helper yet. */
export const DAEMON_UNAVAILABLE_ON_WINDOWS = 'the daemon is not available on Windows yet'

/** Why the daemon cannot be installed on this platform, or null when it can. */
function daemonUnavailable(
    platform: NodeJS.Platform = process.platform,
): string | null {
    return platform === 'win32' ? DAEMON_UNAVAILABLE_ON_WINDOWS : null
}

/** Which bundled daemon was placed, kept in the machine folder. */
const DAEMON_MARKER = '.daemon-installed'

/** Stable installed path of the daemon binary (env override BISMUTH_DAEMON_BIN). */
export function daemonBinPath(): string {
    return (
        process.env.BISMUTH_DAEMON_BIN ||
        bismuthHome('bin', 'bismuth-daemon')
    )
}

/** The daemon's record of the binary it started from (daemon/src/lib/config.ts MACHINE_BIN_SIG_FILE). */
function daemonBinSigPath(): string {
    return join(
        process.env.BISMUTH_DAEMON_DIR || bismuthHome('daemon'),
        'daemon.bin-sig',
    )
}

/** Run the daemon binary off core's JS thread; killed after timeoutMs. Never rejects: a
 *  spawn error or a timeout kill is a non-zero status with the reason in stderr. */
function runBin(
    bin: string,
    args: string[],
    timeoutMs: number,
    env?: NodeJS.ProcessEnv,
): Promise<{ status: number; stdout: string; stderr: string }> {
    return new Promise(done => {
        execFile(
            bin,
            args,
            { encoding: 'utf8', timeout: timeoutMs, env },
            (err, stdout, stderr) => {
                const code = (err as { code?: unknown } | null)?.code
                const status = !err ? 0 : typeof code === 'number' ? code : 1
                done({
                    status,
                    stdout: String(stdout || ''),
                    stderr: String(stderr || '') || (err ? String(err.message) : ''),
                })
            },
        )
    })
}

export interface InstallStatus {
    installed: boolean
    running: boolean
    binPath: string
    /** Present when this platform has no daemon: the sentence to show instead of an install button. */
    unavailable?: string
}

/** Query the installed daemon (`<bin> --status` → { installed, running }). Never throws. */
export async function installStatus(
    timeoutMs: number = 5000,
    platform: NodeJS.Platform = process.platform,
): Promise<InstallStatus> {
    const bin = daemonBinPath()
    const unavailable = daemonUnavailable(platform)
    if (unavailable)
        return { installed: false, running: false, binPath: bin, unavailable }
    if (!existsSync(bin))
        return { installed: false, running: false, binPath: bin }
    try {
        const r = await runBin(bin, ['--status'], timeoutMs)
        const parsed = JSON.parse((r.stdout || '').trim() || '{}') as {
            installed?: unknown
            running?: unknown
        }
        return {
            installed: Boolean(parsed.installed),
            running: Boolean(parsed.running),
            binPath: bin,
        }
    } catch {
        return { installed: false, running: false, binPath: bin }
    }
}

export interface SetupResult {
    ok: boolean
    binPath: string
    error?: string
    /** Present when this platform has no daemon. Not a failure to retry: there is nothing to run. */
    unavailable?: string
}

/** Append what one `--ensure-installed` run did to the daemon's stdout log, as one line in the
 *  daemon's own stamped format: `[<ISO UTC>] [install] <ok|failed> <output>`. The app's own output
 *  goes nowhere a person can read, so this is the only trace of a failed boot install. Opened for
 *  append, so it interleaves with the running daemon's writes. Never throws. */
export function logInstallOutcome(
    ok: boolean,
    output: string,
    now: Date = new Date(),
): void {
    const text = output
        .split('\n')
        .map(l => l.trim())
        .filter(Boolean)
        .join(' | ')
    const logs = join(
        process.env.BISMUTH_DAEMON_DIR || bismuthHome('daemon'),
        'logs',
    )
    try {
        mkdirSync(logs, { recursive: true })
        appendFileSync(
            join(logs, 'bismuth-daemon.stdout.log'),
            `${`[${now.toISOString()}] [install] ${ok ? 'ok' : 'failed'} ${text}`.trimEnd()}\n`,
        )
    } catch {
        /* a log that cannot be written never blocks the install */
    }
}

let setupInFlight: Promise<SetupResult> | null = null

/** Run the daemon's self-install (`<bin> --ensure-installed`). Idempotent. Never throws. ok means
 *  the daemon is running: `--ensure-installed` waits for it and exits 1 when it never comes up.
 *  Concurrent callers (the boot install, a doctor repair, the setup dialog) share one child:
 *  two at once would each reload the service and restart the daemon twice. */
export function runSetup(
    timeoutMs: number = 60000,
    platform: NodeJS.Platform = process.platform,
): Promise<SetupResult> {
    const unavailable = daemonUnavailable(platform)
    if (unavailable)
        return Promise.resolve({ ok: false, binPath: daemonBinPath(), error: unavailable, unavailable })
    setupInFlight ??= doRunSetup(timeoutMs).finally(() => {
        setupInFlight = null
    })
    return setupInFlight
}

async function doRunSetup(timeoutMs: number): Promise<SetupResult> {
    const bin = daemonBinPath()
    if (!existsSync(bin))
        return {
            ok: false,
            binPath: bin,
            error: 'daemon binary not installed (no bundle staged)',
        }
    try {
        const r = await runBin(bin, ['--ensure-installed'], timeoutMs, {
            ...process.env,
            BISMUTH_DAEMON_BIN: bin,
        })
        const ok = r.status === 0
        logInstallOutcome(ok, ok ? r.stdout : `${r.stdout}\n${r.stderr}`)
        return ok
            ? { ok: true, binPath: bin }
            : { ok: false, binPath: bin, error: r.stderr.trim() }
    } catch (e) {
        logInstallOutcome(false, String(e))
        return { ok: false, binPath: bin, error: String(e) }
    }
}

/** Link (rather than copy) the bundled daemon into place? Only on macOS, and only from an app
 *  installed in /Applications or ~/Applications. A bundle anywhere else (a dmg, a translocated
 *  download, a build's staging folder) is one that gets moved or deleted, and the machine-wide
 *  daemon would stop with it. */
export function linksDaemon(
    src: string,
    platform: NodeJS.Platform,
    home: string = homedir(),
): boolean {
    return (
        platform === 'darwin' &&
        (src.startsWith('/Applications/') ||
            src.startsWith(join(home, 'Applications') + '/'))
    )
}

/** Re-place the daemon? When the bundled build changed (marker differs) or `bin` is not the
 *  placement linksDaemon asks for. */
export function needsPlacement(prev: string, sig: string, placed: boolean): boolean {
    return prev !== sig || !placed
}

/** Is `bin` already what placeDaemonBinary would make it? A link must point at `src`; a copy is
 *  current when it exists (the caller's marker vouches for its version). */
export function daemonPlaced(src: string, bin: string, link: boolean): boolean {
    try {
        if (!link) return existsSync(bin) && !lstatSync(bin).isSymbolicLink()
        return lstatSync(bin).isSymbolicLink() && readlinkSync(bin) === src
    } catch {
        return false
    }
}

/** Put the daemon at `bin`: a symlink to `src` when `link`, else a copy. Built at a temp name then
 *  renamed over `bin`. A direct copyFileSync TRUNCATES the destination, which on Linux throws
 *  ETXTBSY when `bin` is the currently-executing daemon binary (the service outlives the app, so
 *  the old version is running during an update). rename() swaps the directory entry without
 *  opening the busy inode — the running process keeps its old inode, and the new binary is in
 *  place for the next (re)start. */
export function placeDaemonBinary(src: string, bin: string, link: boolean): void {
    if (resolve(bin) === resolve(src)) return // a link to itself would replace the bundle's binary
    const tmp = `${bin}.new-${process.pid}`
    rmSync(tmp, { force: true })
    if (link) symlinkSync(src, tmp)
    else {
        copyFileSync(src, tmp)
        chmodSync(tmp, 0o755)
    }
    renameSync(tmp, bin)
}

/** Did an earlier boot put what is at `bin`? `prev` is its marker, `<size>:<mtime>` of the binary it
 *  placed: a copy has that size, and a link leads to a bundled daemon. */
function placedEarlier(prev: string, bin: string): boolean {
    const size = /^(\d+):\d+$/.exec(prev)?.[1]
    if (!size) return false
    const st = lstatSync(bin, { throwIfNoEntry: false })
    if (!st) return true
    return st.isSymbolicLink()
        ? /\.app\/.*\/bismuth-daemon$/.test(readlinkSync(bin))
        : st.isFile() && st.size === Number(size)
}

/** Register the daemon's service at boot. The service is the machine's, one for every install, so a
 *  machine folder set by BISMUTH_HOME keeps up only a service that already runs its daemon: a
 *  throwaway run never takes the person's own service over. BISMUTH_DAEMON_BIN asks for one by name. */
async function ensureService(bin: string): Promise<void> {
    if (machineFolder().moved && !process.env.BISMUTH_DAEMON_BIN) {
        const unit = serviceUnitPath(process.platform, homedir(), BISMUTH_DAEMON_UNIT)
        if (!unit || !existsSync(unit) || !serviceRuns(readFileSync(unit, 'utf8'), bin)) return
    }
    await runSetup()
}

/**
 * Boot-time install: place the bundled daemon binary (BISMUTH_DAEMON_BUNDLE/bin/bismuth-daemon,
 * staged by the app's Tauri lib.rs) at ~/.bismuth/bin (linksDaemon decides link or copy) and
 * register the service. Version-gated by a marker (the source binary's size+mtime) so it only
 * re-places when a new app build ships a new daemon or the bundle moved. No-op in dev (no bundle
 * env). Best-effort; never throws.
 */
export async function installDaemonFromBundle(): Promise<void> {
    const bundle = process.env.BISMUTH_DAEMON_BUNDLE
    if (!bundle) return // dev / not the bundled app
    if (daemonUnavailable()) return // Windows: no daemon to place
    const src = join(bundle, 'bin', 'bismuth-daemon')
    if (!existsSync(src)) return
    const bin = daemonBinPath()
    const marker = bismuthHome(DAEMON_MARKER)
    try {
        const st = statSync(src)
        const sig = `${st.size}:${Math.floor(st.mtimeMs)}`
        let prev = ''
        try {
            prev = readFileSync(marker, 'utf8').trim()
        } catch {
            /* first run */
        }
        const link = linksDaemon(src, process.platform)
        if (!needsPlacement(prev, sig, daemonPlaced(src, bin, link))) {
            await ensureService(bin)
            return
        } // current → just ensure the service
        // A machine folder that holds other files too: never over a file Bismuth did not put there.
        const placed = process.env.BISMUTH_DAEMON_BIN ? [] : [join('bin', 'bismuth-daemon')]
        const files = [...placed, DAEMON_MARKER]
        const refused = claimMachineFiles(files, placedEarlier(prev, bin) ? files : [])
        if (refused) {
            console.warn(`bismuth daemon: ${refused}`)
            return
        }
        mkdirSync(bismuthHome('bin'), { recursive: true })
        placeDaemonBinary(src, bin, link)
        writeFileSync(marker, sig)
        // The running daemon's start signature can equal the new placement's (a copy keeps its
        // source's mtime), and --ensure-installed then leaves the old process running. Dropping
        // it forces exactly one restart onto what was just placed.
        rmSync(daemonBinSigPath(), { force: true })
        await ensureService(bin)
    } catch (e) {
        // best-effort — a failed daemon install never blocks the app
        logInstallOutcome(false, `could not place the daemon: ${e}`)
    }
}
