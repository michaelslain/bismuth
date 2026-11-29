import { createEffect } from 'solid-js'
import { settings } from '../settings'
import {
    CHAT_PREFIX,
    setChatLabelProvider,
    setChatIconProvider,
} from '../tabIds'
import { chatName } from '../chat/chatNames'
import { chatTitle } from '../chat/chatTitles'
import { chatOrigin, chatOriginIcon } from '../chat/chatOrigin'
import {
    daemonName,
    refreshDaemonIdentity,
} from '../daemon/daemonIdentityLogic'

/** Installs the chat tab label and icon providers, and refreshes the daemon identity whenever the
 *  daemon flag flips on. Call once during App setup (the effect lives in the caller's owner). */
export function installChatTabProviders(): void {
    // Chat tab labels: the session's conversation title once one exists (chatTitles, published by
    // ChatView from the backend's `title` frames), else the daemon's identity name when it's
    // enabled — the chat presents AS the daemon. Injected into contentLabel (tabIds stays
    // framework-free; the closure reads signals so labels stay reactive). A manual tab Rename
    // still wins — Leaf.name overrides the auto label upstream of contentLabel. Also (re)fetch
    // the daemon identity whenever the flag flips on.
    setChatLabelProvider(
        content =>
            chatName(content.slice(CHAT_PREFIX.length)) ??
            chatTitle(content.slice(CHAT_PREFIX.length)) ??
            (settings.daemon.enabled ? daemonName() : null),
    )
    // Chat tab ICON: a distinct glyph for a tab bound to a DAEMON session (a cron chat opened from
    // History's daemon scope) vs a chat the user started. Same seam as the label provider above —
    // tabIds stays framework-free, and this closure reads the reactive origin store (published by
    // ChatView from the backend's `session` frame), so the tab bar + pane header icon stay live as a
    // tab's bound session changes.
    setChatIconProvider(content =>
        chatOriginIcon(chatOrigin(content.slice(CHAT_PREFIX.length))),
    )
    createEffect(() => {
        if (settings.daemon.enabled) void refreshDaemonIdentity()
    })
}
