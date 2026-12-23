// core/src/mods/modFetch.ts: the network proxy behind a mod's `bismuth.fetch`. The request goes out
// from core, so the mod sees any http(s) host on the network or the internet, but never this machine
// itself: loopback, link-local and this machine's own interface addresses are refused on every port,
// after DNS, on every redirect hop, and the connection goes to the address that was judged (fetchPage's
// `pinnedLookup`). Every request also carries MOD_FETCH_HEADER, which core refuses
// (`server.ts`), so a Bismuth core is out of reach whatever address leads to it. Desktop only: the
// in-process mobile backend has no server to make the request from.
import { lookup } from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import { isIP } from 'node:net'
import { networkInterfaces } from 'node:os'
import { pipeline, type Readable } from 'node:stream'
import zlib from 'node:zlib'
import { AppError } from '../error'
import { pinnedLookup, type Resolved } from '../webClip/fetchPage'
import { parseV6 } from '../webClip/publicAddress'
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
    /** Test seam: the name lookup. */
    resolve?: (host: string) => Promise<Resolved[]>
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

/** True for loopback, unspecified and link-local addresses (v4 or v6), where this machine answers. */
export function isLocalAddress(addr: string): boolean {
    const a = unmapV4(addr)
    if (isIP(a) === 4) {
        const [x, y] = a.split('.').map(Number)
        return x === 127 || x === 0 || (x === 169 && y === 254)
    }
    const n = parseV6(a)
    if (!n) return false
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

const bareHost = (url: URL) => url.hostname.replace(/^\[|\]$/g, '')

const isLocalName = (host: string) => /(^|\.)localhost\.?$/i.test(host)

/** The addresses of `host`, refused when any of them is this machine. */
async function addressesNotThisMachine(host: string, port: number, opts: ModFetchOptions): Promise<Resolved[]> {
    let found: Resolved[]
    if (isLocalName(host)) found = [{ address: '127.0.0.1', family: 4 }]
    else if (isIP(host)) found = [{ address: host, family: isIP(host) }]
    else {
        try {
            found = opts.resolve ? await opts.resolve(host) : await lookup(host, { all: true, verbatim: true })
        } catch (e) {
            throw new AppError('EFETCH', `the request failed: ${(e as Error)?.message ?? e}`, 502)
        }
        if (!found.length) throw new AppError('EFETCH', 'the request failed: the name has no address', 502)
    }
    const own = ownAddresses()
    for (const { address } of found) {
        const a = unmapV4(address.replace(/%.*$/, ''))
        const local = isLocalAddress(a)
        if (local && opts.allowLoopbackPorts?.includes(port) && a.startsWith('127.')) continue
        if (local || own.has(a))
            throw new AppError('EACCES', 'a mod cannot fetch from this machine', 403)
    }
    return found
}

/** The mod's headers with MOD_FETCH_HEADER set last, so no spelling of it in the mod's own survives. */
function outgoingHeaders(fromMod: Record<string, string> | undefined): Headers {
    const h = new Headers(fromMod)
    h.set(MOD_FETCH_HEADER, '1')
    return h
}

/** One request, no redirect following. The host is judged before a literal address or a localhost
 *  name connects, and inside the connection's own lookup for every other name. */
async function send(
    url: URL,
    method: string,
    modHeaders: Headers,
    body: string | undefined,
    signal: AbortSignal,
    opts: ModFetchOptions,
): Promise<http.IncomingMessage> {
    const host = bareHost(url)
    const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80))
    if (isIP(host) || isLocalName(host)) await addressesNotThisMachine(host, port, opts)
    const headers: Record<string, string> = {
        accept: '*/*',
        'accept-encoding': 'gzip, deflate, br',
        'user-agent': `Bun/${Bun.version}`,
        ...Object.fromEntries(modHeaders),
    }
    const sent = method === 'GET' || method === 'HEAD' ? undefined : body
    if (sent !== undefined) {
        headers['content-type'] ??= 'text/plain;charset=UTF-8'
        headers['content-length'] = String(Buffer.byteLength(sent))
    }
    return new Promise((resolve, reject) => {
        let refusal: unknown = null
        const req = (url.protocol === 'https:' ? https : http).request(
            {
                protocol: url.protocol,
                hostname: host,
                port: url.port || undefined,
                path: `${url.pathname}${url.search}`,
                auth: url.username
                    ? `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`
                    : undefined,
                method,
                agent: false,
                headers,
                lookup: pinnedLookup(name => addressesNotThisMachine(name, port, opts), err => (refusal = err)),
                signal,
            },
            resolve,
        )
        req.on('error', err => reject(refusal ?? err))
        req.end(sent)
    })
}

/** The response body, decompressed by its content-encoding. */
function decoded(res: http.IncomingMessage, method: string): Readable {
    const encoding = String(res.headers['content-encoding'] ?? '').trim().toLowerCase()
    if (method === 'HEAD' || res.statusCode === 204 || res.statusCode === 304) return res
    const decoder =
        encoding === 'gzip' || encoding === 'x-gzip'
            ? zlib.createGunzip()
            : encoding === 'deflate'
              ? zlib.createInflate()
              : encoding === 'br'
                ? zlib.createBrotliDecompress()
                : null
    // errors reach the reader through the decoder
    return decoder ? pipeline(res, decoder, () => {}) : res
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
    const headers0 = outgoingHeaders(req.headers)
    const signal = AbortSignal.timeout(opts.timeoutMs ?? MOD_HANG_MS)
    try {
        let res: http.IncomingMessage
        for (let hop = 0; ; hop++) {
            res = await send(url, method, headers0, body, signal, opts)
            const status = res.statusCode ?? 0
            const loc = res.headers.location
            if (status < 300 || status >= 400 || !loc) break
            res.destroy()
            if (hop >= MAX_HOPS) throw new AppError('EFETCH', 'too many redirects', 502)
            url = new URL(loc, url)
            if (url.protocol !== 'http:' && url.protocol !== 'https:')
                throw new AppError('EINVAL', 'only http and https urls can be fetched', 400)
            if (status === 303 || ((status === 301 || status === 302) && method === 'POST')) {
                method = 'GET'
                body = undefined
            }
        }
        const headers: Record<string, string> = {}
        for (const [k, v] of Object.entries(res.headers))
            if (v !== undefined) headers[k] = Array.isArray(v) ? v.join(', ') : v
        const chunks: Uint8Array[] = []
        let size = 0
        for await (const chunk of decoded(res, method)) {
            size += (chunk as Buffer).byteLength
            if (size > MOD_FETCH_MAX_BYTES) {
                res.destroy()
                throw new AppError('EFETCH', 'the response is larger than 5 MB', 502)
            }
            chunks.push(chunk as Buffer)
        }
        signal.throwIfAborted()
        const text = new TextDecoder().decode(Buffer.concat(chunks))
        return { status: res.statusCode ?? 0, headers, text }
    } catch (e) {
        if (e instanceof AppError) throw e
        if (signal.aborted) throw new AppError('ETIMEDOUT', 'the request took too long', 504)
        throw new AppError('EFETCH', `the request failed: ${(e as Error)?.message ?? e}`, 502)
    }
}
