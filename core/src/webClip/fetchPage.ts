// Downloads one public web page, or one picture on it, refusing addresses on this machine or the
// local network.
import { lookup as dnsLookup } from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import { isIP } from 'node:net'
import type { Readable } from 'node:stream'
import zlib from 'node:zlib'
import { AppError } from '../error'
import { isPublicAddress } from './publicAddress'

export type FetchedPage = {
    html: string
    /** The address after redirects. */
    url: string
}

export type FetchedImage = {
    bytes: Buffer
    /** The picture's media type, such as `image/png`. */
    type: string
}

/** What one download accepts: the Accept header, the media types whose body is read, and the
 *  largest body. `refuseDeclared` refuses a Content-Length over it before any of the body is read. */
export type Want = {
    accept: string
    reads: (type: string) => boolean
    maxBytes: number
    tooBig: string
    refuseDeclared?: boolean
}

export type Resolved = { address: string; family: number }

/** Seams for tests: the name lookup, and the address predicate (tests let a local server through). */
export const fetchPageDeps: {
    resolve: (host: string) => Promise<Resolved[]>
    isPublic: (ip: string) => boolean
} = {
    resolve: async host => (await dnsLookup(host, { all: true })).map(a => ({ address: a.address, family: a.family })),
    isPublic: isPublicAddress,
}

/** The largest page that is downloaded, in bytes of HTML. */
export const MAX_PAGE_BYTES = 20 * 1024 * 1024

const MAX_REDIRECTS = 5
const TOTAL_MS = 20_000
const USER_AGENT =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
/** The largest picture that is downloaded, in bytes. */
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024
/** Pictures a note keeps. SVG is left out: it can carry script. */
export const IMAGE_TYPES: Record<string, string> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'image/avif': 'avif',
    'image/bmp': 'bmp',
}

const PAGE: Want = {
    accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
    reads: type => isPageType(type),
    maxBytes: MAX_PAGE_BYTES,
    tooBig: 'that page is too big to save.',
}
const IMAGE: Want = {
    accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8',
    reads: type => type in IMAGE_TYPES,
    maxBytes: MAX_IMAGE_BYTES,
    tooBig: 'that picture is too big to save.',
}

const PERSON_HINT = ' it may show the page only to a person in a browser.'

const NOT_FOUND = 'that site could not be found. check the link and your internet connection.'

const privateError = () =>
    new AppError('CLIP_PRIVATE_ADDRESS', 'that address is on this machine or your network, so it was not fetched.', 403)
const failed = (why: string) => new AppError('CLIP_FETCH_FAILED', why, 502)

