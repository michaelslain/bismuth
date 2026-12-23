// app/src/daemon/createDaemonPoll.ts
// The poll every daemon page runs while it is mounted and the daemon is on: `tick` at once, then
// every `ms`. A tick that lands while the document is hidden is skipped, and coming back into view
// ticks at once.
import { createEffect, onCleanup, untrack } from 'solid-js'

const isHidden = () => document.visibilityState === 'hidden'

export function createDaemonPoll(enabled: () => boolean, ms: number, tick: () => unknown): void {
    createEffect(() => {
        if (!enabled()) return
        const run = () => untrack(() => void tick())
        const whenVisible = () => {
            if (!isHidden()) run()
        }
        run()
        const timer = setInterval(whenVisible, ms)
        document.addEventListener('visibilitychange', whenVisible)
        onCleanup(() => {
            clearInterval(timer)
            document.removeEventListener('visibilitychange', whenVisible)
        })
    })
}
