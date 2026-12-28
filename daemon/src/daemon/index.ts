import { mkdir, writeFile, unlink } from 'node:fs/promises'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { reconcileSeeds } from './seeds.ts'
import { restoreInterrupted } from './definitionGuard.ts'
import { dropOldCopies } from './oldCopies.ts'
import { makeKeptFolder } from '../../../core/src/keptFolder.ts'
import { PAGES } from '../../../core/src/daemonPages.ts'
import {
    startCronScheduler,
    stopCronScheduler,
    recoverInterruptedCrons,
    waitForRunningJobs,
} from './cron.ts'
import {
    startProcesses,
    stopProcesses,
    stopProcessesForVault,
    reapOrphans,
    startProcessTriggers,
    stopProcessTriggers,
    stopProcessTriggersForVault,
} from './process.ts'
import {
    startFileWatch,
    stopFileWatch,
    stopAllFileWatches,
} from './fileWatch.ts'
import { recoverInterruptedPages } from './pages.ts'
import { recoverInterruptedButtons } from './buttons.ts'
import { codexHomeDir } from './codexSession.ts'
import { heartbeatDevice, isOwner } from '../lib/owner.ts'
import {
    loadEnabledVaults,
    loadAllVaults,
    registeredVaultRoots,
} from '../lib/registry.ts'
import { clearVaultCodexLogin, pruneCodexHomes } from '../lib/codexHomes.ts'
import {
    daemonConfigPath,
    generateDaemonConfig,
    movedHome,
    servicePathOk,
    installDaemon,
    reloadDaemon,
    planEnsureInstalled,
    binarySignature,
    pidAlive,
    readDaemonPid,
    serviceFailure,
    waitForDaemon,
} from '../lib/platform.ts'
import { augmentPath } from '../lib/childEnv.ts'
import { closeInterruptedRuns, logActivity, retainActivityLogs } from '../lib/activityLog'
import { clearRecordings } from '../../../core/src/daemonRuns/userWrites.ts'
import { safeTick } from '../lib/safeTick'
import { appRemovalWatcher } from '../lib/appRemoval'
import {
    adoptAgentEnv,
    agentPathFile,
    agentTrialFile,
    appAgentPaths,
    appOfDaemon,
    bundleTeamId,
    canUseAppAgent,
    keepsWrittenPlist,
    launchdLoaded,
    planAppAgent,
    runServiceHelper,
} from '../lib/appAgent'
import {
    MACHINE_DIR,
    MACHINE_PID_FILE,
    MACHINE_BIN_SIG_FILE,
    MACHINE_LOGS_DIR,
    SHUTDOWN_TIMEOUT_MS,
    CRON_CHECK_INTERVAL_MS,
    LAUNCHD_LABEL,
    vaultPaths,
    type VaultContext,
} from '../lib/config.ts'
import stampConsole from '../lib/stampConsole'
import { startEmailBridge, stopEmailBridge } from './emailBridge'
import { seedPageNotices, forgetPageNotices } from './pageNotices'

// ONE machine process, many brains. Machine-level identity/runtime state lives in
// MACHINE_DIR; each enabled vault's brain (crons, processes, session) is booted
// here and reconciled on a timer so enabling/disabling a vault's daemon takes
// effect without restarting the runtime. `activeVaults` is the in-memory set of
// vault roots whose brain is currently live.
const activeVaults = new Set<string>()
/** Vaults whose leftovers from a previous daemon process this one has dealt with. A vault that was
 *  off when the daemon booted gets that pass the first time it is turned on. */
const recoveredVaults = new Set<string>()
/** The same for interrupted crons, marked only once that step is through, so a start that failed
 *  halfway finishes it on the next reconcile. (The rest must not repeat: a second reap could kill
 *  this process's own children.) */
const recoveredCrons = new Set<string>()
/** The last start error's kind for each vault that cannot start, so each reconcile's retry logs
 *  only a new one. */
const startFailures = new Map<string, string>()
/** Vaults whose start failed at daemon boot: what the last shutdown cut off there is still to be
 *  run again when they do start. */
const owedBootPass = new Set<string>()
let reconcileInterval: ReturnType<typeof setInterval> | null = null

/** A daemon lifecycle line. stampConsole (called first in main) adds the time. */
/** When this daemon process started: a run logged before it belongs to a previous process. */
const bootStartedAt = Date.now()

