// The launchd / systemd user-service unit files Bismuth (and its predecessor, claude-bot) install.
// Path derivation + a never-throwing remove, with the process runner injected so tests can record
// the calls instead of touching a real service manager.
import { existsSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { spawnWithTimeout } from './agentBackends/spawnWithTimeout'

export type ExecResult = { code: number; stdout: string; stderr: string }
export type Exec = (argv: string[], timeoutMs?: number) => Promise<ExecResult>
export interface ServiceUnit {
    launchdLabel: string
    systemdName: string
}

export const BISMUTH_DAEMON_UNIT: ServiceUnit = {
    launchdLabel: 'com.bismuth.daemon',
    systemdName: 'bismuth-daemon',
}
export const CLAUDE_BOT_UNIT: ServiceUnit = {
    launchdLabel: 'com.claude-bot.daemon',
    systemdName: 'claude-bot',
}

/** darwin: <home>/Library/LaunchAgents/<label>.plist; linux: <home>/.config/systemd/user/<name>.service; else null */
export function serviceUnitPath(
    platform: NodeJS.Platform,
    home: string,
    unit: ServiceUnit,
): string | null {
    if (platform === 'darwin')
        return join(
            home,
            'Library',
            'LaunchAgents',
            `${unit.launchdLabel}.plist`,
        )
    if (platform === 'linux')
        return join(
            home,
            '.config',
            'systemd',
            'user',
            `${unit.systemdName}.service`,
        )
    return null
}

// A path as each kind of service file writes it. An ordinary path is written as it is, so a service
// already installed still reads the same.
/** In a plist. */
export const xmlText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
/** In a systemd setting that is one path to the end of its line: `%` starts a specifier there. */
export const unitText = (s: string) => s.replace(/%/g, '%%')
/** In a systemd setting that splits on spaces. */
export const unitWord = (s: string) =>
    /[\s"'\\%]/.test(s) ? `"${unitText(s.replace(/[\\"]/g, '\\$&'))}"` : s

/** Does the service file's `text` run the program at `bin`? */
export const serviceRuns = (text: string, bin: string) =>
    [bin, xmlText(bin), unitWord(bin)].some(written => text.includes(written))

/** Real process runner: 15s default, never throws (a spawn error → code -1, stderr = message). */
export const defaultExec: Exec = async (argv, timeoutMs = 15_000) => {
    const r = await spawnWithTimeout(argv, timeoutMs)
    if (r.error) return { code: -1, stdout: '', stderr: r.error }
    return {
        code: r.code ?? -1,
        stdout: r.stdout,
        stderr: r.timedOut ? `timed out after ${timeoutMs}ms` : r.stderr,
    }
}

/** Unload + delete the unit file. darwin: `launchctl unload <path>`; linux: `systemctl --user stop
 *  <name>.service`, `systemctl --user disable <name>.service`, rm, `systemctl --user daemon-reload`.
 *  No-op ([]) when the file is absent. Never throws; one warning per failed step. */
export async function removeServiceUnit(
    opts: { platform: NodeJS.Platform; home: string; exec: Exec },
    unit: ServiceUnit,
): Promise<string[]> {
    const path = serviceUnitPath(opts.platform, opts.home, unit)
    if (!path || !existsSync(path)) return []
    const warnings: string[] = []
    const run = async (argv: string[]) => {
        const r = await opts.exec(argv)
        if (r.code !== 0)
            warnings.push(
                `${argv.join(' ')} failed: ${r.stderr.trim() || `exit ${r.code}`}`,
            )
    }
    const rm = () => {
        try {
            rmSync(path, { force: true })
        } catch (e) {
            warnings.push(
                `failed to remove ${path}: ${e instanceof Error ? e.message : String(e)}`,
            )
        }
    }
    if (opts.platform === 'darwin') {
        await run(['launchctl', 'unload', path])
        rm()
    } else {
        const name = `${unit.systemdName}.service`
        await run(['systemctl', '--user', 'stop', name])
        await run(['systemctl', '--user', 'disable', name])
        rm()
        await run(['systemctl', '--user', 'daemon-reload'])
    }
    return warnings
}

/** The daemon as Bismuth.app's own launchd agent (daemon/src/lib/appAgent.ts) has no unit file
 *  to delete: unregister it through the bundle's bismuth-service helper when the app is still
 *  there, then boot the job out by label. darwin only; a no-op ([]) elsewhere or when nothing is
 *  loaded. Never throws. */
export async function removeAppAgent(opts: {
    platform: NodeJS.Platform
    uid: number
    exec: Exec
    /** <app>/Contents/MacOS/bismuth-service, or null when the app is gone. */
    helper: string | null
    label?: string
}): Promise<string[]> {
    if (opts.platform !== 'darwin') return []
    const warnings: string[] = []
    if (opts.helper && existsSync(opts.helper)) {
        const r = await opts.exec([opts.helper, 'unregister'])
        if (r.code !== 0)
            warnings.push(
                `${opts.helper} unregister failed: ${r.stderr.trim() || `exit ${r.code}`}`,
            )
    }
    const target = `gui/${opts.uid}/${opts.label ?? BISMUTH_DAEMON_UNIT.launchdLabel}`
    // `launchctl print` fails when no such job is loaded, which is the common case after
    // unregister; only a loaded job is booted out.
    if ((await opts.exec(['launchctl', 'print', target])).code === 0) {
        const r = await opts.exec(['launchctl', 'bootout', target])
        if (r.code !== 0)
            warnings.push(
                `launchctl bootout ${target} failed: ${r.stderr.trim() || `exit ${r.code}`}`,
            )
    }
    return warnings
}

/** The app's bismuth-service helper: from the running app's path when there is one, else from the
 *  app the installed daemon link points into. Null when neither names an app bundle. */
export function appServiceHelper(
    appPath: string | undefined,
    daemonBin: string,
): string | null {
    let app = appPath ?? null
    if (!app) {
        try {
            const real = realpathSync(daemonBin)
            const at = real.indexOf('.app/Contents/')
            if (at !== -1) app = real.slice(0, at + '.app'.length)
        } catch {
            /* no daemon link */
        }
    }
    return app ? join(app, 'Contents', 'MacOS', 'bismuth-service') : null
}
