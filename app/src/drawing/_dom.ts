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
export const disk = { failWrites: false, renamed: new Map<string, string>() }
export const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

const api = await import('../api')
const serverVersion = await import('../serverVersion')
api.setTransport({
    getText: async (url: string) => {
        reads.push(url)
        return files.get(new URL(url, 'http://x').searchParams.get('path') ?? '') ?? ''
    },
    getJson: async () => ({ themes: [] }),
    put: async (_: string, body: { path: string; contents: string }) => {
        files.set(body.path, body.contents)
        return new Response('{}')
    },
    writeFileChecked: async (path: string, contents: string, baseText: string) => {
        if (disk.failWrites) throw new Error('disk full')
        const current = files.get(path) ?? ''
        // the real server says where a file renamed outside the app went
        const movedTo = current === '' ? disk.renamed.get(path) : undefined
        if (current !== baseText || movedTo !== undefined) return { conflict: true as const, current, movedTo }
        files.set(path, contents)
        return { conflict: false as const }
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
