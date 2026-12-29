// The hidden notes of a vault that are gone: a note may be hidden by nothing but its own frontmatter, which goes with
// it, and a cron that starts on the change must not be told its name. Kept in memory alone, for each vault that has such
// a cron: nothing is watched while the daemon is off.
import { lstatSync } from 'node:fs'
import { buildDenyPaths, type DenyEntry } from '../../../core/src/visibility.ts'

/** As many as are kept of one vault, the ones that went last. */
const MOST = 20_000

const known = new Map<string, Promise<DenyEntry[] | undefined>>()

const isGone = (e: DenyEntry): boolean => {
    try {
        return lstatSync(e.abs, { throwIfNoEntry: false }) === undefined
    } catch {
        return true // a file stands where its folder was
    }
}

/** Takes in what is hidden from the daemon in the vault at `root`, beside what was and is gone since. One that shows
 *  itself again is no longer among them. */
export function learnHidden(root: string): Promise<unknown> {
    const last = known.get(root)
    const next = (async () => {
        const before = await last
        const now = await buildDenyPaths(root, 'daemon').catch(() => undefined)
        // while the rules cannot be read, no cron is told of a change, and what was known stays so
        if (!now) return before
        const names = new Set(now.map(e => e.rel))
        return [...(before ?? []).filter(e => !names.has(e.rel) && isGone(e)).slice(-MOST), ...now.filter(e => e.kind === undefined)]
    })()
    known.set(root, next)
    return next
}

/** The files hidden so far in the vault at `root` that are gone. */
export const goneHidden = async (root: string): Promise<DenyEntry[]> => ((await known.get(root)) ?? []).filter(isGone)

/** Forgets the vault at `root`, or every one. */
export function forgetHidden(root?: string): void {
    if (root === undefined) known.clear()
    else known.delete(root)
}
