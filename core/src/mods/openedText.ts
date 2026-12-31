// core/src/mods/openedText.ts: the text of a file together with which file it was. Another process can put a link, or a
// second name of a hidden note, at a path while it is read, and take it away before the path is judged: what is judged
// here is the file that was open.
import { constants, lstatSync, statSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { openPlain } from '@bismuth/memory'
import { placeOfOpen } from '../openPlace'
import type { DenyEntry } from '../visibility'

export type OpenedText = {
    text: string
    dev: bigint
    ino: bigint
    /** It has another name than `real`, or had one when it was opened. */
    hasSecondName: boolean
    /** Its place: that of the open file, whatever `path` led to before or since. */
    real: string
}

/** How often a file is read again that was moved or replaced while it was open. */
const TRIES = 3

/** The file at `path`, links followed. Throws where its place cannot be told. */
export async function readOpened(path: string): Promise<OpenedText> {
    for (let left = TRIES; left > 0; left--) {
        const file = await openPlain(path)
        try {
            const real = placeOfOpen(file.fd)
            if (real === undefined) return await readByName(path)
            const { dev, ino } = await file.stat({ bigint: true })
            const text = (await file.readFile()).toString('utf8')
            // one look at the name tells both: the count of the open file alone falls when its second name is taken away
            const now = lstatSync(real, { bigint: true, throwIfNoEntry: false })
            if (now?.dev === dev && now.ino === ino && placeOfOpen(file.fd) === real) return { text, dev, ino, hasSecondName: now.nlink !== 1n, real }
        } finally {
            await file.close()
        }
    }
    throw new Error('the file was moved or replaced each time it was read')
}

/** {@link readOpened} where the system does not tell the place of an open file. */
async function readByName(path: string): Promise<OpenedText> {
    const real = await realpath(path)
    const file = await openPlain(real, constants.O_NOFOLLOW ?? 0)
    try {
        const { dev, ino } = await file.stat({ bigint: true })
        const text = (await file.readFile()).toString('utf8')
        const now = lstatSync(real, { bigint: true, throwIfNoEntry: false })
        const isOnlyName = now?.dev === dev && now.ino === ino && now.nlink === 1n && (await realpath(real).catch(() => null)) === real
        return { text, dev, ino, hasSecondName: !isOnlyName, real }
    } finally {
        await file.close()
    }
}

/** Whether the file that was open is one of `paths`, by whatever name it was opened. */
export const isOneOf = ({ dev, ino }: OpenedText, paths: string[]): boolean =>
    paths.some(path => {
        try {
            const at = statSync(path, { bigint: true, throwIfNoEntry: false })
            return at?.dev === dev && at.ino === ino
        } catch {
            // what cannot be looked at could not be opened either
            return false
        }
    })

export const pathsOf = (entries: DenyEntry[]): string[] => entries.map(e => e.abs)
