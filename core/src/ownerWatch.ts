import { spawn } from 'node:child_process'

/** Keeping a child process from outliving the process that started it.
 *
 *  `watchParent` runs on the caller's own event loop: a model worker uses it to exit once core is
 *  gone, even when something else still holds its stdin open.
 *
 *  `startOwnerWatchdog` is the backstop for core under the desktop app. Core's own owner check
 *  (server.ts) is a timer on the JS thread, and a core whose JS thread is stuck runs neither that
 *  timer nor its SIGTERM handlers, so it outlives the app forever. The watchdog is a separate `sh`
 *  process: once the owner pid is gone it gives core `graceSec` to exit on its own, then SIGKILLs
 *  it. It ends by itself as soon as core exits. */

/** Call `onGone` once this process's parent changes (it was reparented, so its parent exited).
 *  A process started directly by launchd/init (ppid 1) has no parent to lose and is never fired
 *  on. Returns a stop function. The timer never keeps the process alive. */
export function watchParent(
    onGone: () => void,
    o: { intervalMs?: number; ppid?: () => number } = {},
): () => void {
    const read = o.ppid ?? (() => process.ppid)
    const start = read()
    if (start <= 1) return () => {}
    const timer = setInterval(() => {
        if (read() === start) return
        clearInterval(timer)
        onGone()
    }, o.intervalMs ?? 2000)
    ;(timer as { unref?: () => void }).unref?.()
    return () => clearInterval(timer)
}

/** The watchdog's shell script: poll both pids every `pollSec`; once the owner is gone, give core
 *  `graceSec` to exit, then SIGKILL it. */
export function ownerWatchdogScript(
    ownerPid: number,
    corePid: number,
    graceSec: number,
    pollSec = 2,
): string {
    for (const n of [ownerPid, corePid, graceSec, pollSec])
        if (!Number.isFinite(n) || n < 0) throw new Error(`bad watchdog argument: ${n}`)
    const owner = Math.trunc(ownerPid)
    const core = Math.trunc(corePid)
    // The grace wait keeps polling core, so a core that exits on its own ends the watchdog at once
    // and its pid is never signalled after the OS could have reused it.
    const graceTicks = Math.max(1, Math.ceil(graceSec / pollSec))
    return [
        `while kill -0 ${owner} 2>/dev/null && kill -0 ${core} 2>/dev/null; do sleep ${pollSec}; done`,
        `i=0`,
        `while [ $i -lt ${graceTicks} ]; do kill -0 ${core} 2>/dev/null || exit 0; sleep ${pollSec}; i=$((i+1)); done`,
        `kill -9 ${core} 2>/dev/null`,
        'exit 0',
    ].join('\n')
}

/** Start the watchdog for `corePid` (default: this process) against `ownerPid`. Returns its pid,
 *  or null where there is no `sh` (Windows) or the spawn failed. */
export function startOwnerWatchdog(
    ownerPid: number,
    o: { corePid?: number; graceSec?: number; pollSec?: number } = {},
): number | null {
    if (process.platform === 'win32') return null
    try {
        const script = ownerWatchdogScript(
            ownerPid,
            o.corePid ?? process.pid,
            o.graceSec ?? 20,
            o.pollSec ?? 2,
        )
        const child = spawn('/bin/sh', ['-c', script], { stdio: 'ignore', detached: true })
        child.on('error', () => {})
        child.unref()
        return child.pid ?? null
    } catch {
        return null
    }
}
