// core/src/mods/modFetch.ts: the network proxy behind a mod's `bismuth.fetch`. The request goes out
// from core, so the mod sees any http(s) host on the network or the internet, but never this machine
// itself: loopback, link-local and this machine's own interface addresses are refused on every port,
// after DNS, on every redirect hop. Every request also carries MOD_FETCH_HEADER, which core refuses
// (`server.ts`), so a Bismuth core is out of reach whatever address leads to it. Desktop only: the
// in-process mobile backend has no server to make the request from.
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { networkInterfaces } from 'node:os'
import { AppError } from '../error'
import { getMod } from './modStore'
import { MOD_HANG_MS, type ModFetchRequest, type ModFetchResponse } from './types'

/** Largest response body a mod may read (bytes). */
export const MOD_FETCH_MAX_BYTES = 5 * 1024 * 1024
const MAX_HOPS = 5

/** Set on every request a mod makes; core answers 403 to any request that carries it. */
export const MOD_FETCH_HEADER = 'x-bismuth-mod-fetch'

export type ModFetchOptions = {
    /** Test seam: the request timeout in ms (default MOD_HANG_MS). */
    timeoutMs?: number
    /** Test seam: loopback ports a test's own upstream server listens on, let through. */
    allowLoopbackPorts?: readonly number[]
}

/** `::ffff:a.b.c.d` and `::ffff:hhhh:hhhh` as the IPv4 address they map; anything else lowercased. */
function unmapV4(addr: string): string {
    const a = addr.toLowerCase()
    const dotted = /^(?:0{0,4}:){0,5}ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a)
    if (dotted) return dotted[1]
    const hex = /^(?:0{0,4}:){0,5}ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(a)
    if (hex) {
        const hi = parseInt(hex[1], 16)
        const lo = parseInt(hex[2], 16)
        return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`
    }
    return a
}

/** An IPv6 address as its eight 16-bit groups. */
function expandV6(a: string): number[] {
    const [head, tail] = a.includes('::') ? a.split('::') : [a, undefined]
    const left = head ? head.split(':') : []
    const right = tail ? tail.split(':') : []
    const fill = tail === undefined ? [] : Array(8 - left.length - right.length).fill('0')
    return [...left, ...fill, ...right].map(g => parseInt(g, 16))
}

/** True for loopback, unspecified and link-local addresses (v4 or v6), where this machine answers. */
export function isLocalAddress(addr: string): boolean {
    const a = unmapV4(addr)
    if (isIP(a) === 4) {
        const [x, y] = a.split('.').map(Number)
        return x === 127 || x === 0 || (x === 169 && y === 254)
    }
    if (isIP(a) !== 6) return false
    const n = expandV6(a)
    if (n.slice(0, 7).every(g => g === 0) && (n[7] === 0 || n[7] === 1)) return true
    return (n[0] & 0xffc0) === 0xfe80
}

/** This machine's own interface addresses (its LAN and VPN addresses as well as loopback). */
function ownAddresses(): Set<string> {
    const out = new Set<string>()
    for (const list of Object.values(networkInterfaces()))
        for (const i of list ?? []) out.add(unmapV4(i.address.replace(/%.*$/, '')))
    return out
}

/** Refuses a url whose host is, or resolves to, this machine. */
async function assertNotThisMachine(url: URL, opts: ModFetchOptions) {
    const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
    const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80))
    let addrs: string[]
    if (host === 'localhost' || host.endsWith('.localhost')) addrs = ['127.0.0.1']
    else if (isIP(host)) addrs = [host]
    else {
        try {
            addrs = (await lookup(host, { all: true, verbatim: true })).map(r => r.address)
        } catch (e) {
            throw new AppError('EFETCH', `the request failed: ${(e as Error)?.message ?? e}`, 502)
        }
    }
    const own = ownAddresses()
    for (const raw of addrs) {
        const a = unmapV4(raw.replace(/%.*$/, ''))
        const local = isLocalAddress(a)
        if (local && opts.allowLoopbackPorts?.includes(port) && a.startsWith('127.')) continue
        if (local || own.has(a))
            throw new AppError('EACCES', 'a mod cannot fetch from this machine', 403)
    }
}

/** The mod's headers with MOD_FETCH_HEADER set last, so no spelling of it in the mod's own survives. */
function outgoingHeaders(fromMod: Record<string, string> | undefined): Headers {
    const h = new Headers(fromMod)
    h.set(MOD_FETCH_HEADER, '1')
    return h
}

export async function modFetch(
    vault: string,
    req: ModFetchRequest,
    opts: ModFetchOptions = {},
): Promise<ModFetchResponse> {
    const mod = await getMod(vault, req.id)
    if (!mod || mod.state !== 'on' || !mod.permissions.includes('network'))
        throw new AppError('EACCES', 'this mod is not allowed to use the network', 403)
    let url: URL
    try {
        url = new URL(req.url)
    } catch {
        throw new AppError('EINVAL', 'url is not valid', 400)
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:')
        throw new AppError('EINVAL', 'only http and https urls can be fetched', 400)
    if (req.method !== undefined && typeof req.method !== 'string')
        throw new AppError('EINVAL', 'method must be a string', 400)
    if (req.headers !== undefined) {
        const h = req.headers as unknown
        if (
            typeof h !== 'object' ||
            h === null ||
            Array.isArray(h) ||
            Object.values(h).some(v => typeof v !== 'string')
        )
            throw new AppError('EINVAL', 'headers must map names to strings', 400)
    }
    let method = (req.method ?? 'GET').toUpperCase()
    let body: string | undefined = req.body
    await assertNotThisMachine(url, opts)
    const headers0 = outgoingHeaders(req.headers)
    const signal = AbortSignal.timeout(opts.timeoutMs ?? MOD_HANG_MS)
    try {
        let res: Response
        for (let hop = 0; ; hop++) {
            res = await fetch(url, {
                method,
                headers: headers0,
                body: method === 'GET' || method === 'HEAD' ? undefined : body,
                signal,
                redirect: 'manual',
            })
            const loc = res.headers.get('location')
            if (res.status < 300 || res.status >= 400 || !loc) break
            if (hop >= MAX_HOPS) throw new AppError('EFETCH', 'too many redirects', 502)
            await res.body?.cancel()
            url = new URL(loc, url)
            if (url.protocol !== 'http:' && url.protocol !== 'https:')
                throw new AppError('EINVAL', 'only http and https urls can be fetched', 400)
            await assertNotThisMachine(url, opts)
            if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
                method = 'GET'
                body = undefined
            }
        }
        const headers: Record<string, string> = {}
        res.headers.forEach((v, k) => (headers[k] = v))
        const chunks: Uint8Array[] = []
        let size = 0
        if (res.body) {
            const reader = res.body.getReader()
            for (;;) {
                const { done, value } = await reader.read()
                if (done) break
                size += value.byteLength
                if (size > MOD_FETCH_MAX_BYTES) {
                    await reader.cancel()
                    throw new AppError('EFETCH', 'the response is larger than 5 MB', 502)
                }
                chunks.push(value)
            }
        }
        const text = new TextDecoder().decode(Buffer.concat(chunks))
        return { status: res.status, headers, text }
    } catch (e) {
        if (e instanceof AppError) throw e
        const name = (e as Error)?.name
        if (name === 'TimeoutError' || name === 'AbortError')
            throw new AppError('ETIMEDOUT', 'the request took too long', 504)
        throw new AppError('EFETCH', `the request failed: ${(e as Error)?.message ?? e}`, 502)
    }
}
