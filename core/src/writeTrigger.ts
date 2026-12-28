import { join } from 'node:path'
import { lstatSync, mkdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { atChecked } from './checkedWrite'
import { checkOutsideWrite, type CheckOptions } from './outsideWrite'

/** The trigger of a process lies beside its definition, which only the daemon commands reach. */
const TRIGGER: CheckOptions = { replaces: true, keeps: true }

/** Throws where {@link writeTrigger} would, before a caller writes what the trigger is for. */
export function checkTrigger(dir: string, base: string): void {
    const triggerDir = join(dir, '.triggers')
    const isLink = lstatSync(triggerDir, { throwIfNoEntry: false })?.isSymbolicLink()
    checkOutsideWrite(isLink ? triggerDir : join(triggerDir, base), { ...TRIGGER, ahead: true })
}

/** Drop a trigger file the daemon polls (`<dir>/.triggers/<base>`). This is the daemon's
 *  general file-based control port — for crons it means "run now", for processes "reconcile
 *  runtime to disk `enabled`", for daemon pages (daemonPages.ts) "run this approved action".
 *  Best-effort: only the running, owner daemon consumes it. Its own module so daemonPages.ts —
 *  which the daemon binary imports for the email bridge — stays free of daemon.ts's settings chain. */
export function writeTrigger(dir: string, base: string): void {
    checkTrigger(dir, base)
    const triggerDir = join(dir, '.triggers')
    // a link here, which an agent's script can leave, would have the date written over the file it leads to
    if (lstatSync(triggerDir, { throwIfNoEntry: false })?.isSymbolicLink()) unlinkSync(triggerDir)
    const file = join(triggerDir, base)
    checkOutsideWrite(file, { ...TRIGGER, ahead: true })
    mkdirSync(triggerDir, { recursive: true })
    atChecked(file, TRIGGER, at => {
        rmSync(at, { force: true })
        try {
            writeFileSync(at, new Date().toISOString(), { flag: 'wx' })
        } catch (e) {
            // another process asked for the same thing meanwhile
            if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
        }
    })
}
