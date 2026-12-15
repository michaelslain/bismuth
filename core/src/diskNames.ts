// core/src/diskNames.ts
// How the disk a vault is on compares two spellings of one name. The macOS disk opens `Private` as
// `private` and `café` composed or decomposed; a string comparison that is exact says they differ.
// A name fold is the function two names go through before they are compared.
import { lstatSync, opendirSync, realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'

export type NameFold = (name: string) => string

/** A name as the disk compares it: Unicode composed, and lower-cased when the disk ignores case. */
export function makeNameFold(ignoresCase: boolean): NameFold {
    return ignoresCase ? name => name.normalize('NFC').toLowerCase() : name => name.normalize('NFC')
}

/** The name with the case of every letter swapped, or null when it has none. */
function swapped(name: string): string | null {
    const out = Array.from(name, c => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase())).join('')
    return out === name ? null : out
}

/** Whether the entry at `a` and the entry at `b` are one entry. A link is compared as itself, so one that
 *  leads nowhere still has an answer. */
function sameEntry(a: string, b: string): boolean {
    const x = lstatSync(a)
    const y = lstatSync(b)
    return x.dev === y.dev && x.ino === y.ino
}

/** Whether the disk holding `dir` opens a name in another case, asked of the first name inside `dir` that
 *  has a letter and is still there. When `dir` cannot say, the disk is taken to ignore case, which only
 *  hides more. */
export function ignoresCase(dir: string): boolean {
    try {
        const handle = opendirSync(dir)
        try {
            for (let i = 0; i < 64; i++) {
                const entry = handle.readSync()
                if (!entry) break
                const other = swapped(entry.name)
                if (other === null) continue
                const at = join(dir, entry.name)
                try {
                    lstatSync(at)
                } catch {
                    continue // gone since the listing
                }
                try {
                    return sameEntry(at, join(dir, other))
                } catch (e) {
                    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
                    if (!existsOnDisk(at)) continue // gone since the listing
                    return false
                }
            }
        } finally {
            handle.closeSync()
        }
    } catch {
        // the folder cannot be listed
    }
    return true
}

const folds = new Map<string, NameFold>()

/** The fold of the disk `root` is on, found once per disk. Never throws. */
export function nameFoldFor(root: string): NameFold {
    let key: string
    try {
        const st = statSync(realpathSync(root))
        key = String(st.dev)
    } catch {
        return makeNameFold(true)
    }
    let fold = folds.get(key)
    if (!fold) {
        fold = makeNameFold(ignoresCase(root))
        folds.set(key, fold)
    }
    return fold
}

function existsOnDisk(path: string): boolean {
    try {
        lstatSync(path)
        return true
    } catch {
        return false
    }
}
