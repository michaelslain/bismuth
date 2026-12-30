// `bismuth` CLI entry point. Dispatches by longest-match over the merged registry in
// ./registry.ts (resolveCommand: a three-word phrase "daemon cron toggle" first, then a two-word
// phrase "task toggle", then a one-word command "graph"). Each group is a thin wrapper over
// `@bismuth/core` functions — no running server required for the file-based commands (the app's
// vault watcher picks up writes live).
import { namedFileInTheWay } from '../../core/src/heldFolder'
import { registry, resolveCommand } from './registry'
import { guardLinkedWrites } from '../../core/src/linkedWrite'
import { guardOutsideWrites } from '../../core/src/outsideWrite'
import { runsOneCommand, runsServer } from '../../core/src/commandWriter'
import { noteOwnWrites } from './ownWrites'
import { argsToRun, runAsking, thisCommand } from './outsideWrite'
import { cliGateChannel, gateCliInvocation, agentWriteRoots } from '../../core/src/visibilityCliGate'

// Width is computed once, over EVERY registered key, and reused by both the global listing and
// any group-scoped one below — so a group's entries print byte-identical to how they appear in
// the global listing (same padding), not re-flowed to a narrower column.
const ALL_KEYS = Object.keys(registry).sort()
const KEY_WIDTH = Math.max(...ALL_KEYS.map(k => k.length))

function printCommandList(keys: string[]): void {
    for (const k of keys) {
        const c = registry[k]
        const usage = c.usage ? ` ${c.usage}` : ''
        console.log(`  ${k.padEnd(KEY_WIDTH)}  ${c.summary}${usage}`)
    }
}

function printHelp(): void {
    console.log(
        'bismuth — control every aspect of a Bismuth vault from the shell\n',
    )
    console.log(
        'usage: bismuth <command> [args] [--vault <dir>] [--memory <dir>] [--pretty]\n',
    )
    printCommandList(ALL_KEYS)
    console.log(
        '\nmost commands need a vault: run inside one, pass --vault <dir> or set BISMUTH_VAULT.',
    )
}

/** Every registered key that IS `group` or that starts with `group ` — sorted, so `task`
 *  resolves to `task list`, `task toggle`, etc., and `daemon process` to its three-word commands.
 *  Empty when `group` prefixes nothing. */
function groupKeys(group: string): string[] {
    return ALL_KEYS.filter(k => k === group || k.startsWith(`${group} `))
}

function printGroupHelp(group: string, keys: string[]): void {
    console.log(`bismuth ${group} — matching commands\n`)
    printCommandList(keys)
    console.log(
        '\nmost commands need a vault: run inside one, pass --vault <dir> or set BISMUTH_VAULT.',
    )
}

/** One command's help: its summary, usage, declared flags, then any longer commands it prefixes. */
function printCommandHelp(key: string): void {
    const c = registry[key]!
    console.log(`bismuth ${key} — ${c.summary}\n`)
    console.log(`usage: bismuth ${key}${c.usage ? ` ${c.usage}` : ''}`)
    const flags = Object.keys(c.args?.flags ?? {})
    if (flags.length) console.log(`flags: ${flags.map(f => `--${f}`).join(' ')}`)
    const more = groupKeys(key).filter(k => k !== key)
    if (more.length) {
        console.log(`\ncommands under ${key}:`)
        printCommandList(more)
    }
    console.log(
        '\nmost commands need a vault: run inside one, pass --vault <dir> or set BISMUTH_VAULT.',
    )
}

/** Help for the longest run of leading words (at most three, stopping at the first flag) that is
 *  a command or prefixes one. False when no prefix names anything. */
function printHelpFor(words: string[]): boolean {
    const lead = words.slice(0, 3)
    const flagAt = lead.findIndex(w => w.startsWith('-'))
    if (flagAt >= 0) lead.length = flagAt
    for (let n = lead.length; n > 0; n--) {
        const prefix = lead.slice(0, n).join(' ')
        if (registry[prefix]) {
            printCommandHelp(prefix)
            return true
        }
        const keys = groupKeys(prefix)
        if (keys.length > 0) {
            printGroupHelp(prefix, keys)
            return true
        }
    }
    return false
}

// `link-writes run <id>` stands for the command that waited for the person's yes, which every check below then judges
const { args: argv, done } = argsToRun(Bun.argv.slice(2))

if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') {
    printHelp()
    process.exit(0)
}

// `help <words>` prints the same help as `<words> --help` below; `help` alone (or `help <word>`
// naming nothing) falls back to the full listing.
if (argv[0] === 'help') {
    if (!printHelpFor(argv.slice(1))) printHelp()
    process.exit(0)
}

// `--help`/`-h` anywhere after the command words prints help instead of running anything: one
// command's own help (`bismuth memory remember --help`), or a group's listing at any depth
// (`bismuth task --help`, `bismuth daemon process --help`). Checked before dispatch, so a command
// never runs with `--help` as an argument and fails on a missing flag or vault.
if (argv.includes('--help') || argv.includes('-h')) {
    if (printHelpFor(argv)) process.exit(0)
}

// Longest-match dispatch: prefer a three-word phrase, then two-word, then a single word.
const cmdKey = resolveCommand(argv)
const rest = cmdKey ? argv.slice(cmdKey.split(' ').length) : []

if (!cmdKey) {
    console.error(`unknown command: ${argv.slice(0, 3).join(' ')}\n`)
    printHelp()
    process.exit(1)
}

// The visibility gate (core/src/visibilityCliGate.ts), checked HERE — the one place every
// invocation of this binary passes through, no matter which command was matched or how it was
// invoked (a script, a subprocess, an agent's Bash tool). Keyed on BISMUTH_AGENT_CHANNEL, else
// BISMUTH_MCP_CHANNEL (an MCP-spawned CLI gates and filters as an agent). With NEITHER set it is the
// vault OWNER's own hand (their shell, a dev script, CI) and ungated — a no-op for every
// interactive/headless use of the CLI, refusing only when Bismuth itself spawned the process
// running this command (see that file's header for the full design).
const gate = await gateCliInvocation(argv)
if (!gate.allowed) {
    console.error(gate.reason ?? "Refused by the vault's visibility settings.")
    process.exit(1)
}
const agent = cliGateChannel()
// the server that `serve` runs writes for others too, and is told what is the person's by each request
if (cmdKey === 'serve') runsServer()
else runsOneCommand()
if (agent) {
    guardLinkedWrites(agent, { oneCommand: cmdKey !== 'serve' })
    guardOutsideWrites(agentWriteRoots(argv), () => thisCommand(argv))
} else if (cmdKey !== 'serve') {
    noteOwnWrites(argv)
}

try {
    const run = () => registry[cmdKey].run(rest)
    await (agent && cmdKey !== 'serve' ? runAsking(argv, cmdKey, agent, run) : run())
    if (!process.exitCode) done?.()
} catch (thrown) {
    const e = namedFileInTheWay(thrown)
    console.error(`error: ${e instanceof Error ? e.message : String(e)}`)
    process.exit(1)
}
