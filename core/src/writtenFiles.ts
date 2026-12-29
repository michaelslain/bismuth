// What a command that writes many files has written so far, so that one that fails half way takes all of it back: new
// files and folders go, and a file that was there before has its old text again. A file that something else changed
// since is left as it is, and named.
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
    symlinkSync,
    unlinkSync,
    writeFileSync,
    type BigIntStats,
} from 'node:fs'
import { dirname } from 'node:path'
import { readPlainBytesSync } from '@bismuth/memory'
import { atChecked, makeFolder, makeFolderFor, openAt, removeChecked } from './checkedWrite'
import type { CheckOptions } from './outsideWrite'
import { renameWithRetrySync, tmpPath } from './tmpFile'
import { leadsTo } from './visibility'

type Before = { stat?: BigIntStats; bytes?: Uint8Array; link?: string }
/** `now`: as the last write to it left it. */
type Entry = { path: string; before: Before; now?: BigIntStats }

const statAt = (path: string) => lstatSync(path, { bigint: true, throwIfNoEntry: false })

const isSame = (a: BigIntStats | undefined, b: BigIntStats | undefined) =>
    a === b || (a !== undefined && b !== undefined && a.ino === b.ino && a.dev === b.dev && a.size === b.size && a.mtimeNs === b.mtimeNs)

function stateOf(path: string): Before {
    const stat = statAt(path)
    if (stat?.isSymbolicLink()) return { stat, link: readlinkSync(path) }
    return stat?.isFile() ? { stat, bytes: readPlainBytesSync(path) } : { stat }
}

export class WrittenFiles {
    readonly #entries = new Map<string, Entry>()
    readonly #dirs: string[] = []
    readonly #beforeDir?: (dir: string) => void

    /** `beforeDir` hears of each folder right before it is made. */
    constructor(beforeDir?: (dir: string) => void) {
        this.#beforeDir = beforeDir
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
        for (const d of missing) this.#beforeDir?.(d)
        try {
            make()
        } finally {
            this.#dirs.push(...missing.filter(d => existsSync(d)))
        }
    }

    /** For folders that a write may make by itself, outer ones first: one that is not there yet is taken back when empty. */
    mayMake(dirs: string[]): void {
        this.#dirs.push(...dirs.filter(d => !existsSync(d)))
    }

    /** Remembers the file at `path`, and what a link there leads to, right before a write to it. Call the returned
     *  function once it is written. */
    start(path: string): () => void {
        const entries = [path, ...(statAt(path)?.isSymbolicLink() ? [leadsTo(path)] : [])].map(p => this.#entryOf(p))
        return () => {
            for (const e of entries) e.now = statAt(e.path)
        }
    }

    /** What a file was before the first write to it. */
    #entryOf(path: string): Entry {
        const entry = this.#entries.get(path) ?? { path, before: stateOf(path) }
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
        const attempt = (path: string, work: () => void) => {
            try {
                work()
            } catch {
                left.push(path)
            }
        }
        // what is new goes before old text comes back, which needs the room
        const changed = [...this.#entries.values()].filter(e => !isSame(e.before.stat, statAt(e.path)))
        for (const e of changed.filter(e => !e.before.stat))
            attempt(e.path, () => {
                if (!isSame(e.now, statAt(e.path))) throw new Error('changed since')
                removeChecked(e.path)
            })
        for (const e of changed.filter(e => e.before.stat)) attempt(e.path, () => this.#restore(e))
        return left
    }

    /** Removes the folders of {@link undo} that are empty. */
    undoFolders(): void {
        for (const dir of this.#dirs.reverse()) {
            try {
                atChecked(dir, { replaces: true, own: true }, at => rmdirSync(at)) // only an empty one goes
            } catch {
                /* something else is in it */
            }
        }
    }

    #restore({ path, before: { stat, bytes, link }, now }: Entry): void {
        if (!stat || !isSame(now, statAt(path))) throw new Error('changed since')
        atChecked(path, { replaces: true }, (at, stands) => {
            if (link !== undefined) {
                unlinkSync(at)
                symlinkSync(link, at)
            } else if (bytes) putBack(at, stands, bytes, stat)
        })
    }
}

/** Puts a file with the text, the mode and the dates of an earlier one at `name`. */
function putBack(name: string, stands: boolean, bytes: Uint8Array, stat: BigIntStats): void {
    const tmp = tmpPath(name)
    const mode = Number(stat.mode) & 0o7777
    try {
        const fd = openAt(tmp, stands, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, mode)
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
