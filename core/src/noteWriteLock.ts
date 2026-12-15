// core/src/noteWriteLock.ts
// One note's writes, one at a time within this process: a save checks the note and then replaces it,
// and a jot appended in between would be lost.

const held = new Map<string, Promise<unknown>>()

/** Run `work` once every earlier holder of this note in this process is done. */
export function holdNote<T>(
    root: string,
    rel: string,
    work: () => Promise<T>,
): Promise<T> {
    const key = `${root}\0${rel}`
    const run = (held.get(key) ?? Promise.resolve()).then(work, work)
    const settled = run.catch(() => {})
    held.set(key, settled)
    void settled.then(() => {
        if (held.get(key) === settled) held.delete(key)
    })
    return run
}
