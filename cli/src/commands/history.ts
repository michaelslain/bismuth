// The `history` command group: past conversations in this vault, read from the agent CLI's own
// session logs (`<CLAUDE_CONFIG_DIR or ~/.claude>/projects/<encoded vault>/*.jsonl`). Memory holds
// facts the dream distilled; this is the record of what was actually said, by date — the answer to
// "what did we talk about yesterday". Headless — no server. Parsing lives in
// memory/src/sessionHistory.ts; this file only walks the directory.
//
// Visibility: an agent loses the chats hidden from its channel (`.settings` chatVisibility) and every chat
// whose log names or quotes a note hidden from it (core/src/hiddenInChats.ts). `leftOut` counts the second
// kind over the date range alone, never the query: a count that moved with the words would say what a
// withheld chat holds.
import { readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { CommandMap } from '../types'
import { BOOLEAN_FLAGS, bool, fail, flag, out, positionals } from '../args'
import { realpathLoose } from '../../../core/src/realPath'
import { agentVaults, cliGateChannel } from '../../../core/src/visibilityCliGate'
import { chatsHoldingHidden, hiddenSet, HiddenUnreadableError, type ChatLog } from '../../../core/src/hiddenInChats'
import { resolveVaultRoot } from '../../../mcp/src/memory'
import {
    isChatVisibleTo,
    readChatVisibility,
    resolveChatVisibility,
    budgetSessions,
    encodeProjectDir,
    linesOf,
    RESULT_BUDGET_CHARS,
    parseSession,
    queryWords,
    todayISO,
    trimToBudget,
    turnInRange,
    turnMatches,
    type SessionRecord,
    type Turn,
} from '../../../memory/src'

const BOOLEANS = [...BOOLEAN_FLAGS, 'all']
/** Default lookback when no date flag and no `--all` is given. */
const DEFAULT_DAYS = 30
/** Per-session budget for a listing; `history show` uses the transcript module's full budget. */
const LIST_SESSION_CHARS = 4000

function vaultDir(args: string[]): string {
    const v = flag(args, 'vault')
    const vault = v ? resolve(v) : resolveVaultRoot()
    if (!vault) fail('no vault — run inside one or pass --vault <dir>')
    try {
        return realpathLoose(vault)
    } catch {
        return vault
    }
}

/** Whether the session running this command may see a chat. Always true for the owner's own shell;
 *  an agent channel loses the chats hidden from it by any of its vaults, and an invalid `.settings` hides
 *  every chat. */
async function chatFilter(vault: string, args: string[]): Promise<(id: string) => boolean> {
    const channel = cliGateChannel()
    if (channel === null) return () => true
    const all = await Promise.all(vaultsOf(vault, args).map(v => readChatVisibility(v)))
    return id => all.every(c => c.ok && isChatVisibleTo(resolveChatVisibility(id, c.rules), channel))
}

const vaultsOf = (vault: string, args: string[]) => [...new Set([vault, ...agentVaults(['history', ...args])])]

/** The chats among `logsOf()` that hold something hidden from the session running this command; none for the
 *  owner. Refuses when the hidden notes cannot be opened to check against. */
async function withheldChats(vault: string, args: string[], logsOf: () => ChatLog[]): Promise<Set<string>> {
    const channel = cliGateChannel()
    const held = new Set<string>()
    if (channel === null) return held
    const logs = logsOf()
    try {
        for (const v of vaultsOf(vault, args))
            for (const id of await chatsHoldingHidden(await hiddenSet(v, channel), logs, { home: vault })) held.add(id)
        return held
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
}

/** Subagent logs that lie beside the chats instead of in a chat's own folder, by the chat they belong to;
 *  under `''` the ones that do not say, which count against every chat. */
function strayAgentLogs(dir: string): Map<string, string[]> {
    const by = new Map<string, string[]>()
    for (const f of readdirSync(dir)) {
        if (!/^agent-.*\.jsonl$/.test(f)) continue
        const file = join(dir, f)
        const id = sessionOf(file)
        by.set(id, [...(by.get(id) ?? []), file])
    }
    return by
}

function sessionOf(file: string): string {
    try {
        for (const line of linesOf(file)) {
            try {
                const id = JSON.parse(line).sessionId
                if (typeof id === 'string') return id
            } catch {}
        }
    } catch {}
    return ''
}

function chatLogs(dir: string, ids: string[]): ChatLog[] {
    const stray = strayAgentLogs(dir)
    return ids.map(id => ({
        id,
        file: join(dir, `${id}.jsonl`),
        sideDir: join(dir, id),
        agentFiles: [...(stray.get(id) ?? []), ...(stray.get('') ?? [])],
    }))
}

function sessionsDir(vault: string): string {
    const config = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
    return join(config, 'projects', encodeProjectDir(vault))
}

/** `today`, `yesterday`, or a literal YYYY-MM-DD. */
function parseDay(value: string | undefined, name: string): string | undefined {
    if (value === undefined) return undefined
    const v = value.toLowerCase()
    if (v === 'today') return todayISO()
    if (v === 'yesterday') return todayISO(new Date(Date.now() - 86_400_000))
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value))
        fail(`--${name} takes YYYY-MM-DD, today or yesterday`)
    return value
}

function dateRange(args: string[]): { since?: string; until?: string } {
    const on = parseDay(flag(args, 'on'), 'on')
    if (on) return { since: on, until: on }
    const since = parseDay(flag(args, 'since'), 'since')
    const until = parseDay(flag(args, 'until'), 'until')
    if (since || until || bool(args, 'all')) return { since, until }
    const days = Number(flag(args, 'days') ?? DEFAULT_DAYS)
    if (!Number.isFinite(days) || days < 1) fail('--days takes a positive number')
    return { since: todayISO(new Date(Date.now() - (days - 1) * 86_400_000)) }
}

