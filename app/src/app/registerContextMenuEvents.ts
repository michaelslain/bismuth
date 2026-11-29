import { onCleanup } from 'solid-js'
import type { MenuItem, QuickAction } from '../ui/ContextMenu'

export type EditorMenuState = {
    x: number
    y: number
    items: MenuItem[]
    quickActions?: QuickAction[]
}

export type ContextMenuEventsDeps = {
    setEditorMenu: (menu: EditorMenuState | null) => void
    runEmojiLibrary: (insert?: (char: string) => boolean) => Promise<void>
}

/** Window event bridge for editor-owned menus: CodeMirror extensions cannot reach the app's
 *  signals, so they dispatch `bismuth-*` events that this turns into the editor context menu and
 *  the emoji picker. Call inside onMount. */
export function registerContextMenuEvents(deps: ContextMenuEventsDeps): void {
    const { setEditorMenu, runEmojiLibrary } = deps
    const onCtx = (e: Event) => {
        const d = (
            e as CustomEvent<{
                x: number
                y: number
                items: MenuItem[]
                quickActions?: QuickAction[]
            }>
        ).detail
        setEditorMenu({
            x: d.x,
            y: d.y,
            items: d.items,
            quickActions: d.quickActions,
        })
    }
    window.addEventListener('bismuth-context-menu', onCtx)
    // The editor's emoji rail button can't reach the picker directly (it's a CodeMirror extension),
    // so it dispatches this window event; we run the same picker the command palette does. A table
    // cell passes its own `insert` — its nested editor isn't the focused note view (#67).
    const onEmoji = (e: Event) => {
        const insert = (
            e as CustomEvent<{ insert?: (char: string) => boolean } | undefined>
        ).detail?.insert
        void runEmojiLibrary(insert)
    }
    window.addEventListener('bismuth-open-emoji-library', onEmoji)
    onCleanup(() => {
        window.removeEventListener('bismuth-context-menu', onCtx)
        window.removeEventListener('bismuth-open-emoji-library', onEmoji)
    })
}
