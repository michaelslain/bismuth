// core/src/samePlace.ts
// Whether two paths name one place. Most disks open `Private` as `private` too; one that tells case apart has two folders
// there, and to take them for one would let a check of the one pass for the other.
import { lstatSync } from 'node:fs'
import { normalizeForCompare } from './visibility'

const NAMES = /[\\/]+/

/** Whether `a` and `b`, both without links, are one place. Another spelling of a name counts only where the disk opens the
 *  same entry by both: a link of that name is an entry of its own. */
export function isSamePlace(a: string, b: string): boolean {
    if (a === b) return true
    if (normalizeForCompare(a) !== normalizeForCompare(b)) return false
    const [x, y] = [a.split(NAMES), b.split(NAMES)]
    if (x.length !== y.length) return false
    return x.every((name, i) => {
        if (name === y[i]) return true
        const [one, other] = [x, y].map(names => entryAt(names.slice(0, i + 1).join('/')))
        // with nothing there by either name, only how the letters are put together is left out of account
        if (!one && !other) return name.normalize('NFC') === y[i]!.normalize('NFC')
        return !!one && !!other && one.dev === other.dev && one.ino === other.ino
    })
}

function entryAt(path: string) {
    try {
        return lstatSync(path, { bigint: true, throwIfNoEntry: false })
    } catch {
        return undefined
    }
}
