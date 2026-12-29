// core/src/ownName.ts
// The place of a file by the name it was asked for. A file can have several names (hard links), and macOS tells its place
// by the name that any process looked it up by last.
import { lstatSync, readdirSync, readlinkSync, realpathSync, type BigIntStats } from 'node:fs'
import { basename, dirname, join, parse, relative, sep } from 'node:path'
import { isSamePlace } from './samePlace'

/** What is at `path` itself, undefined also when that cannot be told. */
function entryAt(path: string): BigIntStats | undefined {
    try {
        return lstatSync(path, { bigint: true, throwIfNoEntry: false })
    } catch {
        return undefined
    }
}

/** `path`, which holds no link, by its own name, given the real place `real` that the system told. macOS tells the
 *  place of a file that has several names (hard links) by the name that any process looked it up by last, so the answer
 *  can be a file in another folder, and another one at the next look. The folder has one name only, and lists the
 *  spelling of the file. `real` stays where the folder does not show it. */
export function byOwnName(path: string, real: string): string {
    const file = entryAt(path)
    if (!file?.isFile() || file.nlink < 2n) return real
    const [folder, name] = [asSpelled(dirname(path)), basename(path)]
    const own = join(folder, name)
    if (real === own) return real
    try {
        const names = readdirSync(folder)
        const spelled = names.includes(name) ? name : names.find(n => isSamePlace(join(folder, n), own))
        return spelled === undefined ? real : join(folder, spelled)
    } catch {
        return real
    }
}

/** `path`, which holds no link, as the disk spells it, whether or not all of it is there. */
export function asSpelled(path: string): string {
    try {
        return byOwnName(path, realpathSync.native(path))
    } catch {
        const above = dirname(path)
        return above === path ? path : join(asSpelled(above), relative(above, path))
    }
}

/** As many links as a system follows at the most. */
const MAX_LINKS = 64

/** Where the link at `path` leads, or undefined for anything else. Throws for a place whose name is no text in UTF-8. */
function linkAt(path: string): string | undefined {
    let bytes: Buffer
    try {
        bytes = readlinkSync(path, { encoding: 'buffer' })
    } catch {
        return undefined
    }
    const to = bytes.toString()
    if (!Buffer.from(to).equals(bytes)) throw new Error('a name on the way is no text')
    return to.replaceAll('/', sep)
}

/** `path` with every link on it followed, one name at a time as the system does: `..` is the folder above the place that the
 *  name before it leads to, which `join` and Bun's own `realpathSync` take to be the folder that the name is in. */
function follow(path: string): string {
    let at = parse(path).root
    let names = path.slice(at.length).split(sep)
    let links = 0
    while (names.length > 0) {
        const [name, ...rest] = names as [string, ...string[]]
        names = rest
        if (name === '' || name === '.') continue
        if (name === '..') {
            at = dirname(at)
            continue
        }
        const next = join(at, name)
        const to = linkAt(next)
        if (to === undefined) {
            at = next
            continue
        }
        if (++links > MAX_LINKS) throw new Error('too many links')
        const { root } = parse(to)
        if (root) at = root
        names = [...to.slice(root.length).split(sep), ...rest]
    }
    return at
}

/** The place that `path` leads to, links followed, given the place `real` that the system told: the same one but for a file
 *  with several names, which is told by the name that `path` leads to. */
export function ownPlace(path: string, real: string): string {
    const file = entryAt(real)
    // the other name may be gone again by now
    if (file && (!file.isFile() || file.nlink < 2n)) return real
    try {
        const own = follow(path)
        const found = entryAt(own)
        const isSame = found?.isFile() && (!file || (found.dev === file.dev && found.ino === file.ino))
        return isSame ? asSpelled(own) : real
    } catch {
        return real
    }
}
