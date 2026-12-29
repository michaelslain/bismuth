// What a command that writes many files has written so far, so that one that fails half way takes all of it back: new
// files and folders go, and a file that was there before has its old text again. A file that something else changed
// since is left as it is, and named. A script can swap a folder for a link at any moment, so everything is taken back
// standing in the very folder it was written in, and what is in another one by then is not touched.
import {
    closeSync,
    constants,
    existsSync,
    fchmodSync,
    lstatSync,
    lutimesSync,
    readlinkSync,
    rmdirSync,
    rmSync,
    statSync,
    symlinkSync,
    unlinkSync,
    writeFileSync,
    type BigIntStats,
} from 'node:fs'
import { basename, dirname, relative, resolve, sep } from 'node:path'
import { readPlainBytesSync } from '@bismuth/memory'
import { atChecked, makeFolder, makeFolderFor, openAt } from './checkedWrite'
import type { CheckOptions } from './outsideWrite'
import { standIn } from './standIn'
import { renameWithRetrySync, tmpPath } from './tmpFile'
import { leadsTo } from './visibility'

/** What tells a folder from any other. */
type Folder = Pick<BigIntStats, 'dev' | 'ino'>
type Seen = Folder & Pick<BigIntStats, 'size' | 'mtimeNs' | 'mode' | 'atimeMs' | 'mtimeMs'>
type Before = { stat?: Seen; bytes?: Uint8Array; link?: string }
/** `folder`: the one the file is in. `now`: as the last write to it left it. */
type Entry = { path: string; folder?: Folder; before: Before; now?: Seen }
/** A folder that was made: `names` lead to it from `top`, the nearest that was there. */
type Made = { top: string; folder: Folder; names: string[] }

/** What was written so far, as plain data that can be sent to another thread. */
export type Written = { entries: Entry[]; dirs: Made[] }

function statAt(path: string): Seen | undefined {
    const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false })
    if (!stat) return undefined
    const { dev, ino, size, mtimeNs, mode, atimeMs, mtimeMs } = stat
    return { dev, ino, size, mtimeNs, mode, atimeMs, mtimeMs }
}

function folderAt(path: string): Folder | undefined {
    const stat = statSync(path, { bigint: true, throwIfNoEntry: false })
    return stat?.isDirectory() ? { dev: stat.dev, ino: stat.ino } : undefined
}

const isSame = (a: Seen | undefined, b: Seen | undefined) =>
    a === b || (a !== undefined && b !== undefined && a.ino === b.ino && a.dev === b.dev && a.size === b.size && a.mtimeNs === b.mtimeNs)

const isSameFolder = (a: Folder | undefined, b: Folder | undefined) => a !== undefined && b !== undefined && a.ino === b.ino && a.dev === b.dev

function stateOf(path: string): Before {
    const stat = statAt(path)
    const at = lstatSync(path, { throwIfNoEntry: false })
    if (at?.isSymbolicLink()) return { stat, link: readlinkSync(path) }
    return at?.isFile() ? { stat, bytes: readPlainBytesSync(path) } : { stat }
}

/** Runs `work` standing in the folder at `path`, which must still be `folder`. Throws where it is not. */
function inThat<T>(path: string, folder: Folder | undefined, work: () => T): T {
    const done = standIn(path, () => (isSameFolder(folder, folderAt('.')) ? { result: work() } : undefined))
    if (!done) throw new Error('its folder is another one by now')
    return done.result
}

/** Removes the folder that `names` lead to from the one stood in, through no link on the way. */
function removeBelow(names: string[]): void {
    const [name, ...rest] = names as [string, ...string[]]
    const at = lstatSync(name, { bigint: true })
    if (!at.isDirectory()) throw new Error('no folder')
    if (rest.length === 0) return rmdirSync(name) // only an empty one goes
    inThat(name, at, () => removeBelow(rest))
}

export class WrittenFiles {
    readonly #entries = new Map<string, Entry>()
    readonly #dirs: Made[] = []
    readonly #beforeDir?: (dir: string) => void

    /** `beforeDir` hears of each folder right before it is made. */
    constructor(beforeDir?: (dir: string) => void) {
        this.#beforeDir = beforeDir
    }

    /** The files that `written` tells of, to be taken back here. */
    static of(written: Written): WrittenFiles {
        const files = new WrittenFiles()
        for (const e of written.entries) files.#entries.set(e.path, e)
        files.#dirs.push(...written.dirs)
        return files
    }

