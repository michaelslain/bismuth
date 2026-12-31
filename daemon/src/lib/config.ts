import { join } from 'node:path'
import { bismuthHome } from '../../../core/src/bismuthHome.ts'

// ── One runtime, many brains ──────────────────────────────────────────────────
// The daemon is a single machine process that multiplexes per-vault brains. Machine-
// level identity + runtime state live in MACHINE_DIR (one device, one owner, reachable
// from mobile). Each vault's brain — memory, crons, processes, conversation session —
// lives under <vault>/.daemon, resolved by vaultPaths() into a VaultContext that is
// threaded through session/cron/process so concurrent vaults never collide.

/** Machine-level daemon home: device-id, owner.json, devices.json, daemon.pid, logs,
 *  and vaults.json (the registry of known vault roots). NOT per-vault. */
export const MACHINE_DIR =
    process.env.BISMUTH_DAEMON_DIR || bismuthHome('daemon')
export const MACHINE_PID_FILE = join(MACHINE_DIR, 'daemon.pid')
/** `<size>:<mtimeMs>` of the binary the running daemon started from, written at startup. */
export const MACHINE_BIN_SIG_FILE = join(MACHINE_DIR, 'daemon.bin-sig')
export const MACHINE_LOGS_DIR = join(MACHINE_DIR, 'logs')
/** JSON array of absolute vault roots the daemon knows about (written by Bismuth core).
 *  FROZEN FORMAT: a plain array of path STRINGS. Bismuth core and this binary are versioned and
 *  updated independently, so an element that stops being a string is a silent kill switch for
 *  whichever side is older — new per-vault metadata goes in a sibling file, never in here. */
export const VAULTS_FILE = join(MACHINE_DIR, 'vaults.json')

/** `{ "<abs vault root>": "<ISO>" }` — when each registered vault was last observed in use.
 *  The sibling of {@link VAULTS_FILE} rather than a field inside it (see above). Advisory only:
 *  core's registry TTL reads it, nothing else does, and losing it costs one TTL cycle. Core owns
 *  its EXISTENCE; this process only refreshes entries in a file core already created. */
export const VAULTS_SEEN_FILE = join(MACHINE_DIR, 'vaults-seen.json')

/** Resolved per-vault brain paths. Everything the runtime touches for one vault. */
export interface VaultContext {
    /** Vault root — also the session cwd. */
    root: string
    /** Daemon display name (settings.daemon.name; "" falls back to "daemon"). */
    name: string
    /**
     * The REQUESTED daemon backend (settings.daemon.backend — "claude" default, or e.g. "codex").
     * NOT the security gate: session.ts's sendMessage still routes every choice through
     * resolveDaemonBackend, which refuses any non-Claude backend for a vault with hidden notes and
     * degrades to "claude" regardless of what this field says. Defaults to "claude" so every
     * existing caller that builds a VaultContext without naming one keeps today's exact behavior.
     */
    backend: string
    /** settings.codex.writeAgentsMd — opt-in, default false. Only consulted when {@link backend} is
     *  actually "codex", and only for an OPTIONAL AGENTS.md block: Codex's persona itself rides
     *  `developer_instructions` on every call (codexSession.ts), Claude's rides its system prompt. */
    codexWriteAgentsMd: boolean
    /** settings.daemon.inheritUserMcp — opt-in, default false. When true, buildQueryOptions sets
     *  `settingSources: ['user']` so the session also sees this machine's own MCP servers and
     *  plugins. Never 'project'/'local': cwd is the vault root, i.e. user content. */
    inheritUserMcp: boolean
    /** settings.daemon.email — the inbox <-> email bridge (daemon/src/daemon/emailBridge.ts). Off
     *  by default; `address` is where a fresh email becomes a new page ('' = replies only). */
    email: { enabled: boolean; address: string }
    /** settings.daemon.keepLogs — off by default. On: the activity log is never pruned
     *  (pruneActivityLogs is skipped at brain-start) and every Claude session's transcript is copied
     *  into {@link sessionLogsDir} after each turn (lib/sessionArchive.ts). */
    keepLogs: boolean
    /** settings.daemon.saveSessions — off by default. On: the dream reads what is new in this vault's chats
     *  (daemon/newChats.ts). */
    learnsFromChats: boolean | undefined
    daemonDir: string
    memoryDir: string
    cronsDir: string
    processesDir: string
    logsDir: string
    /** <root>/.daemon/logs/sessions — archived session transcripts, written only under keepLogs. */
    sessionLogsDir: string
    /** <root>/.daemon/identity.md — the user-editable system prompt (personality/voice). */
    identityFile: string
    sessionFile: string
    lastFiredFile: string
    runningFile: string
    triggerDir: string
    processTriggerDir: string
    /** <root>/.daemon/pages — daemon-authored inbox pages (core/src/daemonPages.ts writes/reads
     *  the .md + its .state sidecar; this runtime only reads the sidecar + drops trigger files). */
    pagesDir: string
    pageStateDir: string
    pageTriggerDir: string
    /** <root>/.daemon/buttons — ```button jobs: core writes `.state/<key>.json` + drops
     *  `.triggers/<key>`; this runtime only reads the sidecar and writes done/failed. */
    buttonsDir: string
    buttonStateDir: string
    buttonTriggerDir: string
    /** <root>/.daemon/pages/.email/state.json — which pages were mailed under which Message-ID. */
    emailStateFile: string
}

