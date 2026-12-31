// Daemon command group for the `bismuth` CLI, mirroring server.ts's /daemon/* routes.
// MACHINE-level state lives under ~/.bismuth/daemon (BISMUTH_DAEMON_DIR override): status,
// devices, owner-read/set, install/setup — these don't touch the vault. But crons + processes
// are PER-VAULT (under <vault>/.daemon), so `daemon graph`, `daemon cron toggle/run`, and
// `daemon process toggle` REQUIRE a vault (--vault / BISMUTH_VAULT) and operate on that vault's
// .daemon dir.
import { join } from 'node:path'
import type { CommandMap } from '../types'
import { bool, fail, flag, out, outFailing, positionals, positive, requireVault } from '../args'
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
    createCronFromTemplate,
} from '../../../core/src/daemon'
import { allowCommand, isDaemonFolder, ledTo } from '../../../core/src/daemonFolders'
import { CRON_TEMPLATES } from '../../../core/src/cronTemplates'
import { viewRecord } from '../../../core/src/daemonRuns/view'
import { undoRun, redoRun, type Skip } from '../../../core/src/daemonRuns/undo'
import { readRun } from '../../../core/src/daemonRuns/store'
import { gitNotItsOwn, hidesNotes, judgeRun, ownerOnlyRunPath } from '../../../core/src/daemonRuns/hiddenFiles'
import { opensSettings } from '../../../core/src/settingsPlace'
import type { RunFileView, RunRecord } from '../../../core/src/daemonRuns/types'
import {
    agentChannel,
    agentDenyEntries,
    isDeniedPath,
    type DenyEntry,
    type VisibilityChannel,
} from '../../../core/src/visibilityFilter'
import { daemonGraph } from '../../../core/src/daemonGraph'
import { linkedAway } from '../../../core/src/closedOwnFiles'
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

/** The files of the daemon's own folders that lead to something hidden from the agent asking. */
async function passedBy(vault: string): Promise<string[]> {
    const channel = agentChannel()
    return channel ? linkedAway(vault, channel) : []
}

/** What to say of a run id that names no record: a sandboxed shell cannot read the records of a vault
 *  that hides notes, so to an agent there it may only look like one. */
async function noRun(vault: string, id: string, entries: DenyEntry[], channel: VisibilityChannel | null | undefined): Promise<string> {
    return channel && (await hidesNotes(vault, entries, channel))
        ? `no run ${id} (this vault hides notes, so a sandboxed shell cannot read its run records; the bismuth_cli tool can)`
        : `no run ${id}`
}

const CRONS = '.daemon/crons'
const ERRORED_LOG = '.daemon/logs/.errored-chats.jsonl'

