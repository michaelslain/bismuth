// The status bar's location readout as text, and the chat name it shares with the chat pane's
// header. Pure, so App and the StatusBar story derive the readout the same way.
import type { Tab } from '../panes'
import { CHAT_PREFIX, isSentinel } from '../tabIds'

/** The name a chat shows in its own pane: the name given with `/rename`, else the user-set name of
 *  a tab the chat fills on its own. A tab name never reaches a chat that shares its tab with other
 *  panes: it names the whole tab, not this chat. Undefined for a chat with neither, or a non-chat. */
export function chatPaneName(
    content: string,
    chatNameOf: (chatId: string) => string | undefined,
    tabs: readonly Tab[],
): string | undefined {
    if (!content.startsWith(CHAT_PREFIX)) return undefined
    const named = chatNameOf(content.slice(CHAT_PREFIX.length))
    if (named) return named
    const solo = tabs.find(t => t.root.kind === 'leaf' && t.root.content === content)
    return solo?.name || undefined
}

/** A focused file reads as its full absolute path; a page (graph, chat, terminal…) or no focus reads
 *  as `vaultPath // label`. An empty vault path (before the config resolves) leaves the relative half. */
export function statusLocationText(
    content: string | null,
    vaultPath: string,
    label: (content: string) => string,
): string {
    const vp = vaultPath.replace(/\/+$/, '')
    if (content && !isSentinel(content)) return vp ? `${vp}/${content}` : content
    const text = content ? label(content) : 'no file'
    return vp ? `${vp} // ${text}` : text
}
