// The mobile Transport: instead of HTTP to a Bun server, it calls the in-process
// backend (core/src/localBackend) directly. The mobile entrypoint constructs a
// LocalBackend (pointed at the on-device vault, via tauri-plugin-fs FileAccess)
// and `setTransport(inProcessTransport(backend))` swaps it in for HTTP at boot —
// no api call site changes.
import type { Transport } from '../api'
import type { LocalBackend } from '../../../core/src/localBackend'
import { epubEntry } from '../../../core/src/epub'

/** How many open books keep their bytes (a few MB each) for `epubResourceUrl`. */
const EPUB_CACHE_BOOKS = 2

/** Wrap a result as a `Response` so `api.post/put` callers (which expect a
 *  Response — a web standard available in WKWebView) keep working unchanged. */
function asResponse(data: unknown): Response {
    if (typeof data === 'string') return new Response(data)
    return new Response(JSON.stringify(data), {
        headers: { 'Content-Type': 'application/json' },
    })
}

export function inProcessTransport(backend: LocalBackend): Transport {
    // A chapter's `<img src>` is read synchronously, but the book's bytes come from an async read.
    // Reading a book's table of contents (`/epub/info`, always the reader's first call) loads its
    // bytes here; `epubResourceUrl` then cuts the image out and hands back a blob: URL.
    const books = new Map<string, Uint8Array>()
    const urls = new Map<string, string>()
    const loadBook = async (path: string) => {
        const bytes = (await backend.dispatch('GET', `/epub/bytes?path=${encodeURIComponent(path)}`)) as Uint8Array
        books.delete(path)
        books.set(path, bytes)
        while (books.size > EPUB_CACHE_BOOKS) {
            const oldest = books.keys().next().value as string
            books.delete(oldest)
            for (const [k, u] of urls)
                if (k.startsWith(`${oldest}\0`)) {
                    URL.revokeObjectURL(u)
                    urls.delete(k)
                }
        }
    }
    return {
        getJson: async <T>(path: string) => {
            if (path.startsWith('/epub/info?')) {
                const book = new URLSearchParams(path.slice(path.indexOf('?') + 1)).get('path')
                const [info] = await Promise.all([
                    backend.dispatch('GET', path),
                    book ? loadBook(book) : Promise.resolve(),
                ])
                return info as T
            }
            return (await backend.dispatch('GET', path)) as T
        },
        epubResourceUrl: (path: string, entry: string) => {
            const key = `${path}\0${entry}`
            const known = urls.get(key)
            if (known) return known
            const bytes = books.get(path)
            const found = bytes ? epubEntry(bytes, entry) : null
            // Only an image is served, as on the HTTP route.
            if (!found || !found.mime.startsWith('image/')) return ''
            const url = URL.createObjectURL(new Blob([new Uint8Array(found.bytes)], { type: found.mime }))
            urls.set(key, url)
            return url
        },
        getText: (path: string) =>
            backend.dispatch('GET', path) as Promise<string>,
        post: (path: string, body: unknown) =>
            backend.dispatch('POST', path, body).then(asResponse),
        put: (path: string, body: unknown) =>
            backend.dispatch('PUT', path, body).then(asResponse),
        postJson: <T>(path: string, body: unknown) =>
            backend.dispatch('POST', path, body) as Promise<T>,
        // Same optimistic-concurrency contract as the HTTP transport (#46), implemented client-side
        // since the in-process backend has no HTTP status codes to 409 with: read-compare-write
        // against the SAME dispatch("GET"/"PUT", "/file", ...) primitives above. There's a small
        // read-then-write TOCTOU window (not atomic against `writeNote` the way the server's check
        // is), acceptable for this single-process, single-tab mobile backend — unlike the desktop
        // HTTP server, there's no concurrent external writer racing the SAME vault via a second process.
        writeFileChecked: async (
            path: string,
            contents: string,
            baseText: string,
        ) => {
            const current = (await backend.dispatch(
                'GET',
                `/file?path=${encodeURIComponent(path)}`,
            )) as string
            if (current !== baseText)
                return { conflict: true as const, current }
            await backend.dispatch('PUT', '/file', { path, contents })
            return { conflict: false as const }
        },
        // Binary asset upload + URL resolution go through tauri-plugin-fs / convertFileSrc
        // on device; not wired in this increment (documented follow-up).
        uploadAsset: async () => {
            throw new Error(
                'uploadAsset is not supported by the in-process backend yet',
            )
        },
        fetchAsset: async () => {
            throw new Error(
                'fetchAsset is not supported by the in-process backend yet',
            )
        },
        // HEIC transcoding + scratch staging both need a real backend process (sips / the wasm
        // decoder / a writable scratch dir). Same "documented follow-up" status as uploadAsset —
        // iPad has no Finder to drag out of, so neither path is reachable there today.
        convertHeic: async () => {
            throw new Error(
                'convertHeic is not supported by the in-process backend yet',
            )
        },
        stageTmpFile: async () => {
            throw new Error(
                'stageTmpFile is not supported by the in-process backend yet',
            )
        },
        assetUrl: (target: string) => target,
        // No SSE on mobile — the mobile entry subscribes to backend.subscribe() directly
        // and the api.version() poll (existing resilience path) covers change detection.
        // eventsUrl returns an unusable value on purpose; EventSource is not used on mobile.
        eventsUrl: () => '',
        base: () => 'inprocess://local',
    }
}
