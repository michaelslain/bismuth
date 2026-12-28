// The tags and the coloured label the Mac's Finder keeps beside a file, for a copy that is written by its contents
// and not made by the system, which would bring them along. Only these two: what else the system notes there tells of
// the old file alone, such as the encoding of its text.
import { createRequire } from 'node:module'

const TAGS = 'com.apple.metadata:_kMDItemUserTags'
const FINDER_INFO = 'com.apple.FinderInfo'
/** The label in the two bytes of flags in the Finder's record, of which the rest belongs to the old file. */
const FLAGS_AT = 8
const LABEL_BITS = 0x000e

/** What the system keeps beside a file, by name. */
export type FinderTags = [name: string, value: Uint8Array][]

// by its whole path: a bare name is also looked for in the folder the command runs in, which may be the vault
const load = () =>
    (createRequire(import.meta.url)('bun:ffi') as typeof import('bun:ffi')).dlopen('/usr/lib/libSystem.B.dylib', {
        fgetxattr: { args: ['int', 'cstring', 'ptr', 'usize', 'u32', 'int'], returns: 'i64' },
        fsetxattr: { args: ['int', 'cstring', 'ptr', 'usize', 'u32', 'int'], returns: 'int' },
    }).symbols
let loaded: ReturnType<typeof load> | null | undefined

function system(): ReturnType<typeof load> | null {
    if (loaded !== undefined) return loaded
    try {
        loaded = process.platform === 'darwin' ? load() : null
    } catch {
        loaded = null
    }
    return loaded
}

const nameOf = (name: string) => Buffer.from(`${name}\0`)

function valueOf(fd: number, name: string): Uint8Array | null {
    const size = Number(system()!.fgetxattr(fd, nameOf(name), null, 0, 0, 0))
    if (size <= 0) return null
    const value = new Uint8Array(size)
    return Number(system()!.fgetxattr(fd, nameOf(name), value, size, 0, 0)) === size ? value : null
}

/** The tags and the label of the open file `fd`; none anywhere but on a Mac. */
export function readFinderTags(fd: number): FinderTags {
    if (!system()) return []
    const tags = valueOf(fd, TAGS)
    const info = valueOf(fd, FINDER_INFO)
    const label = info && info.length > FLAGS_AT + 1 ? info[FLAGS_AT + 1]! & LABEL_BITS : 0
    const labelled = new Uint8Array(32)
    labelled[FLAGS_AT + 1] = label
    return [...(tags ? [[TAGS, tags] as FinderTags[0]] : []), ...(label ? [[FINDER_INFO, labelled] as FinderTags[0]] : [])]
}

/** Gives the open file `fd` the tags of another, on a disk that keeps them. */
export function writeFinderTags(fd: number, tags: FinderTags): void {
    for (const [name, value] of tags) system()?.fsetxattr(fd, nameOf(name), value, value.length, 0, 0)
}
