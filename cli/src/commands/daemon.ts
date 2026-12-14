// Daemon command group for the `bismuth` CLI, mirroring server.ts's /daemon/* routes.
// MACHINE-level state lives under ~/.bismuth/daemon (BISMUTH_DAEMON_DIR override): status,
// devices, owner-read/set, install/setup — these don't touch the vault. But crons + processes
// are PER-VAULT (under <vault>/.daemon), so `daemon graph`, `daemon cron toggle/run`, and
// `daemon process toggle` REQUIRE a vault (--vault / BISMUTH_VAULT) and operate on that vault's
// .daemon dir.
import type { CommandMap } from '../types'
import { bool, fail, flag, out, outFailing, positionals, requireVault } from '../args'
import {
    daemonStatus,
    listDevices,
    getOwner,
    setOwner,
    setCronEnabled,
    setProcessEnabled,
    runCron,
    vaultDaemonDir,
    createCron,
    deleteCron,
    createProcess,
    deleteProcess,
} from '../../../core/src/daemon'
import { daemonGraph } from '../../../core/src/daemonGraph'
import { readActivity } from '../../../core/src/daemonActivity'
import { markErroredChat, readErroredChats } from '../../../core/src/erroredChats'
import { installStatus, runSetup } from '../../../core/src/daemonInstall'
// unloadDaemon/restartDaemon are the @bismuth/daemon workspace's own launchctl/systemd control
// functions (daemon/src/lib/platform.ts) — complete implementations that, before this file, had
// ZERO callers anywhere in the repo: an agent could `daemon setup`/`daemon install` a service but
// never stop or restart one. daemonConfigPath() is the SAME zero-arg path resolver
// `--ensure-installed` uses (daemon/src/daemon/index.ts's ensureInstalled()) — computed purely
// from platform + homedir, no vault or binary path required.
import {
    daemonConfigPath,
    pidAlive,
    readDaemonPid,
    restartDaemon,
    serviceFailure,
    unloadDaemon,
    waitForDaemon,
} from '../../../daemon/src/lib/platform'
import {
    emailStatus,
    initEmailConfig,
    readEmailConfig,
} from '../../../daemon/src/lib/emailConfig'

/** `daemon setup` — `daemon update` reuses it (same body, its own summary). */
const daemonSetup: CommandMap[string] = {
    summary:
        'Run the idempotent, adopt-only daemon setup and print the result; fails unless the daemon is running after it',
    usage: '[--pretty]',
    run: async args => {
        const result = await runSetup()
        // No daemon on this platform is an answer, not a failure: print it and exit 0.
        if (result.ok || result.unavailable) out(result, args)
        else outFailing(result, args)
    },
}