    get written(): Written {
        return { entries: [...this.#entries.values()], dirs: [...this.#dirs] }
    }

    /** Makes the folder `dir`, and those above it that are missing. */
    makeDir(dir: string): void {
        this.#make(dir, () => makeFolder(dir))
    }

    /** {@link makeDir} for the folder of `file`, by the check of a write to that. */
    makeDirFor(file: string, check: CheckOptions = {}): void {
        this.#make(dirname(file), () => makeFolderFor(file, check))
    }

    #make(dir: string, make: () => void): void {
        const missing: string[] = []
        for (let d = dir; !existsSync(d); d = dirname(d)) missing.unshift(d)
        const made = missing.flatMap(d => madeAt(d))
        for (const d of missing) this.#beforeDir?.(d)
        try {
            make()
        } finally {
            this.#dirs.push(...made.filter((_, i) => existsSync(missing[i]!)))
        }
    }

    /** For folders that a write may make by itself, outer ones first: one that is not there yet is taken back when empty. */
    mayMake(dirs: string[]): void {
        this.#dirs.push(...dirs.filter(d => !existsSync(d)).flatMap(d => madeAt(d)))
    }

    /** Remembers the file at `path`, and what a link there leads to, right before a write to it. Call the returned
     *  function once it is written. */
    start(path: string): () => void {
        const entries = [path, ...(lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ? [leadsTo(path)] : [])].map(p => this.#entryOf(p))
        return () => {
            for (const e of entries) {
                e.folder ??= folderAt(dirname(e.path))
                e.now = statAt(e.path)
            }
        }
    }

    /** What a file was before the first write to it. */
    #entryOf(path: string): Entry {
        const entry = this.#entries.get(path) ?? { path, folder: folderAt(dirname(path)), before: stateOf(path) }
        this.#entries.set(path, entry)
        return entry
    }

    /** Takes every write back. Returns the files that could not be, or that something else has changed since. */
    undo(): string[] {
        const left = this.undoFiles()
        this.undoFolders()
        return left
    }

    /** The files of {@link undo} alone, for a caller that holds one of them, with a lock in one of the folders. */
    undoFiles(): string[] {
        const left: string[] = []
        const all = [...this.#entries.values()]
        // what is new goes before old text comes back, which needs the room
        for (const e of [...all.filter(e => !e.before.stat), ...all.filter(e => e.before.stat)]) {
            try {
                takeBack(e)
            } catch {
                left.push(e.path)
            }
        }
        return left
    }

    /** Removes the folders of {@link undo} that are empty. */
    undoFolders(): void {
        for (const { top, folder, names } of this.#dirs.reverse()) {
            try {
                atChecked(resolve(top, ...names), { replaces: true, own: true }, () => inThat(top, folder, () => removeBelow(names)))
            } catch {
                /* something else is in it, or is there by now */
            }
        }
    }
}

/** The folder `dir`, which is not there yet, as one to be made. None where nothing above it is there either. */
function madeAt(dir: string): Made[] {
    const path = resolve(dir)
    let top = dirname(path)
    while (!existsSync(top) && dirname(top) !== top) top = dirname(top)
    const folder = folderAt(top)
    return folder ? [{ top, folder, names: relative(top, path).split(sep) }] : []
}

/** Has the file of `entry` as it was before the first write to it. Throws where something else changed it since. */
function takeBack({ path, folder, before, now }: Entry): void {
    const abs = resolve(path)
    // gone with its folder
    if (!before.stat && !existsSync(dirname(abs))) return
    // nothing was written in a folder that was not there
    if (!folder && !now) return
    const name = basename(abs)
    if (inThat(dirname(abs), folder, () => isSame(before.stat, statAt(name)))) return
    atChecked(abs, { replaces: true }, () =>
        inThat(dirname(abs), folder, () => {
            if (!isSame(now, statAt(name))) throw new Error('changed since')
            const { stat, bytes, link } = before
            if (!stat || link !== undefined) unlinkSync(name)
            if (link !== undefined) symlinkSync(link, name)
            else if (stat && bytes) putBack(name, bytes, stat)
        }),
    )
}

/** Puts a file with the text, the mode and the dates of an earlier one at `name`, in the folder this process stands in. */
function putBack(name: string, bytes: Uint8Array, stat: Seen): void {
    const tmp = tmpPath(name)
    const mode = Number(stat.mode) & 0o7777
    try {
        const fd = openAt(tmp, true, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, mode)
        try {
            writeFileSync(fd, bytes)
            if (process.platform !== 'win32') fchmodSync(fd, mode)
        } finally {
            closeSync(fd)
        }
        try {
            lutimesSync(tmp, Number(stat.atimeMs) / 1000, Number(stat.mtimeMs) / 1000)
        } catch {
            /* some disks take no dates */
        }
        renameWithRetrySync(tmp, name)
    } catch (e) {
        rmSync(tmp, { force: true })
        throw e
    }
}
