// Loaded before the listeners below exist, so a move is on the trail before a tab goes to its new path and
// the editor it leaves asks where its note went (editor/caretCarry.ts). The editor's own chunk loads later.
import '../editor/moveTrail'
import { onCleanup } from 'solid-js'
import { CHAT_PREFIX } from '../tabIds'
import { setChatName } from '../chat/chatNames'
import { setPendingAnchor } from '../pendingAnchor'
import type { Tab } from '../panes'

export type FileEventsDeps = {
    openFile: (path: string) => void
    closeDeleted: (path: string) => void
    renamePath: (from: string, to: string) => void
    tabs: () => Tab[]
    updateTab: (id: string, fn: (t: Tab) => Tab) => void
    openTerminal: () => void
    openChatInTab: (chatId: string) => void
    setSidebarVisible: (visible: boolean) => void
    openTemplatePicker: () => void
}

/** Window event bridge: other parts of the app ask App to open, rename, close or reveal things
 *  through `bismuth-*` events, since they cannot reach the tab tree. Call inside onMount. */
export function registerFileEvents(deps: FileEventsDeps): void {
    const {
        openFile,
        closeDeleted,
        renamePath,
        tabs,
        updateTab,
        openTerminal,
        openChatInTab,
        setSidebarVisible,
        openTemplatePicker,
    } = deps

    // detail is either a path string or { path, heading } — both always open through
    // openFile, which never replaces a pane (#56); a `[[File#Heading]]` wikilink click
    // passes { path, heading } to scroll to that heading once the note is open.
    const onOpen = (e: Event) => {
        const d = (e as CustomEvent).detail as
            string | { path: string; heading?: string }
        if (typeof d === 'string') {
            openFile(d)
            return
        }
        if (!d || typeof d.path !== 'string') return
        if (d.heading) {
            // Stash for the fresh-open case (a newly-created editor view consumes it), AND fire an
            // event for the already-open case (the view exists, so openFile early-returns and never
            // rebuilds — the live editor scrolls in response to the event instead).
            setPendingAnchor(d.path, d.heading)
            openFile(d.path)
            window.dispatchEvent(
                new CustomEvent('bismuth-reveal-heading', {
                    detail: { path: d.path, heading: d.heading },
                }),
            )
            return
        }
        openFile(d.path)
    }
    const onDeleted = (e: Event) =>
        closeDeleted((e as CustomEvent).detail as string)
    const onMoved = (e: Event) => {
        const { from, to } = (e as CustomEvent).detail as {
            from: string
            to: string
        }
        renamePath(from, to)
    }
    // Chat `/rename` slash command (Row 75): the chat session dispatches this so it renames its tab through
    // the SAME Tab.name override the right-click Rename sets (updateTab) — persisted across reload/
    // reopen with the rest of the tab state. Blank name reverts to the auto label (like commitRename).
    const onChatRename = (e: Event) => {
        const d = (e as CustomEvent<{ chatId?: string; name?: string }>).detail
        if (!d?.chatId) return
        // The name belongs to the chat (chatNames.ts), so it follows the chat into a split, onto
        // another tab and through a reopen. A chat that is its tab's only pane drops a stale
        // tab-level name, which would otherwise outrank the one just given.
        setChatName(d.chatId, d.name ?? '')
        const contentId = CHAT_PREFIX + d.chatId
        const solo = tabs().find(
            t => t.root.kind === 'leaf' && t.root.content === contentId,
        )
        if (solo?.name) updateTab(solo.id, t => ({ ...t, name: undefined }))
    }
    // Chat auth popover's "Open terminal" (RE-FIX #90): ChatView can't reach the tab tree, so it
    // asks App to open a terminal tab (where the CLI-interactive `opencode auth login` runs).
    const onOpenTerminal = () => openTerminal()
    // The daemon page's `[↗]` open-in-chat icon (DaemonPageHost): it can't reach the tab tree either.
    const onOpenChat = (e: Event) => {
        const chatId = (e as CustomEvent<{ chatId?: string }>).detail?.chatId
        if (chatId) openChatInTab(chatId)
    }
    // A clicked `[[Folder/]]` link: the file tree selects the folder, so the sidebar must show.
    const onRevealFolder = () => setSidebarVisible(true)
    // The note editor's `/template` item: the picker is App's modal.
    const onInsertTemplate = () => openTemplatePicker()
    window.addEventListener('bismuth-insert-template', onInsertTemplate)
    window.addEventListener('bismuth-open', onOpen)
    window.addEventListener('bismuth-reveal-folder', onRevealFolder)
    window.addEventListener('bismuth-deleted', onDeleted)
    window.addEventListener('bismuth-moved', onMoved)
    window.addEventListener('bismuth-chat-rename', onChatRename)
    window.addEventListener('bismuth-open-terminal', onOpenTerminal)
    window.addEventListener('bismuth-open-chat', onOpenChat)
    onCleanup(() => {
        window.removeEventListener('bismuth-insert-template', onInsertTemplate)
        window.removeEventListener('bismuth-reveal-folder', onRevealFolder)
        window.removeEventListener('bismuth-open', onOpen)
        window.removeEventListener('bismuth-deleted', onDeleted)
        window.removeEventListener('bismuth-moved', onMoved)
        window.removeEventListener('bismuth-chat-rename', onChatRename)
        window.removeEventListener('bismuth-open-terminal', onOpenTerminal)
        window.removeEventListener('bismuth-open-chat', onOpenChat)
    })
}
