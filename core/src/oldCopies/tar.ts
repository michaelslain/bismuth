// Reading a tar and making it anew without some of its files, with every other byte as it was. The doctor's backups are
// made by the tar of the system, GNU's or BSD's, whose options to delete from one differ.

const BLOCK = 512
export type TarEntry = {
    /** The path as the tar names it, without a slash at the end. */
    path: string
    /** What a hard link leads to. */
    linksTo?: string
    isFolder: boolean
    size: number
    /** Where its text begins. */
    data: number
    /** When the file was last changed, in seconds. */
    at: number
    /** Its blocks, with those before them that say more of it. */
    from: number
    to: number
}

const td = new TextDecoder()
const cut = (b: Uint8Array) => td.decode(b.subarray(0, b.indexOf(0) === -1 ? b.length : b.indexOf(0)))

function numberIn(b: Uint8Array): number {
    // a number too big for its place has its first bit set and is in base 256
    if (b[0]! & 0x80) return b.subarray(1).reduce((n, x) => n * 256 + x, b[0]! & 0x7f)
    return parseInt(cut(b).trim() || '0', 8)
}

function pax(b: Uint8Array): Record<string, string> {
    const out: Record<string, string> = {}
    for (let i = 0; i < b.length; ) {
        const space = b.indexOf(32, i)
        const length = Number(td.decode(b.subarray(i, space)))
        if (space === -1 || !(length > 0)) break
        const line = td.decode(b.subarray(space + 1, i + length - 1))
        out[line.slice(0, line.indexOf('='))] = line.slice(line.indexOf('=') + 1)
        i += length
    }
    return out
}

/** Every file, folder and link in `tar`. Throws on what is no whole tar. */
export function entriesOf(tar: Uint8Array): TarEntry[] {
    const out: TarEntry[] = []
    let from = 0
    let more: Record<string, string> = {}
    for (let i = 0; i < tar.length; ) {
        const h = tar.subarray(i, i + BLOCK)
        if (h.length === BLOCK && h.every(b => b === 0)) break
        const sum = h.reduce((n, b, at) => n + (at >= 148 && at < 156 ? 32 : b), 0)
        if (h.length < BLOCK || sum !== numberIn(h.subarray(148, 156))) throw new Error('not a tar')
        const type = String.fromCharCode(h[156]!)
        const size = Number(more.size ?? numberIn(h.subarray(124, 136)))
        const body = i + BLOCK
        const next = body + Math.ceil(size / BLOCK) * BLOCK
        if (next > tar.length) throw new Error('the tar is cut off')
        const data = tar.subarray(body, body + size)
        i = next
        if (type === 'x') more = { ...more, ...pax(data) }
        else if (type === 'L') more.path = cut(data)
        else if (type === 'K') more.linkpath = cut(data)
        else if (type === 'g') from = i
        else {
            const isUstar = td.decode(h.subarray(257, 263)) === 'ustar\0'
            const prefix = isUstar ? cut(h.subarray(345, 500)) : ''
            const name = more.path ?? (prefix ? `${prefix}/` : '') + cut(h.subarray(0, 100))
            out.push({
                path: name.replace(/^(\.?\/)+/, '').replace(/\/+$/, ''),
                ...(type === '1' && { linksTo: (more.linkpath ?? cut(h.subarray(157, 257))).replace(/^(\.?\/)+/, '') }),
                isFolder: type === '5',
                size,
                data: body,
                at: Math.floor(Number(more.mtime ?? numberIn(h.subarray(136, 148)))),
                from,
                to: i,
            })
            from = i
            more = {}
        }
    }
    return out
}

/** Whether this file is one that macOS puts beside another for its attributes, and the name of the other. */
export const attributesOf = (path: string): string | undefined => {
    const name = path.slice(path.lastIndexOf('/') + 1)
    return name.startsWith('._') ? path.slice(0, path.length - name.length) + name.slice(2) : undefined
}

/** `tar` without the entries for which `isGone`. Throws where one that stays is a link to one that goes. */
export function without(tar: Uint8Array, entries: TarEntry[], isGone: (e: TarEntry) => boolean): Uint8Array {
    const gone = new Set(entries.filter(isGone))
    const names = new Set(Array.from(gone, e => e.path))
    if (entries.some(e => !gone.has(e) && e.linksTo !== undefined && names.has(e.linksTo))) throw new Error('another file in the tar is a link to it')
    const parts: Uint8Array[] = []
    let i = 0
    for (const e of entries)
        if (gone.has(e)) {
            parts.push(tar.subarray(i, e.from))
            i = e.to
        }
    parts.push(tar.subarray(i))
    return Buffer.concat(parts)
}
