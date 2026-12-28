import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { bismuthHome } from '../../../core/src/bismuthHome.ts'
import { isMoved } from '../../../core/src/machineHome.ts'
import { unitText, unitWord, xmlText } from '../../../core/src/serviceUnit.ts'
import { notifierPointerPath } from '../../../core/src/notifierPointer.ts'
import { pidAlive } from '../../../core/src/daemonState.ts'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import {
    LAUNCHD_LABEL,
    MACHINE_PID_FILE,
    SYSTEMD_SERVICE_NAME,
} from './config.ts'

const IS_LINUX = process.platform === 'linux'

// ── Paths ────────────────────────────────────────────────────────────────────

export function daemonConfigPath(): string {
    if (IS_LINUX)
        return join(
            homedir(),
            '.config',
            'systemd',
            'user',
            `${SYSTEMD_SERVICE_NAME}.service`,
        )
    return join(homedir(), 'Library', 'LaunchAgents', `${LAUNCHD_LABEL}.plist`)
}

// ── Config generation ────────────────────────────────────────────────────────

interface DaemonOpts {
    /** Full launch argv (ProgramArguments / ExecStart). For the bundled, compiled daemon this
     *  is just `[binPath]` (a self-executing bun binary); a source run would be `[bun, "run", entry]`. */
    programArgs: string[]
    logsDir: string
    workDir: string
    envPath: string
    /** The machine folder when BISMUTH_HOME moved it (movedHome), else null. The service starts with an
     *  environment of its own, so without this its daemon would keep its state in ~/.bismuth. */
    home: string | null
}

/** The machine folder a service has to be told about, or null for ~/.bismuth. */
export const movedHome = (): string | null => (isMoved() ? resolve(bismuthHome()) : null)

/** Can a service file name this path? A line break would start another setting, and systemd runs no
 *  program with a quote or a backslash in its path. */
