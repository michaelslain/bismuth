import { join } from 'node:path'
import { lstatSync, mkdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'

/** Drop a trigger file the daemon polls (`<dir>/.triggers/<base>`). This is the daemon's
 *  general file-based control port — for crons it means "run now", for processes "reconcile
 *  runtime to disk `enabled`", for daemon pages (daemonPages.ts) "run this approved action".
 *  Best-effort: only the running, owner daemon consumes it. Its own module so daemonPages.ts —
 *  which the daemon binary imports for the email bridge — stays free of daemon.ts's settings chain. */
export function writeTrigger(dir: string, base: string): void {
    const triggerDir = join(dir, '.triggers')
    // a link here, which an agent's script can leave, would have the date written over the file it leads to
    if (lstatSync(triggerDir, { throwIfNoEntry: false })?.isSymbolicLink()) unlinkSync(triggerDir)
    mkdirSync(triggerDir, { recursive: true })
    const file = join(triggerDir, base)
    rmSync(file, { force: true })
    try {
        writeFileSync(file, new Date().toISOString(), { flag: 'wx' })
    } catch (e) {
        // another process asked for the same thing meanwhile
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    }
}
