// core/src/updateSeen.ts
// Whether a person can see an app window, for the relaunch notice (updateNotice.ts): a countdown in a
// hidden window is one nobody can cancel, and the app would reopen in front of whatever they do. A
// window in view says so each time it polls the update's progress.

/** The app polls every 2 s (app/src/updateRun.ts), so one late poll does not read as nobody there. */
const SEEN_FOR_MS = 5000

let seenAt = -Infinity

export function noteWindowSeen(now: number = Date.now()): void {
    seenAt = now
}

export function windowSeen(now: number = Date.now()): boolean {
    return now - seenAt < SEEN_FOR_MS
}
