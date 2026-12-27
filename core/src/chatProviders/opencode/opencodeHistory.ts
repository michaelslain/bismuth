// core/src/chatProviders/opencode/opencodeHistory.ts
// opencode chats in the chat history beside Claude Code's: list a vault's opencode sessions, search
// their text, and delete them with the same undo window Claude chats get. Reads go through the
// shared opencode 2 server (`GET /api/session?directory=…`); an opencode 1 install or no opencode
// lists nothing. A deleted session waits CHAT_TRASH_MS before opencode deletes it, hidden from the
// list meanwhile, so `restore` can put it back; a restart inside that window leaves it undeleted.
import { whichBinary } from '../../claudeWhich'
import { SearchTexts } from '../../chat/searchTexts'
import { matchChatSession, type ChatFrame, type ChatSearchHit } from '../../chat'
import { opencodeServerForVault } from './opencode'
import { ensureOpencodeServer } from './opencodeServer'
import type { OpencodeV2Client } from './opencodeV2Client'
import { translateOpencodeSessionMessages } from './opencodeTranslate'

/** How long a deleted opencode chat can be restored, matching the Claude chat trash. */
export const OPENCODE_TRASH_MS = 10 * 60 * 1000

/** An opencode session id: what tells a history id apart from a Claude Code session's UUID. */
export function isOpencodeSessionId(id: string): boolean {
    return /^ses_[\w-]+$/.test(id)
}

export type OpencodeChatRow = {
    sessionId: string
    summary: string
    lastModified: number
    origin: 'user'
    provider: 'opencode'
}

/** A raw `GET /api/session` entry as a history row, or null for a subagent's child session or an
 *  entry missing its id. Pure. */
export function opencodeChatRow(raw: unknown): OpencodeChatRow | null {
    const s = raw as {
        id?: unknown
        title?: unknown
        parentID?: unknown
        time?: { created?: unknown; updated?: unknown }
    }
    if (typeof s?.id !== 'string' || !isOpencodeSessionId(s.id)) return null
    if (typeof s.parentID === 'string' && s.parentID) return null
    const updated =
        typeof s.time?.updated === 'number'
            ? s.time.updated
            : typeof s.time?.created === 'number'
              ? s.time.created
              : 0
    return {
        sessionId: s.id,
        summary: typeof s.title === 'string' && s.title ? s.title : 'opencode chat',
        lastModified: updated,
        origin: 'user',
        provider: 'opencode',
    }
}

const trash = new Map<string, ReturnType<typeof setTimeout>>()

/** The server that lists a vault's chats: confined for that vault when it hides files, since
 *  opencode loads the directory's plugins. A chat id alone names no directory (`cwd` omitted), so
 *  its server is the shared one. */
async function v2Server(cwd?: string) {
    const bin = whichBinary('opencode')
    if (!bin) return null
    const server = cwd
        ? await opencodeServerForVault(bin, cwd)
        : await ensureOpencodeServer(bin).catch(() => null)
    return server?.version === 2 ? server : null
}

/** The newest `limit` chats started in `cwd` as opencode's own records beside their history rows,
 *  minus those waiting in the trash. */
async function sessionsWithRows(client: OpencodeV2Client, cwd: string, limit: number) {
    const raw = await client.sessions(cwd, limit + trash.size)
    return raw
        .flatMap(session => {
            const row = opencodeChatRow(session)
            return row && !trash.has(row.sessionId) ? [{ session, row }] : []
        })
        .slice(0, limit)
}

/** The newest `limit` opencode chats started in `cwd`, minus those waiting in the trash. Tolerant:
 *  any failure lists nothing. */
export async function listOpencodeChats(
    cwd: string,
    limit = 50,
): Promise<OpencodeChatRow[]> {
    try {
        const server = await v2Server(cwd)
        if (!server) return []
        return (await sessionsWithRows(server.client, cwd, limit)).map(s => s.row)
    } catch {
        return []
    }
}

/** The user and assistant text of a replayed session, for search. Pure. */
export function searchTexts(frames: ChatFrame[]): string[] {
    const out: string[] = []
    for (const f of frames)
        if (f.type === 'user-message' || f.type === 'assistant-text')
            if (f.text.trim()) out.push(f.text)
    return out
}

