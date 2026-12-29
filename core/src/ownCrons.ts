// The folder of crons, `<vault>/.daemon/crons`, for the commands that switch, make or delete a cron for the person. A
// script can leave a link in its place, or put one there at any moment, and a note in the folder it leads to would be
// taken for a cron. So each command does its work standing in the folder, by bare names, once that is judged.
import { closeSync, constants, existsSync, lstatSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { readPlainSync } from '@bismuth/memory'
import { replaceHere } from './atomicWrite'
import { makeFolderFor, openAt, writeChecked } from './checkedWrite'
import { allowCommand, isAllowedPlace, ledTo, mayDaemonWriteIn } from './daemonFolders'
import { assertNoHiddenNote } from './definitionFiles'
import { AppError } from './error'
import { fullAutoOf } from './fullAuto'
import { refuseFileInTheWay } from './heldFolder'
import { assertKeptKnown, makeKeptFolder, unknownFolder } from './keptFolder'
import { checkOutsideWrite, movedMeanwhile, worksForAgent, type CheckOptions } from './outsideWrite'
import { readHere, standIn } from './standIn'
import { daemonPlaceKind, isLinkToProtected, isProtectedPlace, isStrayLink, isStrayPlace } from './strayLink'
import { leadsTo, normalizeForCompare } from './visibility'

const CRONS = '.daemon/crons'

/** The person is told of the yes that would do where the link leads to notes of the vault. For a hidden folder elsewhere
 *  they are not: a script can have made the link. */
function refusal(vault: string): AppError {
    const real = leadsTo(join(vault, CRONS))
    if (daemonPlaceKind(vault, real) === 'unknown') return unknownFolder(CRONS)
    const mayAllow = !worksForAgent() && ledTo(vault, CRONS) === 'notes' && real !== leadsTo(vault) && !isLinkToProtected(vault, CRONS) && !isProtectedPlace(vault, real)
    return new AppError('EINVAL', `${CRONS} is a link to another folder; remove the link first${mayAllow ? `, or run in the vault: ${allowCommand(CRONS)}` : ''}`, 409)
}

/** Whether `home` is the `.daemon` of a vault, and not a folder on its own. */
const isInVault = (home: string) => basename(home) === '.daemon'

/** Whether `real` is the whole vault, or a folder around it: every note there would be a cron. */
const holdsVault = (vault: string, real: string) => `${normalizeForCompare(leadsTo(vault))}/`.startsWith(`${normalizeForCompare(real)}/`.replace('//', '/'))

/** Whether the person said yes to the crons being kept in `real`, by the command that lets the daemon write there or by
 *  full auto, with which the daemon runs them there too. An agent's command goes by what the folder is alone, and none by
 *  a yes to what decides what is hidden or runs. */
const isAllowedHere = (vault: string, real: string) =>
    !worksForAgent() && (isAllowedPlace(vault, real) || (fullAutoOf(vault) === 'on' && !holdsVault(vault, real) && mayDaemonWriteIn(vault, real))) && !isProtectedPlace(vault, real)

/** Whether `real`, where the folder of crons of `vault` leads, is none that these commands work in. */
export const isStrayCrons = (vault: string, real: string): boolean => isStrayPlace(vault, CRONS, real) && !isAllowedHere(vault, real)

/** Throws while the folder of crons is a link to a folder of notes, or to one that nothing tells of. */
export function assertOwnCrons(home: string): void {
    if (!isInVault(home)) return
    const vault = dirname(home)
    if (isAllowedHere(vault, leadsTo(join(vault, CRONS))) && !isLinkToProtected(vault, CRONS)) return
    assertKeptKnown(vault, CRONS)
    if (isStrayLink(vault, CRONS)) throw refusal(vault)
}

/** Whether the folder of crons is one that {@link assertOwnCrons} lets through. */
export function isOwnCrons(home: string): boolean {
    try {
        assertOwnCrons(home)
        return true
    } catch {
        return false
    }
}

/** The folder of crons while a command works in it. Each change is checked as an agent's command is (outsideWrite.ts). */
export type CronFolder = {
    /** The folder, to join a name to for a read. */
    dir: string
    /** Makes the file `name`; throws EEXIST when there is one. */
    create(name: string, text: string): void
    /** Writes `name` whole, in place of whatever has that name. */
    replace(name: string, text: string): void
    remove(name: string): void
    /** Gives the file `name` the text that `change` makes of it. It may be a link of the person's to a file they keep
     *  elsewhere, but none to a note. */
    rewrite(name: string, change: (text: string) => string): void
}

/** These commands are the ones that keep the definitions of the daemon's work, which every other writer of an agent is
 *  refused (outsideWrite.ts). */
const KEEPS: CheckOptions = { keeps: true }

function write(name: string, flags: number, text: string): void {
    // a link that a script put there since is not followed
    const fd = openAt(name, true, flags)
    try {
        writeFileSync(fd, text)
    } finally {
        closeSync(fd)
    }
}

/** The folder of crons of `home` whose real place is `real`, with this process standing in it. */
function folderHere(home: string, real: string): CronFolder {
    const vault = dirname(home)
    // by the path a command has for it, which a refusal then names, and by the very folder stood in
    const check = (name: string, opts: CheckOptions) => {
        for (const at of [join(home, 'crons', name), join(real, name)]) checkOutsideWrite(at, { ...KEEPS, ...opts, vault })
    }
    const isLink = (name: string) => lstatSync(name).isSymbolicLink()
    /** The file `name` is one these commands may change. A link there is only a name. */
    const checkOurs = (name: string) => {
        if (lstatSync(name, { throwIfNoEntry: false })?.isFile()) assertNoHiddenNote(vault, 'crons', real, basename(name, '.md'), readHere(name))
    }
    return {
        dir: '.',
        create(name, text) {
            check(name, { replaces: true })
            write(name, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, text)
        },
        replace(name, text) {
            check(name, { replaces: true })
            checkOurs(name)
            replaceHere(name, text)
        },
        remove(name) {
            check(name, { replaces: true })
            checkOurs(name)
            unlinkSync(name)
        },
        rewrite(name, change) {
            if (!isLink(name)) {
                checkOurs(name)
                const text = change(readHere(name))
                check(name, {})
                return write(name, constants.O_WRONLY | constants.O_TRUNC, text)
            }
            const rel = `${CRONS}/${name}`
            const strayFile = () => new AppError('EINVAL', `the file of cron "${basename(name, '.md')}" is a link to another file in the vault`, 409)
            if (isStrayLink(vault, rel)) throw strayFile()
            check(name, {})
            const to = leadsTo(join(real, name))
            // judged again where this process stands, since a folder on the way can lead elsewhere at any moment
            const isDone = standIn(dirname(to), place => {
                const at = join(place, basename(to))
                if (isStrayPlace(vault, rel, at)) throw strayFile()
                const text = change(readHere(basename(to)))
                checkOutsideWrite(at, { ...KEEPS, vault })
                write(basename(to), constants.O_WRONLY | constants.O_TRUNC, text)
                return true
            })
            if (!isDone) throw movedMeanwhile(join(home, 'crons', name))
        },
    }
}

/** The crons kept in a folder on its own, which no vault has. */
function folderAt(dir: string): CronFolder {
    const at = (name: string) => join(dir, name)
    return {
        dir,
        create: (name, text) => writeChecked(at(name), text, { ...KEEPS, replaces: true, flag: 'wx' }),
        replace(name, text) {
            checkOutsideWrite(at(name), { replaces: true })
            replaceHere(at(name), text)
        },
        remove(name) {
            checkOutsideWrite(at(name), { ...KEEPS, replaces: true })
            unlinkSync(at(name))
        },
        rewrite: (name, change) => writeChecked(at(name), change(readPlainSync(at(name))), KEEPS),
    }
}

/** `work` in the folder of crons, which stays the same folder throughout. It waits for nothing. Throws where
 *  {@link assertOwnCrons} does. Undefined when there is no such folder. */
export function inOwnCrons<T>(daemonDir: string, work: (crons: CronFolder) => T): { done: T } | undefined {
    const home = resolve(daemonDir)
    const dir = join(home, 'crons')
    if (!isInVault(home)) return existsSync(dir) ? { done: work(folderAt(dir)) } : undefined
    assertOwnCrons(home)
    return standIn(dir, real => {
        if (isStrayCrons(dirname(home), real)) throw refusal(dirname(home))
        return { done: work(folderHere(home, real)) }
    })
}

/** {@link inOwnCrons} for a `work` that writes the file `name` there: a missing folder is made. */
export function makeInOwnCrons(daemonDir: string, name: string, work: (crons: CronFolder) => void): void {
    const home = resolve(daemonDir)
    const file = join(home, 'crons', name)
    assertOwnCrons(home)
    checkOutsideWrite(file, { ...KEEPS, replaces: true, ahead: true, ...(isInVault(home) && { vault: dirname(home) }) })
    // a file at `.daemon` or `.daemon/crons` is named, not taken for a folder that moved
    refuseFileInTheWay(dirname(file))
    if (isInVault(home)) makeKeptFolder(dirname(home), CRONS, name)
    else makeFolderFor(file, { ...KEEPS, replaces: true })
    if (!inOwnCrons(home, work)) throw movedMeanwhile(file)
}
