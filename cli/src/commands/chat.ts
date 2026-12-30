// The `chat` command group: read the owner's own Bismuth chat history (terminal + in-app sessions) from
// the shell, over the server's history routes, which answer the owner alone (core/src/routes/agents.ts).
//
// SECURITY — read before touching this file:
//
// The routes answer the owner alone. This file gives the CLI the SAME identity the app's own frontend
// carries (the owner token cli/src/http.ts reads from the run registry), so what an AGENT may see or do
// is decided HERE, in this process, before anything is printed or asked for: an agent (core's
// visibilityCliGate channel) sees and acts on every past chat except those whose own level hides them
// from its channel and those whose log names or quotes a note hidden from it (hiddenInChats.ts, as
// `bismuth history` does). Any other chat answers as one that does not exist. It may tighten a chat's
// level and never loosen one.
//
// The channel is an ENVIRONMENT VARIABLE Bismuth stamps whenever it spawns an agent, not a cryptographic
// boundary. The hard stop for a Bismuth-spawned agent is the OS sandbox, which keeps its shell from the
// run registry and so from the token (core/src/ownerToken.ts); through `bismuth_cli` the command runs
// outside the sandbox and filters as above.
import { LOCK_KEY, settingsLocked } from '../../../core/src/settingsGuard'
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { CommandMap } from '../types'
import { BOOLEAN_FLAGS, bool, flag, positionals, fail, out } from '../args'
import { call, needsServer, resolveCore } from '../http'
import { chatLogs, chatsHoldingHidden, hiddenSet, type ChatLog } from '../../../core/src/hiddenInChats'
import { HiddenUnreadableError, textsHoldingHidden } from '../../../core/src/hiddenInTexts'
import { realpathLoose } from '../../../core/src/realPath'
import { hidesAnything, type VisibilityChannel } from '../../../core/src/visibility'
import { agentVaults, cliGateChannel } from '../../../core/src/visibilityCliGate'
import {
    CHAT_TRASH_DIR,
    claudeProjectDirs,
    isChatVisibleTo,
    readChatVisibility,
    resolveChatVisibility,
    type ChatVisibility,
    type ChatVisibilityRules,
} from '../../../memory/src/chatVisibility'

const unreachable = needsServer('chat history needs a running server')

/** Build a "?a=..&b=.." query string, dropping undefined values. */
function qs(params: Record<string, string | undefined>): string {
    const sp = new URLSearchParams()
    for (const [k, v] of Object.entries(params))
        if (v !== undefined) sp.set(k, v)
    const s = sp.toString()
    return s ? `?${s}` : ''
}

const NEEDS = 'needs a running server'

/** One owner-gated server call, printed. */
async function ownerCall(
    args: string[],
    method: string,
    path: string,
    body?: unknown,
): Promise<void> {
    out(await call(resolveCore(args), method, path, body, unreachable), args)
}
const LEVELS = ['all', 'chat-only', 'hidden']
const VISIBILITY_USAGE =
    'usage: bismuth chat visibility <id> <all|chat-only|hidden> | <id> --clear | --default <all|chat-only|hidden>'
const DELETE_USAGE =
    'usage: bismuth chat delete <id…> | --all [--scope user|daemon|all]'

/** The agent running this command, the running server it asks, and the vaults whose rules hold. */
type Agent = { channel: VisibilityChannel; core: string; vault: string; args: string[] }

/** Undefined for the owner, who sees and does everything. */
async function agentAt(args: string[]): Promise<Agent | undefined> {
    const channel = cliGateChannel()
    if (!channel) return undefined
    const core = resolveCore(args)
    // the chats are the served vault's, which is not always the one named here
    const { vault } = (await call(core, 'GET', '/terminal/info', undefined, unreachable)) as { vault: string }
    return { channel, core, vault, args }
}

const ask = (agent: Agent, method: string, path: string, body?: unknown) =>
    call(agent.core, method, path, body, unreachable)

