// core/src/render/renderPdf.ts — an HTML page to PDF in headless Chrome, for `bismuth render pdf`
// (cli/src/commands/render.ts) and POST /render/pdf.
//
// The page is the caller's, and its caller may be an agent whose shell the sandbox confines, so the
// page reaches nothing the caller could not reach itself. The page itself is served at ASSET_BASE,
// and every request it makes is paused (CDP Fetch) and answered here:
//
//   - an address at ASSET_BASE is answered from `assets`, the files the caller read and sent beside
//     the page (the page's relative addresses resolve there);
//   - an https GET whose host names only public addresses is fetched here, from the address that was
//     checked, so a name cannot answer "public" to the check and "local" to the fetch (a stylesheet,
//     script or font from a CDN);
//   - anything else (this machine, the local network, file:, plain http) is refused.
//
// Every answer carries PAGE_POLICY, a Content-Security-Policy that keeps the page to the kinds of
// request above: no frames, workers, sockets or fetches beyond the page's own files, which CDP Fetch
// would not see. Chrome runs with new windows blocked, every connection of its own sent to a proxy
// that is not there (preconnects), and no WebRTC, for the same reason: everything the page loads is
// answered here, so Chrome itself never needs the network.
//
// The remote files of one render share its MAX_RENDER_BYTES, at most REMOTE_AT_ONCE load at a time,
// and those still loading are cut off when the render ends.
//
// Pages print at the size their own `@page` rule asks for, with their backgrounds, like Chrome's
// own `--print-to-pdf`.
import { lookup as dnsLookup } from 'node:dns/promises'
import { request as httpsRequest } from 'node:https'
import { launchChrome, type Cdp } from './chromeSession'
import { isPublicAddress } from '../webClip/publicAddress'
import { AppError } from '../error'

/** The made-up origin the page is served at. `.invalid` never resolves. */
export const ASSET_BASE = 'https://page.bismuth.invalid/'

/** The most a page and its assets may weigh, in bytes, together. */
export const MAX_RENDER_BYTES = 64 * 1024 * 1024

/** The most web files one render fetches at the same time. */
const REMOTE_AT_ONCE = 6

const LOAD_MS = 30_000
const FONTS_MS = 10_000
const PRINT_MS = 60_000
const REMOTE_MS = 20_000

/** What the page may load, sent with every answer. */
export const PAGE_POLICY = [
    "default-src 'none'",
    "script-src 'self' https: 'unsafe-inline' 'unsafe-eval'",
    "style-src 'self' https: 'unsafe-inline'",
    "img-src 'self' https: data: blob:",
    "font-src 'self' https: data:",
    "media-src 'self' https: data: blob:",
    "connect-src 'self'",
    "frame-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "base-uri 'self'",
].join('; ')

/** Seams for tests: the name lookup and the address predicate. */
export const renderPdfDeps = {
    resolve: async (host: string): Promise<string[]> =>
        (await dnsLookup(host, { all: true })).map(a => a.address),
    isPublic: isPublicAddress,
}

/** The asset path an ASSET_BASE address names: '' for the page itself, undefined when malformed. */
export function assetPath(url: string): string | undefined {
    try {
        return decodeURIComponent(new URL(url).pathname.slice(1))
    } catch {
        return undefined
    }
}

export type RequestDecision =
    | { asset: Uint8Array; rel: string }
    | { remote: URL; address: string }
    | 'refuse'

/** What the page may load: the page or an asset the caller sent, a public https address (with the
 *  address it was checked at), or nothing. */
export async function decideRequest(
    url: string,
    method: string,
    page: string,
    assets: Map<string, Uint8Array>,
): Promise<RequestDecision> {
    if (method !== 'GET') return 'refuse'
    if (url.startsWith(ASSET_BASE)) {
        const rel = assetPath(url)
        if (rel === undefined) return 'refuse'
        if (rel === '') return { asset: new TextEncoder().encode(page), rel: '' }
        const asset = assets.get(rel)
        return asset ? { asset, rel } : 'refuse'
    }
    let parsed: URL
    try {
        parsed = new URL(url)
    } catch {
        return 'refuse'
    }
    if (parsed.protocol !== 'https:') return 'refuse'
    const host = parsed.hostname.replace(/^\[|\]$/g, '')
    try {
        const addresses = await renderPdfDeps.resolve(host)
        return addresses.length > 0 && addresses.every(a => renderPdfDeps.isPublic(a))
            ? { remote: parsed, address: addresses[0]! }
            : 'refuse'
    } catch {
        return 'refuse'
    }
}