function log(message: string): void {
    console.log(message)
}

/** Machine-level dirs: the single PID/logs/identity home (NOT per-vault). */
async function ensureDirs(): Promise<void> {
    await mkdir(MACHINE_DIR, { recursive: true })
    await mkdir(MACHINE_LOGS_DIR, { recursive: true })
}

/** A vault's brain dirs under <root>/.daemon, created before we touch its state. */
async function ensureVaultDirs(ctx: VaultContext): Promise<void> {
    await Promise.all(
        [
            ctx.memoryDir,
            ctx.cronsDir,
            ctx.processesDir,
            ctx.logsDir,
        ].map(dir => mkdir(dir, { recursive: true })),
    )
    makeKeptFolder(ctx.root, PAGES)

    // Seed every registered default that's MISSING (identity, the default crons, and any seedable
    // added in future versions) in one declarative, incremental pass — a new default lands here on
    // the next brain-start for already-set-up vaults too. Refreshable seeds (the default crons) also
    // get upgraded in place IF the on-disk file still matches a known prior stock version — a
    // user-customized cron is never touched. See seeds.ts.
    const seeded = await reconcileSeeds(ctx)
    if (seeded.refreshed.length > 0)
        log(
            `[${ctx.name}] upgraded seeded crons: ${seeded.refreshed.join(', ')}`,
        )
    if (seeded.customized.length > 0)
        log(
            `[${ctx.name}] left customized crons untouched: ${seeded.customized.join(', ')}`,
        )
}

async function writePid(): Promise<void> {
    await writeFile(MACHINE_PID_FILE, String(process.pid), 'utf-8')
    // ensureInstalled compares this against the installed binary to tell a stale process apart
    // from a current one; a missing file reads as stale, so one restart follows.
    const sig = binarySignature(process.execPath)
    if (sig !== null) await writeFile(MACHINE_BIN_SIG_FILE, sig, 'utf-8')
}

async function removePid(): Promise<void> {
    try {
        await unlink(MACHINE_PID_FILE)
    } catch {}
}

async function shutdown(signal: string): Promise<void> {
    log(`Received ${signal}, shutting down...`)
    if (reconcileInterval !== null) {
        clearInterval(reconcileInterval)
        reconcileInterval = null
    }
    stopCronScheduler()
    stopEmailBridge()
    // stopProcessTriggers() + stopAllFileWatches() + stopProcesses() are global — they tear down
    // every vault's trigger loops, file watchers, + managed children in one pass.
    stopProcessTriggers()
    stopAllFileWatches()
    await waitForRunningJobs(SHUTDOWN_TIMEOUT_MS)
    await stopProcesses()
    activeVaults.clear()
    await removePid()
    log('Daemon stopped')
    process.exit(0)
}

/**
 * Bring one vault's brain online: ensure dirs, (re)start its processes + trigger
 * loop. The first time this process starts a vault, at daemon `boot` or when it is
 * enabled later (reconcile), it also clears what a previous daemon left in it: open
 * runs, stuck pages and buttons, orphaned processes, interrupted crons. The scheduler
 * may already be ticking then, so each of those touches only what began before
 * `bootStartedAt` or what no run of this process holds.
 *
 * Sessions are NOT started here — they are minted on demand by whatever fires
 * (cron/page/message), and gated on ownership by sendMessage itself.
 */
