// The files an import takes from its source folder and puts in the copy. The import of an agent was allowed for the
// files that lie in that folder, so each is read standing in its folder there, by a bare name: a script that puts a
// link in the place of a file or a folder meanwhile gets nothing copied. The person's own import copies by path, with
// all that the system keeps beside a file.
import {
    closeSync,
    constants,
    copyFileSync,
    existsSync,
    fchmodSync,
    fstatSync,
    lstatSync,
    lutimesSync,
    openSync,
    readFileSync,
    readSync,
    readdirSync,
    realpathSync,
    statSync,
    unlinkSync,
    writeFileSync,
    writeSync,
    type BigIntStats,
    type Dirent,
    type Stats,
} from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { atChecked, openAt } from '../../core/src/checkedWrite'
import { createError } from '../../core/src/error'
import { standIn } from '../../core/src/standIn'
import { renameWithRetrySync, tmpPath } from '../../core/src/tmpFile'
import { normalizeForCompare } from '../../core/src/visibility'
import { isNoFile, NO_WAIT } from '../../memory/src'
import { readFinderTags, writeFinderTags, type FinderTags } from './finderTags'

type FileTimes = { atime: Date; mtime: Date }
/** What a converted note keeps of the file it was made from. */
export type Kept = FileTimes & { tags: FinderTags }

export type Source = {
    root: string
    /** What is in the folder `rel` of the source, '' for the source itself. */
    list(rel: string): Dirent[]
    read(rel: string): { text: string; kept: Kept }
    /** The text at the absolute `path`, by any link on the way. `opened` gets the place that was really read. */
    readLinked(path: string, opened: string[]): string
    /** The names in the folder at the absolute `path`, found and noted in the same way. None when there is no folder. */
    namesLinked(path: string, opened: string[]): string[]
    /** Runs `work` with the file `rel` open for reading; it closes afterwards. */
    withOpen<T>(rel: string, work: (fd: number, stat: Stats) => T): T
    /** Copies by path, for a file that nobody else may have changed since it was looked at. Undefined for an agent. */
    copyByPath?(rel: string, to: string): void
}

const NO_FOLLOW = constants.O_NOFOLLOW ?? 0

const changed = (rel: string) =>
    createError('SOURCE_CHANGED', `"${rel || '.'}" in the source folder changed while the import read it, so nothing was imported. Run it again`, 409)

/** Opens the plain file `name`; `follows` as a link, too. */
function openFile(name: string, rel: string, follows: boolean): number {
    // Windows has no flag for it, so a link is looked for by hand
    if (!follows && !lstatSync(name, { throwIfNoEntry: false })?.isFile()) throw changed(rel)
    let fd: number
    try {
        fd = openSync(name, constants.O_RDONLY | NO_WAIT | (follows ? 0 : NO_FOLLOW))
    } catch (e) {
        if (!follows && ['ELOOP', 'ENOENT'].includes((e as NodeJS.ErrnoException).code ?? '')) throw changed(rel)
        throw e
    }
    if (!isNoFile(fstatSync(fd))) return fd
    closeSync(fd)
    throw changed(rel)
}

