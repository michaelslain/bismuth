// cli/src/outsideWrite.ts
// Runs an agent's command, and when it would write outside the vault or change a background process
// (core/src/outsideWrite.ts), asks the person and runs it again on a yes. They answer on a card in the chat the agent runs in. Where nobody sees one, a
// scheduled run above all, the question waits in the vault's inbox and the command ends.
import { fileOutsidePage, commandName } from '../../core/src/outsideWritePage'
import { blockedWrite, isProcessChange, keepAllowed, settleBlockedWrite, type Asked, type OutsideWrite } from '../../core/src/outsideWrite'
import { canAllowAlways, closeAsk, readAsk, type Command } from '../../core/src/outsideWriteStore'
import { resolveRunRegistryBase } from '../../core/src/runRegistry'
import { inAgentSandbox, type VisibilityChannel } from '../../core/src/visibility'
import { optionalVault } from './args'
import { tryCall } from './http'
import { pipedText, setPipedText } from './stdin'

/** Longer than the app keeps the command waiting for the person. */
const ASK_MS = 100_000
/** A command is asked about once, with every place it was stopped at. One that finds more places only after a yes asks
 *  again, up to this often. */
const MAX_ASKS = 5

const quoted = (writes: OutsideWrite[]): string => writes.map(w => `"${w.path}"`).join(', ')

/** Why the person is asked, as part of a sentence. */
function whyAsked(asked: Asked): string {
    if (isProcessChange(asked)) return `"${asked.path}" is a background process, which runs a command on this computer`
    const [write, more] = asked.writes
    if (more) return 'they are outside the vault, by a link or by their path'
    return write!.link === undefined ? `"${write!.path}" is outside the vault` : `"${write!.link}" is a link that leads outside the vault`
}

/** What the agent is told of what was not done, and that it is the person's to allow. */
const notDone = (asked: Asked) =>
    isProcessChange(asked)
        ? `Nothing was changed: ${whyAsked(asked)}, and only the person can allow an agent to change it.`
        : `Nothing was written to ${quoted(asked.writes)}: ${whyAsked(asked)}, and only the person can allow a write there.`

type Answer = 'allow' | 'deny' | 'waiting' | 'moved' | 'nobody'

/** The command this process runs, whole. */
export function thisCommand(args: string[]): Command {
    const piped = pipedText()
    return { args, cwd: process.cwd(), ...(piped === undefined ? {} : { piped }) }
}

/** The arguments to run: those given, or for `link-writes run <id>` those of the command that waits on the inbox page
 *  with that question, in its folder and with the text that was piped to it. The person's yes is for that command, so
 *  nothing of it is typed again. */
export function argsToRun(argv: string[]): { args: string[]; done?: () => void } {
    const id = argv[2]
    if (argv[0] !== 'link-writes' || argv[1] !== 'run' || id === undefined || id.startsWith('-')) return { args: argv }
    const vault = optionalVault(argv.slice(2))
    const ask = vault === undefined ? undefined : readAsk(vault, id)
    if (vault === undefined || !ask) return { args: argv }
    try {
        process.chdir(ask.command.cwd)
    } catch {
        console.error(`the command cannot run: its folder ${ask.command.cwd} is gone`)
        process.exit(1)
    }
    if (ask.command.piped !== undefined) setPipedText(ask.command.piped)
    return { args: ask.command.args, done: () => closeAsk(vault, id) }
}

async function ask(asked: Asked, command: Command, words: number, channel: VisibilityChannel): Promise<Answer> {
    const base = channel === 'chat' ? resolveRunRegistryBase(asked.vault) : undefined
    if (!base) return 'nobody'
    const [route, what] = isProcessChange(asked)
        ? (['/process-change', { action: asked.action, name: asked.name, landing: asked.landing }] as const)
        : (['/outside-write', { places: asked.writes.map(({ path, landing, replaces }) => ({ path, landing, replaces })) }] as const)
    const body = { ...what, ...command, words, chat: process.env.BISMUTH_CHAT_ID || undefined }
    const r = await tryCall(base, 'POST', route, body, ASK_MS)
    if ('timeout' in r) return 'waiting'
    const answer = 'value' in r ? (r.value as { answer?: Answer }).answer : undefined
    return answer ?? 'nobody'
}

