import {
    listSessions,
    getSessionMessages,
    type SessionMessage,
} from '@anthropic-ai/claude-agent-sdk'
import {
    extractText,
    stripInjectedBlocks,
    type TranscriptEntry,
} from '@bismuth/memory'
import { readDaemonSessionIds } from '../daemon'
import { backfillLegacyDaemonSessions } from '../chatDaemonLegacy'
import type { ChatFrame } from './frames'
import { SearchTexts } from './searchTexts'
import { translateSdkMessage } from './translate'

// --- Session history (the resume picker) ----------------------------------------------------

// The chat page defaults to the USER's surface: it lists the chats the user started. The vault's
// daemon mints its own sessions into the SAME store (its cwd is the vault root), one per cron fire
// — so unfiltered, the user's History fills with "chats" they never opened, and every daemon
// relaunch adds more. Those sessions always keep EXISTING on disk (the crons need them); the
// question is only which ones this picker shows.
//
// Which ones is the SCOPE, a user-facing filter on the picker (user | daemon | all): `user` is the
// default and the pre-daemon meaning of History, `daemon` makes the cron chats (dream,
// vault-review) READABLE — the dedicated place to access them (card row) — and `all` shows both
// together, where the ORIGIN below is what tells them apart visually (the icon, same card row).
//
// Scope is resolved SERVER-SIDE, not by filtering a fetched page client-side, because the scan
// below reads the store until it has `limit` sessions OF THAT SCOPE. The daemon mints ~50/day, so
// any fixed page is easily all-daemon (or, inverted, all-user): a client-side filter would hand
// back a near-empty list while the matching sessions sat just past the cutoff.

/** Who minted a chat session. The membership set (`<vault>/.daemon/session-ids` ∪ its legacy
 *  backfill, see daemon.ts readDaemonSessionIds) is the ONE signal behind this — never a content
 *  heuristic, and never the `session-id` POINTER (which names only the newest daemon run and so
 *  mislabels every earlier one). */
export type ChatOrigin = 'user' | 'daemon'

/** Which sessions the History picker is asking for. */
export type ChatScope = 'user' | 'daemon' | 'all'

/** Every valid scope, and the one a caller that says nothing gets. `user` is the default so that
 *  someone who never touches the filter sees exactly today's behavior. */
export const CHAT_SCOPES = ['user', 'daemon', 'all'] as const
export const DEFAULT_CHAT_SCOPE: ChatScope = 'user'

/** Pure: coerce an untrusted scope (a query param / request body field) to a real one. Anything
 *  absent, misspelled or hostile falls back to the default rather than erroring — a bad scope must
 *  never be able to turn History into something OTHER than the user's own chats. */
export function parseChatScope(raw: unknown): ChatScope {
    return typeof raw === 'string' &&
        (CHAT_SCOPES as readonly string[]).includes(raw)
        ? (raw as ChatScope)
        : DEFAULT_CHAT_SCOPE
}

/** Pure: who minted this session? Membership in the daemon's durable set, and nothing else.
 *  An id absent from the set is the user's — so an empty set (no daemon, a daemon that never ran,
 *  or an unreadable file) makes EVERYTHING the user's, which is the pre-daemon behavior. */
export function resolveChatOrigin(
    sessionId: string,
    daemonIds: ReadonlySet<string>,
): ChatOrigin {
    return daemonIds.has(sessionId) ? 'daemon' : 'user'
}

/**
 * Pure: keep the sessions `scope` asks for.
 *
 * Note the asymmetry when `daemonIds` is empty (no daemon / never run / unreadable set — every
 * failure mode of the read degrades to this): `user` keeps everything and `daemon` keeps nothing.
 * That direction is deliberate and load-bearing. "Nothing is known to be the daemon's" must never
 * HIDE a chat the user started; the cost is an empty daemon tab on a vault whose daemon has never
 * run, which is the truth anyway.
 */
export function filterSessionsByScope<T extends { sessionId: string }>(
    sessions: readonly T[],
    daemonIds: ReadonlySet<string>,
    scope: ChatScope,
): T[] {
    if (scope === 'all') return [...sessions]
    if (scope === 'daemon')
        return sessions.filter(s => daemonIds.has(s.sessionId))
    // `user`: drop the sessions the vault's daemon minted. Empty `daemonIds` keeps everything.
    return sessions.filter(s => !daemonIds.has(s.sessionId))
}