async function startVault(
    ctx: VaultContext,
    opts: { boot: boolean },
): Promise<void> {
    const recover = !recoveredVaults.has(ctx.root)
    // Before anything reads a cron or a process file: a run that the previous daemon died in may have left them changed.
    restoreInterrupted(ctx.root)
    await ensureVaultDirs(ctx)

    // A recording marker left by a daemon that died would keep the app noting its saves. At boot no
    // run of this process is recording yet, so they all go, before any interrupted cron is re-fired.
    // On a later first start one may be; the markers name their process, and core drops dead ones.
    if (opts.boot) {
        try {
            clearRecordings(ctx.root)
        } catch (err) {
            log(`Could not clear run recordings for ${ctx.name}: ${err}`)
        }
    }

    // Retention runs here rather than on a ticker — brain-start is the one moment the daemon is
    // guaranteed to touch this vault, and a day-granular window does not need finer timing. Same
    // opportunistic shape as the daemon inbox's own GC. `daemon.keepLogs` keeps every day file.
    const pruned = await retainActivityLogs(ctx)
    if (pruned > 0) log(`Pruned ${pruned} expired activity log(s) for ${ctx.name}`)
    dropOldCopies(ctx)

    // Runs the previous daemon died in get a closing row (with their run and files), before an
    // interrupted cron is re-fired below. A run started since boot is this process's own and stays.
    if (recover) {
        const closed = await closeInterruptedRuns(ctx, bootStartedAt)
        if (closed > 0) log(`Closed ${closed} interrupted run(s) for ${ctx.name}`)
        // Pages and buttons left `working` by that daemon, so they can be pressed again.
        await recoverInterruptedPages(ctx, isOwner, bootStartedAt)
        await recoverInterruptedButtons(ctx, isOwner, bootStartedAt)
    }

    // Reap orphans from a previous daemon instance BEFORE starting fresh children.
    // Without this, processes that survived the previous daemon's exit end up
    // running alongside the new children — accumulating duplicates per restart.
    if (recover) await reapOrphans(ctx)
    recoveredVaults.add(ctx.root)

    // Start background processes + the trigger watcher (external programs flip a
    // process's frontmatter + drop a trigger file; the loop reconciles runtime↔disk).
    await startProcesses(ctx)
    startProcessTriggers(ctx)

    // Start the ONE file watcher for this vault (fans debounced changes out across every
    // `on: file-change` cron — see fileWatch.ts). Safe to (re)start on every startVault call;
    // startFileWatch no-ops if this vault already has a live watcher.
    // Pages already in the inbox are seen, not new: only pages filed from here on are announced.
    await seedPageNotices(ctx)
    startFileWatch(ctx)

    // Recover crons interrupted by the previous shutdown. At boot this is BEFORE the scheduler
    // runs (recovery populates the in-memory running set so catch-up skips them); on a later
    // first start it only clears the stale entries, and the ticking scheduler decides what is due:
    // the interruption may be weeks old. A vault that failed at boot is run again late: the live tick's
    // own runs are left alone. Safe before session init: fireJob uses newSession: true.
    if (!recoveredCrons.has(ctx.root)) {
        await recoverInterruptedCrons(ctx, {
            before: bootStartedAt,
            refire: opts.boot || owedBootPass.has(ctx.root),
        })
        recoveredCrons.add(ctx.root)
    }

    // NO persistent session is woken here. Booting one used to mint a whole conversation per daemon
    // start ("You are now running as a background daemon…"), which surfaced on the user's chat page
    // and reappeared on every relaunch — while serving no purpose: nothing resumes it. Every real
    // caller (fireJob, pages, dream) passes `newSession: true` and mints its own thread on demand.
    // The daemon still runs chats when its crons fire; it just no longer keeps an idle one open.

    // Deliberately no `detail: ctx.root`: this log lives INSIDE that vault and every reader
    // already scopes its query to one vault, so the absolute path adds nothing — while
    // GET /daemon/logs is ungated like its sibling daemon routes, so it would be the one
    // genuinely new piece of host filesystem layout those callers could read.
    await logActivity(ctx, {
        kind: 'daemon',
        name: ctx.name,
        event: 'brain-started',
    })

    activeVaults.add(ctx.root)
}

/** startVault, keeping one vault's failure from the others. A failed start is torn down again, so
 *  nothing of it keeps running and the next reconcile tries the whole of it again. */
async function tryStartVault(
    ctx: VaultContext,
    opts: { boot: boolean },
): Promise<boolean> {
    try {
        await startVault(ctx, opts)
        startFailures.delete(ctx.root)
        owedBootPass.delete(ctx.root)
        return true
    } catch (err) {
        // By error code where there is one: the folders are made at once, so the path an error
        // names differs from try to try.
        const kind = (err as NodeJS.ErrnoException)?.code ?? String(err)
        if (startFailures.get(ctx.root) !== kind)
            log(`Could not start the brain for ${ctx.name} (${ctx.root}): ${err}`)
        startFailures.set(ctx.root, kind)
        if (opts.boot) owedBootPass.add(ctx.root)
        try {
            await stopVault(ctx)
        } catch (stopErr) {
            log(`Could not clean up after ${ctx.name}: ${stopErr}`)
        }
        return false
    }
}

