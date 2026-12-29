// core/src/updateNotice.ts
// The few seconds of notice an automatic update gives before the app quits to relaunch. Both
// update kinds count down at the last step a cancel can still stop (a release build after its
// download is verified, a build from source after it is built), before the helper that swaps the
// app is started: once that helper runs, it swaps the app within two minutes whether or not the
// app has quit, so the notice cannot come after it.
import { updateBusy } from './updateBusy'
import { windowSeen } from './updateSeen'

/** The progress message while the notice waits for busy work to finish. */
export const WAITING_FOR_IDLE = 'update ready, waiting for agents and chats to finish…'

const realWait = (ms: number) => new Promise<void>(r => setTimeout(r, ms))

/**
 * Counts `seconds` down, calling `tick` with the seconds left (seconds, …, 1), one second apart.
 * While `busy()` holds (an agent in an app terminal, a chat answering: updateBusy.ts), it calls
 * `tick(0)` once a second instead and starts the count over once the work is done. While no app window
 * is in view (`seen()`, updateSeen.ts) the count stays at its start. Resolves true
 * when the count ran out, false as soon as `signal` is aborted (checked before each tick and after
 * each wait).
 */
export async function relaunchNotice(
    seconds: number,
    signal: AbortSignal | undefined,
    tick: (left: number) => void,
    wait: (ms: number) => Promise<void> = realWait,
    busy: () => boolean = updateBusy,
    seen: () => boolean = windowSeen,
): Promise<boolean> {
    let left = seconds
    while (left > 0) {
        if (signal?.aborted) return false
        if (busy()) {
            left = seconds
            tick(0)
        } else if (!seen()) {
            left = seconds
            tick(left)
        } else tick(left--)
        await wait(1000)
    }
    return !signal?.aborted
}