/** What the agent is told instead of a result. */
async function refusal(asked: Asked, answer: Exclude<Answer, 'allow'>, command: Command, name: string, partly: boolean): Promise<string> {
    const why = notDone(asked)
    if (answer === 'deny') return `${why} They said no. Do not try another way.`
    // from here on, what they allowed of it already still counts when it runs again
    if (answer !== 'nobody') keepAllowed(asked.vault)
    if (answer === 'moved') return `${why} ${isProcessChange(asked) ? 'The process' : 'Where it leads'} changed while they were being asked. Run the command again.`
    if (answer === 'waiting') return `${why} They were asked in this chat and have not answered yet. Say so and stop; when they have allowed it, run the same command again.`
    const filed = await fileOutsidePage(asked.vault, asked, command, name, partly)
    if (filed === 'denied') return `${why} They said no. Do not try another way.`
    keepAllowed(asked.vault, { inInbox: true })
    if (filed === 'full') return `${why} Many such questions already wait in the vault's inbox, so this one was not added. Tell them, and run the command again once they have answered.`
    if (filed === 'off') {
        const places = isProcessChange(asked) ? [] : asked.writes
        const canAllow = places.length > 0 && places.every(w => canAllowAlways(w.link === undefined ? w.landing : w.place))
        const allows = new Set(places.map(w => `bismuth link-writes allow '${(w.link ?? w.landing).replaceAll("'", `'\\''`)}'`))
        const way = canAllow ? `to run: ${[...allows].join(' && ')}` : 'to run this command themselves.'
        return `${why} Ask them ${way}`
    }
    return `${why} The question waits in the vault's inbox, and the command runs by itself once they allow it. Do not try another way.`
}

export async function runAsking(argv: string[], key: string, channel: VisibilityChannel, run: () => unknown): Promise<void> {
    const words = key.split(' ').length
    for (let asked = 0; ; asked++) {
        let failed: { error: unknown } | undefined
        try {
            await run()
        } catch (error) {
            failed = { error }
        }
        const blocked = blockedWrite()
        if (!blocked) {
            if (failed) throw failed.error
            return
        }
        const { asked: wanted, partly } = blocked
        // a record the command does without, or one of several notes it names in its result
        if (!failed && !process.exitCode) {
            for (const w of isProcessChange(wanted) ? [wanted] : wanted.writes)
                console.error(`note: "${w.path}" was left as it is: ${whyAsked('action' in w ? w : { vault: w.vault, writes: [w] })}`)
            return
        }
        if (inAgentSandbox())
            throw new Error(
                `${notDone(wanted)} ` +
                    (process.env.BISMUTH_MCP_CHANNEL ? 'Say so and stop.' : 'Run the same command through the bismuth_cli tool, which asks them.'),
            )
        const command = thisCommand(argv)
        const answer = asked < MAX_ASKS ? await ask(wanted, command, words, channel) : 'nobody'
        if (answer !== 'allow') {
            throw new Error(await refusal(wanted, answer, command, commandName(argv, words), partly))
        }
        settleBlockedWrite(true, wanted)
        if (partly) {
            // running it from the start could do the first part twice
            keepAllowed(wanted.vault)
            throw new Error(
                `The person allowed ${isProcessChange(wanted) ? `the change of "${wanted.path}"` : `the write to ${quoted(wanted.writes)}`}, but this command may have changed other files before it was stopped. ` +
                    'Look at what it did. If running it again does nothing twice, run the same command again; otherwise do only what is left.',
            )
        }
        process.exitCode = 0
    }
}
