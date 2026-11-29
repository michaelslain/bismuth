import { trackFullscreen } from '../windowFullscreen'

export async function winMinimize(): Promise<void> {
    const { getCurrentWindow } = await import('@tauri-apps/api/window')
    await getCurrentWindow().minimize()
}
export async function winToggleMaximize(): Promise<void> {
    const { getCurrentWindow } = await import('@tauri-apps/api/window')
    await getCurrentWindow().toggleMaximize()
}
// Native fullscreen hides the macOS traffic lights, so the top strip drops their gutter (TopStrip).
export async function watchFullscreen(
    set: (v: boolean) => void,
): Promise<() => void> {
    const { getCurrentWindow } = await import('@tauri-apps/api/window')
    return trackFullscreen(getCurrentWindow(), set)
}
export async function winClose(): Promise<void> {
    const { getCurrentWindow } = await import('@tauri-apps/api/window')
    await getCurrentWindow().close()
}