/** The file that holds the Codex thread `id`, wherever Codex keeps it. */
function codexRollout(id: string): string | undefined {
    const home = process.env.CODEX_HOME || join(homedir(), '.codex')
    for (const folder of ['sessions', 'archived_sessions']) {
        let names: string[]
        try {
            names = readdirSync(join(home, folder), { recursive: true }) as string[]
        } catch {
            continue
        }
        const name = names.find(n => n.endsWith(`-${id}.jsonl`))
        if (name) return join(home, folder, name)
    }
    return undefined
}

/** The logs of `ids` on this disk, the deleted ones waiting in the trash included, and the ids of opencode
 *  chats, which have no file here. An id with neither is no chat. */
function logsOf(vault: string, ids: string[]): { logs: ChatLog[]; opencode: string[] } {
    const dirs = claudeProjectDirs([...new Set([realpathLoose(vault), vault])]).flatMap(d => [d, join(d, CHAT_TRASH_DIR)])
    const inDir = new Map<string, string[]>()
    const logs: ChatLog[] = []
    const opencode: string[] = []
    for (const id of ids) {
        if (!/^[\w-]+$/.test(id)) continue
        const dir = dirs.find(d => existsSync(join(d, `${id}.jsonl`)))
        if (dir) inDir.set(dir, [...(inDir.get(dir) ?? []), id])
        else if (/^ses_/.test(id)) opencode.push(id)
        else {
            const file = codexRollout(id)
            if (file) logs.push({ id, file, sideDir: join(dirname(file), id) })
        }
    }
    for (const [dir, found] of inDir) logs.push(...chatLogs(dir, found))
    return { logs, opencode }
}

/** The vault's chat rules, one set per vault this session answers to; undefined where one cannot be read. */
async function rulesOf({ vault, args }: Agent): Promise<ChatVisibilityRules[] | undefined> {
    const vaults = [...new Set([vault, ...agentVaults(['chat', ...args])])]
    const read = await Promise.all(vaults.map(v => readChatVisibility(v)))
    return read.every(r => r.ok) ? read.map(r => (r as { rules: ChatVisibilityRules }).rules) : undefined
}

/** Which of `ids` this agent may see. `held`: those its level lets it see whose log, or whose row in `rows` (its title
 *  and excerpt), names or quotes a hidden note, or that have no log here to be checked. */
async function visibleChats(agent: Agent, ids: string[], rows: Row[] = []): Promise<{ seen: Set<string>; held: number }> {
    const rules = await rulesOf(agent)
    if (!rules) return { seen: new Set(), held: 0 }
    const shown = [...new Set(ids)].filter(id => rules.every(r => isChatVisibleTo(resolveChatVisibility(id, r), agent.channel)))
    const seen = new Set(shown)
    const drop = (held: Iterable<string>) => void [...held].forEach(id => seen.delete(id))
    try {
        for (const v of new Set([agent.vault, ...agentVaults(['chat', ...agent.args])])) {
            const set = await hiddenSet(v, agent.channel)
            if (!hidesAnything(set.entries) && !set.folders.length) continue
            const { logs, opencode } = logsOf(agent.vault, shown)
            // no log here: a chat that does not exist, or one that cannot be called clean
            drop(shown.filter(id => !opencode.includes(id) && !logs.some(l => l.id === id)))
            drop(await chatsHoldingHidden(set, logs, { home: realpathLoose(agent.vault) }))
            const replays: { id: string; text: string }[] = []
            for (const id of opencode.filter(id => seen.has(id))) {
                const replay = (await ask(agent, 'GET', `/chat/session-messages${qs({ id })}`)) as { frames?: unknown[] }
                // nothing comes back for a chat that cannot be opened either
                if (!replay.frames?.length) seen.delete(id)
                else replays.push({ id, text: JSON.stringify(replay) })
            }
            for (const row of rows) if (seen.has(row.sessionId)) replays.push({ id: row.sessionId, text: JSON.stringify(row) })
            drop(textsHoldingHidden(set, replays))
        }
    } catch (err) {
        if (!(err instanceof HiddenUnreadableError)) throw err
        fail(
            err.why === 'missing'
                ? 'Refused: this vault hides a folder from AI sessions that is not there right now, so past chats ' +
                      'cannot be checked against what it holds. Ask the user to bring the folder back or remove its visibility rule.'
                : 'Refused: this vault hides notes from AI sessions, and this shell cannot open them to leave out the ' +
                      'past chats that quote one. Run the same command through the `bismuth_cli` tool, which can.',
        )
    }
    return { seen, held: shown.length - seen.size }
}

