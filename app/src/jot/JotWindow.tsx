// app/src/jot/JotWindow.tsx
// The root of the small window the menu bar icon and the jot shortcut open (`/?panel=jot`, built by
// app/src-tauri/src/menu_bar.rs). The shell hides and shows the one window; the page stays loaded,
// so whatever it shows is fetched again each time the window takes focus.
// Every root index.tsx mounts imports the global layer (tokens, element reset, @font-face) itself
// (rootsImportGlobalCss.test.ts), and this window never loads App: without it every --sp-*/--row-h
// and font is undefined, so the panel renders unpadded in the browser's default serif and measures
// too short for its window.
import '../global.css'
import { Show, createSignal, onCleanup, onMount, type Component } from 'solid-js'
import { api } from '../api'
import { registerContextMenuEvents, type EditorMenuState } from '../app/registerContextMenuEvents'
import { useSettingsCssVars } from '../app/useSettingsCssVars'
import { ambientMood } from '../daemon/ambientMood'
import { dueCount, refreshDaemonPages } from '../daemon/daemonInboxApi'
import { daemonSnapshotLoaded, refreshDaemonSnapshot } from '../daemon/daemonSnapshotStore'
import { NEW_CHAT, hideJotPanel, openPageFromPanel, resizeJotPanel } from '../menuBar/shell'
import { settings } from '../settings'
import { INBOX_TAB } from '../tabIds'
import { ContextMenu } from '../ui/ContextMenu'
import DaemonPanel from './DaemonPanel'

const JotWindow: Component = () => {
    useSettingsCssVars()
    let panel: HTMLDivElement | undefined
    // The field's right-click menu for a misspelled word. App shows it in the main window.
    const [menu, setMenu] = createSignal<EditorMenuState | null>(null)
    onMount(() => registerContextMenuEvents({ setEditorMenu: setMenu, runEmojiLibrary: async () => {} }))
    onMount(() => {
        // The window hides when it loses the focus, and opens next time ready to type.
        const close = () => setMenu(null)
        window.addEventListener('blur', close)
        onCleanup(() => window.removeEventListener('blur', close))
    })

    const refresh = () => {
        if (!settings.daemon.enabled) return
        void refreshDaemonSnapshot()
        void refreshDaemonPages()
    }

    onMount(() => {
        ;(window as unknown as { __bismuthBootReady?: () => void }).__bismuthBootReady?.()
        window.addEventListener('focus', refresh)
        // The window is exactly as large as the panel, which grows when a jot could not be saved.
        const observer = new ResizeObserver(() => {
            const box = panel!.getBoundingClientRect()
            void resizeJotPanel(Math.ceil(box.width), Math.ceil(box.height))
        })
        observer.observe(panel!)
        onCleanup(() => {
            window.removeEventListener('focus', refresh)
            observer.disconnect()
        })
        refresh()
    })

    return (
        <>
            <DaemonPanel
                ref={el => (panel = el)}
                mood={ambientMood()}
                loading={settings.daemon.enabled && !daemonSnapshotLoaded()}
                toReview={settings.daemon.enabled ? dueCount() : 0}
                onFile={async text => (await api.jot(text)).place}
                onFiled={() => void hideJotPanel()}
                onNewChat={() => void openPageFromPanel(NEW_CHAT)}
                onOpenInbox={() => void openPageFromPanel(INBOX_TAB)}
                onClose={() => void hideJotPanel()}
            />
            <Show when={menu()}>
                {m => <ContextMenu x={m().x} y={m().y} items={m().items} onClose={() => setMenu(null)} />}
            </Show>
        </>
    )
}

export default JotWindow
