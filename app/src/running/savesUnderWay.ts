// The files whose save is taking long. A save normally lands in a few milliseconds and nobody needs to
// hear of it; one that is still out after a second has a slow or missing disk behind it.
import { createSignal } from 'solid-js'

/** The limit past which a person notices the wait and wants to know what is happening (Nielsen, 1993). */
export const SLOW_SAVE_MS = 1000

const [slow, setSlow] = createSignal<readonly string[]>([])

/** Paths whose save has been out for longer than `SLOW_SAVE_MS`, the longest first. Reactive. */
export const slowSaves = slow

/** Watch one save of `path`. Hands the same promise back, and never settles or rejects anything itself. */
export function noteSave<T>(path: string, write: Promise<T>): Promise<T> {
    let shown = false
    const timer = setTimeout(() => {
        shown = true
        setSlow(all => [...all, path])
    }, SLOW_SAVE_MS)
    const over = () => {
        clearTimeout(timer)
        // one entry a save: another save of the same file may still be out
        if (shown)
            setSlow(all => {
                const at = all.indexOf(path)
                return all.filter((_, i) => i !== at)
            })
    }
    write.then(over, over)
    return write
}