/** Compute a vault's brain paths under <root>/.daemon. */
export function vaultPaths(
    root: string,
    name: string = 'daemon',
    backend: string = 'claude',
    codexWriteAgentsMd: boolean = false,
    inheritUserMcp: boolean = false,
): VaultContext {
    const daemonDir = join(root, '.daemon')
    const cronsDir = join(daemonDir, 'crons')
    const processesDir = join(daemonDir, 'processes')
    const pagesDir = join(daemonDir, 'pages')
    const buttonsDir = join(daemonDir, 'buttons')
    return {
        root,
        name: name.trim() || 'daemon',
        backend: backend.trim() || 'claude',
        codexWriteAgentsMd,
        inheritUserMcp,
        email: { enabled: false, address: '' },
        keepLogs: false,
        learnsFromChats: false,
        daemonDir,
        memoryDir: join(daemonDir, 'memory'),
        cronsDir,
        processesDir,
        logsDir: join(daemonDir, 'logs'),
        sessionLogsDir: join(daemonDir, 'logs', 'sessions'),
        identityFile: join(daemonDir, 'identity.md'),
        sessionFile: join(daemonDir, 'session-id'),
        lastFiredFile: join(cronsDir, '.last-fired.json'),
        runningFile: join(cronsDir, '.running.json'),
        triggerDir: join(cronsDir, '.triggers'),
        processTriggerDir: join(processesDir, '.triggers'),
        pagesDir,
        pageStateDir: join(pagesDir, '.state'),
        pageTriggerDir: join(pagesDir, '.triggers'),
        buttonsDir,
        buttonStateDir: join(buttonsDir, '.state'),
        buttonTriggerDir: join(buttonsDir, '.triggers'),
        emailStateFile: join(pagesDir, '.email', 'state.json'),
    }
}

// ── Timeouts & intervals ────────────────────────────────────────────────────

/** Default cron job session timeout in seconds */
export const DEFAULT_CRON_TIMEOUT = 300

/** How often the cron scheduler checks for jobs to fire */
export const CRON_CHECK_INTERVAL_MS = 60_000

/** How often to check for manual trigger files */
export const TRIGGER_CHECK_INTERVAL_MS = 5_000

/** How long to wait for running jobs during shutdown */
export const SHUTDOWN_TIMEOUT_MS = 10_000

/** Polling interval during shutdown wait */
export const SHUTDOWN_POLL_MS = 500

/** Process restart backoff reset threshold */
export const RESTART_BACKOFF_RESET_MS = 5 * 60_000

/** Max backoff cap for process restarts */
export const RESTART_BACKOFF_MAX_MS = 60_000

/** How many days of `<vault>/.daemon/logs/activity-*.jsonl` to keep. Pruned on brain-start
 *  (daemon/index.ts's startVault), the same opportunistic-GC shape the daemon inbox uses for
 *  its own retention — no separate cron or ticker. `daemon.keepLogs` turns the prune off entirely
 *  rather than tuning this window: the setting exists so a whole history is there to debug. */
export const ACTIVITY_RETENTION_DAYS = 30

/** How many days a `.replaced-` copy of a cron or process file stays (daemon/oldCopies.ts). */
export const COPY_RETENTION_DAYS = 30

// ── Platform service names ──────────────────────────────────────────────────

/** BISMUTH_DAEMON_LABEL overrides it, like BISMUTH_DAEMON_DIR does the machine dir, so a probe of a
 *  built app can run its own service beside the installed daemon without touching it. */
export const LAUNCHD_LABEL =
    process.env.BISMUTH_DAEMON_LABEL || 'com.bismuth.daemon'
export const SYSTEMD_SERVICE_NAME = 'bismuth-daemon'
