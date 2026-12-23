// app/src/editor/followPull.ts
import { isDismissKey } from '../ui/widgetKeys'

/** Follow a press that pulls something sideways: `move` gets the distance from the press, `end` is
 *  told whether it was let go (true) or given up with the dismiss key or a cancelled pointer (false). */
export function followPull(e: PointerEvent, move: (dx: number) => void, end: (done: boolean) => void): void {
    e.preventDefault()
    const start = e.clientX
    const over = new AbortController()
    const stop = (done: boolean) => {
        over.abort()
        end(done)
    }
    const { signal } = over
    window.addEventListener('pointermove', m => move(m.clientX - start), { signal })
    window.addEventListener('pointerup', () => stop(true), { signal })
    window.addEventListener('pointercancel', () => stop(false), { signal })
    window.addEventListener(
        'keydown',
        k => {
            if (!isDismissKey(k)) return
            k.stopPropagation()
            stop(false)
        },
        { signal, capture: true },
    )
}