/** The folder `src` as an import reads it. `forAgent`: only what really lies in it. */
export function openSource(src: string, forAgent: boolean): Source {
    const real = realpathSync.native(src)
    /** Runs `work` standing in the folder at the real path `dir`, and nowhere else. */
    const inFolder = <T>(dir: string, rel: string, work: () => T): T => {
        const at = normalizeForCompare(dir)
        const done = standIn(dir, here => (normalizeForCompare(here) === at ? { result: work() } : undefined))
        if (!done) throw changed(rel)
        return done.result
    }
    const reading = <T>(fd: number, work: (fd: number, stat: Stats) => T): T => {
        try {
            return work(fd, fstatSync(fd))
        } finally {
            closeSync(fd)
        }
    }
    const withOpen: Source['withOpen'] = (rel, work) => {
        const path = join(forAgent ? real : src, rel)
        const fd = forAgent ? inFolder(dirname(path), rel, () => openFile(basename(path), rel, false)) : openFile(path, rel, true)
        return reading(fd, work)
    }
    return {
        root: src,
        list: rel =>
            forAgent
                ? inFolder(join(real, rel), rel, () => readdirSync('.', { withFileTypes: true }))
                : readdirSync(join(src, rel), { withFileTypes: true }),
        read: rel => withOpen(rel, (fd, { atime, mtime }) => ({ text: readFileSync(fd, 'utf8'), kept: { atime, mtime, tags: readFinderTags(fd) } })),
        readLinked: (path, opened) => {
            const place = forAgent ? realpathSync.native(path) : path
            opened.push(place)
            const fd = forAgent ? inFolder(dirname(place), path, () => openFile(basename(place), path, false)) : openFile(path, path, true)
            return reading(fd, at => readFileSync(at, 'utf8'))
        },
        namesLinked: (path, opened) => {
            if (!existsSync(path)) return []
            const place = forAgent ? realpathSync.native(path) : path
            const names = forAgent ? inFolder(place, path, () => readdirSync('.')) : readdirSync(path)
            opened.push(place, ...names.map(n => join(place, n)))
            return names
        },
        withOpen,
        ...(forAgent ? {} : { copyByPath: (rel, to) => copyFileSync(join(src, rel), to, constants.COPYFILE_EXCL) }),
    }
}

/** Gives `name` the dates `times`, on a disk that takes them. */
function keepTimes(name: string, { atime, mtime }: FileTimes): void {
    try {
        lutimesSync(name, atime, mtime)
    } catch {
        /* some shared and removable disks refuse: the date is then that of the import */
    }
}

/** Hears of a new file right before it gets its name, and right after. */
export type Placing = (stat: BigIntStats, isPlaced: boolean) => void

/** Puts a new file at `to`, whole or not at all, and not through a link that a script puts there. */
function putWhole(to: string, write: (tmp: string, stands: boolean) => FileTimes | undefined, placing?: Placing): void {
    atChecked(to, {}, (at, stands) => {
        const tmp = tmpPath(at)
        try {
            const times = write(tmp, stands)
            if (times) keepTimes(tmp, times)
            placing?.(lstatSync(tmp, { bigint: true }), false)
            renameWithRetrySync(tmp, at)
            placing?.(lstatSync(at, { bigint: true }), true)
        } catch (e) {
            try {
                unlinkSync(tmp)
            } catch {
                /* never created */
            }
            throw e
        }
    })
}

/** Runs `write` on the new file `tmp`, open for writing. */
function withNew(tmp: string, stands: boolean, write: (fd: number) => void): void {
    const fd = openAt(tmp, stands, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL)
    try {
        write(fd)
    } finally {
        closeSync(fd)
    }
}

export function putText(to: string, text: string, kept?: Kept, placing?: Placing): void {
    putWhole(to, (tmp, stands) => {
        withNew(tmp, stands, fd => {
            writeFileSync(fd, text)
            if (kept) writeFinderTags(fd, kept.tags)
        })
        return kept
    }, placing)
}

const CHUNK_BYTES = 1 << 20

/** Copies the file `rel` of the source to `to`, with its dates, its Finder tags and what it may be used for. */
export function putCopy(source: Source, rel: string, to: string, placing?: Placing): void {
    const { copyByPath } = source
    if (copyByPath)
        return putWhole(to, tmp => {
            copyByPath(rel, tmp)
            return statSync(join(source.root, rel))
        }, placing)
    source.withOpen(rel, (from, stat) =>
        putWhole(to, (tmp, stands) => {
            withNew(tmp, stands, fd => {
                const chunk = Buffer.allocUnsafe(CHUNK_BYTES)
                for (let n = readSync(from, chunk); n > 0; n = readSync(from, chunk)) for (let at = 0; at < n; ) at += writeSync(fd, chunk, at, n - at)
                writeFinderTags(fd, readFinderTags(from))
                if (process.platform !== 'win32') fchmodSync(fd, stat.mode & 0o777)
            })
            return stat
        }, placing),
    )
}
