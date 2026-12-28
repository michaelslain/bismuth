// core/src/diskNames.ts
// How the disk a vault is on compares two spellings of one name. The macOS disk opens `Private` as
// `private` and `café` composed or decomposed; a string comparison that is exact says they differ.
// A name fold is the function two names go through before they are compared.
import { lstatSync, opendirSync, realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'

export type NameFold = (name: string) => string

/** One key for every spelling that a disk which ignores case opens as one name. That is more than lower case:
 *  the macOS disk also reads `ſ` as `s`, `ß` as `ss`, `ς` as `σ` and `ﬁ` as `fi`, which upper-casing brings
 *  together. Lower-casing first unites `ẞ` with `ß`. */
export function foldCase(name: string): string {
    // eslint-disable-next-line no-control-regex
    if (/^[\x00-\x7f]*$/.test(name)) return name.toLowerCase()
    // `ı` upper-cases to `I`, though every disk keeps it apart from `i`
    const folded = name.normalize('NFD').replace(/[^ı]+/g, s => s.toLowerCase().toUpperCase().toLowerCase())
    // `toLowerCase` picks between `ς` and `σ` by what follows, so the same letters could end up two ways
    return folded.replaceAll('ς', 'σ').normalize('NFC')
}

/** A name as the disk compares it: Unicode composed, and its case folded when the disk ignores case. Some disks
 *  fold less than {@link foldCase}, which hides more there. A change to a rule also asks {@link areApart}. */
export function makeNameFold(ignoresCase: boolean): NameFold {
    return ignoresCase ? foldCase : name => name.normalize('NFC')
}

/** The name with the case of its plain letters swapped, or null when it has none. Another letter may have no
 *  other case that the disk opens (`ı`), which says nothing about the disk. */
function swapped(name: string): string | null {
    const out = name.replace(/[a-z]/gi, c => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()))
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

const segments = (path: string): string[] => path.split('/').filter(s => s !== '' && s !== '.')

/** Unicode form and the case of plain letters, which every disk that ignores case reads as one. */
const plainly = (path: string): string => path.normalize('NFC').replace(/[A-Z]/g, c => c.toLowerCase())

type Entry = { dev: number; ino: number } | null
const entryAt = (path: string): Entry => lstatSync(path, { throwIfNoEntry: false }) ?? null

/** Whether {@link foldCase} holds `a` and `b` for one path, as far as the shorter one goes. */
export function meet(a: string, b: string): boolean {
    const [x, y] = [segments(a), segments(b)]
    const n = Math.min(x.length, y.length)
    return foldCase(x.slice(0, n).join('/')) === foldCase(y.slice(0, n).join('/'))
}

/**
 * Whether two paths that {@link foldCase} holds for one, as far as the shorter one goes, are two on the disk of
 * `root`. Windows, ExFAT and HFS+ keep `Maße` and `Masse` as two folders, and to take them for one when a rule is
 * replaced, cleared or moved would drop the rule of the other. The disk tells while one of them is there. With
 * neither there, such as after a move, they count as one.
 */
export function areApart(root: string, a: string, b: string, at: (path: string) => Entry = entryAt): boolean {
    const [x, y] = [segments(a), segments(b)]
    for (let n = 1; n <= Math.min(x.length, y.length); n++) {
        const [p, q] = [x.slice(0, n).join('/'), y.slice(0, n).join('/')]
        if (foldCase(p) !== foldCase(q)) return false
        if (plainly(p) === plainly(q)) continue
        const [one, other] = [at(join(root, p)), at(join(root, q))]
        if (one === null && other === null) return false
        if (one === null || other === null || one.dev !== other.dev || one.ino !== other.ino) return true
    }
    return false
}

/** The fold that joins two rule keys into one when the disk is not asked. It is upper and lower case only: two keys
 *  left for one folder still hide it by the stricter one, while one key for two folders loses a rule. */
export function joiningFold(fold: NameFold): NameFold {
    return fold === foldCase ? name => name.normalize('NFC').toLowerCase() : fold
}

/** Whether the rule keys `a` and `b`, without a trailing slash, name one folder of the vault at `root`. With neither
 *  folder there, only names that differ in upper and lower case do. */
export function isSameFolder(root: string, a: string, b: string): boolean {
    const fold = nameFoldFor(root)
    if (fold(a) !== fold(b) || areApart(root, a, b)) return false
    const joined = joiningFold(fold)
    return joined(a) === joined(b) || entryAt(join(root, a)) !== null
}