const leftOutNote = (n: number, what: string) =>
    `${n} ${n === 1 ? 'chat is' : 'chats are'} ${what}: hidden from AI sessions, naming or quoting a note that is, or with no log to check here`

/** `ids` without the chats this agent may not see; the owner's are left as they are. */
async function allowed(agent: Agent | undefined, ids: string[]): Promise<string[]> {
    if (!agent) return ids
    const { seen } = await visibleChats(agent, ids)
    return ids.filter(id => seen.has(id))
}

const RANK: Record<ChatVisibility, number> = { all: 0, 'chat-only': 1, hidden: 2 }
const LOOSENS = "Refused: an AI session may only tighten a chat's visibility (all, then chat-only, then hidden), never loosen it"

/** Fails unless the change an agent asks for leaves every chat at least as hidden as it is. */
async function onlyTightens(agent: Agent, target: { id: string; level: ChatVisibility | null } | { level: ChatVisibility }): Promise<void> {
    if (settingsLocked(agent.vault)) fail(`Refused: the person locked their settings against agents (${LOCK_KEY}), and a chat's level is one of them`)
    const rules = await readChatVisibility(agent.vault)
    if (!rules.ok) fail(`Refused: the chat visibility of this vault cannot be read (${rules.reason})`)
    const { rules: now } = rules as { rules: ChatVisibilityRules }
    if (!('id' in target)) {
        if (RANK[target.level] < RANK[now.default]) fail(LOOSENS)
        return
    }
    const { id, level } = target
    // the same answer for a hidden chat and one that does not exist
    if (!(await visibleChats(agent, [id])).seen.has(id)) fail(`no chat ${id} in this vault`)
    const current = RANK[resolveChatVisibility(id, now)]
    // clearing a level that only repeats the default would let a later default loosen the chat
    const loosens = level === null
        ? now.sessions[id] !== undefined && RANK[now.default] <= current
        : RANK[level] < current
    if (loosens) fail(LOOSENS)
}

type Row = { sessionId: string }