/** Hard ceiling on sessions scanned in one call, so a store dominated by daemon sessions can't
 *  turn one History open into an unbounded read. */
export const SESSION_SCAN_CAP = 2000

/** A store session plus the provenance the picker needs to filter and to pick its icon. */
export type ScopedSession = Awaited<ReturnType<typeof listSessions>>[number] & {
    origin: ChatOrigin
}

/**
 * Collect up to `want` of the newest sessions for `cwd` that belong to `scope`, each tagged with
 * its origin.
 *
 * Reads past the newest `want` rather than filtering one fixed page: the daemon mints a session per
 * cron fire (~50/day for the seeded crons), so the newest N sessions can be ALL daemon, and
 * filtering them alone would hand the user an empty History while their chats sat just past the
 * cutoff. Bounded by SESSION_SCAN_CAP.
 */
export async function listScopedSessions(
    cwd: string,
    want: number,
    scope: ChatScope,
): Promise<ScopedSession[]> {
    // Recover provenance for daemon sessions minted before the durable set existed — once per vault,
    // ever (see chatDaemonLegacy.ts). Without this the set is EMPTY on exactly the machines that have
    // the problem, and every pre-existing daemon chat stays listed; with it, the first History open
    // pays one bounded scan (~1.3s for ~1000 transcripts) and the picker is correct from then on. Every
    // scope needs it: it is what makes those sessions filterable AND, for `daemon`/`all`, findable and
    // correctly iconed.
    await backfillLegacyDaemonSessions(cwd)
    const daemonIds = readDaemonSessionIds(cwd)
    if (scope === 'daemon' && daemonIds.size === 0) return []
    // The store reads the start and end of every session it returns, and an offset re-reads the ones
    // it skips. So ask from the top for as many as usually hold `want` of the scope, and for more only
    // when they do not. The newest `want` + (every daemon session) always hold `want` of the user's.
    const most = Math.min(
        scope === 'all'
            ? want
            : scope === 'user'
              ? want + daemonIds.size
              : SESSION_SCAN_CAP,
        SESSION_SCAN_CAP,
    )
    const first = Math.max(want, scope === 'user' ? 400 : 100)
    for (let limit = Math.min(first, most); ; limit = most) {
        const found = await listSessions({ dir: cwd, limit })
        const rows = filterSessionsByScope(found, daemonIds, scope)
        if (rows.length < want && found.length === limit && limit < most) continue
        return rows.slice(0, want).map(s => ({
            ...s,
            origin: resolveChatOrigin(s.sessionId, daemonIds),
        }))
    }
}

/**
 * List existing Claude Code sessions for a cwd — BOTH terminal Claude Code sessions and in-app chat
 * sessions for that dir (one unified store, newest-first). Powers the chat's history picker.
 *
 * `scope` picks which (see ChatScope): the default `user` excludes the sessions the vault's daemon
 * minted, `daemon` returns exactly those (the dedicated place to access daemon chats), `all` returns
 * both. Each row carries its `origin` so a mixed list can mark the daemon's visibly. Tolerant:
 * returns [] if the SDK can't read the store.
 */
export async function listChatSessions(
    cwd: string,
    limit = 50,
    scope: ChatScope = DEFAULT_CHAT_SCOPE,
): Promise<
    {
        sessionId: string
        summary: string
        lastModified: number
        origin: ChatOrigin
    }[]
> {
    try {
        const sessions = await listScopedSessions(cwd, limit, scope)
        return sessions.map(s => ({
            sessionId: s.sessionId,
            summary: s.summary,
            lastModified: s.lastModified,
            origin: s.origin,
        }))
    } catch {
        return []
    }
}

/** The ids of every session in `scope` — what "delete all" in the history dialog removes. Bounded by
 *  the same scan cap as the list; the caller repeats until nothing is left. */
export async function listChatSessionIdsInScope(
    cwd: string,
    scope: ChatScope,
): Promise<string[]> {
    const sessions = await listScopedSessions(
        cwd,
        Number.POSITIVE_INFINITY,
        scope,
    )
    return sessions.map(s => s.sessionId)
}

const reading = new Map<string, Promise<SessionMessage[]>>()

/** A session's messages from the store. Callers that ask while a read of the same session is running
 *  share it: a resume asks twice (the replay, and the model the session was on), and a long session
 *  takes hundreds of milliseconds to read. */