/** What a chat's text is held under between searches: when its last prompt was sent (`updated`), when
 *  its last run ended (`idle`), and its newest message's id. Verified live, `updated` stays put when a
 *  reply ends, and `idle` is absent from chats last run by an older opencode, so neither does alone.
 *  Null while a reply may still be being written: the newest message is an unfinished reply, or is not
 *  a reply (a model switched mid-reply lands after the open one) in a chat with no `idle` to move when
 *  that reply ends. Pure. */
export function opencodeTextStamp(session: unknown, last: unknown): string | null {
    const time = (session as { time?: { updated?: unknown; idle?: unknown } } | null)?.time
    const m = last as {
        id?: unknown
        type?: unknown
        time?: { completed?: unknown }
    } | null
    if (typeof m?.id !== 'string') return null
    if (m.type === 'assistant') {
        if (typeof m.time?.completed !== 'number') return null
    } else if (typeof time?.idle !== 'number') return null
    return `${time?.updated}:${time?.idle}:${m.id}`
}

/** How many of a vault's newest opencode chats a search covers. */
const SEARCH_LIMIT = 100

const heldTexts = new SearchTexts()

/** Visit the newest opencode chats of `cwd` with their text, newest first. Each search asks the server
 *  for every chat's newest message, and for the whole chat only when that one is new. */
async function eachSearchDoc(
    cwd: string,
    limit: number,
    visit?: (row: OpencodeChatRow, texts: string[]) => void,
): Promise<void> {
    const server = await v2Server(cwd)
    if (!server) return
    const { client } = server
    const chats = await Promise.all(
        (await sessionsWithRows(client, cwd, limit)).map(async ({ session, row }) => {
            const last = await client.lastMessage(row.sessionId).catch(() => null)
            const lastId = (last as { id?: unknown } | null)?.id
            return {
                id: row.sessionId,
                stamp: opencodeTextStamp(session, last),
                read: async () => {
                    const messages = await client.messages(row.sessionId)
                    // An answer cut short must not be held as the chat's text.
                    if (last && !messages.some(m => (m as { id?: unknown }).id === lastId))
                        throw new Error(`messages missing from ${row.sessionId}`)
                    return searchTexts(translateOpencodeSessionMessages(messages))
                },
                row,
            }
        }),
    )
    await heldTexts.each(cwd, chats, (c, texts) => visit?.(c.row, texts))
}

/** Read the text a search will need, so the first search finds it ready. Never rejects. */
export async function warmOpencodeSearch(cwd: string): Promise<void> {
    try {
        await eachSearchDoc(cwd, SEARCH_LIMIT)
    } catch {
        // The search itself lists nothing then.
    }
}

/** opencode chats in `cwd` whose title or text matches `query` (matchChatSession's rule), newest
 *  first, each tagged with its provider. Scans the newest `limit` chats. */
export async function searchOpencodeChats(
    cwd: string,
    query: string,
    limit = SEARCH_LIMIT,
): Promise<(ChatSearchHit & { provider: 'opencode' })[]> {
    if (!query.trim()) return []
    const hits: (ChatSearchHit & { provider: 'opencode' })[] = []
    await eachSearchDoc(cwd, limit, (row, texts) => {
        const hit = matchChatSession({ ...row, texts }, query)
        if (hit) hits.push({ ...hit, provider: 'opencode' })
    })
    return hits.sort((a, b) => b.lastModified - a.lastModified)
}

/** Delete opencode chats after the trash window; returns the ids taken. */
export function trashOpencodeChats(ids: string[]): string[] {
    const taken = ids.filter(isOpencodeSessionId)
    for (const id of taken) {
        clearTimeout(trash.get(id))
        const timer = setTimeout(() => {
            trash.delete(id)
            void v2Server()
                .then(s => s?.client.deleteSession(id))
                .catch(() => {})
        }, OPENCODE_TRASH_MS)
        // A pending delete never keeps a process alive on its own.
        ;(timer as { unref?: () => void }).unref?.()
        trash.set(id, timer)
    }
    return taken
}

/** Take opencode chats back out of the trash; returns the ids restored. */
export function restoreOpencodeChats(ids: string[]): string[] {
    const back = ids.filter(id => trash.has(id))
    for (const id of back) {
        clearTimeout(trash.get(id))
        trash.delete(id)
    }
    return back
}