/** Boot every enabled vault's brain, then the machine-wide loops. */
export async function bootVaults(startLoops: () => void): Promise<void> {
    for (const ctx of await loadEnabledVaults()) {
        if (await tryStartVault(ctx, { boot: true }))
            log(`Vault brain started: ${ctx.name} (${ctx.root})`)
    }
    startLoops()
}

/** Codex housekeeping over every registered vault, enabled or not (lib/codexHomes.ts). Best-effort:
 *  nothing here may keep the daemon from starting. */
async function tidyCodexHomes(): Promise<void> {
    const roots = await registeredVaultRoots()
    if (roots === null) return
    for (const root of roots) {
        try {
            if (await clearVaultCodexLogin(vaultPaths(root).daemonDir))
                log(
                    `Deleted the Codex login kept inside the vault ${root}; the daemon uses the one \`codex login\` makes`,
                )
        } catch (err) {
            log(`Could not take the Codex login out of the vault ${root}: ${err}`)
        }
    }
    const pruned = await pruneCodexHomes(
        join(MACHINE_DIR, 'codex'),
        new Set(roots.map(r => basename(codexHomeDir(r)))),
    )
    if (pruned.length > 0)
        log(`Pruned ${pruned.length} Codex home(s) of removed vaults`)
}

/** Tear down one vault's brain. NEVER deletes on-disk state — disable = pause. */
async function stopVault(ctx: VaultContext): Promise<void> {
    stopProcessTriggersForVault(ctx)
    await stopProcessesForVault(ctx)
    stopFileWatch(ctx)
    forgetPageNotices(ctx)
    activeVaults.delete(ctx.root)
}

/**
 * Periodic reconcile: diff the registry against the live `activeVaults` set so a
 * vault that opted into (or out of) the daemon takes effect without a restart.
 * The cron scheduler self-multiplexes (it re-reads loadEnabledVaults() each tick),
 * so reconcile only manages the per-vault process supervision + session.
 */
export async function reconcileVaults(): Promise<void> {
    let all: Array<{ ctx: VaultContext; enabled: boolean }>
    try {
        all = await loadAllVaults()
    } catch (err) {
        log(`Reconcile failed to load vaults: ${err}`)
        return
    }

    const seen = new Set<string>()

    for (const { ctx, enabled } of all) {
        seen.add(ctx.root)
        const active = activeVaults.has(ctx.root)
        if (!enabled) {
            startFailures.delete(ctx.root)
            owedBootPass.delete(ctx.root)
        }
        if (enabled && !active) {
            const retry = startFailures.has(ctx.root)
            if (!retry)
                log(
                    `Reconcile: vault enabled, starting brain for ${ctx.name} (${ctx.root})`,
                )
            if ((await tryStartVault(ctx, { boot: false })) && retry)
                log(`Vault brain started: ${ctx.name} (${ctx.root})`)
        } else if (!enabled && active) {
            log(
                `Reconcile: vault disabled, pausing brain for ${ctx.name} (${ctx.root})`,
            )
            await stopVault(ctx)
        }
    }

    for (const root of startFailures.keys())
        if (!seen.has(root)) startFailures.delete(root)
    for (const root of owedBootPass) if (!seen.has(root)) owedBootPass.delete(root)

    // A vault dropped from the registry entirely (not just disabled) won't appear
    // in loadAllVaults(); pause its brain so its processes don't leak forever.
    for (const root of [...activeVaults]) {
        if (!seen.has(root)) {
            log(
                `Reconcile: vault no longer registered, pausing brain for ${root}`,
            )
            await stopVault(vaultPaths(root))
        }
    }
}