export const commands: CommandMap = {
    'chat list': {
        summary: `List past chat sessions (terminal + in-app), ${NEEDS}`,
        usage: '[--scope user|daemon|all] [--api <url>]',
        run: async args => {
            const scope = flag(args, 'scope')
            const agent = await agentAt(args)
            if (!agent) return ownerCall(args, 'GET', `/chat/sessions${qs({ scope })}`)
            const res = (await ask(agent, 'GET', `/chat/sessions${qs({ scope })}`)) as { sessions: Row[] }
            const { seen, held } = await visibleChats(agent, res.sessions.map(s => s.sessionId), res.sessions)
            out(
                {
                    ...res,
                    sessions: res.sessions.filter(s => seen.has(s.sessionId)),
                    ...(held ? { leftOut: held, note: leftOutNote(held, 'not shown') } : {}),
                },
                args,
            )
        },
    },
    'chat read': {
        summary: `Replay one past session's messages by id, ${NEEDS}`,
        usage: '<id> [--provider <p>] [--api <url>]',
        run: async args => {
            const [id] = positionals(args)
            if (!id) fail('usage: bismuth chat read <id> [--provider <p>]')
            const provider = flag(args, 'provider')
            const agent = await agentAt(args)
            // what the server answers for a chat that does not exist
            if (agent && !(await allowed(agent, [id])).length) return out({ frames: [] }, args)
            await ownerCall(
                args,
                'GET',
                `/chat/session-messages${qs({ id, provider })}`,
            )
        },
    },
    'chat search': {
        summary: `Search past chat sessions by content, ${NEEDS}`,
        usage: '<query> [--scope user|daemon|all] [--api <url>]',
        run: async args => {
            const [query] = positionals(args)
            if (!query)
                fail(
                    'usage: bismuth chat search <query> [--scope user|daemon|all]',
                )
            const scope = flag(args, 'scope')
            const agent = await agentAt(args)
            if (!agent) return ownerCall(args, 'POST', '/chat/search', { query, scope })
            const res = (await ask(agent, 'POST', '/chat/search', { query, scope })) as { hits: Row[] }
            // no count of what was left out: one that moved with the words would say what a hidden chat holds
            const { seen } = await visibleChats(agent, res.hits.map(h => h.sessionId), res.hits)
            out({ ...res, hits: res.hits.filter(h => seen.has(h.sessionId)) }, args)
        },
    },
    'chat visibility': {
        summary: `Set a past chat's AI visibility, or the default for every chat (an agent may only tighten), ${NEEDS}`,
        usage: '<id> <all|chat-only|hidden> | <id> --clear | --default <all|chat-only|hidden> [--api <url>]',
        run: async args => {
            const level = flag(args, 'default')
            if (level !== undefined) {
                if (!LEVELS.includes(level)) fail(VISIBILITY_USAGE)
                const agent = await agentAt(args)
                if (agent) await onlyTightens(agent, { level: level as ChatVisibility })
                await ownerCall(args, 'POST', '/chat/visibility', {
                    default: level,
                })
                return
            }
            const [id, value] = positionals(args)
            if (!id) fail(VISIBILITY_USAGE)
            const clear = bool(args, 'clear')
            if (!clear && (!value || !LEVELS.includes(value))) fail(VISIBILITY_USAGE)
            const next = clear ? null : (value as ChatVisibility)
            const agent = await agentAt(args)
            if (agent) await onlyTightens(agent, { id, level: next })
            await ownerCall(args, 'POST', '/chat/visibility', {
                sessionId: id,
                level: next,
            })
        },
    },
    'chat delete': {
        summary: `Delete past chats, by id or every chat in a scope; \`chat restore\` undoes it for 10 minutes, ${NEEDS}`,
        usage: '<id…> | --all [--scope user|daemon|all] [--api <url>]',
        run: async args => {
            const ids = positionals(args, [...BOOLEAN_FLAGS, 'all'])
            if (bool(args, 'all')) {
                if (ids.length) fail(DELETE_USAGE)
                const scope = flag(args, 'scope') ?? 'user'
                if (!['user', 'daemon', 'all'].includes(scope))
                    fail(DELETE_USAGE)
                const agent = await agentAt(args)
                if (!agent) return ownerCall(args, 'POST', '/chat/delete', { scope })
                const res = (await ask(agent, 'GET', `/chat/sessions${qs({ scope, every: '1' })}`)) as { sessions: Row[] }
                const every = res.sessions.map(s => s.sessionId)
                const { seen } = await visibleChats(agent, every)
                const done = (await ask(agent, 'POST', '/chat/delete', { sessionIds: every.filter(id => seen.has(id)) })) as object
                const left = every.length - seen.size
                out({ ...done, ...(left ? { leftOut: left, note: leftOutNote(left, 'not deleted') } : {}) }, args)
                return
            }
            if (!ids.length) fail(DELETE_USAGE)
            await ownerCall(args, 'POST', '/chat/delete', { sessionIds: await allowed(await agentAt(args), ids) })
        },
    },
    'chat restore': {
        summary: `Put deleted chats back while they wait in the trash (10 minutes), ${NEEDS}`,
        usage: '<id…> [--api <url>]',
        run: async args => {
            const ids = positionals(args)
            if (!ids.length) fail('usage: bismuth chat restore <id…>')
            await ownerCall(args, 'POST', '/chat/restore', { sessionIds: await allowed(await agentAt(args), ids) })
        },
    },
}