export const commands: CommandMap = {
    'daemon status': {
        summary:
            "Print the daemon's liveness, this device id, and current owner",
        usage: '[--pretty]',
        args: { flags: { pretty: 'bool' } },
        run: args => {
            out(daemonStatus(), args)
        },
    },
    'daemon devices': {
        summary: 'List all heartbeating devices (each flagged owner/this)',
        usage: '[--pretty]',
        args: { flags: { pretty: 'bool' } },
        run: args => {
            out(listDevices(), args)
        },
    },
    'daemon owner': {
        summary:
            'Print the current owner device, or claim a device as owner when <deviceId> is given',
        usage: '[<deviceId>] [--pretty]',
        args: { positionals: ['device'], flags: { pretty: 'bool' } },
        run: args => {
            const [deviceId] = positionals(args)
            if (deviceId === undefined) {
                out(getOwner(), args)
            } else {
                out(setOwner(deviceId), args)
            }
        },
    },
    'daemon install': {
        summary: "Print the daemon's install status (read-only; never throws)",
        usage: '[--pretty]',
        run: async args => {
            out(await installStatus(), args)
        },
    },
    'daemon setup': daemonSetup,
    'daemon update': {
        ...daemonSetup,
        summary:
            'Re-register the bundled daemon service (the daemon updates with the app)',
    },
    'daemon stop': {
        summary:
            "Stop the installed daemon service (launchctl unload or bootout / systemctl stop+disable) — it won't restart on its own",
        usage: '[--pretty]',
        run: args => {
            const result = unloadDaemon(daemonConfigPath())
            out(result, args)
            if (!result.ok) process.exit(1)
        },
    },
    'daemon restart': {
        summary:
            'Restart the running daemon service in place (launchctl kickstart -k / systemctl restart) without rewriting its config; fails unless the daemon comes back',
        usage: '[--pretty]',
        run: async args => {
            const pid = readDaemonPid()
            const before = pid !== null && pidAlive(pid) ? pid : null
            const restart = restartDaemon()
            // launchd restarts a job it cannot run without complaint; only a new live pid is ok.
            const after = restart.ok ? await waitForDaemon({ notPid: before }) : null
            const result =
                after !== null
                    ? { ok: true, pid: after }
                    : {
                          ok: false,
                          error: `${restart.error ?? `the daemon did not come back (${serviceFailure()})`}; run \`bismuth daemon setup\` to register the service again`,
                      }
            out(result, args)
            if (!result.ok) process.exit(1)
        },
    },
    'daemon graph': {
        summary:
            "Build this vault's daemon-mode graph (daemon hub → crons + processes) and print it as JSON",
        usage: '--vault <dir> [--pretty]',
        args: { flags: { vault: 'value', pretty: 'bool' } },
        run: args => {
            out(daemonGraph(vaultDaemonDir(requireVault(args))), args)
        },
    },
    'daemon logs': {
        summary:
            "Print this vault's daemon activity log (cron outcomes, process lifecycle, brain starts), newest first",
        usage: '--vault <dir> [--limit n] [--kind cron|process|daemon|session|doctor] [--name <name>] [--since <iso>] [--pretty]',
        args: {
            flags: {
                limit: 'value',
                kind: 'value',
                name: 'value',
                since: 'value',
                vault: 'value',
                pretty: 'bool',
            },
        },
        run: args => {
            const limit = flag(args, 'limit')
            out(
                readActivity(vaultDaemonDir(requireVault(args)), {
                    limit: limit ? Number(limit) : undefined,
                    kind: flag(args, 'kind'),
                    name: flag(args, 'name'),
                    since: flag(args, 'since'),
                }),
                args,
            )
        },
    },
    'daemon errored': {
        summary:
            'Mark this agent session as errored, for a later debugging review: run it when Bismuth itself failed, hung or misbehaved in this session',
        usage: '--reason "<what went wrong>" [--session <id>] [--vault <dir>]',
        args: {
            flags: {
                reason: 'value',
                session: 'value',
                vault: 'value',
                pretty: 'bool',
            },
        },
        run: args => {
            const reason = flag(args, 'reason')?.trim()
            if (!reason)
                fail(
                    'usage: bismuth daemon errored --reason "<what went wrong>" [--session <id>]',
                )
            const sessionId =
                flag(args, 'session')?.trim() ||
                process.env.CLAUDE_CODE_SESSION_ID?.trim()
            if (!sessionId)
                fail(
                    'no session id: pass --session <id> (Claude sessions read it from CLAUDE_CODE_SESSION_ID)',
                )
            out(
                markErroredChat(vaultDaemonDir(requireVault(args)), {
                    sessionId,
                    reason,
                    channel: process.env.BISMUTH_AGENT_CHANNEL?.trim() || undefined,
                }),
                args,
            )
        },
    },
    'daemon errored list': {
        summary:
            "List this vault's sessions marked as errored, oldest first",
        usage: '[--since <iso>] [--vault <dir>] [--pretty]',
        args: { flags: { since: 'value', vault: 'value', pretty: 'bool' } },
        run: args => {
            out(
                readErroredChats(vaultDaemonDir(requireVault(args)), {
                    since: flag(args, 'since'),
                }),
                args,
            )
        },
    },
    'daemon cron toggle': {
        summary:
            'Enable (or, with --off, disable) a cron in this vault by flipping its `enabled` frontmatter',
        usage: '<name> --vault <dir> [--off]',
        args: {
            positionals: ['name'],
            flags: { off: { kind: 'bool', param: 'enabled' }, vault: 'value', pretty: 'bool' },
        },
        run: args => {
            const [name] = positionals(args)
            if (name === undefined)
                fail('usage: daemon cron toggle <name> --vault <dir> [--off]')
            setCronEnabled(
                name,
                !bool(args, 'off'),
                vaultDaemonDir(requireVault(args)),
            )
            out('ok', args)
        },
    },
    'daemon cron run': {
        summary:
            'Request the daemon to run a cron in this vault NOW (drops a trigger file the daemon polls)',
        usage: '<name> --vault <dir>',
        args: { positionals: ['name'], flags: { vault: 'value', pretty: 'bool' } },
        run: args => {
            const [name] = positionals(args)
            if (name === undefined)
                fail('usage: daemon cron run <name> --vault <dir>')
            runCron(name, vaultDaemonDir(requireVault(args)))
            out('ok', args)
        },
    },
    'daemon process toggle': {
        summary:
            'Enable (or, with --off, disable) a background process in this vault by flipping its `enabled` frontmatter',
        usage: '<name> --vault <dir> [--off]',
        args: {
            positionals: ['name'],
            flags: { off: { kind: 'bool', param: 'enabled' }, vault: 'value', pretty: 'bool' },
        },
        run: args => {
            const [name] = positionals(args)
            if (name === undefined)
                fail(
                    'usage: daemon process toggle <name> --vault <dir> [--off]',
                )
            setProcessEnabled(
                name,
                !bool(args, 'off'),
                vaultDaemonDir(requireVault(args)),
            )
            out('ok', args)
        },
    },
    // create/delete exist so the daemon's OWN chat can supervise its crons/services through
    // the CLI (Bash), with the user approving each tool call in chat — see
    // docs/daemon/crons-and-processes.md.
    'daemon cron create': {
        summary:
            'Create a new cron job in this vault from a template (disabled by default) — <name> is the display name, the file is its slug',
        usage: '<name...> --vault <dir>',
        run: args => {
            const name = positionals(args).join(' ')
            if (!name) fail('usage: daemon cron create <name> --vault <dir>')
            out(createCron(name, vaultDaemonDir(requireVault(args))), args)
        },
    },
    'daemon cron delete': {
        summary: 'Delete a cron job definition from this vault',
        usage: '<name> --vault <dir>',
        run: args => {
            const name = positionals(args).join(' ')
            if (!name) fail('usage: daemon cron delete <name> --vault <dir>')
            deleteCron(name, vaultDaemonDir(requireVault(args)))
            out('ok', args)
        },
    },
    'daemon process create': {
        summary:
            'Create a new background process in this vault from a template (disabled by default) — <name> is the display name, the file is its slug',
        usage: '<name...> --vault <dir>',
        run: args => {
            const name = positionals(args).join(' ')
            if (!name)
                fail('usage: daemon process create <name> --vault <dir>')
            out(createProcess(name, vaultDaemonDir(requireVault(args))), args)
        },
    },
    'daemon process delete': {
        summary: 'Delete a background process definition from this vault',
        usage: '<name> --vault <dir>',
        run: args => {
            const name = positionals(args).join(' ')
            if (!name)
                fail('usage: daemon process delete <name> --vault <dir>')
            deleteProcess(name, vaultDaemonDir(requireVault(args)))
            out('ok', args)
        },
    },
    'daemon email init': {
        summary:
            'Write the mail-account template the inbox <-> email bridge reads (~/.bismuth/email.json, owner-only); never overwrites',
        usage: '[--pretty]',
        run: async args => {
            out(await initEmailConfig(), args)
        },
    },
    'daemon email status': {
        summary:
            'Print the mail account the inbox <-> email bridge uses, without passwords, or what is wrong with it',
        usage: '[--pretty]',
        run: async args => {
            const status = await emailStatus()
            if (status.ok) out(status, args)
            else outFailing(status, args)
        },
    },
    'daemon email test': {
        summary:
            "Log in to the bridge's SMTP and IMAP servers and print whether each worked; sends nothing",
        usage: '[--pretty]',
        run: async args => {
            const read = await readEmailConfig()
            if ('error' in read) fail(read.error)
            try {
                // Loaded on use: the mail client adds ~0.05s to every CLI start.
                const { verifyMailAccount } = await import('../../../daemon/src/daemon/emailTransport')
                await verifyMailAccount(read.config)
                out({ ok: true, smtp: 'ok', imap: 'ok' }, args)
            } catch (e) {
                out({ ok: false, error: e instanceof Error ? e.message : String(e) }, args)
                process.exit(1)
            }
        },
    },
}
