// core/src/heldFolder.ts
// Makes folders where a path was found to lead. `mkdir -p` looks the path up again at each name, so a script that leads
// one of them elsewhere meanwhile has the rest made there. Here each folder is made standing in the one above it.
import { existsSync, lstatSync, mkdirSync, type Stats } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { createError } from './error'
import { isSamePlace } from './samePlace'
import { standIn } from './standIn'

/** Runs `work` standing in the folder at the real place `dir`. Undefined when that is not there, or is a link by now. */
export function standAt<T>(dir: string, work: (real: string) => T): { result: T } | undefined {
    return standIn(dir, real => (isSamePlace(real, dir) ? { result: work(real) } : undefined))
}

/** What is at `path`, undefined for nothing, also where a file, or a link that leads in a circle, is on the way there. */
function entryAt(path: string): Stats | undefined {
    try {
        return lstatSync(path, { throwIfNoEntry: false })
    } catch (e) {
        if (['ENOTDIR', 'ELOOP'].includes((e as NodeJS.ErrnoException).code ?? '')) return undefined
        throw e
    }
}

/** Throws when nothing can be made at `path` since a link on the way leads to nothing: what the person keeps on a disk that
 *  is not connected would get a second place, which that disk hides again. */
export function refuseLinkToNothing(path: string): void {
    for (let at = path; dirname(at) !== at; at = dirname(at)) {
        const entry = entryAt(at)
        if (entry?.isSymbolicLink() && !existsSync(at)) throw createError('ENOENT', `${at} is a link to something that is not there, so nothing was changed. Connect the disk it is on, or remove the link.`, 409)
        if (entry) return
    }
}

/** Makes the folder at the real place `dir`, and those above it that are missing. `moved` gives the error for a folder on
 *  the way that is another by now; nothing is made in that one. */
export function makeHeld(dir: string, moved: () => Error): void {
    const missing: string[] = []
    let top = dir
    for (let at = entryAt(top); !at; at = entryAt(top)) {
        missing.unshift(basename(top))
        if (dirname(top) === top) throw moved()
        top = dirname(top)
    }
    if (entryAt(top)?.isFile()) throw createError('ENOTDIR', `${top} is a file, so no folder can be made there`, 409)
    /** Makes `names` in the folder stood in, whose place is `above`. */
    const make = (above: string, [name, ...rest]: string[]): boolean => {
        if (name === undefined) return true
        try {
            mkdirSync(name)
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
        }
        const at = join(above, name)
        // by the bare name, which is one in the folder stood in
        return standIn(name, real => isSamePlace(real, at) && make(at, rest)) === true
    }
    if (!standAt(top, real => make(real, missing))?.result) throw moved()
}
