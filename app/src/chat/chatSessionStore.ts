// app/src/chatSessionStore.ts
// Remembers, per chat TAB (the ::chat:<uuid> content id — the durable tab identity that survives a
// close/reopen round-trip through serializeTabs), the SDK session_id of the Claude Code conversation
// that tab is currently showing.
//
// This is what makes "Reopen closed tab" (Cmd+Shift+T) restore a CHAT tab onto the SAME conversation
// instead of a blank new one: closing a chat tab tears its backend session down (a clean WS close),
// so the reopened tab — revived with the same ::chat:<uuid> id — must RESUME the prior conversation
// by its session_id. The session_id is the durable, on-disk identity of the conversation (the CLI's
// own session store), so this survives a relaunch too, mirroring closedSession.ts.
//
// The client learns each conversation's session_id from the backend's `session` ChatFrame and stores
// it here keyed by the tab id; ChatView reads it on mount to decide resume-vs-fresh.
//
// The conversation's title is kept in the same entry, so a reopened tab shows its name before any
// backend answers, and whatever forgets the conversation (going private, a provider switch) forgets
// its title too.

import { createChatKeyedStore } from './chatKeyedStore'

const KEY = 'bismuth-chat-sessions-v1'
const CAP = 50

/** One chat TAB id → the SDK session_id it currently shows, and that conversation's title. */
export interface ChatSessionEntry {
    chatId: string
    sessionId: string
    title?: string
}

function isSessionEntry(x: unknown): x is ChatSessionEntry {
    return (
        !!x &&
        typeof x === 'object' &&
        typeof (x as ChatSessionEntry).chatId === 'string' &&
        typeof (x as ChatSessionEntry).sessionId === 'string'
    )
}

const store = createChatKeyedStore<ChatSessionEntry>(KEY, CAP, isSessionEntry)

/** Remember the session_id a chat tab is currently on, with its title once it has one. No-op on
 *  empty ids. */
export function rememberChatSession(
    chatId: string,
    sessionId: string,
    title?: string,
): void {
    if (!chatId || !sessionId) return
    store.write(
        store.upsert(store.read(), chatId, {
            chatId,
            sessionId,
            ...(title ? { title } : {}),
        }),
    )
}

/** The saved title of the conversation `sessionId` in this tab, if the tab still remembers it. */
export function recallChatTitle(
    chatId: string,
    sessionId: string,
): string | undefined {
    const e = store.lookup(store.read(), chatId)
    return e?.sessionId === sessionId && typeof e.title === 'string'
        ? e.title
        : undefined
}

// Titles dropped by a delete, kept in memory so its undo can put them back.
let droppedTitles: ChatSessionEntry[] = []

/** Drop the saved title of every tab on one of these conversations (they were deleted). */
export function forgetChatTitles(sessionIds: readonly string[]): void {
    const list = store.read()
    const dropped = list.filter(e => e.title && sessionIds.includes(e.sessionId))
    if (!dropped.length) return
    droppedTitles = [...droppedTitles, ...dropped]
    store.write(
        list.map(e =>
            sessionIds.includes(e.sessionId)
                ? { chatId: e.chatId, sessionId: e.sessionId }
                : e,
        ),
    )
}

/** Undo `forgetChatTitles`: a tab still on its conversation gets the title back. */
export function restoreChatTitles(sessionIds: readonly string[]): void {
    for (const e of droppedTitles) {
        if (!sessionIds.includes(e.sessionId)) continue
        const now = store.lookup(store.read(), e.chatId)
        if (now?.sessionId === e.sessionId && !now.title)
            rememberChatSession(e.chatId, e.sessionId, e.title)
    }
    droppedTitles = droppedTitles.filter(e => !sessionIds.includes(e.sessionId))
}

/** Every remembered conversation title, as `[chatId, title]`. */
export function rememberedChatTitles(): [string, string][] {
    return store
        .read()
        .flatMap(e =>
            typeof e.title === 'string' && e.title
                ? [[e.chatId, e.title] as [string, string]]
                : [],
        )
}

/** The remembered session_id for a chat tab, or null if it was never seen (a brand-new chat). */
export function recallChatSession(chatId: string): string | null {
    return store.lookup(store.read(), chatId)?.sessionId ?? null
}

/** Drop a tab's remembered session (a provider switch orphans the old conversation — resuming a
 *  Claude session id on opencode, or vice versa, could only error). */
export function forgetChatSession(chatId: string): void {
    if (!chatId) return
    store.write(store.remove(store.read(), chatId))
}
