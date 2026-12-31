// Where Bismuth keeps the old copies of hidden notes, and what it knows of them. The rules of an agent's sandbox name these
// places (visibility.ts), so this module imports none of what works on them.
import { readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { bismuthHome } from '../bismuthHome'

/** The two object stores in a git folder (gitObjects.ts). The first is closed as a folder, each file in the second by itself:
 *  git has to see that those are there. */
export const OLD_STORE = 'bismuth-old'
export const NOW_STORE = 'bismuth-now'

export const oldCopiesFolder = (): string => bismuthHome('old-copies')
/** The entries of the error log that name or quote a hidden note, beside it. */
export const hiddenErrorsPath = (): string => bismuthHome('logs', 'app-errors-hidden.jsonl')

/** Whether `path` is a folder whose files are closed and may be seen to be there. */
export const isNowStore = (path: string): boolean => basename(path) === NOW_STORE

function namesIn(folder: string): string[] {
    try {
        return readdirSync(folder)
    } catch {
        return []
    }
}

/** `paths` with the files in each {@link NOW_STORE} in place of the folder, for a sandbox that closes no file in a folder it
 *  leaves open. One that is made later is not among them. */
export const eachFile = (paths: string[]): string[] =>
    paths.flatMap(p => (isNowStore(p) ? namesIn(p).filter(d => /^[0-9a-f]{2}$/.test(d)).flatMap(d => namesIn(join(p, d)).map(f => join(p, d, f))) : [p]))

/** Notes that were hidden at once, or one folder. */
export type Ask = { id: string; paths: string[]; folder: boolean }

export type State = {
    vault: string
    /** Each note that is or was hidden from the daemon, with the number of its file on the disk when it was last seen. */
    closed: Record<string, number>
    /** Those of them that are there and not hidden any more. */
    shown: string[]
    /** The notes and the folders that are hidden from every agent. */
    hidden: string[]
    folders: string[]
    /** The folders that are hidden from the daemon at least. */
    shut: string[]
    asks: Ask[]
}

export function readState(file: string): State | null {
    try {
        const s = JSON.parse(readFileSync(file, 'utf8')) as State
        return typeof s.vault === 'string' && s.closed && [s.shown, s.hidden, s.folders, s.shut, s.asks].every(Array.isArray) ? s : null
    } catch {
        return null
    }
}

/** What is known of every vault that was looked at. */
export const allStates = (): State[] => namesIn(oldCopiesFolder()).filter(n => /^[^.]+\.json$/.test(n)).flatMap(n => readState(join(oldCopiesFolder(), n)) ?? [])

export const hasClosed = (s: State): boolean => Object.keys(s.closed).length > 0 || s.shut.length > 0