/** What to say of a requested run that does not start yet, because the daemon runs no cron in this vault. */
function cronsWait(vault: string): string | undefined {
    if (isDaemonFolder(vault, join(vault, CRONS))) return undefined
    const to = ledTo(vault, CRONS)
    if (to === 'hidden') return `waiting: ${CRONS} is a link to a folder of the vault that is hidden, or may be while Bismuth cannot read what a vault hides, and the daemon runs no cron there. Remove the link, or repair what cannot be read. The run you asked for then starts by itself.`
    return `waiting: ${CRONS} is a link that leads ${to === 'out' ? 'out of the vault' : 'to another folder of the vault'}, and the daemon runs no cron there until you allow it. Run in the vault: ${allowCommand(CRONS)}. The run you asked for then starts by itself.`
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
        run: async args => {
            const vault = requireVault(args)
            out(daemonGraph(vaultDaemonDir(vault), undefined, await passedBy(vault)), args)
        },
    },
    'daemon logs': {
        summary:
            "Print this vault's daemon activity log (cron outcomes, process lifecycle, brain starts), newest first",
        usage: '--vault <dir> [--limit n] [--kind cron|process|daemon|session|doctor|page|button] [--name <name>] [--since <iso>] [--pretty]',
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
        run: async args => {
            const vault = requireVault(args)
            const away = await passedBy(vault)
            out(
                readActivity(vaultDaemonDir(vault), {
                    away,
                    limit: positive(args, 'limit'),
                    kind: flag(args, 'kind'),
                    name: flag(args, 'name'),
                    since: flag(args, 'since'),
                }),
                args,
            )
        },
    },
    'daemon changes': {
        summary:
            "Print what one daemon run changed in this vault (files, diffs, what changed beside it) as JSON; <run> is the `run` id on its log events",
        usage: '<run> --vault <dir> [--pretty]',
        args: { positionals: ['run'], flags: { vault: 'value', pretty: 'bool' } },
        run: async args => {
            const [id] = positionals(args)
            if (id === undefined) fail('usage: daemon changes <run> --vault <dir>')
            const vault = requireVault(args)
            const channel = agentChannel()
            const entries = await agentDenyEntries(vault)
            // read once: what is shown is filtered by the very record it was made from
            const record = await readRun(join(vault, '.daemon'), id)
            if (!record) fail(await noRun(vault, id, entries, channel))
            const view = await viewRecord(vault, record)
            if (!channel) {
                out(view, args)
                return
            }
            // Per file: an agent is not told the name of one the vault hides from it, deleted ones and
            // those that changed beside the run included, nor given the text of one whose recorded
            // contents hold something hidden. A folder whose git is not its own gives no text at all.
            const judged = await judgeRun(vault, entries, channel, record)
            const foreign = await gitNotItsOwn(vault)
            const named = <T extends { path: string }>(l: T[]) => l.filter(f => !judged.hidden.has(f.path))
            const shown = (l: RunFileView[]) =>
                named(l).map(f => {
                    // a change of the settings can hold a key beside it
                    if (judged.withheld.has(f.path) || opensSettings(vault, f.path)) return { ...f, hunks: [], withheld: true }
                    return foreign ? { ...f, hunks: [] } : f
                })
            const leftOut = new Set([...view.files, ...view.others].map(f => f.path).filter(p => judged.hidden.has(p))).size
            out(
                {
                    ...view,
                    files: shown(view.files),
                    others: shown(view.others),
                    ...(view.left ? { left: named(view.left) } : {}),
                    ...(leftOut > 0 && { leftOut }),
                    ...(judged.unchecked && {
                        note: 'the hidden notes cannot be opened here, so no old text is shown and files gone from disk are left out; run this through the bismuth_cli tool',
                    }),
                },
                args,
            )
        },
    },
    'daemon undo': {
        summary:
            'Put back the files one daemon run changed (with --redo: bring its changes back); lists any file it left alone and exits 1 then',
        usage: '<run> --vault <dir> [--redo] [--pretty]',
        args: {
            positionals: ['run'],
            flags: { redo: 'bool', vault: 'value', pretty: 'bool' },
        },
        run: async args => {
            const [id] = positionals(args, ['redo', 'pretty'])
            if (id === undefined) fail('usage: daemon undo <run> --vault <dir> [--redo]')
            const vault = requireVault(args)
            const redo = bool(args, 'redo')
            const channel = agentChannel()
            let check: ((r: RunRecord | null) => Promise<Skip | void>) | undefined
            if (channel) {
                const entries = await agentDenyEntries(vault)
                const foreign = await gitNotItsOwn(vault)
                // The record decides which old text is written where, and an agent can write a
                // record. It throws rather than exits: undoRun holds the run's lock around it.
                check = async r => {
                    if (foreign)
                        throw new Error(
                            'the git history of this vault is not its own, or it is not a vault Bismuth knows, so an agent cannot put a run back; ask the person to do it in the daemon log',
                        )
                    if (!r) return
                    if (ownerOnlyRunPath(vault, r) !== undefined)
                        throw new Error(
                            'this run changed settings, a cron, a service or another protected file, so only the person can put it back, in the daemon log',
                        )
                    // A file the vault hides stays as it is, and so does one whose recorded text holds
                    // something hidden: writing it back would hand that text to the agent.
                    const judged = await judgeRun(vault, entries, channel, r)
                    if (judged.unchecked)
                        throw new Error(
                            'the hidden notes cannot be opened here, so a run cannot be put back from here; run this through the bismuth_cli tool',
                        )
                    return path => judged.hidden.has(path) || judged.withheld.has(path)
                }
                // always refused: say so without taking the run's lock in this vault
                if (foreign) await check(null)
                if (!(await readRun(join(vault, '.daemon'), id))) fail(await noRun(vault, id, entries, channel))
            }
            // Saved by the person, unless an agent asks: then it is a change of the agent's own run.
            const result = await (redo ? redoRun : undoRun)(vault, id, { asUser: !channel, check })
            // a sidecar that travelled with a file is in no record, so it is judged by the list alone
            const entries = channel ? await agentDenyEntries(vault) : []
            const shown = {
                ...result,
                changed: result.changed.filter(p => !isDeniedPath(entries, p)),
                ...(result.withheld && {
                    note: `${result.withheld} file${result.withheld === 1 ? ' was' : 's were'} left as ${result.withheld === 1 ? 'it is' : 'they are'} because the vault hides ${result.withheld === 1 ? 'it or its text' : 'them or their text'} from you; the person can put ${result.withheld === 1 ? 'it' : 'them'} back in the daemon log`,
                }),
            }
            if (result.left.length > 0 || result.withheld) outFailing(shown, args)
            else out(shown, args)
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
        run: async args => {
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
            const vault = requireVault(args)
            if ((await passedBy(vault)).includes(ERRORED_LOG)) fail(`${ERRORED_LOG} is a link to a file that is off-limits to AI sessions; nothing was written`)
            out(
                markErroredChat(vaultDaemonDir(vault), {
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
        run: async args => {
            const vault = requireVault(args)
            // a log that leads to a hidden file reads as one that is not there
            if ((await passedBy(vault)).includes(ERRORED_LOG)) return out([], args)
            out(
                readErroredChats(vaultDaemonDir(vault), {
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
            const vault = requireVault(args)
            runCron(name, vaultDaemonDir(vault))
            out(cronsWait(vault) ?? 'ok', args)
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
    'daemon cron templates': {
        summary:
            'List the ready-made crons `daemon cron create --template <id>` adds: id, name, when it runs, what it does, what to use it for',
        usage: '[--pretty]',
        run: args => {
            out(
                CRON_TEMPLATES.map(({ id, name, when, does, uses }) => ({
                    id,
                    name,
                    when,
                    does,
                    uses,
                })),
                args,
            )
        },
    },
    'daemon cron create': {
        summary:
            'Create a new cron job in this vault (disabled by default; <name> is the display name, the file is its slug), or with --template <id> add a ready-made one, switched on',
        usage: '<name...> --vault <dir> | --template <id> --vault <dir>',
        run: args => {
            const name = positionals(args).join(' ')
            const template = flag(args, 'template')
            if (template !== undefined) {
                const ids = CRON_TEMPLATES.map(t => t.id).join(', ')
                if (name)
                    fail(
                        `a template takes no name; use \`daemon cron create --template <id>\` (ids: ${ids})`,
                    )
                if (!CRON_TEMPLATES.some(t => t.id === template))
                    fail(`no template "${template}" (ids: ${ids})`)
                out(
                    createCronFromTemplate(
                        template,
                        vaultDaemonDir(requireVault(args)),
                    ),
                    args,
                )
                return
            }
            if (!name)
                fail(
                    'usage: daemon cron create <name> --vault <dir>, or --template <id>',
                )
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
