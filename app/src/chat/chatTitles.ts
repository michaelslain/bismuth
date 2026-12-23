// app/src/chatTitles.ts
// Per-chat conversation titles, published by ChatView from the backend's `title` frames (the
// session's summary via getSessionInfo) and read by the tab-label provider App.tsx installs in
// tabIds. Same tiny reactive-singleton pattern as chatContext.ts, but signal-backed so tab labels
// update live, and seeded from the titles chatSessionStore.ts saved, so a reopened app names its chat
// tabs from the first paint. Keyed by the TAB's chat id (props.chatId — the ::chat: suffix), which names the
// tab regardless of the view-internal id swaps a "New chat" performs.
import { createKeyedSignal } from '../createKeyedSignal'
import { rememberedChatTitles } from './chatSessionStore'

const titles = createKeyedSignal<string>()
for (const [chatId, title] of rememberedChatTitles()) titles.set(chatId, title)

/** The conversation title for a chat tab id, or undefined before one exists. Reactive. */
export function chatTitle(chatId: string): string | undefined {
    return titles.get(chatId)
}

/** Publish (or, with an empty title, clear) a chat tab's conversation title. */
export function publishChatTitle(chatId: string, title: string): void {
    const t = title.trim()
    if (t) titles.set(chatId, t)
    else titles.clear(chatId)
}

/** The title to show for a chat, matching the TAB's precedence exactly (see tabIds.contentLabel +
 *  App's onChatRename): an explicit `/rename` override wins, else the backend-published session
 *  title, else the daemon-persona / "Chat" fallback. Pure so both the header Crumb (ChatView) and
 *  the tests share one resolution. Row 75: the chat's title is now shown in the chat pane's toolbar,
 *  not only on the tab. */
export function resolveChatHeaderTitle(
    rename: string | undefined,
    title: string | undefined,
    fallback: string,
): string {
    return rename?.trim() || title?.trim() || fallback
}