async function main(): Promise<void> {
    // Started from the app bundle's plist: take the PATH, working dir and log files a written
    // plist would have set, before anything logs.
    adoptAgentEnv(MACHINE_DIR, MACHINE_LOGS_DIR)
    stampConsole()
    await ensureDirs()
    await writePid()
    log(`Daemon starting (PID ${process.pid})`)

    // Heartbeat this device immediately so it's selectable before the first tick,
    // then report ownership once for this boot pass. The gate itself lives in
    // sendMessage (a non-owner's crons still tick, but every session call throws).
    await heartbeatDevice()
    if (!(await isOwner()))
        log('Not the owner device — idling (heartbeating only, no sessions)')

    await tidyCodexHomes()

    // Then the cron scheduler (one tick loop that fans out across every enabled
    // vault on each tick — it re-reads loadEnabledVaults(), so newly enabled vaults
    // get their crons fired without a restart).
    await bootVaults(() => {
        startCronScheduler()
        startEmailBridge()
    })
    log('Cron scheduler started')

    // Reconcile per-vault process supervision + sessions on a timer so the set of
    // running brains tracks settings.daemon.enabled across all vaults.
    // A daemon linked into Bismuth.app removes its own service once the app is deleted.
    const appRemoved = appRemovalWatcher()
    reconcileInterval = setInterval(() => {
        if (appRemoved?.()) {
            log('Bismuth.app was removed — removing the daemon service')
            return
        }
        void safeTick('reconcile', reconcileVaults)
    }, CRON_CHECK_INTERVAL_MS)
    log('Vault reconcile loop started')

    process.on('unhandledRejection', err => {
        console.error(`[daemon] unhandled rejection: ${err}`)
    })

    // Graceful shutdown
    process.on('SIGTERM', () => shutdown('SIGTERM'))
    process.on('SIGINT', () => shutdown('SIGINT'))
}

// ── CLI modes (invoked by core's install-on-boot) ───────────────────────────
// `--ensure-installed`: install the service that keeps the daemon running while the app is closed.
// A daemon linked into an installed Bismuth.app signed with a Team ID registers the bundle's own
// launchd agent (ensureAppAgent), unless BISMUTH_HOME moved the machine folder: the bundled plist is
// static and cannot name it. Anything else (re)writes the launchd/systemd unit that runs THIS binary
// at its stable installed path (~/.bismuth/bin/bismuth-daemon, via BISMUTH_DAEMON_BIN) and loads it. `--status`: report install + liveness.
// Anything else runs the daemon loop (the service's normal launch).
async function ensureInstalled(): Promise<void> {
    const bin = process.env.BISMUTH_DAEMON_BIN || process.execPath
    const unwritable = [bin, MACHINE_DIR].find(p => !servicePathOk(p))
    if (unwritable) {
        console.error(`[daemon] install failed: a service cannot run from a folder with this name: ${JSON.stringify(unwritable)}`)
        process.exit(1)
    }
    await mkdir(MACHINE_LOGS_DIR, { recursive: true })
    // A Finder-launched GUI app inherits launchd's bare PATH (`/usr/bin:/bin:/usr/sbin:/sbin`) at
    // install time; handing that straight to the service starves the daemon (and every cron worker
    // it spawns) of the CLI's install dirs. Augment it so the service's PATH includes
    // /usr/local/bin, /opt/homebrew/bin, and ~/.bismuth/bin — defense in depth alongside the
    // per-worker env PATH in session.ts. See childEnv.ts (Bug #105).
    const envPath = augmentPath(process.env.PATH)
    const app = process.platform === 'darwin' ? appOfDaemon(bin) : null
    const agent = app ? appAgentPaths(app) : null
    const before = runningPid()
    let undo = () => {}
    if (app && agent) {
        const moved = movedHome() !== null
        const usable = !moved && canUseAppAgent(agent, bundleTeamId(app), existsSync)
        const failedBefore = keepsWrittenPlist({
            legacyPresent: existsSync(daemonConfigPath()),
            trial: readTrimmed(agentTrialFile(MACHINE_DIR)),
            signature: binarySignature(bin),
        })
        if (usable && !failedBefore)
            return ensureAppAgent(bin, agent.helper, envPath, before)
        // A build without a Team ID cannot run the bundled agent (appAgent.ts), and the agent cannot
        // carry a moved BISMUTH_HOME, so the written plist runs the daemon. The agent an earlier
        // build registered holds the same label, and the written plist cannot load until it is gone.
        // Once the plist is written, the label is its job: SMAppService then reports `enabled` for it,
        // and unregistering would stop it.
        if (!usable && existsSync(agent.helper) && !existsSync(daemonConfigPath())) {
            const was = await dropAppAgent(
                agent.helper,
                moved ? 'app agent cannot carry BISMUTH_HOME' : 'app agent needs a Team ID signature',
            )
            if (was === 'turned-off') return
            // The agent of the person's own ~/.bismuth: put it back when this folder's daemon does not start.
            if (moved && was === 'dropped' && canUseAppAgent(agent, bundleTeamId(app), existsSync))
                undo = () => {
                    spawnSync('launchctl', ['unload', daemonConfigPath()])
                    rmSync(daemonConfigPath(), { force: true })
                    runServiceHelper(agent.helper, 'register')
                }
        }
    }
    const configPath = daemonConfigPath()
    const config = writtenConfig(bin, envPath)
    // Never bounce a healthy, already-correct service — see planEnsureInstalled. core runs this on
    // every app boot, so an unconditional unload/load meant opening Bismuth killed any in-flight
    // cron session and re-armed it on the short retry cooldown.
    let existingConfig: string | null = null
    try {
        existingConfig = readFileSync(configPath, 'utf8')
    } catch {
        /* absent or unreadable → null */
    }
    // null: a daemon from before the signature file, treated as changed
    const startedSig = readTrimmed(MACHINE_BIN_SIG_FILE)
    const plan = planEnsureInstalled({
        existingConfig,
        desiredConfig: config,
        running: isDaemonRunning(),
        binaryChanged: startedSig !== binarySignature(bin),
    })
    if (plan === 'skip') {
        console.log(
            `[daemon] service already current and running — leaving it alone (${LAUNCHD_LABEL})`,
        )
        return
    }
    const res =
        plan === 'reload'
            ? await reloadDaemon(configPath, config)
            : await installDaemon(configPath, config)
    if (!res.ok) {
        undo()
        console.error(`[daemon] install failed: ${res.error}`)
        process.exit(1)
    }
    await requireRunning(before, undo)
    console.log(
        `[daemon] service ${plan === 'reload' ? 'reloaded' : 'installed'}: ${configPath} (${LAUNCHD_LABEL})`,
    )
}