export const servicePathOk = (path: string) =>
    !/[\x00-\x1f]/.test(path) && !(IS_LINUX && /["'\\]/.test(path))

export function generateDaemonConfig(opts: DaemonOpts): string {
    return IS_LINUX ? generateSystemdUnit(opts) : generatePlist(opts)
}

function generatePlist({
    programArgs,
    logsDir,
    workDir,
    envPath,
    home,
}: DaemonOpts): string {
    const homeVar = home ? `<key>BISMUTH_HOME</key><string>${xmlText(home)}</string>` : ''
    const args = programArgs
        .map(a => `        <string>${xmlText(a)}</string>`)
        .join('\n')
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key><string>${LAUNCHD_LABEL}</string>
    <key>ProgramArguments</key>
    <array>
${args}
    </array>
    <key>EnvironmentVariables</key>
    <dict><key>PATH</key><string>${xmlText(envPath)}</string>${homeVar}</dict>
    <key>RunAtLoad</key><true/>
    <key>KeepAlive</key><true/>
    <key>StandardOutPath</key><string>${xmlText(join(logsDir, 'bismuth-daemon.stdout.log'))}</string>
    <key>StandardErrorPath</key><string>${xmlText(join(logsDir, 'bismuth-daemon.stderr.log'))}</string>
    <key>WorkingDirectory</key><string>${xmlText(workDir)}</string>
</dict>
</plist>`
}

function generateSystemdUnit({
    programArgs,
    logsDir,
    workDir,
    envPath,
    home,
}: DaemonOpts): string {
    const homeVar = home ? `\nEnvironment=${unitWord(`BISMUTH_HOME=${home}`)}` : ''
    return `[Unit]
Description=Bismuth daemon
After=network.target

[Service]
Type=simple
ExecStart=${programArgs.map(unitWord).join(' ')}
WorkingDirectory=${unitText(workDir)}
Environment=${unitWord(`PATH=${envPath}`)}${homeVar}
Restart=always
RestartSec=5
StandardOutput=append:${unitText(join(logsDir, 'bismuth-daemon.stdout.log'))}
StandardError=append:${unitText(join(logsDir, 'bismuth-daemon.stderr.log'))}

[Install]
WantedBy=default.target`
}

// ── Daemon control ───────────────────────────────────────────────────────────

export async function installDaemon(
    configPath: string,
    config: string,
): Promise<{ ok: boolean; error?: string }> {
    if (IS_LINUX) {
        await mkdir(join(homedir(), '.config', 'systemd', 'user'), {
            recursive: true,
        })
        await Bun.write(configPath, config)
        const reload = spawnSync('systemctl', ['--user', 'daemon-reload'])
        if (reload.status !== 0)
            return {
                ok: false,
                error: `daemon-reload failed: ${reload.stderr?.toString()}`,
            }
        const enable = spawnSync('systemctl', [
            '--user',
            'enable',
            '--now',
            SYSTEMD_SERVICE_NAME,
        ])
        if (enable.status !== 0)
            return {
                ok: false,
                error: `enable failed: ${enable.stderr?.toString()}`,
            }
        return { ok: true }
    }
    await Bun.write(configPath, config)
    const load = spawnSync('launchctl', ['load', configPath])
    if (load.status !== 0)
        return {
            ok: false,
            error: `launchctl load failed: ${load.stderr?.toString()}`,
        }
    return { ok: true }
}

/** Stop (and on Linux, disable) the installed service. On Linux `ok` is true only when BOTH
 *  `stop` and `disable` succeed — a partial result (e.g. stopped but still enabled to restart on
 *  login) is reported as failure, naming whichever command failed, rather than a false {ok:true}. */
export function unloadDaemon(configPath: string): {
    ok: boolean
    error?: string
} {
    if (IS_LINUX) {
        const stop = spawnSync('systemctl', [
            '--user',
            'stop',
            SYSTEMD_SERVICE_NAME,
        ])
        if (stop.status !== 0)
            return {
                ok: false,
                error: `stop failed: ${stop.stderr?.toString()}`,
            }
        const disable = spawnSync('systemctl', [
            '--user',
            'disable',
            SYSTEMD_SERVICE_NAME,
        ])
        if (disable.status !== 0)
            return {
                ok: false,
                error: `disable failed: ${disable.stderr?.toString()}`,
            }
        return { ok: true }
    }
    // No written plist: the daemon runs as the app bundle's agent (appAgent.ts), loaded by label.
    const unload = existsSync(configPath)
        ? spawnSync('launchctl', ['unload', configPath])
        : spawnSync('launchctl', [
              'bootout',
              `gui/${process.getuid?.() ?? 0}/${LAUNCHD_LABEL}`,
          ])
    if (unload.status !== 0)
        return {
            ok: false,
            error: `launchctl unload failed: ${unload.stderr?.toString()}`,
        }
    return { ok: true }
}

// ── Deciding whether `--ensure-installed` may bounce the service ─────────────
//
// `--ensure-installed` is run by core on EVERY app boot (installDaemonFromBundle → runSetup),
// not just when a new daemon binary ships. It used to unconditionally `launchctl unload` +
// `load`, so simply OPENING Bismuth restarted the daemon — 176 restarts / 165 SIGTERMs in one
// 29-day sample. That is not cosmetic: a restart kills whatever cron session is mid-flight
// (shutdown gives running jobs SHUTDOWN_TIMEOUT_MS and then aborts them), the abort records
// result "killed", and shouldCatchUp then re-arms the job on the short retry cooldown. Opening
// the app during an hourly `dream` run therefore destroyed that run AND queued a premature retry.
//
// The version gate in core's installDaemonFromBundle only guards the COPY of the binary; nothing
// guarded the reload. This does. The rule: bounce the service only when there is an actual reason
// to — the config changed, or the service is not running. An unchanged config plus a live daemon
// means the running process is already exactly what we would install, so leave it alone —
// unless the binary itself was swapped since that process started. An update copies the new
// binary over the same path, so the plist is byte-identical and the old process keeps running
// old code (and never re-runs reconcileSeeds) until something restarts it.
export type EnsurePlan = 'install' | 'reload' | 'skip'

/**
 * Decide what `--ensure-installed` should do. PURE — the IO (reading the existing config, probing
 * liveness, writing, launchctl) stays in the caller so this rule is directly unit-testable.
 *
 * `existingConfig` is the config file's current contents, or null when it is absent OR unreadable.
 * Unreadable is deliberately treated the same as absent-but-present: we cannot prove the running
 * service matches, so we reload rather than assume. Erring toward one extra bounce is safe; erring
 * toward "skip" when the config really did change would leave the daemon running stale forever.
 */
export function planEnsureInstalled(opts: {
    existingConfig: string | null
    desiredConfig: string
    /** Is a daemon process actually alive right now (pid file + signal-0 probe, not mere presence)? */
    running: boolean
    /** Does the binary on disk differ from the one the running daemon started from? */
    binaryChanged: boolean
}): EnsurePlan {
    if (opts.existingConfig === null) return 'install'
    if (opts.existingConfig !== opts.desiredConfig) return 'reload'
    // Config is byte-identical to what we would write. Only bounce if nothing is actually running,
    // or the running process is an older binary than the one now installed.
    return opts.running && !opts.binaryChanged ? 'skip' : 'reload'
}

/** `<size>:<mtimeMs>` of a binary, or null when it cannot be stat'd. */
export function binarySignature(path: string): string | null {
    try {
        const st = statSync(path)
        return `${st.size}:${Math.floor(st.mtimeMs)}`
    } catch {
        return null
    }
}

export async function reloadDaemon(
    configPath: string,
    config: string,
): Promise<{ ok: boolean; error?: string }> {
    await Bun.write(configPath, config)
    if (IS_LINUX) {
        spawnSync('systemctl', ['--user', 'daemon-reload'])
        const restart = spawnSync('systemctl', [
            '--user',
            'restart',
            SYSTEMD_SERVICE_NAME,
        ])
        if (restart.status !== 0)
            return {
                ok: false,
                error: `restart failed: ${restart.stderr?.toString()}`,
            }
        return { ok: true }
    }
    spawnSync('launchctl', ['unload', configPath])
    const load = spawnSync('launchctl', ['load', configPath])
    if (load.status !== 0)
        return {
            ok: false,
            error: `launchctl load failed: ${load.stderr?.toString()}`,
        }
    return { ok: true }
}

/** Restart the running daemon IN PLACE without rewriting its config — for code updates
 *  (after a `git pull` + `bun install`). macOS: `launchctl kickstart -k` bounces the loaded
 *  service; Linux: `systemctl --user restart`. Requires the service already installed. */
export function restartDaemon(): { ok: boolean; error?: string } {
    if (IS_LINUX) {
        const r = spawnSync('systemctl', [
            '--user',
            'restart',
            SYSTEMD_SERVICE_NAME,
        ])
        if (r.status !== 0)
            return {
                ok: false,
                error: `systemctl restart failed: ${r.stderr?.toString()}`,
            }
        return { ok: true }
    }
    const uid = process.getuid?.() ?? 0
    const r = spawnSync('launchctl', [
        'kickstart',
        '-k',
        `gui/${uid}/${LAUNCHD_LABEL}`,
    ])
    if (r.status !== 0)
        return {
            ok: false,
            error: `launchctl kickstart failed: ${r.stderr?.toString()}`,
        }
    return { ok: true }
}

// ── Proving the service came up ──────────────────────────────────────────────
//
// launchctl and SMAppService report success when a job is submitted, not when it runs: a job whose
// program cannot be found is "loaded", exits 78 on every start, and `kickstart` still exits 0. So
// setup and restart wait for a live daemon before saying ok.

/** How long setup and restart wait for the daemon to write its pid. It writes it first thing. */
export const DAEMON_START_TIMEOUT_MS = 20_000

/** Wait until the pid file names a live process other than `notPid` (the one a restart replaced).
 *  Returns that pid, or null when none came up within `timeoutMs`. */
export async function waitForDaemon(
    opts: { notPid?: number | null; timeoutMs?: number; pidFile?: string } = {},
): Promise<number | null> {
    const deadline = Date.now() + (opts.timeoutMs ?? DAEMON_START_TIMEOUT_MS)
    for (;;) {
        const pid = readDaemonPid(opts.pidFile)
        if (pid !== null && pid !== opts.notPid && pidAlive(pid)) return pid
        if (Date.now() >= deadline) return null
        await new Promise(r => setTimeout(r, 250))
    }
}

/** Why the service is not running, in one line, for a failed setup or restart. macOS reads
 *  `launchctl print` (no job, or its last exit code); Linux reads `systemctl --user is-active`. */
export function serviceFailure(uid: number = process.getuid?.() ?? 0): string {
    if (IS_LINUX) {
        const r = spawnSync('systemctl', ['--user', 'is-active', SYSTEMD_SERVICE_NAME], {
            encoding: 'utf8',
        })
        return `${SYSTEMD_SERVICE_NAME} is ${String(r.stdout || '').trim() || 'not active'}`
    }
    const r = spawnSync('launchctl', ['print', `gui/${uid}/${LAUNCHD_LABEL}`], {
        encoding: 'utf8',
        timeout: 15_000,
    })
    if (r.status !== 0) return `launchd has no ${LAUNCHD_LABEL} job loaded`
    return describeLaunchdJob(String(r.stdout || ''))
}

/** One line from `launchctl print` output: the job's state and last exit code. PURE. */
export function describeLaunchdJob(print: string): string {
    const state = /^\s*state = (.+)$/m.exec(print)?.[1]?.trim() ?? 'unknown'
    const exit = /^\s*last exit code = (.+)$/m.exec(print)?.[1]?.trim()
    return `${LAUNCHD_LABEL} is ${state}${exit ? `, last exit code ${exit}` : ''}`
}

// ── Pid liveness ─────────────────────────────────────────────────────────────

export { pidAlive }

/** Read a pid file; null when absent, unreadable, or not a positive integer. */
export function readDaemonPid(file: string = MACHINE_PID_FILE): number | null {
    try {
        const pid = parseInt(readFileSync(file, 'utf-8').trim(), 10)
        return Number.isFinite(pid) && pid > 0 ? pid : null
    } catch {
        return null
    }
}

// ── Notifications ────────────────────────────────────────────────────────────

/** The bismuth-notify helper to post through, or null when the app never recorded one or the
 *  recorded bundle has since moved or been deleted. */
export function notifierHelper(
    pointer: string = notifierPointerPath(),
): string | null {
    try {
        const helper = readFileSync(pointer, 'utf-8').trim()
        return helper && statSync(helper).isFile() ? helper : null
    } catch {
        return null
    }
}

/** bismuth-notify's exit code for "the user turned Bismuth notifications off in macOS". Every
 *  other non-zero code means the helper itself failed, and the notice falls back to osascript. */
export const NOTIFIER_DENIED = 2

/** Should a bismuth-notify exit code fall back to osascript? Not on success, and not when the
 *  user denied Bismuth: posting the same notice as Script Editor would get around their choice. */
export function notifierFallsBack(code: number | null): boolean {
    return code !== 0 && code !== NOTIFIER_DENIED
}

function osascriptNotify(title: string, body: string): void {
    const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
    Bun.spawnSync([
        'osascript',
        '-e',
        `display notification "${esc(body)}" with title "${esc(title)}"`,
    ])
}

/** Post one desktop notification. On macOS it goes through bismuth-notify so it shows Bismuth's
 *  name and icon; osascript (which shows Script Editor's) is the fallback when the app has not
 *  recorded the helper. Fire-and-forget: the helper's first run waits on the permission prompt,
 *  which must never block a cron. Whether to notify at all is the caller's call
 *  (settings.daemon.notifications, read in pageNotices.ts). Under `bun test` (NODE_ENV=test) nothing is posted: no
 *  suite may reach the user's screen. */
export function notify(title: string, message: string): void {
    if (process.env.NODE_ENV === 'test') return
    try {
        const body = message.replace(/\s+/g, ' ').trim().slice(0, 200)
        if (IS_LINUX) {
            Bun.spawnSync(['notify-send', title, body])
            return
        }
        const helper = notifierHelper()
        if (!helper) {
            osascriptNotify(title, body)
            return
        }
        const proc = Bun.spawn([helper, title, body], {
            stdout: 'ignore',
            stderr: 'ignore',
        })
        void proc.exited.then(
            code => {
                if (notifierFallsBack(code)) osascriptNotify(title, body)
            },
            err => console.error('[notify]', err),
        )
    } catch (err) {
        console.error('[notify]', err)
    }
}