const MIME: Record<string, string> = {
    css: 'text/css',
    js: 'text/javascript',
    mjs: 'text/javascript',
    json: 'application/json',
    svg: 'image/svg+xml',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    woff: 'font/woff',
    woff2: 'font/woff2',
    ttf: 'font/ttf',
    otf: 'font/otf',
    html: 'text/html',
}

function mimeOf(rel: string): string {
    if (rel === '') return 'text/html; charset=utf-8'
    return MIME[rel.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream'
}

type Answer = { status: number; headers: { name: string; value: string }[]; body: Buffer }

/** What one render's web fetches share: the bytes left, a turn to fetch, and the end of the render. */
class RemoteBudget {
    private waiting: (() => void)[] = []
    private running = 0
    readonly ended = new AbortController()
    constructor(public bytesLeft: number) {}
    async turn(): Promise<() => void> {
        if (this.running >= REMOTE_AT_ONCE) await new Promise<void>(r => this.waiting.push(r))
        this.running++
        return () => {
            this.running--
            this.waiting.shift()?.()
        }
    }
}

/** Response headers a fetched file keeps; the rest (cookies, framing, encodings) are dropped. */
const KEPT_HEADERS = new Set(['content-type', 'location', 'access-control-allow-origin', 'cache-control'])

/** GET `url` from `address`, the address its host was checked at; the certificate is still checked
 *  against the host's name. */
function fetchPinned(url: URL, address: string, budget: RemoteBudget): Promise<Answer> {
    return new Promise((resolve, reject) => {
        const literal = /^\[|^\d+\.\d+\.\d+\.\d+$/.test(url.hostname)
        const req = httpsRequest(
            {
                host: address,
                // An address literal is checked against the certificate's IP names, with no SNI.
                ...(literal ? {} : { servername: url.hostname }),
                signal: budget.ended.signal,
                port: Number(url.port || 443),
                method: 'GET',
                path: url.pathname + url.search,
                headers: { host: url.host, 'accept-encoding': 'identity', 'user-agent': 'bismuth-render-pdf' },
            },
            res => {
                // Asked for none; bytes in an encoding the page would not decode are refused.
                const encoding = res.headers['content-encoding']
                if (encoding && encoding !== 'identity') {
                    req.destroy(new Error('encoded'))
                    return
                }
                const chunks: Buffer[] = []
                res.on('data', (c: Buffer) => {
                    budget.bytesLeft -= c.byteLength
                    if (budget.bytesLeft < 0) req.destroy(new Error('too large'))
                    else chunks.push(c)
                })
                res.on('end', () =>
                    resolve({
                        status: res.statusCode ?? 502,
                        headers: Object.entries(res.headers).flatMap(([name, v]) =>
                            KEPT_HEADERS.has(name) && v !== undefined
                                ? [{ name, value: Array.isArray(v) ? v.join(', ') : v }]
                                : [],
                        ),
                        body: Buffer.concat(chunks),
                    }),
                )
                res.on('error', reject)
            },
        )
        const deadline = setTimeout(() => req.destroy(new Error('timed out')), REMOTE_MS)
        req.on('close', () => clearTimeout(deadline))
        req.on('error', reject)
        req.end()
    })
}

/** The answer to one paused request, or undefined to refuse it. */
async function answer(
    url: string,
    method: string,
    page: string,
    assets: Map<string, Uint8Array>,
    budget: RemoteBudget,
): Promise<Answer | undefined> {
    const d = await decideRequest(url, method, page, assets)
    if (d === 'refuse') return undefined
    if ('asset' in d)
        return {
            status: 200,
            headers: [
                { name: 'content-type', value: mimeOf(d.rel) },
                { name: 'access-control-allow-origin', value: '*' },
            ],
            body: Buffer.from(d.asset),
        }
    const done = await budget.turn()
    try {
        if (budget.ended.signal.aborted) return undefined
        return await fetchPinned(d.remote, d.address, budget)
    } finally {
        done()
    }
}

/** Answer every paused request until the returned function is called. */
function guardRequests(
    ws: WebSocket,
    cdp: Cdp,
    page: string,
    assets: Map<string, Uint8Array>,
    budget: RemoteBudget,
): () => void {
    const onMessage = (e: MessageEvent) => {
        let m: { method?: string; params?: { requestId: string; request: { url: string; method: string } } }
        try {
            m = JSON.parse(String(e.data))
        } catch {
            return
        }
        if (m.method !== 'Fetch.requestPaused' || !m.params) return
        const { requestId, request } = m.params
        const refuse = () => cdp('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' })
        void answer(request.url, request.method, page, assets, budget)
            .then(r =>
                r
                    ? cdp('Fetch.fulfillRequest', {
                          requestId,
                          responseCode: r.status,
                          responseHeaders: [...r.headers, { name: 'content-security-policy', value: PAGE_POLICY }],
                          body: r.body.toString('base64'),
                      })
                    : refuse(),
            )
            // A request left paused would hold the page's load until the timeout.
            .catch(() => refuse().catch(() => {}))
    }
    ws.addEventListener('message', onMessage)
    return () => {
        ws.removeEventListener('message', onMessage)
        budget.ended.abort()
    }
}

const NO_WEBRTC = `for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'RTCIceTransport'])
    try { Object.defineProperty(window, name, { value: undefined, writable: false, configurable: false }) } catch {}`

function within<T>(ms: number, what: Promise<T>, onTimeout: () => Error): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    return Promise.race([
        what,
        new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(onTimeout()), ms)
        }),
    ]).finally(() => clearTimeout(timer))
}