/** The launchd plist or systemd unit that runs `bin` for this machine folder. */
const writtenConfig = (bin: string, envPath: string) =>
    generateDaemonConfig({
        programArgs: [bin],
        logsDir: MACHINE_LOGS_DIR,
        workDir: MACHINE_DIR,
        envPath,
        home: movedHome(),
    })

/** A small file's trimmed text, or null when it is absent or unreadable. */
function readTrimmed(path: string): string | null {
    try {
        return readFileSync(path, 'utf8').trim()
    } catch {
        return null
    }
}

/** The live daemon's pid, or null. */
function runningPid(): number | null {
    const pid = readDaemonPid()
    return pid !== null && pidAlive(pid) ? pid : null
}

/** Exit 1 unless a daemon other than `before` comes up: launchd accepts a job it cannot start, so
 *  only a live process proves the service works (platform.ts, waitForDaemon). `undo` runs first. */
async function requireRunning(before: number | null, undo?: () => void): Promise<void> {
    if ((await waitForDaemon({ notPid: before })) !== null) return
    const why = serviceFailure()
    undo?.()
    console.error(
        `[daemon] install failed: the service did not start the daemon (${why}); its output is in ${MACHINE_LOGS_DIR}`,
    )
    process.exit(1)
}

/** Unregister the bundled agent an earlier build registered, and boot out its job. `turned-off`
 *  means the user did so in Login Items: that choice stands, and nothing is installed. `none` means there
 *  was no agent. `why` is what the log says about it. */
async function dropAppAgent(helper: string, why: string): Promise<'turned-off' | 'none' | 'dropped'> {
    const status = runServiceHelper(helper, 'status').status
    if (status === 'requires-approval') {
        console.log(
            `[daemon] app agent is turned off in System Settings → Login Items — leaving it off (${LAUNCHD_LABEL})`,
        )
        return 'turned-off'
    }
    if (status !== 'enabled') return 'none'
    runServiceHelper(helper, 'unregister')
    if (launchdLoaded(LAUNCHD_LABEL))
        spawnSync('launchctl', ['bootout', `gui/${process.getuid?.() ?? 0}/${LAUNCHD_LABEL}`])
    await waitForUnload()
    console.log(
        `[daemon] ${why} — unregistered it for the written plist (${LAUNCHD_LABEL})`,
    )
    return 'dropped'
}

/**
 * `--ensure-installed` for an app in /Applications: register the bundle's own agent through
 * bismuth-service (daemon/src/lib/appAgent.ts), after unloading and deleting the legacy plist an
 * older build wrote. The PATH a written plist carried goes to daemon.path, which the agent reads
 * at start; a changed PATH restarts it like a changed binary does.
 */