export function readSessionMessages(
    sessionId: string,
    cwd: string,
): Promise<SessionMessage[]> {
    const key = `${cwd}\n${sessionId}`
    const running = reading.get(key)
    if (running) return running
    const read = getSessionMessages(sessionId, { dir: cwd }).finally(() =>
        reading.delete(key),
    )
    reading.set(key, read)
    return read
}

/**
 * Replay a past session as ChatFrames, in order — the same frames the live drain loop would have
 * produced, via the single translateSdkMessage source of truth (live=false: assistant text/thinking/
 * tool_use, user-message bubbles for user prose, tool-result frames for tool_result blocks). Tolerant
 * of odd/empty messages; returns [] if the session can't be read.
 */
export async function sessionHistoryFrames(
    sessionId: string,
    cwd: string,
): Promise<ChatFrame[]> {
    let messages: SessionMessage[]
    try {
        messages = await readSessionMessages(sessionId, cwd)
    } catch {
        return []
    }
    const frames: ChatFrame[] = []
    for (const msg of messages) {
        if (!msg || typeof msg !== 'object') continue
        try {
            for (const frame of translateSdkMessage(msg, { live: false }))
                frames.push(frame)
        } catch {
            /* skip a malformed message rather than abort the whole replay */
        }
    }
    return frames
}

// --- Session content search (the history picker's search box) -------------------------------
//
// The Agent SDK exposes NO native session search (only listSessions + getSessionMessages), so this
// FILTERS the SDK's OWN session data rather than maintaining an index on disk: each past session's
// transcript is read, projected to searchable text (title + each human-readable message) and matched
// against the query. The text is held in memory between searches (searchTexts.ts), and listing the
// chats starts reading it (warmChatSearch).

/** A short excerpt from `text` centered on the first case-insensitive occurrence of `query`, with
 *  `…` markers where it's clipped and whitespace collapsed to a single line for display. Returns
 *  null when `query` doesn't occur in `text`. Pure + unit-tested. */
export function chatSnippet(
    text: string,
    query: string,
    radius = 60,
): string | null {
    if (!text || !query) return null
    const idx = text.toLowerCase().indexOf(query.toLowerCase())
    if (idx < 0) return null
    const start = Math.max(0, idx - radius)
    const end = Math.min(text.length, idx + query.length + radius)
    let snip = text.slice(start, end).replace(/\s+/g, ' ').trim()
    if (start > 0) snip = `…${snip}`
    if (end < text.length) snip = `${snip}…`
    return snip
}

/** One search hit: a past session whose title or message text matched, plus a snippet of where. */
export interface ChatSearchHit {
    sessionId: string
    summary: string
    lastModified: number // ms epoch
    /** A short excerpt around the match (the title or a message) for the picker row's second line. */
    snippet: string
    /** True when the match was in the session's title/summary rather than its message body. */
    inTitle: boolean
    /** Who minted the session — so a hit row shows the same daemon-vs-user glyph the list rows do. */
    origin: ChatOrigin
}

/** The searchable projection of one session: its title + every human-readable message text. */
export interface ChatSearchDoc {
    sessionId: string
    summary: string
    lastModified: number
    texts: string[]
    origin: ChatOrigin
}

/** Split a query into lowercased, non-empty whitespace tokens. */
export function queryTokens(query: string): string[] {
    return query.toLowerCase().split(/\s+/).filter(Boolean)
}

/**
 * Pure match test: does `doc` match `query`? EVERY query token must appear (case-insensitive)
 * somewhere in the session's title OR message text — an AND across tokens, so "auth login" finds a
 * session that mentions both even when they're not adjacent. The returned snippet is centered on the
 * FIRST token, preferring the title when it contains it, else the first message that does. Returns
 * null when the session doesn't match. Unit-tested so the search rule needs no live `claude`.
 */
export function matchChatSession(
    doc: ChatSearchDoc,
    query: string,
): ChatSearchHit | null {
    const tokens = queryTokens(query)
    if (!tokens.length) return null
    // AND across tokens over the combined title + messages. A token carries no whitespace, so it can
    // never straddle the "\n" join boundary — a token that passes therefore lives within one field.
    const combined = [doc.summary, ...doc.texts].join('\n').toLowerCase()
    if (!tokens.every(t => combined.includes(t))) return null
    const first = tokens[0]!
    const title = chatSnippet(doc.summary, first)
    let snippet = title
    if (!snippet)
        for (const text of doc.texts) {
            snippet = chatSnippet(text, first)
            if (snippet) break
        }
    // The AND test above guarantees `first` is in the title or a message, so a snippet exists.
    if (!snippet) return null
    return {
        sessionId: doc.sessionId,
        summary: doc.summary,
        lastModified: doc.lastModified,
        origin: doc.origin,
        snippet,
        inTitle: !!title,
    }
}