/** Render `html`, with `assets` (path relative to the page → bytes) as the files it may load, to PDF. */
export async function renderHtmlToPdf(
    html: string,
    assets: Record<string, Uint8Array> = {},
): Promise<Uint8Array> {
    let total = Buffer.byteLength(html)
    for (const bytes of Object.values(assets)) total += bytes.byteLength
    if (total > MAX_RENDER_BYTES)
        throw new AppError('RENDER_TOO_LARGE', 'the page and its files are over 64 MB', 413)
    const session = await launchChrome({
        label: 'render-pdf',
        width: 816,
        height: 1056,
        flags: [
            '--block-new-web-contents',
            '--proxy-server=socks5://127.0.0.1:1',
            '--proxy-bypass-list=<-loopback>',
        ],
    })
    const budget = new RemoteBudget(MAX_RENDER_BYTES - total)
    const stop = guardRequests(session.ws, session.page, html, new Map(Object.entries(assets)), budget)
    try {
        await session.page('Fetch.enable', { patterns: [{ urlPattern: '*' }] })
        await session.page('Page.enable')
        // Chrome sends WebRTC's datagrams to a TURN server the page names despite the policy flag,
        // so the page gets no WebRTC at all (it never needs it to print).
        await session.page('Page.addScriptToEvaluateOnNewDocument', { source: NO_WEBRTC })
        const loaded = new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => {
                session.ws.removeEventListener('message', onLoad)
                reject(new AppError('RENDER_TIMEOUT', 'the page did not finish loading in 30 seconds', 504))
            }, LOAD_MS)
            const onLoad = (e: MessageEvent) => {
                if (!String(e.data).includes('"Page.loadEventFired"')) return
                clearTimeout(timer)
                session.ws.removeEventListener('message', onLoad)
                resolve()
            }
            session.ws.addEventListener('message', onLoad)
        })
        await session.page('Page.navigate', { url: ASSET_BASE })
        await loaded
        // Web fonts load after the load event; print once they have, or after FONTS_MS.
        await within(
            FONTS_MS,
            session.page('Runtime.evaluate', { expression: 'document.fonts.ready.then(() => true)', awaitPromise: true }),
            () => new Error('fonts'),
        ).catch(() => {})
        const { data } = await within(
            PRINT_MS,
            session.page('Page.printToPDF', { printBackground: true, preferCSSPageSize: true }),
            () => new AppError('RENDER_TIMEOUT', 'the page did not print in 60 seconds', 504),
        )
        return new Uint8Array(Buffer.from(data as string, 'base64'))
    } finally {
        stop()
        session.close()
    }
}