async function ensureAppAgent(
    bin: string,
    helper: string,
    envPath: string,
    before: number | null,
): Promise<void> {
    const legacy = daemonConfigPath()
    const pathFile = agentPathFile(MACHINE_DIR)
    const recordedPath = readTrimmed(pathFile) ?? '' // '' on first install
    if (recordedPath !== envPath) writeFileSync(pathFile, `${envPath}\n`)
    // null: a daemon from before the signature file, treated as changed
    const startedSig = readTrimmed(MACHINE_BIN_SIG_FILE)
    const status = runServiceHelper(helper, 'status')
    const loaded = launchdLoaded(LAUNCHD_LABEL)
    const plan = planAppAgent({
        legacyPresent: existsSync(legacy),
        status: status.status,
        loaded,
        running: isDaemonRunning(),
        binaryChanged: startedSig !== binarySignature(bin),
        pathChanged: recordedPath !== envPath,
    })
    if (plan === 'skip') {
        rmSync(agentTrialFile(MACHINE_DIR), { force: true }) // it runs: a move, if any, worked
        console.log(
            `[daemon] app agent already current and running — leaving it alone (${LAUNCHD_LABEL})`,
        )
        return
    }
    if (plan === 'blocked') {
        console.log(
            `[daemon] app agent is turned off in System Settings → Login Items — leaving it off (${LAUNCHD_LABEL})`,
        )
        return
    }
    // A move from the written plist, begun now or by an install that was killed before it ended.
    const trialFile = agentTrialFile(MACHINE_DIR)
    const moving = plan === 'migrate' || existsSync(trialFile)
    if (plan === 'restart') {
        const uid = process.getuid?.() ?? 0
        const r = spawnSync('launchctl', [
            'kickstart',
            '-k',
            `gui/${uid}/${LAUNCHD_LABEL}`,
        ])
        const error =
            r.status === 0
                ? undefined
                : `launchctl kickstart failed: ${r.stderr?.toString().trim()}`
        if (moving && !(await agentStarted(error, before)))
            return restoreWrittenPlist(bin, helper, envPath, before, error)
        if (error) {
            console.error(`[daemon] install failed: ${error}`)
            process.exit(1)
        }
        await requireRunning(before)
        rmSync(trialFile, { force: true })
        console.log(`[daemon] app agent restarted (${LAUNCHD_LABEL})`)
        return
    }
    if (plan === 'migrate') {
        writeFileSync(trialFile, `${binarySignature(bin) ?? ''}\n`)
        // The legacy job holds the same label; it has to be gone before the agent can load.
        spawnSync('launchctl', ['unload', legacy])
        rmSync(legacy, { force: true })
        await waitForExit(before)
        await waitForUnload()
    }
    // Registered, yet launchd holds no job: an update replaced the bundle under the agent. A
    // register on top of the old registration does nothing, so it starts from unregistered.
    if (status.status === 'enabled' && !loaded) runServiceHelper(helper, 'unregister')
    const r = runServiceHelper(helper, 'register')
    const error = r.ok ? undefined : r.error || `register reported ${r.status}`
    if (
        moving &&
        (status.status === 'requires-approval' ||
            r.status === 'requires-approval')
    ) {
        // Off in Login Items: loading the plist again would undo the user's choice.
        rmSync(trialFile, { force: true })
        console.log(
            `[daemon] app agent is turned off in System Settings → Login Items — leaving it off (${LAUNCHD_LABEL})`,
        )
        return
    }
    if (moving && !(await agentStarted(error, before)))
        return restoreWrittenPlist(bin, helper, envPath, before, error)
    if (error) {
        console.error(`[daemon] install failed: ${error}`)
        process.exit(1)
    }
    await requireRunning(before)
    rmSync(trialFile, { force: true })
    console.log(
        `[daemon] app agent ${plan === 'migrate' ? 'replaced the legacy plist' : 'registered'}: ${r.status} (${LAUNCHD_LABEL})`,
    )
}

/** How long a move to the app agent waits for its daemon. Shorter than an ordinary start, because
 *  putting the plist back and waiting for that daemon has to fit in core's limit as well. */
const AGENT_TRIAL_MS = 10_000

