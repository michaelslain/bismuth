// The folders in a vault where the app keeps files of its own: the state of inbox pages and of buttons. An agent's
// script can leave a link in such a folder's place, or put one there at any moment, and the files it leads to are the
// person's, whatever they are called. Each file is reached while standing in the folder, once its place is judged.
import { lstatSync, mkdirSync, unlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { replaceHere } from './atomicWrite'
import { AppError } from './error'
import { checkOutsideWrite } from './outsideWrite'
import { readHere, standIn } from './standIn'
import { isOwnPlace, isStrayLink, isStrayPlace, placeKind } from './strayLink'
import { leadsTo } from './visibility'

/** `work` while standing in `rel` of the vault, or undefined when that is not there or is a stray place. */
export function inKeptFolder<T>(vault: string, rel: string, work: (real: string) => T): { done: T } | undefined {
    const root = resolve(vault)
    return standIn(join(root, rel), real => (isStrayPlace(root, rel, real) ? undefined : { done: work(real) }))
}

/** {@link inKeptFolder} for a `work` that writes `name` there. Where an agent's command may write is asked of the folder
 *  stood in: the path may have led elsewhere when it was checked. */
export function changeInKept<T>(vault: string, rel: string, name: string, work: (real: string) => T): { done: T } | undefined {
    return inKeptFolder(vault, rel, real => {
        checkOutsideWrite(join(real, name), { replaces: true, vault })
        return work(real)
    })
}

/** Tells whether what a file holds, parsed, is the app's own. */
export type IsOurs = (data: unknown) => boolean

/** Whether `name`, in the folder stood in, may be replaced or deleted. In a folder that the person keeps elsewhere, a
 *  file is the app's only when it reads as one: any other is theirs, whatever it is called. One with nothing in it is
 *  what a power cut leaves of a write. */
function mayReplace(vault: string, rel: string, real: string, name: string, isOurs: IsOurs): boolean {
    if (isOwnPlace(resolve(vault), rel, real) || !lstatSync(name, { throwIfNoEntry: false })) return true
    try {
        const text = readHere(name)
        return /^[\s\0]*$/.test(text) || isOurs(JSON.parse(text))
    } catch {
        return false
    }
}

const notOurs = (rel: string, name: string) =>
    new AppError('EEXIST', `${rel} is a link to a folder that already has a ${name}, and Bismuth did not make it. Rename that file, or remove the link`, 409)

/** Whether what is called `name` in `rel`, if anything, may be taken for the app's own. */
export const isKeptOurs = (vault: string, rel: string, name: string, isOurs: IsOurs): boolean =>
    inKeptFolder(vault, rel, real => mayReplace(vault, rel, real, name, isOurs))?.done !== false

/** Throws where {@link writeKept} would for a file that is not the app's, before a caller writes anything else. */
export function checkKeptFile(vault: string, rel: string, name: string, isOurs: IsOurs): void {
    if (!isKeptOurs(vault, rel, name, isOurs)) throw notOurs(rel, name)
}

/** Whether `rel` is a link to a stray place: the files there are none of the app's. */
export function isKeptAstray(vault: string, rel: string): boolean {
    return lstatSync(join(vault, rel), { throwIfNoEntry: false })?.isSymbolicLink() === true && isStrayLink(vault, rel)
}

/** Whether `rel` leads outside the vault while nothing tells what is hidden, such as with half a line in the
 *  `.settings` of this vault or of another one. Its
 *  files are then not read, which must not be taken for there being none. */
export function isKeptUnknown(vault: string, rel: string): boolean {
    const root = resolve(vault)
    return placeKind(root, rel, leadsTo(join(root, rel))) === 'unknown'
}

/** The error for a folder that nothing tells of. */
export const unknownFolder = (rel: string): AppError =>
    new AppError('EINVAL', `${rel} is a link, and Bismuth cannot tell whether it leads to a hidden folder: .settings or a hidden folder, of this vault or of another on this computer, cannot be read, or the hidden folders hold too many files to look through`, 409)

/** Throws for {@link isKeptUnknown}. */
export function assertKeptKnown(vault: string, rel: string): void {
    if (isKeptUnknown(vault, rel)) throw unknownFolder(rel)
}

/** Take such a link away, so that the next write makes a folder in its place. Throws when the rules of the vault cannot
 *  be read: the link may be the person's own. */
export function dropStrayFolder(vault: string, rel: string): void {
    assertKeptKnown(vault, rel)
    if (!isKeptAstray(vault, rel)) return
    console.warn(`[vault] ${join(vault, rel)} was a link to a place that is not its own; a folder takes its place`)
    unlinkSync(join(vault, rel))
}

/** The texts of those of `names` that the app keeps in `rel`: none of a stray place. */
export function readAllKept(vault: string, rel: string, names: string[]): Map<string, string> {
    const texts = new Map<string, string>()
    const read = () => {
        for (const name of names) {
            try {
                texts.set(name, readHere(name))
            } catch {
                // not there, or a link
            }
        }
    }
    try {
        inKeptFolder(vault, rel, read)
    } catch {
        // a folder that cannot be judged gives nothing
    }
    return texts
}

/** The text of a file the app keeps in `rel`; null when there is none, or none of the app's. */
export const readKept = (vault: string, rel: string, name: string): string | null => readAllKept(vault, rel, [name]).get(name) ?? null

/** Make `rel` of the vault and the folders above it, where they are not there. Each is made while standing in the one
 *  above it, once that is judged: a path made at once would have them land where a link put on the way leads. `file` is
 *  what they are made for, a path in `rel`: an agent's command makes them only where it may write that. */
export function makeKeptFolder(vault: string, rel: string, file = ''): void {
    const root = resolve(vault)
    const names = rel.split('/')
    for (const [i, name] of names.entries()) {
        const above = names.slice(0, i).join('/')
        standIn(join(root, above), real => {
            if (above !== '' && isStrayPlace(root, above, real)) return
            if (lstatSync(name, { throwIfNoEntry: false })) return
            checkOutsideWrite(join(real, ...names.slice(i), file), { replaces: true, ahead: true, vault })
            try {
                mkdirSync(name)
            } catch (e) {
                if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
            }
        })
    }
}

/** How often a write starts over: each time a script has to put a link there in the same instant. */
export const TRIES = 5

/** Write a file the app keeps in `rel`, whole or not at all: another process may be reading it. Throws, and writes
 *  nothing, where a file of the person's own has that name. `may` says whether this writer may write in the real folder
 *  it is given; without it, any that is not a stray place. */
export function writeKept(vault: string, rel: string, name: string, data: string, isOurs: IsOurs, may: (real: string) => boolean = () => true): void {
    for (let i = 0; i < TRIES; i++) {
        dropStrayFolder(vault, rel)
        checkOutsideWrite(join(vault, rel, name), { replaces: true })
        // behind a link further up, where a folder would be made in the person's
        if (isStrayLink(vault, rel)) continue
        if (!may(leadsTo(join(vault, rel)))) break
        makeKeptFolder(vault, rel, name)
        const write = (real: string) => {
            // led elsewhere since it was asked: once more
            if (!may(real)) return false
            if (!mayReplace(vault, rel, real, name, isOurs)) throw notOurs(rel, name)
            replaceHere(name, data)
            return true
        }
        if (changeInKept(vault, rel, name, write)?.done) return
    }
    throw new AppError('EINVAL', `${rel} is behind a link to another folder; remove the link first`, 409)
}

/** Delete a file the app keeps in `rel`; false when it is not there, or is the person's by `isOurs`. */
export function deleteKept(vault: string, rel: string, name: string, isOurs?: IsOurs): boolean {
    const remove = (real: string) => {
        if (isOurs && !mayReplace(vault, rel, real, name, isOurs)) return false
        unlinkSync(name)
        return true
    }
    try {
        return inKeptFolder(vault, rel, remove)?.done === true
    } catch {
        return false
    }
}
