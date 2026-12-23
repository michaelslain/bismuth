// app/src/daemon/daemonState.ts
// Pure reads of the daemon snapshot: its state in one word (the status bar's readout), and whether a
// cron failed recently enough to hurt. No Solid imports.
import type { DaemonCron } from '../../../core/src/daemonGraph'
import { isFailedResult } from './failedResult'

/** How long a failed cron keeps the face `hurt`. */
export const RECENT_FAILURE_MS = 30 * 60 * 1000

/** Any ENABLED cron whose last run failed (or was killed by a timeout — the daemon counts that
 *  the same way, see failedResult.ts) within RECENT_FAILURE_MS of `nowMs`. A disabled cron's old
 *  failure is history the user already acted on, so it never hurts. */
export function hasRecentFailure(crons: DaemonCron[], nowMs: number): boolean {
    return crons.some(c => {
        if (!c.enabled || !c.lastFired || !isFailedResult(c.lastFired.result))
            return false
        const at = Date.parse(c.lastFired.timestamp)
        return !Number.isNaN(at) && at >= nowMs - RECENT_FAILURE_MS
    })
}

/** The daemon's state in one word — the status bar's `daemon:` readout. `stopped` is enabled in
 *  .settings but the machine process is not running. `working` counts a running cron OR an
 *  inbox page mid-run. */
export type DaemonState = 'off' | 'stopped' | 'idle' | 'working'

export function daemonState(i: {
    enabled: boolean
    running: boolean
    cronsRunning: number
    inboxWorking: boolean
}): DaemonState {
    if (!i.enabled) return 'off'
    if (!i.running) return 'stopped'
    return i.cronsRunning > 0 || i.inboxWorking ? 'working' : 'idle'
}
