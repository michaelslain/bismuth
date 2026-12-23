// The daemon as Bismuth's own background item. An app installed in /Applications ships the agent's
// plist inside its bundle (Contents/Library/LaunchAgents/com.bismuth.daemon.plist, from
// app/src-tauri/launchd/) and registers it through the bismuth-service helper (SMAppService), so
// macOS lists it under Bismuth, with the app's name and icon, in Login Items and in its "Background
// Items Added" notice. A plist written to ~/Library/LaunchAgents is a legacy agent instead, which
// macOS names after its executable ("bismuth-daemon") and files under "Unknown Developer"; that
// form stays for runs outside an installed bundle (dev, a copied daemon) and for Linux's systemd.
//
// A bundled plist is static, so the per-machine parts a written plist carried (PATH, working
// directory, log files) are applied by the daemon itself at start: adoptAgentEnv.
//
// The bundled agent needs an app signed with an Apple Team ID. macOS ignores a bundled agent's
// AssociatedBundleIdentifiers for an app without one, and launchd then cannot resolve the plist's
// relative BundleProgram: every start exits 78 (EX_CONFIG, "Invalid path"), while SMAppService
// still reports the agent `enabled`. A self-signed or ad-hoc build (docs/overview/install.md)
// therefore runs the written plist instead (canUseAppAgent).
import { closeSync, mkdirSync, openSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { augmentPath } from './childEnv'

/** The bundled plist's file name; SMAppService looks it up under Contents/Library/LaunchAgents. */
export const AGENT_PLIST = 'com.bismuth.daemon.plist'

/** The value of BISMUTH_DAEMON_AGENT that the bundled plist sets for the process launchd starts. */
export const AGENT_ENV_VALUE = 'app'

/** The `.app` directory a path lives in, or null when it is not inside one. */
export function appBundleOf(path: string): string | null {
    const at = path.indexOf('.app/Contents/')
    return at === -1 ? null : path.slice(0, at + '.app'.length)
}

/** The installed app that owns the daemon binary at `bin` (a link into the bundle on macOS), or
 *  null when the binary is not inside an app bundle. */
export function appOfDaemon(bin: string): string | null {
    try {
        return appBundleOf(realpathSync(bin))
    } catch {
        return null
    }
}

export interface AppAgentPaths {
    /** Contents/MacOS/bismuth-service, the SMAppService helper. */
    helper: string
    /** Contents/Library/LaunchAgents/com.bismuth.daemon.plist, the agent's bundled plist. */
    plist: string
}

export function appAgentPaths(app: string): AppAgentPaths {
    return {
        helper: join(app, 'Contents', 'MacOS', 'bismuth-service'),
        plist: join(app, 'Contents', 'Library', 'LaunchAgents', AGENT_PLIST),
    }
}

/** The Team ID `app` is signed with, or null for an ad-hoc or self-signed build (codesign prints
 *  `TeamIdentifier=not set`) or when codesign cannot read it. */
export function bundleTeamId(
    app: string,
    run: typeof spawnSync = spawnSync,
): string | null {
    const r = run('codesign', ['-dv', app], { encoding: 'utf8', timeout: 15_000 })
    const m = /^TeamIdentifier=(.+)$/m.exec(String(r.stderr || ''))
    const id = m?.[1]?.trim() ?? ''
    return id && id !== 'not set' ? id : null
}

/** Can the daemon run as `app`'s bundled agent? Only when the helper and plist ship in it and it is
 *  signed with a Team ID (see the header). */
export function canUseAppAgent(
    paths: AppAgentPaths,
    teamId: string | null,
    exists: (p: string) => boolean,
): boolean {
    return teamId !== null && exists(paths.helper) && exists(paths.plist)
}

/** Does launchd hold a job with `label` in this user's GUI domain right now? SMAppService's
 *  `enabled` says only that the agent is registered; this says launchd actually loaded it. */
export function launchdLoaded(
    label: string,
    uid: number = process.getuid?.() ?? 0,
    run: typeof spawnSync = spawnSync,
): boolean {
    return run('launchctl', ['print', `gui/${uid}/${label}`], { timeout: 15_000 }).status === 0
}

/** What bismuth-service reports for the agent. `requires-approval` means the user turned Bismuth
 *  off in System Settings → Login Items; `unknown` covers a failed or unparseable run. */
export type AgentStatus =
    | 'enabled'
    | 'not-registered'
    | 'requires-approval'
    | 'not-found'
    | 'unknown'

export type HelperRun = (
    helper: string,
    command: 'register' | 'unregister' | 'status',
) => { ok: boolean; status: AgentStatus; error?: string }

/** Run bismuth-service and parse its one-word status line. Never throws. */
export const runServiceHelper: HelperRun = (helper, command) => {
    const r = spawnSync(helper, [command], { encoding: 'utf8', timeout: 15_000 })
    const word = String(r.stdout || '').trim().split('\n').pop() ?? ''
    const status: AgentStatus = (
        ['enabled', 'not-registered', 'requires-approval', 'not-found'] as const
    ).includes(word as never)
        ? (word as AgentStatus)
        : 'unknown'
    return r.status === 0
        ? { ok: true, status }
        : {
              ok: false,
              status,
              error:
                  String(r.stderr || '').trim() ||
                  String(r.error ?? `exit ${r.status}`),
          }
}

/**
 * What `--ensure-installed` does for the app agent. PURE, like planEnsureInstalled.
 *
 * - `migrate`: a legacy plist from an older build is loaded; unload and delete it, then register.
 * - `register`: the agent is not registered (first install, or the app moved), or it is
 *   registered but launchd holds no job for it (an update replaced the bundle under it). The
 *   caller unregisters first in the second case, so the register is a fresh one.
 * - `blocked`: the user turned it off in Login Items. Their choice stands; nothing re-enables it.
 * - `restart`: registered, but the daemon is down, runs an older binary, or its PATH changed.
 * - `skip`: registered, running, current.
 */
export type AgentPlan = 'migrate' | 'register' | 'blocked' | 'restart' | 'skip'

export function planAppAgent(opts: {
    legacyPresent: boolean
    status: AgentStatus
    /** Does launchd hold the agent's job (launchdLoaded)? */
    loaded: boolean
    running: boolean
    binaryChanged: boolean
    pathChanged: boolean
}): AgentPlan {
    if (opts.legacyPresent) return 'migrate'
    if (opts.status === 'requires-approval') return 'blocked'
    if (opts.status !== 'enabled' || !opts.loaded) return 'register'
    return opts.running && !opts.binaryChanged && !opts.pathChanged
        ? 'skip'
        : 'restart'
}

/**
 * The build (binarySignature) whose move from the written plist to the app agent has begun but is
 * not proven: written before the plist is unloaded, removed once the agent's daemon runs. It has
 * two uses. An install killed halfway leaves it behind, so the next one still knows to put the
 * plist back. And a move that failed leaves it beside the restored plist, so this build is not
 * tried again: each try stops the running daemon, and the app installs at every launch.
 */
export function agentTrialFile(machineDir: string): string {
    return join(machineDir, 'daemon.agent-trial')
}

/** Does the written plist keep running the daemon, because this very build already failed to start
 *  as the app agent? A new build gets a new try. PURE. */
export function keepsWrittenPlist(opts: {
    legacyPresent: boolean
    /** agentTrialFile's contents, or null when there is none. */
    trial: string | null
    /** The installed binary's signature. */
    signature: string | null
}): boolean {
    return (
        opts.legacyPresent &&
        opts.signature !== null &&
        opts.trial === opts.signature
    )
}

/** The file holding the PATH the app agent runs with, written by `--ensure-installed` from the
 *  app's own (augmented) PATH, since a bundled plist cannot carry one. */
export function agentPathFile(machineDir: string): string {
    return join(machineDir, 'daemon.path')
}

/**
 * Called first in a daemon that launchd started from the bundled plist (BISMUTH_DAEMON_AGENT=app):
 * apply what a written plist sets for the process. The working directory is the machine dir; PATH
 * is the one `--ensure-installed` recorded (else launchd's bare PATH, augmented); stdout and
 * stderr are reopened onto the same log files, at fds 1 and 2, so the daemon's own output and
 * every inheriting child land there. open() takes the lowest free fd, which is the one just
 * closed. Never throws: a daemon with no logs still runs.
 */
export function adoptAgentEnv(
    machineDir: string,
    logsDir: string,
    env: NodeJS.ProcessEnv = process.env,
): void {
    if (env.BISMUTH_DAEMON_AGENT !== AGENT_ENV_VALUE) return
    try {
        mkdirSync(logsDir, { recursive: true })
        process.chdir(machineDir)
    } catch {
        /* the daemon creates these dirs again at start */
    }
    let path = ''
    try {
        path = readFileSync(agentPathFile(machineDir), 'utf8').trim()
    } catch {
        /* not recorded yet */
    }
    env.PATH = path || augmentPath(env.PATH)
    for (const [fd, name] of [
        [1, 'bismuth-daemon.stdout.log'],
        [2, 'bismuth-daemon.stderr.log'],
    ] as const) {
        try {
            closeSync(fd)
            openSync(join(logsDir, name), 'a')
        } catch {
            /* keep whatever launchd gave this fd */
        }
    }
}