/** A session's searchable text from its SDK transcript: each user/assistant message's plain text
 *  (tool payloads dropped by extractText; machine-injected preambles stripped by stripInjectedBlocks,
 *  so search matches what the human actually wrote/read). Throws when there is nothing to read: the
 *  SDK answers a failed read with no messages, and that must not be held as the chat's text. */
async function readSearchTexts(sessionId: string, cwd: string): Promise<string[]> {
    const messages = await getSessionMessages(sessionId, { dir: cwd })
    if (!messages.length) throw new Error(`no messages read for ${sessionId}`)
    const texts: string[] = []
    for (const msg of messages) {
        if (!msg || (msg.type !== 'user' && msg.type !== 'assistant')) continue
        const text = stripInjectedBlocks(
            extractText(
                (msg as { message?: TranscriptEntry['message'] }).message,
            ),
        )
        if (text) texts.push(text)
    }
    return texts
}

const searchTexts = new SearchTexts()

/** Visit the newest `limit` sessions of `scope` with their text, newest first. */
async function eachSearchDoc(
    cwd: string,
    limit: number,
    scope: ChatScope,
    visit?: (doc: ChatSearchDoc) => void,
): Promise<void> {
    const sessions = await listScopedSessions(cwd, limit, scope)
    await searchTexts.each(
        `${cwd}\n${scope}`,
        sessions.map(session => ({
            id: `${cwd}\n${session.sessionId}`,
            stamp: `${session.lastModified}:${session.fileSize}`,
            read: () => readSearchTexts(session.sessionId, cwd),
            session,
        })),
        ({ session }, texts) =>
            visit?.({
                sessionId: session.sessionId,
                summary: session.summary,
                lastModified: session.lastModified,
                texts,
                origin: session.origin,
            }),
    )
}

/** How many of the newest sessions one search reads, so a huge history can't make it unbounded. */
const SEARCH_LIMIT = 100

const warming = new Map<string, Promise<void>>()

/** Read the text a search in `scope` will need, so the first search finds it ready. Callers that ask
 *  while it runs share the run. Never rejects. */
export function warmChatSearch(
    cwd: string,
    scope: ChatScope = DEFAULT_CHAT_SCOPE,
): Promise<void> {
    const key = `${cwd}\n${scope}`
    const running = warming.get(key)
    if (running) return running
    const run = eachSearchDoc(cwd, SEARCH_LIMIT, scope)
        .catch(() => {})
        .finally(() => warming.delete(key))
    warming.set(key, run)
    return run
}

/**
 * Search past Claude Code sessions (terminal + in-app, one unified store) for `cwd` by CONTENT. The
 * SDK has no native session search, so this filters the SDK's OWN session data (listSessions +
 * getSessionMessages), keeping each session's text in memory until its file changes. Each session's
 * title + message text is matched (see matchChatSession); hits come back newest-first with a snippet
 * of where they matched. Tolerant: returns [] if the store can't be read. `limit` caps how many
 * (newest) sessions are scanned.
 *
 * Scoped exactly like listChatSessions and by the SAME picker control, so search always searches the
 * list you're looking at: the default `user` scans the user's own sessions only (a daemon cron chat
 * can never surface, and its transcript is never read — the whole scan budget goes to the user's
 * chats), while `daemon`/`all` reach the daemon's so its crons are searchable once you ask for them.
 * Each hit carries its origin for the row's glyph.
 */
export async function searchChatSessions(
    cwd: string,
    query: string,
    limit = SEARCH_LIMIT,
    scope: ChatScope = DEFAULT_CHAT_SCOPE,
): Promise<ChatSearchHit[]> {
    const q = query.trim()
    if (!q) return []
    const hits: ChatSearchHit[] = []
    try {
        await eachSearchDoc(cwd, limit, scope, doc => {
            const hit = matchChatSession(doc, q)
            if (hit) hits.push(hit)
        })
    } catch {
        return []
    }
    return hits
}
