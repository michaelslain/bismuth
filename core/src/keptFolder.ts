// The folders in a vault where the app keeps files of its own: the state of inbox pages and of buttons. An agent's
// script can leave a link in such a folder's place, or put one there at any moment, and the files it leads to are the
// person's, whatever they are called. Each file is reached while standing in the folder, once its place is judged.
import { lstatSync, mkdirSync, unlinkSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { replaceHere } from './atomicWrite'
import { AppError } from './error'
import { checkedLanding } from './outsideWrite'
import { readHere, standIn } from './standIn'
import { isStrayLink, isStrayPlace, placeKind } from './strayLink'
import { leadsTo } from './visibility'

/** `work` while standing in `rel` of the vault, given its real place, or undefined when that is not there or is a stray place. */
export function inKeptFolder<T>(vault: string, rel: string, work: (real: string) => T): { done: T } | undefined {
    const root = resolve(vault)
    return standIn(join(root, rel), real => (isStrayPlace(root, rel, real) ? undefined : { done: work(real) }))
}

/** Whether `rel` is a link to a stray place: the files there are none of the app's. */
export function isKeptAstray(vault: string, rel: string): boolean {
    return lstatSync(join(vault, rel), { throwIfNoEntry: false })?.isSymbolicLink() === true && isStrayLink(vault, rel)
}

/** Whether `rel` leads outside the vault while nothing tells what is hidden, such as with half a line in `.settings`. Its
 *  files are then not read, which must not be taken for there being none. */
export function isKeptUnknown(vault: string, rel: string): boolean {
    const root = resolve(vault)
    return placeKind(root, rel, leadsTo(join(root, rel))) === 'unknown'
}

/** Throws for {@link isKeptUnknown}. */
export function assertKeptKnown(vault: string, rel: string): void {
    if (isKeptUnknown(vault, rel))
        throw new AppError('EINVAL', `${rel} is a link, and .settings does not say whether it leads to a hidden folder. Repair .settings first`, 409)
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

/** How often a write starts over: each time a script has to put a link there in the same instant. */
const TRIES = 5

/** Write a file the app keeps in `rel`, whole or not at all: another process may be reading it. `may` says whether this
 *  writer may write in the real folder it is given; without it, any that is not a stray place. */
export function writeKept(vault: string, rel: string, name: string, data: string, may: (real: string) => boolean = () => true): void {
    for (let i = 0; i < TRIES; i++) {
        dropStrayFolder(vault, rel)
        const landing = checkedLanding(join(vault, rel, name), { replaces: true })
        // behind a link further up, where a folder would be made in the person's
        if (isStrayLink(vault, rel)) continue
        if (!may(leadsTo(join(vault, rel)))) break
        mkdirSync(join(vault, rel), { recursive: true })
        // led elsewhere since the check: once more
        const isChecked = (real: string) => may(real) && (landing === null || dirname(landing) === real)
        if (inKeptFolder(vault, rel, real => isChecked(real) && (replaceHere(name, data), true))?.done) return
    }
    throw new AppError('EINVAL', `${rel} is behind a link to another folder; remove the link first`, 409)
}

/** Delete a file the app keeps in `rel`; false when it is not there. */
export function deleteKept(vault: string, rel: string, name: string): boolean {
    try {
        return inKeptFolder(vault, rel, () => unlinkSync(name)) !== undefined
    } catch {
        return false
    }
}
