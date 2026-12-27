// What the app asks of the desktop shell's menu bar icon, system-wide shortcut and jot panel
// (app/src-tauri/src/menu_bar.rs). Every call is a no-op outside the desktop app.
import { apiBase } from '../api'
import { isTauri } from '../platform'
import { recordError } from '../recordError'

const OPEN_CHAT = 'menu-bar-new-chat'
const TAKE_OVER = 'menu-bar-take-over'

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T | undefined> {
    if (!isTauri()) return undefined
    try {
        const { invoke } = await import('@tauri-apps/api/core')
        return await invoke<T>(command, args)
    } catch (e) {
        console.error(`${command} failed`, e)
        recordError(`${command} failed`, e)
        return undefined
    }
}

/** Straight RGBA pixels, plus the words shown on hover. */
export type MenuBarImage = { rgba: number[]; width: number; height: number; tooltip: string }

/** Show a crystal in the menu bar, or take the icon away with null. */
export const setMenuBarIcon = (image: MenuBarImage | null) =>
    call<void>('set_menu_bar_icon', { face: image, api: apiBase() })

/** Hold exactly these system-wide shortcuts; resolves to the ones the system refused. */
export const setJotShortcuts = async (shortcuts: string[]): Promise<string[]> =>
    (await call<string[]>('set_jot_shortcuts', { shortcuts, api: apiBase() })) ?? []

export const hideJotPanel = () => call<void>('jot_panel_hide')
/** Keep the panel in sight while it shows that a jot was saved. True when the keys and the clicks are
 *  back with the app below. */
export const showJotSaved = () => call<boolean>('jot_panel_saved')
/** Fade the panel and hide it, unless it was asked for again meanwhile. */
export const endJotSaved = (fadeMs: number) => call<void>('jot_panel_saved_end', { fadeMs })
/** The panel's content size, and the clear room around it while a saved jot shows on macOS. */
export const resizeJotPanel = (width: number, height: number, roomX = 0, roomY = 0) =>
    call<void>('jot_panel_size', { width, height, roomX, roomY })
/** Reach `below` further down for an open menu, clear on macOS, or `over` further up when the panel
 *  stands above its icon; true when it went up. Zeros give the room back. */
export const roomForJotMenu = (room: { below: number; over: number }) => call<boolean>('jot_panel_menu', room)

/** True in the one window that configures the icon and the shortcut. */
export async function isMainWindow(): Promise<boolean> {
    if (!isTauri()) return false
    const { getCurrentWindow } = await import('@tauri-apps/api/window')
    return getCurrentWindow().label === 'main'
}

/** Runs `take` once the window that configured the shell has closed and this one, on the same
 *  backend, has claimed the job. */
export async function onTakeOver(take: () => void): Promise<() => void> {
    if (!isTauri()) return () => {}
    const { getCurrentWindow } = await import('@tauri-apps/api/window')
    return getCurrentWindow().listen<string>(TAKE_OVER, async e => {
        if (e.payload === apiBase() && (await call<boolean>('menu_bar_claim'))) take()
    })
}

/** Runs `open` when **New chat** is picked in the tray menu (Linux). */
export async function onNewChatRequest(open: () => void): Promise<() => void> {
    if (!isTauri()) return () => {}
    const { getCurrentWindow } = await import('@tauri-apps/api/window')
    return getCurrentWindow().listen(OPEN_CHAT, () => open())
}