function parseTarget(input: string): URL {
    const text = input.trim()
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`
    let url: URL
    try {
        url = new URL(withScheme)
    } catch {
        throw new AppError('CLIP_BAD_URL', 'that is not a web address.', 400)
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        throw new AppError('CLIP_BAD_URL', 'only http and https addresses can be saved.', 400)
    }
    if (url.username || url.password) {
        throw new AppError('CLIP_BAD_URL', 'addresses with a username or password cannot be saved.', 400)
    }
    return url
}

/** Resolves a name, refusing it when ANY of its addresses is not public; the connection then uses
 *  exactly the addresses returned here. */
async function checkedLookup(host: string): Promise<Resolved[]> {
    let found: Resolved[]
    try {
        found = await fetchPageDeps.resolve(host)
    } catch {
        throw failed(NOT_FOUND)
    }
    if (found.length === 0) throw failed(NOT_FOUND)
    if (!found.every(a => fetchPageDeps.isPublic(a.address))) throw privateError()
    return found
}

/** The `lookup` hook of an http(s) request: the connection uses exactly the addresses `check`
 *  returns, so the address that was judged is the address that is reached. `check` throws to refuse
 *  a name. Not called for a literal IP, which the caller judges itself. */
export function pinnedLookup(check: (host: string) => Promise<Resolved[]>, refused: (err: unknown) => void) {
    return ((name: string, options: { all?: boolean }, cb: (...args: unknown[]) => void) => {
        check(name).then(
            list => {
                if (options && options.all) cb(null, list)
                else cb(null, list[0].address, list[0].family)
            },
            err => {
                refused(err)
                cb(err)
            },
        )
    }) as never
}

type Hop = { status: number; headers: http.IncomingHttpHeaders; body: Buffer }

function requestOnce(url: URL, signal: AbortSignal, want: Want, referer?: string): Promise<Hop> {
    return new Promise((resolve, reject) => {
        const host = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname
        if (isIP(host) && !fetchPageDeps.isPublic(host)) return reject(privateError())
        const lib = url.protocol === 'https:' ? https : http
        let lookupError: unknown = null
        const req = lib.request(
            {
                protocol: url.protocol,
                hostname: host,
                port: url.port || undefined,
                path: `${url.pathname}${url.search}`,
                method: 'GET',
                agent: false,
                headers: {
                    'User-Agent': USER_AGENT,
                    Accept: want.accept,
                    'Accept-Language': 'en-US,en;q=0.8',
                    'Accept-Encoding': 'gzip, deflate, br',
                    ...(referer ? { Referer: referer } : {}),
                },
                // Not called for a literal IP, which was judged above.
                lookup: pinnedLookup(checkedLookup, err => (lookupError = err)),
                signal,
            },
            res => {
                const status = res.statusCode ?? 0
                const encoding = String(res.headers['content-encoding'] ?? '')
                    .trim()
                    .toLowerCase()
                const isRedirect = status >= 300 && status < 400
                const type = String(res.headers['content-type'] ?? '')
                    .split(';')[0]
                    .trim()
                    .toLowerCase()
                const declared = Number(res.headers['content-length'])
                if (want.refuseDeclared && !isRedirect && status < 400 && declared > want.maxBytes) {
                    res.destroy()
                    return reject(new AppError('CLIP_TOO_BIG', want.tooBig, 413))
                }
                // Only a page's body is read; a redirect or an error status is judged from its headers.
                if (isRedirect || status >= 400 || !want.reads(type)) {
                    res.destroy()
                    return resolve({ status, headers: res.headers, body: Buffer.alloc(0) })
                }
                let decoder: NodeJS.ReadWriteStream | null = null
                if (encoding === 'gzip' || encoding === 'x-gzip') decoder = zlib.createGunzip()
                else if (encoding === 'deflate') decoder = zlib.createInflate()
                else if (encoding === 'br') decoder = zlib.createBrotliDecompress()
                else if (encoding && encoding !== 'identity') {
                    res.destroy()
                    return reject(failed('that site sent a page in a format that cannot be read.'))
                }
                const chunks: Buffer[] = []
                let size = 0
                const source: Readable = (decoder as Readable | null) ?? res
                let stopped = false
                const stop = (err: unknown) => {
                    if (stopped) return
                    stopped = true
                    reject(err)
                    res.destroy()
                    ;(decoder as unknown as Readable | null)?.destroy()
                }
                if (decoder) {
                    res.on('error', stop)
                    res.pipe(decoder as NodeJS.WritableStream)
                    decoder.on('error', () => stop(failed('that page could not be decoded.')))
                }
                source.on('data', (chunk: Buffer) => {
                    size += chunk.length
                    if (size > want.maxBytes) {
                        stop(new AppError('CLIP_TOO_BIG', want.tooBig, 413))
                        return
                    }
                    chunks.push(chunk)
                })
                source.on('end', () => resolve({ status, headers: res.headers, body: Buffer.concat(chunks) }))
                source.on('error', () => stop(failed('the download stopped before the page arrived.')))
                res.on('aborted', () => stop(failed('the download stopped before the page arrived.')))
            },
        )
        req.on('error', err => {
            if (lookupError instanceof AppError) return reject(lookupError)
            if (signal.aborted) return reject(failed('that site took too long to answer.'))
            reject(err instanceof AppError ? err : failed('that site could not be reached.'))
        })
        req.end()
    })
}

function isPageType(type: string): boolean {
    return type === 'text/html' || type === 'application/xhtml+xml'
}

function typeName(type: string): string {
    if (!type) return 'a file of unknown type'
    const [major, minor = ''] = type.split('/')
    if (major === 'application') return `a ${minor.replace(/^x-/, '').replace(/\+.*$/, '') || 'file'}`
    if (type === 'text/plain') return 'a plain text file'
    if (major === 'image') return 'an image'
    return `a ${major === 'text' ? minor : major}`
}

function decodeBody(body: Buffer, contentType: string): string {
    const label = (s: string | undefined) => {
        if (!s) return null
        try {
            return new TextDecoder(s.trim().replace(/^["']|["']$/g, '')).encoding
        } catch {
            return null
        }
    }
    let charset = label(/charset\s*=\s*([^\s;]+)/i.exec(contentType)?.[1])
    if (!charset) {
        const head = body.subarray(0, 4096).toString('latin1')
        const meta =
            /<meta[^>]+charset\s*=\s*["']?\s*([\w:.-]+)/i.exec(head)?.[1] ??
            /<meta[^>]+http-equiv\s*=\s*["']?content-type["']?[^>]*content\s*=\s*["'][^"']*charset=([\w:.-]+)/i.exec(
                head,
            )?.[1]
        charset = label(meta)
    }
    return new TextDecoder(charset ?? 'utf-8').decode(body)
}

/** Requests `input`, following redirects, each one checked before it connects. Returns the final
 *  answer with a 2xx status. */
export async function follow(
    input: string,
    want: Want,
    referer?: string,
    outer?: AbortSignal,
): Promise<{ res: Hop; url: URL }> {
    let url = parseTarget(input)
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(), TOTAL_MS)
    const stop = () => abort.abort()
    outer?.addEventListener('abort', stop)
    if (outer?.aborted) abort.abort()
    try {
        for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
            const res = await requestOnce(url, abort.signal, want, referer)
            if (res.status >= 300 && res.status < 400) {
                const location = res.headers.location
                if (!location) throw failed(`the site answered with status ${res.status} and no place to go.`)
                let next: URL
                try {
                    next = parseTarget(new URL(location, url).href)
                } catch (err) {
                    if (err instanceof AppError) throw err
                    throw failed('the site sent us to an address that cannot be read.')
                }
                url = next
                continue
            }
            if (res.status >= 400 || res.status < 200) {
                const extra = [401, 403, 429].includes(res.status) ? PERSON_HINT : ''
                throw failed(`the site answered with status ${res.status}.${extra}`)
            }
            return { res, url }
        }
        throw failed('the site sent us around in circles.')
    } finally {
        clearTimeout(timer)
        outer?.removeEventListener('abort', stop)
    }
}

export const mediaType = (res: Hop) =>
    String(res.headers['content-type'] ?? '')
        .split(';')[0]
        .trim()
        .toLowerCase()

/** Throws AppError: `CLIP_BAD_URL` (400), `CLIP_PRIVATE_ADDRESS` (403), `CLIP_NOT_A_PAGE` (415),
 *  `CLIP_TOO_BIG` (413), `CLIP_FETCH_FAILED` (502). */
export async function fetchPage(input: string): Promise<FetchedPage> {
    const { res, url } = await follow(input, PAGE)
    const type = mediaType(res)
    if (!isPageType(type)) {
        throw new AppError('CLIP_NOT_A_PAGE', `that link is ${typeName(type)}, not a web page.`, 415)
    }
    return { html: decodeBody(res.body, String(res.headers['content-type'] ?? '')), url: url.href }
}

/** One picture from a saved page, with the same address checks as the page. `referer` is the
 *  page's address: some sites send a picture only to their own pages. Throws as `fetchPage`, and
 *  `CLIP_NOT_AN_IMAGE` (415) for anything but a picture a note keeps. */
export async function fetchImage(
    input: string,
    referer?: string,
    limits: { maxBytes?: number; signal?: AbortSignal } = {},
): Promise<FetchedImage> {
    const want = limits.maxBytes === undefined ? IMAGE : { ...IMAGE, maxBytes: Math.min(MAX_IMAGE_BYTES, limits.maxBytes) }
    const { res } = await follow(input, want, referer, limits.signal)
    const type = mediaType(res)
    if (!(type in IMAGE_TYPES)) {
        throw new AppError('CLIP_NOT_AN_IMAGE', `that link is ${typeName(type)}, not a picture.`, 415)
    }
    return { bytes: res.body, type }
}
