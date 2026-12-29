// Transparent mode: asks the shell to clear this window and blur the desktop behind it, and says when
// it has, so the page's grounds turn see-through (useSettingsCssVars) only over a window that is.
import { createEffect, createMemo, createSignal, onCleanup, type Accessor } from 'solid-js'
import { isLinuxPlatform, isTauri } from '../platform'
import { recordError } from '../recordError'
import { settings, settingsHydrated } from '../settings'
import { resolveAppearance } from '../themes'
import { limitOf, stillUnsaid, type Ground } from './seeThroughLimits'

const [windowClear, setWindowClear] = createSignal(false)

/** True while this window's native ground is clear. Set only here, and by the story that draws a desktop. */
export { windowClear, setWindowClear }

/** A browser tab has no window of its own to clear. */
export const canBeSeeThrough = (): boolean => isTauri()

async function clearWindow(on: boolean, blur: number, dark: boolean): Promise<Ground> {
    try {
        const { invoke } = await import('@tauri-apps/api/core')
        return await invoke<Ground>('set_window_clear', { on, blur, dark })
    } catch (e) {
        console.error('set_window_clear failed', e)
        recordError('set_window_clear failed', e)
        return 'solid'
    }
}

/** On Linux the desktop makes a window full screen, and starts or stops its compositor, by itself: the
 *  shell says so. The value is whether the window is full screen; every message counts as a change. */
function createBehind(): Accessor<boolean> {
    const [full, setFull] = createSignal(false, { equals: false })
    if (!isLinuxPlatform()) return full
    const unlisten = import('@tauri-apps/api/window')
        .then(({ getCurrentWindow }) => getCurrentWindow().listen<boolean>('window-behind-changed', e => void setFull(e.payload)))
        .catch(e => {
            console.error('window watch failed', e)
            recordError('window watch failed', e)
            return () => {}
        })
    onCleanup(() => void unlisten.then(stop => stop()))
    return full
}

/** Follows the settings. A full-screen window has no desktop behind it, so it is solid. `say` is told
 *  what this system could not do, once each time the mode is turned on and never at launch. */
export function useTransparentWindow(fullscreen: Accessor<boolean>, say: (limit: string) => void): void {
    if (!canBeSeeThrough()) return
    const behind = createBehind()
    const wanted = () => settings.appearance.transparentMode
    // Windows tints its blur; the memo keeps a theme change of the same kind from asking again
    const dark = createMemo(() => !resolveAppearance(settings.appearance).isLight)
    let turn = 0
    let asked = false
    // undefined until the person's settings are in: what they hold then was not turned on just now
    let was: boolean | undefined
    let unsaid = false
    createEffect(() => {
        if (!settingsHydrated()) return
        unsaid = stillUnsaid(was, wanted(), unsaid)
        was = wanted()
        const full = [fullscreen(), behind()].includes(true)
        const on = wanted() && !full
        const blur = settings.appearance.transparencyBlur
        const isDark = dark()
        const mine = ++turn
        if (!on) {
            // the page is solid again before the window under it is
            setWindowClear(false)
            if (asked) void clearWindow(false, 0, isDark)
            asked = false
            return
        }
        asked = true
        void clearWindow(true, blur, isDark).then(ground => {
            if (mine !== turn) return
            setWindowClear(ground !== 'solid')
            const limit = unsaid ? limitOf(ground, blur, isLinuxPlatform()) : null
            unsaid = false
            if (limit) say(limit)
        })
    })
}
