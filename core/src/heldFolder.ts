// core/src/heldFolder.ts
// Makes folders where a path was found to lead. `mkdir -p` looks the path up again at each name, so a script that leads
// one of them elsewhere meanwhile has the rest made there. Here each folder is made standing in the one above it.
import { existsSync, lstatSync, mkdirSync, statSync, type Stats } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { AppError, createError } from './error'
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

/** A folder is needed where a file is. A class of its own, since the code may be the EEXIST that says a note is there. */
export class FileInTheWay extends AppError {
    constructor(code: string, file: string) {
        super(code, `a folder is needed where the file "${basename(file)}" is. rename or move the file, or choose another folder`, 409)
        Object.setPrototypeOf(this, FileInTheWay.prototype)
    }
}

/** Throws when a file is where the folder `dir`, or one above it, would be made, in words the person can act on: they are
 *  shown as they are by the app and the CLI. `code`: the one the system gave, which callers tell cases apart by. */
export function refuseFileInTheWay(dir: string, code = 'ENOTDIR'): void {
    for (let at = dir; dirname(at) !== at; at = dirname(at)) {
        if (!entryAt(at)) continue
        if (existsSync(at) && !statSync(at).isDirectory()) throw new FileInTheWay(code, at)
        return
    }
}

/** `e`, or, for a system error met because a file is where one of the folders on its path would be, the words that name
 *  that file. A read or write of a note whose folder became a file ends this way. */
export function namedFileInTheWay(e: unknown): unknown {
    const { code, path } = e as NodeJS.ErrnoException
    if (code !== 'ENOTDIR' || typeof path !== 'string') return e
    try {
        refuseFileInTheWay(dirname(path), code)
        return e
    } catch (named) {
        return named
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
    refuseFileInTheWay(top)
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
