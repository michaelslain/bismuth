// app/src/drawing/_dom.ts
// A happy-dom page over an in-memory disk, for the ink cases run by _runCases.ts.
import { GlobalWindow } from 'happy-dom'

const win = new GlobalWindow({ url: 'http://localhost/' }) as unknown as Record<string, unknown>
const g = globalThis as Record<string, unknown>
for (const key of Object.getOwnPropertyNames(win)) {
    // Bun has events of its own, which a happy-dom element refuses
    if (key in g && !key.endsWith('Event') && key !== 'EventTarget') continue
    try {
        g[key] = win[key]
    } catch {
        // a read-only global: the cases do not need it
    }
}
g.window = win
g.document = (win as { document: unknown }).document
// happy-dom has no canvas
const noop: unknown = new Proxy(() => noop, { get: (_, k) => (k === Symbol.toPrimitive ? () => 0 : noop) })
;(win.HTMLCanvasElement as { prototype: { getContext: () => unknown } }).prototype.getContext = () => noop

export const files = new Map<string, string>()
/** Every text read asked of the server, as its URL. */
export const reads: string[] = []
/** Which file is at a path, apart from its name, as core's `X-Bismuth-File`. */
const ids = new Map<string, string>()
let made = 0
const idOf = (path: string): string | undefined => {
    if (files.has(path) && !ids.has(path)) ids.set(path, `file-${++made}`)
    return files.has(path) ? ids.get(path) : undefined
}
/** A write replaces the file, and core knows the new one is the old one. */
const became = new Map<string, string>()
const nowId = (id: string): string => (became.has(id) ? nowId(became.get(id)!) : id)
const written = (path: string, contents: string) => {
    const old = idOf(path)
    files.set(path, contents)
    ids.delete(path)
    if (old) became.set(old, idOf(path)!)
    disk.writes++
    setTimeout(() => changed(path), 5) // every window hears of it, the writer too
}
/** In Finder: `from` is renamed to `to` and another file, holding `text`, takes its old name. */
export const swap = (from: string, to: string, text: string) => {
    ids.set(to, idOf(from)!)
    ids.delete(from)
    files.set(to, files.get(from)!)
    files.set(from, text)
}
/** Another program replaces the file at `path` with a new one of the same name. */
export const replace = (path: string, text: string) => {
    ids.delete(path)
    files.set(path, text)
}
export const disk = { writes: 0, failReads: false, failWrites: false, renamed: new Map<string, string>(), hold: undefined as Promise<void> | undefined, holdReads: undefined as Promise<void> | undefined }
export const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

const api = await import('../api')
const { keepOrigin } = await import('../fileOrigin')
const serverVersion = await import('../serverVersion')
api.setTransport({
    getText: async (url: string) => {
        reads.push(url)
        await disk.holdReads
        if (disk.failReads) throw new Error('offline')
        const path = new URL(url, 'http://x').searchParams.get('path') ?? ''
        keepOrigin(path, files.get(path) ?? '', idOf(path))
        return files.get(path) ?? ''
    },
    getJson: async () => ({ themes: [] }),
    put: async (_: string, body: { path: string; contents: string }) => {
        await disk.hold
        if (disk.failWrites) throw new Error('disk full')
        files.set(body.path, body.contents)
        return new Response('{}')
    },
    writeFileChecked: async (path: string, contents: string, baseText: string, opts?: { from?: string }) => {
        await disk.hold
        if (disk.failWrites) throw new Error('disk full')
        const current = files.get(path) ?? ''
        // the real server says where a file renamed outside the app went
        const from = opts?.from && nowId(opts.from)
        const movedTo =
            (current === '' ? disk.renamed.get(path) : undefined) ??
            (from && idOf(path) !== from ? [...files.keys()].find(p => idOf(p) === from) : undefined)
        if (current !== baseText || movedTo !== undefined) return { conflict: true as const, current, movedTo, file: idOf(path) }
        written(path, contents)
        keepOrigin(path, contents, idOf(path))
        return { conflict: false as const, file: idOf(path) }
    },
    assetUrl: (p: string) => p,
    eventsUrl: () => 'http://localhost/events',
    base: () => 'http://localhost',
} as unknown as import('../api').Transport)

let version = 0
let source: { onmessage: ((e: { data: string }) => void) | null } | undefined
serverVersion.start({
    eventSourceFactory: () => (source = { onmessage: null, close() {} } as never) as never,
    fetchVersion: async () => ({ version }),
    setIntervalFn: () => 0 as never,
    clearIntervalFn: () => {},
    setTimeoutFn: () => 0 as never,
    clearTimeoutFn: () => {},
})
/** The server reports `paths` changed. */
export const changed = (...paths: string[]) => source?.onmessage?.({ data: JSON.stringify({ version: ++version, paths }) })
