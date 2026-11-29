import { createSignal, onMount, onCleanup, type Accessor } from 'solid-js'
import { isMacPlatform, isTauri } from '../platform'
import { recordError } from '../recordError'
import { watchFullscreen } from './windowControls'

/** Whether the native window is fullscreen (macOS only). Created in the caller's owner scope. */
export function createWindowFullscreen(): Accessor<boolean> {
    const [windowFullscreen, setWindowFullscreen] = createSignal(false)
    onMount(() => {
        if (!isTauri() || !isMacPlatform()) return
        const unlisten = watchFullscreen(setWindowFullscreen).catch(e => {
            console.error('fullscreen watch failed', e)
            recordError('fullscreen watch failed', e)
            return () => {}
        })
        onCleanup(() => void unlisten.then(f => f()))
    })
    return windowFullscreen
}
