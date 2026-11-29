import { onMount, onCleanup } from 'solid-js'
import { installNativeDrop, uninstallNativeDrop } from '../nativeDrop'

/** Bridges Tauri's native OS file drag-drop into `bismuth-native-drag` events (no-op in the
 *  browser). Lets the terminal insert a dragged file's REAL path and the editor embed a real
 *  file, instead of round-tripping bytes through the vault. See nativeDrop.ts. Tear down on
 *  cleanup so an HMR/remount does not leave a second Tauri subscription firing each drop twice. */
export function useNativeDrop(): void {
    onMount(() => {
        void installNativeDrop()
        onCleanup(() => uninstallNativeDrop())
    })
}
