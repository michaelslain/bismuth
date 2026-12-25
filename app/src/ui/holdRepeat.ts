// app/src/ui/holdRepeat.ts
// Press and hold: `step` runs on the press, and keeps running until the pointer is let go anywhere.
// For a button that nudges a value.

const WAIT_MS = 350 // a click is over well before this
const EVERY_MS = 80

/** An `onPointerDown` handler that runs `step` once, then again and again while the button is held. */
export function holdRepeat(step: () => void): (e: PointerEvent) => void {
    return e => {
        if (e.button !== 0) return
        e.preventDefault()
        step()
        let every: ReturnType<typeof setInterval> | undefined
        const wait = setTimeout(() => (every = setInterval(step, EVERY_MS)), WAIT_MS)
        const stop = () => {
            clearTimeout(wait)
            clearInterval(every)
            for (const end of ENDS) window.removeEventListener(end, stop)
        }
        for (const end of ENDS) window.addEventListener(end, stop)
    }
}
const ENDS = ['pointerup', 'pointercancel', 'blur'] as const
