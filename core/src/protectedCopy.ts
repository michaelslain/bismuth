// core/src/protectedCopy.ts
// A protected file (`.settings`, a process definition) as it was right before a rename, to have it there again when a
// script led that rename to it. The text is held in memory and written as a new file: a second name of the file itself,
// or a copy on the disk that is trusted afterwards, would let the script write to the protected file by another name.
import { closeSync, fchmodSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { renameWithRetrySync } from './atomicWrite'

/** Which entry is at a path, no link followed. */
export type Entry = { dev: bigint; ino: bigint }

export function entryAt(path: string): (Entry & { nlink: bigint }) | undefined {
    try {
        const { dev, ino, nlink } = lstatSync(path, { bigint: true })
        return { dev, ino, nlink }
    } catch {
        return undefined
    }
}
export const isSame = (a: Entry | undefined, b: Entry | undefined): boolean => !!a && !!b && a.dev === b.dev && a.ino === b.ino

/** What the link at `path` holds, byte for byte: a name on the disk need not be text. */
export const linkText = (path: string): Buffer => readlinkSync(path, { encoding: 'buffer' })

/** A name that neither the app nor the daemon reads. */
export const freshName = (end: string) => `.${crypto.randomUUID()}.${end}`

export type ProtectedCopy = {
    place: string
    /** Have the file at its place again when nothing is there. With `anew`, also when something is: a script may have it
     *  open. What was changed goes to a name beside it that ends in `.refused`. Never throws: says whether the place has
     *  its file. */
    heal: (anew?: boolean) => boolean
    /** Remove what {@link copyOf} kept on the disk. */
    drop: () => void
    /** Where {@link copyOf} keeps it on the disk. */
    keptAt: () => string | undefined
}

/** Moves the entry at `path` to a name beside it that nothing loads. Of a long name only the start is kept, or the disk
 *  would not take it. */
export function setAside(path: string): string {
    const aside = join(dirname(path), `${crypto.randomUUID().slice(0, 8)}-${[...basename(path)].slice(0, 50).join('')}.refused`)
    renameWithRetrySync(path, aside)
    return aside
}

/** Writes a new file, or none: part of a definition would be taken for all of it. */
function writeWhole(path: string, text: Buffer, mode: number): void {
    const fd = openSync(path, 'wx', mode)
    try {
        writeFileSync(fd, text)
    } catch (e) {
        closeSync(fd)
        unlinkSync(path)
        throw e
    }
    try {
        fchmodSync(fd, mode)
    } catch {
        // some disks refuse it, and have one mode for every file
    }
    closeSync(fd)
}

/** {@link setAside}, or the entry where it is when the disk takes no other name for it. */
export function setAsideIf(path: string): string {
    try {
        return setAside(path)
    } catch {
        return path
    }
}

/** Undefined for nothing, and for what this process cannot read. `onDisk` keeps a copy beside it as well, for a crash:
 *  nothing reads it back. */
export function copyOf(place: string, { onDisk = false }: { onDisk?: boolean } = {}): ProtectedCopy | undefined {
    let make: (path: string) => void
    let isAsWas: () => boolean
    let isFolder = false
    let kept: string | undefined
    try {
        const was = lstatSync(place)
        isFolder = was.isDirectory()
        if (isFolder) {
            make = path => mkdirSync(path, { mode: was.mode & 0o777 })
            isAsWas = () => lstatSync(place).isDirectory()
        } else if (was.isSymbolicLink()) {
            const text = linkText(place)
            make = path => symlinkSync(text, path)
            isAsWas = () => lstatSync(place).isSymbolicLink() && linkText(place).equals(text)
        } else if (was.isFile()) {
            const text = readFileSync(place)
            make = path => {
                writeWhole(path, text, was.mode & 0o777)
            }
            isAsWas = () => {
                const now = lstatSync(place)
                return now.isFile() && readFileSync(place).equals(text)
            }
            if (onDisk) {
                const path = join(dirname(place), freshName('kept'))
                try {
                    writeFileSync(path, text, { flag: 'wx', mode: 0o600 })
                    kept = path
                } catch (e) {
                    // where this process may not write, no rename of its own replaces anything
                    if (!['EACCES', 'EPERM', 'EROFS'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e
                }
            }
        } else return undefined
    } catch (e) {
        if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes((e as NodeJS.ErrnoException).code ?? '')) return undefined
        throw e
    }
    return {
        place,
        heal: (anew = false) => {
            try {
                if (!entryAt(place)) make(place)
                else if (anew && !(isFolder && lstatSync(place).isDirectory())) {
                    const isWhole = isAsWas()
                    const aside = setAside(place)
                    try {
                        make(place)
                        if (isWhole) unlinkSync(aside)
                    } catch (e) {
                        // on a full disk the daemon keeps its own definition, even if a script may still have it open,
                        // but not one that a script has by a second name
                        if (isWhole && !entryAt(place) && entryAt(aside)?.nlink === 1n) renameWithRetrySync(aside, place)
                        throw e
                    }
                }
            } catch {
                // the answer below tells
            }
            return entryAt(place) !== undefined
        },
        keptAt: () => kept,
        drop: () => {
            if (kept === undefined) return
            try {
                unlinkSync(kept)
            } catch {
                // gone already
            }
            kept = undefined
        },
    }
}

/** Copies of the folder `at` and the protected files in it, which are some of `files`; `folders` are those that every
 *  definition in is one of `files`. The returned function writes them all anew, and says what it could not do. */
export function copyInside(at: string, { files, folders }: { files: string[]; folders: string[] }): () => string[] {
    const isIn = (path: string) => path === at || path.startsWith(join(at, '/'))
    const copies = [...new Set([at, ...folders, ...files])].filter(isIn).flatMap(f => copyOf(f) ?? [])
    const known = new Set(files)
    return () => {
        const missing = copies.filter(c => {
            try {
                mkdirSync(dirname(c.place), { recursive: true })
            } catch {
                // then it is one that could not be written
            }
            return !c.heal(true)
        })
        const added: string[] = []
        for (const folder of folders.filter(isIn))
            for (const name of namesIn(folder)) if (name.endsWith('.md') && !known.has(join(folder, name))) added.push(join(folder, name))
        const left = added.filter(path => setAsideIf(path) === path)
        return [...missing.map(c => `${c.place} could not be written again`), ...left.map(path => `${path} was added meanwhile and could not be taken out`)]
    }
}

function namesIn(folder: string): string[] {
    try {
        return readdirSync(folder)
    } catch {
        return []
    }
}
