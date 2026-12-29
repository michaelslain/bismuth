// Transparent mode: asks the shell to clear this window and blur the desktop behind it, and says when
// it has, so the page's grounds turn see-through (useSettingsCssVars) only over a window that is.
import { createEffect, createSignal, type Accessor } from 'solid-js'
import { isMacPlatform, isTauri } from '../platform'
import { recordError } from '../recordError'
import { settings, settingsHydrated } from '../settings'

const [windowClear, setWindowClear] = createSignal(false)

/** True while this window's native ground is clear. Set only here, and by the story that draws a desktop. */
export { windowClear, setWindowClear }

/** The Mac app is the one place a window can be cleared so far. */
export const canBeSeeThrough = (): boolean => isTauri() && isMacPlatform()

async function clearWindow(on: boolean, blur: number): Promise<boolean> {
    try {
        const { invoke } = await import('@tauri-apps/api/core')
        return await invoke<boolean>('set_window_clear', { on, blur })
    } catch (e) {
        console.error('set_window_clear failed', e)
        recordError('set_window_clear failed', e)
        return false
    }
}

/** Follows the settings. A full-screen window has no desktop behind it, so it is solid. */
export function useTransparentWindow(fullscreen: Accessor<boolean>): void {
    if (!canBeSeeThrough()) return
    let turn = 0
    let asked = false
    createEffect(() => {
        const on = settingsHydrated() && settings.appearance.transparentMode && !fullscreen()
        const blur = settings.appearance.transparencyBlur
        const mine = ++turn
        if (!on) {
            // the page is solid again before the window under it is
            setWindowClear(false)
            if (asked) void clearWindow(false, 0)
            asked = false
            return
        }
        asked = true
        void clearWindow(true, blur).then(done => mine === turn && setWindowClear(done))
    })
}
