// core/src/secondNames.ts
// Where a hidden file has a second name (a hard link) outside every vault. No rule and no sandbox names that place, so a
// search is looked through before it runs, and each name that is found is remembered, for the lists of places that are
// closed from then on. A folder is never closed for one: the file alone is.
import { lstatSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

/** How much one search is looked through: a check must not hold up the session. */
export type Budget = { entries: number; until: number }
export const searchBudget = (): Budget => ({ entries: 20_000, until: Date.now() + 1_500 })

const found = new Map<string, Set<string>>()

function remember(path: string): void {
    const st = statSync(path, { bigint: true, throwIfNoEntry: false })
    if (!st) return
    const id = `${st.dev}:${st.ino}`
    found.set(id, (found.get(id) ?? new Set()).add(path))
}

/** The places found before of the files with the numbers `ids`, those that are still there. */
export function knownNamesOf(ids: Iterable<string>): string[] {
    return Array.from(ids).flatMap(id => Array.from(found.get(id) ?? []).filter(path => {
        const st = lstatSync(path, { bigint: true, throwIfNoEntry: false })
        return st?.isFile() && `${st.dev}:${st.ino}` === id
    }))
}

/** The files in `folder` at any depth that `isHidden` tells, the nearest first, as far as `budget` goes. The folders `skip`
 *  are vaults, whose files have rules, and links are not followed, as no search follows one by itself. */
export function hiddenNamesIn(folder: string, isHidden: (path: string) => boolean, skip: (path: string) => boolean, budget: Budget): string[] {
    const names: string[] = []
    const queue = [folder]
    for (let at = queue.shift(); at !== undefined && budget.entries > 0 && Date.now() < budget.until; at = queue.shift()) {
        if (skip(at)) continue
        let entries
        try {
            entries = readdirSync(at, { withFileTypes: true })
        } catch {
            // what cannot be listed is not searched either
            continue
        }
        budget.entries -= entries.length + 1
        for (const e of entries) {
            const path = join(at, e.name)
            if (e.isDirectory()) queue.push(path)
            else if (e.isFile() && isHidden(path)) names.push(path)
        }
    }
    for (const path of names) remember(path)
    return names
}
