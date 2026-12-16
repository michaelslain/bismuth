// POST /render/pdf: an HTML page to PDF in the app's own headless Chrome (render/renderPdf.ts), for
// `bismuth render pdf` from a chat's sandboxed shell, where Chrome cannot start. The body carries the
// page and the files it loads, which the caller read itself; the reply is `{ pdf }`, the PDF in base64.
import { renderHtmlToPdf, MAX_RENDER_BYTES } from '../render/renderPdf'
import { error, ok, type Handler, type RouteContext } from './context'

/** Renders run one after another, so a caller cannot start Chromes faster than they finish. */
let queue: Promise<unknown> = Promise.resolve()
function oneAtATime<T>(work: () => Promise<T>): Promise<T> {
    const next = queue.then(work, work)
    queue = next.catch(() => {})
    return next
}

export default function renderRoutes(_ctx: RouteContext): Record<string, Handler> {
    return {
        'POST /render/pdf': async req => {
            // The size is known before the body is read, or the body is not read at all.
            const declared = req.headers.get('content-length')
            if (declared === null) return error('render/pdf needs a content-length', 411)
            const length = Number(declared)
            // Base64 assets are a third larger than their bytes.
            if (!Number.isFinite(length) || length > (MAX_RENDER_BYTES * 4) / 3 + 1024 * 1024)
                return error('the page and its files are over 64 MB', 413)
            const body = (await req.json().catch(() => null)) as {
                html?: unknown
                assets?: unknown
            } | null
            if (!body || typeof body.html !== 'string')
                return error('render/pdf needs an html string', 400)
            const assets: Record<string, Uint8Array> = {}
            if (body.assets !== undefined) {
                if (typeof body.assets !== 'object' || body.assets === null || Array.isArray(body.assets))
                    return error('assets must map a relative path to base64 bytes', 400)
                for (const [rel, data] of Object.entries(body.assets)) {
                    if (typeof data !== 'string')
                        return error('assets must map a relative path to base64 bytes', 400)
                    assets[rel] = new Uint8Array(Buffer.from(data, 'base64'))
                }
            }
            const html = body.html
            const pdf = await oneAtATime(() => renderHtmlToPdf(html, assets))
            return ok({ pdf: Buffer.from(pdf).toString('base64') })
        },
    }
}
