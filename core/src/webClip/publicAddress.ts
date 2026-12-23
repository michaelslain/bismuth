// Says whether an IP address is a public one. Pure: no lookups, no I/O.
import { isIP } from 'node:net'

type V4Range = [base: number, bits: number]

const BLOCKED_V4: V4Range[] = [
    [0x00000000, 8], // this network, unspecified
    [0x0a000000, 8], // private
    [0x64400000, 10], // carrier NAT
    [0x7f000000, 8], // loopback
    [0xa9fe0000, 16], // link-local
    [0xac100000, 12], // private
    [0xc0000000, 24], // IETF protocol assignments
    [0xc0000200, 24], // documentation
    [0xc0586300, 24], // 6to4 relay anycast
    [0xc0a80000, 16], // private
    [0xc6120000, 15], // benchmarking
    [0xc6336400, 24], // documentation
    [0xcb007100, 24], // documentation
    [0xe0000000, 4], // multicast
    [0xf0000000, 4], // reserved, broadcast
]

function parseV4(ip: string): number | null {
    const parts = ip.split('.')
    if (parts.length !== 4) return null
    let n = 0
    for (const p of parts) {
        if (!/^\d{1,3}$/.test(p)) return null
        const v = Number(p)
        if (v > 255) return null
        n = n * 256 + v
    }
    return n
}

function v4IsPublic(n: number): boolean {
    for (const [base, bits] of BLOCKED_V4) {
        const size = 2 ** (32 - bits)
        if (n >= base && n < base + size) return false
    }
    return true
}

/** Eight 16-bit groups, or null when the text is not an IPv6 address. */
export function parseV6(ip: string): number[] | null {
    let text = ip
    const zone = text.indexOf('%')
    if (zone >= 0) text = text.slice(0, zone)
    const dotted = text.lastIndexOf('.')
    if (dotted >= 0) {
        const colon = text.lastIndexOf(':')
        const v4 = parseV4(text.slice(colon + 1))
        if (v4 === null) return null
        text = `${text.slice(0, colon + 1)}${(v4 >>> 16).toString(16)}:${(v4 & 0xffff).toString(16)}`
    }
    const halves = text.split('::')
    if (halves.length > 2) return null
    const toGroups = (s: string): number[] | null => {
        if (s === '') return []
        const out: number[] = []
        for (const g of s.split(':')) {
            if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null
            out.push(parseInt(g, 16))
        }
        return out
    }
    const head = toGroups(halves[0])
    const tail = halves.length === 2 ? toGroups(halves[1]) : []
    if (!head || !tail) return null
    if (halves.length === 1) return head.length === 8 ? head : null
    const fill = 8 - head.length - tail.length
    if (fill < 1) return null
    return [...head, ...new Array<number>(fill).fill(0), ...tail]
}

function v6IsPublic(g: number[]): boolean {
    const innerV4 = (hi: number, lo: number) => v4IsPublic(hi * 65536 + lo)
    const firstFiveZero = g.slice(0, 5).every(x => x === 0)
    // ::/96 compatible (also :: and ::1), ::ffff:0:0/96 mapped
    if (firstFiveZero && (g[5] === 0 || g[5] === 0xffff)) return innerV4(g[6], g[7])
    // 64:ff9b::/96 NAT64 carries an IPv4 address; 64:ff9b:1::/48 is local-use
    if (g[0] === 0x64 && g[1] === 0xff9b) {
        if (g.slice(2, 6).every(x => x === 0)) return innerV4(g[6], g[7])
        return false
    }
    // 2002::/16 6to4 carries an IPv4 address in the next 32 bits
    if (g[0] === 0x2002) return innerV4(g[1], g[2])
    // only 2000::/3 is global unicast
    if ((g[0] & 0xe000) !== 0x2000) return false
    if (g[0] === 0x2001) {
        if (g[1] < 0x200) return false // 2001::/23 protocol assignments, Teredo, benchmarking
        if (g[1] === 0xdb8) return false // documentation
    }
    if (g[0] === 0x3fff && g[1] < 0x1000) return false // 3fff::/20 documentation
    return true
}

/** True only for an address on the public internet. Anything unparseable is false. */
export function isPublicAddress(ip: string): boolean {
    let text = ip.trim()
    if (text.startsWith('[') && text.endsWith(']')) text = text.slice(1, -1)
    if (isIP(text) === 4) {
        const n = parseV4(text)
        return n !== null && v4IsPublic(n)
    }
    const groups = parseV6(text)
    return groups !== null && v6IsPublic(groups)
}
