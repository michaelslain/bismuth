// A request from a chat's sandboxed shell to the app. The sandbox lets the shell reach the network
// only through its own HTTP proxy, which skips loopback addresses when asked plainly, so the request
// is written in absolute form to the proxy itself; the proxy lets through only the app's own port.
import { request } from 'node:http'

/** The sandbox's HTTP proxy, or undefined outside one. */
export function sandboxProxy(): URL | undefined {
    const raw = process.env.HTTP_PROXY ?? process.env.http_proxy
    if (!raw) return undefined
    try {
        const url = new URL(raw)
        return url.protocol === 'http:' ? url : undefined
    } catch {
        return undefined
    }
}

/** `method url` through `proxy`, answered as a fetch Response. Rejects on a connection error, and
 *  with a `TimeoutError` once `timeoutMs` passes. */
export function proxiedFetch(
    proxy: URL,
    url: string,
    init: { method: string; headers: Record<string, string>; body?: string; timeoutMs?: number },
): Promise<Response> {
    const target = new URL(url)
    const headers: Record<string, string> = { ...init.headers, host: target.host }
    if (proxy.username || proxy.password) {
        const user = decodeURIComponent(proxy.username)
        const pass = decodeURIComponent(proxy.password)
        headers['proxy-authorization'] = `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`
    }
    if (init.body !== undefined) headers['content-length'] = String(Buffer.byteLength(init.body))
    return new Promise((resolve, reject) => {
        const req = request(
            {
                host: proxy.hostname,
                port: Number(proxy.port || 80),
                method: init.method,
                path: target.href,
                headers,
            },
            res => {
                const chunks: Buffer[] = []
                res.on('data', c => chunks.push(c as Buffer))
                res.on('end', () => {
                    const status = res.statusCode ?? 502
                    try {
                        resolve(
                            // A Response for these statuses may carry no body; one outside
                            // 200-599 cannot be built at all, and rejects.
                            new Response([101, 204, 205, 304].includes(status) ? null : Buffer.concat(chunks), {
                                status,
                                headers: Object.entries(res.headers).flatMap(([k, v]) =>
                                    v === undefined ? [] : [[k, Array.isArray(v) ? v.join(', ') : v]],
                                ) as [string, string][],
                            }),
                        )
                    } catch (e) {
                        reject(e)
                    }
                })
                res.on('error', reject)
            },
        )
        req.on('error', reject)
        if (init.timeoutMs !== undefined)
            req.setTimeout(init.timeoutMs, () => {
                const e = new Error('timed out')
                e.name = 'TimeoutError'
                req.destroy(e)
            })
        if (init.body !== undefined) req.write(init.body)
        req.end()
    })
}
