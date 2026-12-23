// Keeps the menu bar icon and the system-wide jot shortcut in step with `.settings` and the
// daemon's mood. Runs in every window; the main one configures the shell, and when the window
// doing that closes, another on the same backend takes over.
import { createEffect, createMemo, createSignal, onCleanup, onMount } from 'solid-js'
import { ambientMood } from '../daemon/ambientMood'
import { toAccelerators } from '../keybindings'
import { isMacPlatform, isTauri } from '../platform'
import { settings, settingsHydrated } from '../settings'
import { settingsToCssVars } from '../settingsCssVars'
import { pushToast } from '../ui/toastStore'
import { drawFaceIcon } from './faceIcon'
import { NEW_CHAT, isMainWindow, onOpenPageRequest, onTakeOver, setJotShortcuts, setMenuBarIcon } from './shell'

export function useMenuBar(deps: { openPage: (page: string) => void; newChat: () => void }): void {
    if (!isTauri()) return
    const [main, setMain] = createSignal(false)
    onMount(() => {
        void isMainWindow().then(setMain)
        const unlisten = onOpenPageRequest(page =>
            page === NEW_CHAT ? deps.newChat() : deps.openPage(page),
        )
        const unlistenTakeOver = onTakeOver(() => setMain(true))
        onCleanup(() => {
            void unlisten.then(f => f())
            void unlistenTakeOver.then(f => f())
        })
    })
    const ready = () => main() && settingsHydrated()

    const shortcut = createMemo(() => settings.keybindings['quick-jot'])
    createEffect(() => {
        if (!ready()) return
        void setJotShortcuts(toAccelerators(shortcut())).then(refused => {
            if (refused.length === 0) return
            pushToast(
                `The jot shortcut ${refused.join(', ')} is taken by another app. Set quick-jot in .settings to change it.`,
                { tone: 'danger' },
            )
        })
    })

    const mood = createMemo(ambientMood)
    // From the settings rather than the page's styles, so a theme or font change redraws the icon,
    // and through memos, so the many other settings the map reads (a sidebar being dragged) do not.
    const font = createMemo(() => settingsToCssVars(settings)['--ui-font-stack'] || 'monospace')
    const accent = createMemo(() => settingsToCssVars(settings)['--accent'])
    let latest = 0
    createEffect(() => {
        if (!ready()) return
        const turn = ++latest
        if (!settings.app.menuBarIcon) {
            void setMenuBarIcon(null)
            return
        }
        void drawFaceIcon(mood(), {
            font: font(),
            // macOS recolours the icon for its menu bar. Elsewhere the accent has to read on a light
            // and a dark taskbar alike.
            color: isMacPlatform() ? '#000' : accent(),
            square: !isMacPlatform(),
        }).then(face => {
            // A slow font load must not put an older face over a newer one.
            if (face && turn === latest) void setMenuBarIcon(face)
        })
    })
}