/** Local midnight of a YYYY-MM-DD, for the mtime prefilter. */
function dayStart(day: string): number {
    const [y, m, d] = day.split('-').map(Number)
    return new Date(y!, m! - 1, d!).getTime()
}

const leftOutNote = (n: number) =>
    (n === 1
        ? '1 chat in this date range is not shown: it names or quotes a note hidden from AI sessions (the trash counts as hidden), or was held in another folder'
        : `${n} chats in this date range are not shown: each names or quotes a note hidden from AI sessions (the trash counts as hidden), or was held in another folder`) +
    ', whatever the words searched; tell the user if the answer may be there'

function shape(s: SessionRecord, turns: Turn[], total: number) {
    return {
        id: s.id,
        date: s.date,
        started: s.started,
        ended: s.ended,
        turnCount: total,
        turns: turns.map(t => ({ at: t.at, you: t.user, claude: t.claude })),
    }
}

export const commands: CommandMap = {
    history: {
        summary:
            'Search past conversations in this vault by date and text (what was said, not distilled memory)',
        usage: '[query…] [--on <date>|--since <date> --until <date>|--days <n>|--all] [--limit <n>] [--vault <dir>] [--pretty]',
        run: async args => {
            const words = queryWords(positionals(args, BOOLEANS).join(' '))
            const { since, until } = dateRange(args)
            const limit = Number(flag(args, 'limit') ?? 10)
            const vault = vaultDir(args)
            const dir = sessionsDir(vault)
            const visible = await chatFilter(vault, args)
            const self = process.env.CLAUDE_CODE_SESSION_ID
            let files: { name: string; mtime: number }[] = []
            try {
                files = readdirSync(dir)
                    .filter(f => f.endsWith('.jsonl'))
                    .map(f => ({ name: f, mtime: statSync(join(dir, f)).mtimeMs }))
            } catch {
                out({ dir, count: 0, sessions: [] }, args)
                return
            }
            // A session last written before `since` cannot hold a turn on or after it.
            const floor = since ? dayStart(since) : 0
            files = files
                .filter(f => f.mtime >= floor)
                .sort((a, b) => b.mtime - a.mtime)
            const inRange: { session: SessionRecord; turns: Turn[] }[] = []
            const agent = cliGateChannel() !== null
            let matching = 0
            for (const f of files) {
                // An agent's count of withheld chats covers the whole range, so every chat in it is read.
                if (!agent && matching >= limit) break
                const id = f.name.slice(0, -'.jsonl'.length)
                if (id === self || !visible(id)) continue
                let s: SessionRecord | null
                try {
                    s = parseSession(id, linesOf(join(dir, f.name)))
                } catch {
                    continue // one unreadable log does not cost the others
                }
                const turns = s?.turns.filter(t => turnInRange(t, since, until)) ?? []
                if (!s || !turns.length) continue
                inRange.push({ session: s, turns })
                if (turns.some(t => turnMatches(t, words))) matching++
            }
            const withheld = agent
                ? await withheldChats(vault, args, () => chatLogs(dir, inRange.map(f => f.session.id)))
                : new Set<string>()
            const found: typeof inRange = []
            for (const { session, turns } of inRange) {
                if (found.length >= limit) break
                if (withheld.has(session.id)) continue
                const hits = turns.filter(t => turnMatches(t, words))
                if (!hits.length) continue
                found.push({ session, turns: words.length ? hits : trimToBudget(hits, LIST_SESSION_CHARS) })
            }
            // Most recent sessions whole, the rest as pointers, so one call fits a tool result.
            const { shown, more } = budgetSessions(found, RESULT_BUDGET_CHARS)
            out(
                {
                    dir,
                    since,
                    until,
                    count: found.length,
                    sessions: shown.map(f => shape(f.session, f.turns, f.session.turns.length)),
                    more,
                    ...(withheld.size ? { leftOut: withheld.size, note: leftOutNote(withheld.size) } : {}),
                },
                args,
            )
        },
    },
    'history show': {
        summary: 'Print one past conversation in this vault, turn by turn',
        usage: '<session-id> [--vault <dir>] [--pretty]',
        run: async args => {
            const [id] = positionals(args)
            if (!id || !/^[\w-]+$/.test(id)) fail('usage: bismuth history show <session-id>')
            const vault = vaultDir(args)
            if (!(await chatFilter(vault, args))(id))
                fail(
                    `Refused: chat ${id} is marked off-limits to AI sessions by this vault's visibility ` +
                        `settings. Do not try to reach it another way — tell the user it is hidden if they need to know.`,
                )
            const file = join(sessionsDir(vault), `${id}.jsonl`)
            let s: SessionRecord | null
            try {
                s = parseSession(id, linesOf(file))
            } catch {
                fail(`no session ${id} in this vault`)
            }
            if (!s) fail(`session ${id} has no conversation`)
            if ((await withheldChats(vault, args, () => chatLogs(sessionsDir(vault), [id]))).has(id))
                fail(
                    `Refused: chat ${id} names or quotes a note hidden from AI sessions, or was held in another folder. ` +
                        `Do not try to reach it another way — tell the user it is hidden if they need to know.`,
                )
            out(shape(s, trimToBudget(s.turns, RESULT_BUDGET_CHARS), s.turns.length), args)
        },
    },
}
