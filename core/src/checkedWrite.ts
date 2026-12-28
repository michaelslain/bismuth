// core/src/checkedWrite.ts
// The write that follows a check of outsideWrite.ts. The check looks a path up, and so does the write: a script that
// leads a link elsewhere between the two has the write land where nobody checked. So a process that works for an agent
// writes standing in the very folder that was checked, by a bare name, and follows no link there. A process that works
// for the person writes by the path it was given.
import { closeSync, constants, fstatSync, lstatSync, openSync, writeFileSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import { checkedLanding, movedMeanwhile, type CheckOptions } from './outsideWrite'
import { standIn } from './standIn'
import { normalizeForCompare } from './visibility'

/** Checks a write to `abs` and has `work` do it, which must not wait for anything. It is given the path to write at.
 *  `stands`: that is a bare name in the folder where the write was checked to land, and a link at it is one that a
 *  script has put there since. */
export function atChecked<T>(abs: string, check: CheckOptions, work: (at: string, stands: boolean) => T): T {
    const landing = checkedLanding(abs, check)
    if (landing === null) return work(abs, false)
    const folder = normalizeForCompare(dirname(landing))
    const done = standIn(dirname(landing), real => (normalizeForCompare(real) === folder ? { result: work(basename(landing), true) } : undefined))
    if (done) return done.result
    // says what is wrong with a folder that cannot be entered
    lstatSync(dirname(landing))
    throw movedMeanwhile(abs)
}

/** Follows no link at the last name, on the systems that can be told so. */
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0

const FLAGS = {
    w: constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC,
    wx: constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
    a: constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND,
}

/** Does not wait for the reader of a pipe, which a script can leave at any name. */
const NO_WAIT = constants.O_NONBLOCK ?? 0

/** Opens `at`, given by {@link atChecked}. Where that is a bare name, only a plain file is opened. */
export function openAt(at: string, stands: boolean, flags: number, mode = 0o666): number {
    if (!stands) return openSync(at, flags, mode)
    if (NO_FOLLOW === 0 && lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink()) throw movedMeanwhile(at)
    const fd = openSync(at, flags | NO_FOLLOW | NO_WAIT, mode)
    if (fstatSync(fd).isFile()) return fd
    closeSync(fd)
    throw new Error(`${at} is not a plain file`)
}

/** `writeFileSync`, or with the flag `a` an append, with the write checked. */
export function writeChecked(abs: string, data: string | Uint8Array, { flag = 'w', ...check }: CheckOptions & { flag?: keyof typeof FLAGS } = {}): void {
    atChecked(abs, check, (at, stands) => {
        const fd = openAt(at, stands, FLAGS[flag])
        try {
            writeFileSync(fd, data)
        } finally {
            closeSync(fd)
        }
    })
}
