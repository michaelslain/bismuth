import { basename, dirname, join } from 'node:path'
import { lstatSync, mkdirSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { mayCommandWriteIn } from './daemonFolders'
import { AppError } from './error'
import { inKeptFolder, makeKeptFolder, TRIES } from './keptFolder'
import { makeHeld } from './heldFolder'
import { checkedLanding, checkOutsideWrite, movedMeanwhile, type CheckOptions } from './outsideWrite'
import { isStrayCrons } from './ownCrons'
import { isSamePlace } from './samePlace'
import { standIn } from './standIn'

const TRIGGERS = '.triggers'

/** The trigger of a process lies beside its definition, which only the daemon commands reach. */
const TRIGGER: CheckOptions = { replaces: true, keeps: true }

const isLink = (path: string) => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true

/** Throws where {@link writeTrigger} would, before a caller writes what the trigger is for. */
export function checkTrigger(dir: string, base: string, vault?: string): void {
    const triggerDir = join(dir, TRIGGERS)
    checkOutsideWrite(isLink(triggerDir) ? triggerDir : join(triggerDir, base), { ...TRIGGER, ahead: true, vault })
}

const codeOf = (e: unknown) => (e as NodeJS.ErrnoException).code

/** Takes a link away, also when another process does so, or puts something else there, meanwhile. */
function dropLink(path: string): void {
    try {
        if (isLink(path)) unlinkSync(path)
    } catch (e) {
        if (!['ENOENT', 'EISDIR', 'EPERM'].includes(codeOf(e) ?? '')) throw e
    }
}

/** The folder for triggers in the folder this process stands in, as the system knows it. A link there, which an agent's
 *  script can leave, is taken away: the date would be written over the file it leads to. Undefined when a script put
 *  something else there meanwhile. */
function triggersHere() {
    dropLink(TRIGGERS)
    try {
        mkdirSync(TRIGGERS)
    } catch (e) {
        if (!['EEXIST', 'ENOENT'].includes(codeOf(e) ?? '')) throw e
    }
    const made = lstatSync(TRIGGERS, { throwIfNoEntry: false, bigint: true })
    return made?.isDirectory() ? made : undefined
}

/** Puts the trigger `base` into `.triggers` of the folder this process stands in; false when a script swapped that for
 *  another folder meanwhile. `check` is given the real place it is about to write in. */
function dropHere(base: string, check: (real: string) => void): boolean {
    const folder = triggersHere()
    if (!folder) return false
    const isDropped = standIn(TRIGGERS, real => {
        const here = statSync('.', { bigint: true })
        if (here.ino !== folder.ino || here.dev !== folder.dev) return false
        check(real)
        rmSync(base, { force: true })
        try {
            writeFileSync(base, new Date().toISOString(), { flag: 'wx' })
        } catch (e) {
            // another process asked for the same thing meanwhile
            if (codeOf(e) !== 'EEXIST') throw e
        }
        return true
    })
    return isDropped === true
}

const INVALID_TRIES = 4 * TRIES

/** Tries `attempt` until it dropped the trigger. A folder that is taken away while this process stands in it takes no new
 *  file: Linux says so with ENOENT, macOS with EINVAL. An EINVAL at every try is another fault, and is thrown, after more
 *  tries than a script in a loop can spoil in a row. */
function untilDropped(dir: string, attempt: () => boolean | undefined): void {
    let invalid = 0
    for (let i = 0; i < (invalid === i ? INVALID_TRIES : TRIES); i++) {
        try {
            if (attempt()) return
        } catch (e) {
            const code = codeOf(e)
            if (code === 'EINVAL' && !(e instanceof AppError)) invalid++
            else if (code !== 'ENOENT') throw e
            if (invalid === INVALID_TRIES) throw e
        }
    }
    throw new AppError('ECHANGED', `${dir} is a link to another folder, or was replaced meanwhile; try again`, 409)
}

/** Drop a trigger file the daemon polls (`<dir>/.triggers/<base>`). This is the daemon's
 *  general file-based control port — for crons it means "run now", for processes "reconcile
 *  runtime to disk `enabled`", for daemon pages (daemonPages.ts) "run this approved action".
 *  Best-effort: only the running, owner daemon consumes it. Its own module so daemonPages.ts —
 *  which the daemon binary imports for the email bridge — stays free of daemon.ts's settings chain. */
export function writeTrigger(dir: string, base: string): void {
    const home = dirname(dir)
    // an agent's script can leave a link in place of the folder of crons, not of that of processes
    const isInVault = basename(home) === '.daemon'
    const isCrons = basename(dir) === 'crons' && isInVault
    checkTrigger(dir, base)
    const triggerDir = join(dir, TRIGGERS)
    // before the check: the trigger does not go where the link leads
    dropLink(triggerDir)
    const landing = checkedLanding(join(triggerDir, base), TRIGGER)
    const folder = landing === null ? undefined : dirname(landing)
    // told by the place itself: a check asked from inside a folder of processes refuses all of them
    const checkIs = (real: string, place: string | undefined) => {
        if (place !== undefined && !isSamePlace(real, place)) throw movedMeanwhile(triggerDir)
    }
    if (isCrons) makeKeptFolder(dirname(home), '.daemon/crons', join(TRIGGERS, base))
    else if (folder === undefined) mkdirSync(dir, { recursive: true })
    else makeHeld(dirname(folder), () => movedMeanwhile(triggerDir))
    untilDropped(dir, () =>
        standIn(dir, above => {
            if (isInVault && !isCrons && !mayCommandWriteIn(dirname(home), above))
                throw new AppError('EINVAL', `.daemon/${basename(dir)} is a link to another folder; remove the link first`, 409)
            if (isCrons && isStrayCrons(dirname(home), above))
                throw new AppError('EINVAL', '.daemon/crons is a link to another folder; remove the link first', 409)
            // before a folder is made there
            checkIs(above, folder && dirname(folder))
            return dropHere(base, real => checkIs(real, folder))
        }),
    )
}

/** {@link writeTrigger} for a press: `rel` is the folder of the vault that the app keeps pages or buttons in, and
 *  nothing is made where a link has it lead to notes of the person's. */
export function writeKeptTrigger(vault: string, rel: string, base: string): void {
    checkTrigger(join(vault, rel), base)
    const check = (real: string) => checkOutsideWrite(join(real, base), { replaces: true, vault })
    untilDropped(rel, () => {
        makeKeptFolder(vault, rel, join(TRIGGERS, base))
        return inKeptFolder(vault, rel, real => {
            checkTrigger(real, base, vault)
            return dropHere(base, check)
        })?.done
    })
}