/** Wait for the daemon an unload stopped to be gone: it may still be finishing a cron, and that time
 *  must not count against the agent's trial. */
async function waitForExit(pid: number | null): Promise<void> {
    const deadline = Date.now() + SHUTDOWN_TIMEOUT_MS + 2_000
    while (pid !== null && pidAlive(pid) && Date.now() < deadline)
        await new Promise(r => setTimeout(r, 100))
}

/** Wait until launchd holds no job under the label. The daemon it stopped may be another folder's, whose
 *  pid is not in this one's pid file, and nothing loads under the label while it finishes a cron. */
async function waitForUnload(): Promise<void> {
    const deadline = Date.now() + SHUTDOWN_TIMEOUT_MS + 2_000
    while (launchdLoaded(LAUNCHD_LABEL) && Date.now() < deadline)
        await new Promise(r => setTimeout(r, 100))
}

/** Did the agent's daemon come up? An error from launchd or the helper is already the answer. */
async function agentStarted(
    error: string | undefined,
    before: number | null,
): Promise<boolean> {
    if (error) return false
    return (await waitForDaemon({ notPid: before, timeoutMs: AGENT_TRIAL_MS })) !== null
}

/** Undo a move to the app agent that left no daemon running: drop the agent, which holds the same
 *  label, then write and load the plist again. The trial file stays, so the next launch leaves this
 *  plist alone (keepsWrittenPlist). */
async function restoreWrittenPlist(
    bin: string,
    helper: string,
    envPath: string,
    before: number | null,
    error: string | undefined,
): Promise<void> {
    const why = error ?? serviceFailure()
    // Named for this build even when an older one began the move: this is the build that failed.
    writeFileSync(
        agentTrialFile(MACHINE_DIR),
        `${binarySignature(bin) ?? ''}\n`,
    )
    runServiceHelper(helper, 'unregister')
    if (launchdLoaded(LAUNCHD_LABEL))
        spawnSync('launchctl', ['bootout', `gui/${process.getuid?.() ?? 0}/${LAUNCHD_LABEL}`])
    const configPath = daemonConfigPath()
    const res = await installDaemon(configPath, writtenConfig(bin, envPath))
    if (!res.ok) {
        console.error(
            `[daemon] install failed: the app agent did not start (${why}) and the written plist did not load: ${res.error}`,
        )
        process.exit(1)
    }
    await requireRunning(before)
    console.log(
        `[daemon] app agent did not start (${why}) — put the written plist back: ${configPath} (${LAUNCHD_LABEL})`,
    )
}

/**
 * Is a daemon process actually alive right now? Liveness, not mere presence: the pid file
 * survives a crash / SIGKILL (removePid only runs on graceful shutdown), so check the pid is
 * actually alive — matching how core's daemon.ts / daemonGraph.ts gate "running". Shared by
 * `--status` and by ensureInstalled's decision not to bounce a healthy service.
 */
function isDaemonRunning(): boolean {
    const pid = readDaemonPid()
    return pid !== null && pidAlive(pid)
}

function printStatus(): void {
    const bin = process.env.BISMUTH_DAEMON_BIN || process.execPath
    const app = process.platform === 'darwin' ? appOfDaemon(bin) : null
    const helper = app ? appAgentPaths(app).helper : null
    const installed =
        existsSync(daemonConfigPath()) ||
        (!!helper &&
            existsSync(helper) &&
            runServiceHelper(helper, 'status').status === 'enabled' &&
            launchdLoaded(LAUNCHD_LABEL))
    console.log(
        JSON.stringify({
            installed,
            running: isDaemonRunning(),
            label: LAUNCHD_LABEL,
        }),
    )
}

const mode = process.argv[2]
// A test loads this module for the boot and reconcile passes alone. An env seam, because
// `import.meta.main` is always false inside a compiled binary on Windows.
if (process.env.BISMUTH_DAEMON_IMPORT_ONLY === '1') {
    // nothing runs
} else if (mode === '--ensure-installed') {
    ensureInstalled()
        .then(() => process.exit(0))
        .catch(err => {
            console.error(err)
            process.exit(1)
        })
} else if (mode === '--status') {
    printStatus()
    process.exit(0)
} else {
    main().catch(err => {
        console.error(`Fatal error: ${err}`)
        process.exit(1)
    })
}
