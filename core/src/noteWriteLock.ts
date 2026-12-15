// core/src/noteWriteLock.ts
// One note's writes, one at a time within this process: a save checks the note and then replaces it,
// a task toggle reads the note and writes it back, and a jot appended in between would be lost.
// Every writer that reads a note and writes it back whole runs its read and its write inside one
// `holdNote`. A holder never takes the same note again: the second hold would wait for the first.

import { nameFoldFor, type NameFold } from './diskNames'

const held = new Map<string, Promise<unknown>>()
const folds = new Map<string, NameFold>()

/** `rel` as one spelling per note: forward slashes, no `.` or empty segments, `..` resolved, and
 *  case and Unicode form folded the way the vault's disk compares names. */
function noteKey(root: string, rel: string): string {
    let fold = folds.get(root)
    if (!fold) folds.set(root, (fold = nameFoldFor(root)))
    const parts: string[] = []
    for (const seg of rel.split(/[\\/]+/)) {
        if (seg === '' || seg === '.') continue
        if (seg === '..') parts.pop()
        else parts.push(seg)
    }
    return `${root.replace(/[\\/]+$/, '')}\0${fold(parts.join('/'))}`
}

/** Run `work` once every earlier holder of this note in this process is done. */
export function holdNote<T>(
    root: string,
    rel: string,
    work: () => Promise<T>,
): Promise<T> {
    const key = noteKey(root, rel)
    const run = (held.get(key) ?? Promise.resolve()).then(work, work)
    const settled = run.catch(() => {})
    held.set(key, settled)
    void settled.then(() => {
        if (held.get(key) === settled) held.delete(key)
    })
    return run
}
