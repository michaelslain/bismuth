// app/src/editor/_editorHarness.ts
//
// Mounts the real `Editor` component (Editor.tsx) under `bun test`, over a happy-dom document and an
// in-memory backend, so the save, reload and recovery paths run end to end: typing goes through
// CodeMirror's own transactions, saves through `api` and the transport, and a change from outside
// arrives through the same `serverVersion` stream the app listens to.
//
//   const h = await mountEditor({ path: 'a.md', files: { 'a.md': 'hello' } })
//   h.type(' world')                 // an edit in the buffer, as typing makes it
//   await h.until(() => h.backend.files.get('a.md') === 'hello world')
//   h.dispose()
//
// `h.backend` is the disk: `files`, a `writes` log, `hold()` to keep writes in flight, `failWrites()`
// to make them throw, and `change(path, text)` for a writer outside the editor. `h.echo(path)` is the
// watcher's notice that a path changed, delivered the way the server delivers it.
//
// Everything that imports `solid-js` is imported after the runtime is installed (see
// _solidTestRuntime.ts), which is why this module holds no static import of app code.

import { installSolidRuntime } from './_solidTestRuntime'
import type { EditorView } from '@codemirror/view'
import type { GlobalWindow } from 'happy-dom'
import type { Settings } from '../settings'

export interface WriteRecord {
    path: string
    contents: string
    /** The `baseText` a checked write carried; absent for a plain write. */
    baseText?: string
}

export interface FakeBackend {
    /** The vault's files by path. */
    files: Map<string, string>
    /** Every write that reached disk, in order. */
    writes: WriteRecord[]
    /** The keep-alive requests a closing page sent; none of them lands. */
    keepalives: { url: string; body: unknown }[]
    /** Paths read through `GET /file`, in order. */
    reads: string[]
    /** Routes asked for through `getJson`, in order. */
    gets: string[]
    /** Writes that have reached the backend and not landed yet. */
    writing(): number
    /** Keep every write from here on in flight until the returned `release()` runs. */
    hold(): { release(): void; fail(error: Error): void }
    /** Make every write from here on throw (`null` restores them). */
    failWrites(error: Error | null): void
    /** A writer outside the editor changed `path`: the file changes and the watcher reports it. */
    change(path: string, text: string): void
    /** Move a file on disk and report both paths, as a rename does. */
    rename(from: string, to: string): void
    /** In Finder: `from` is renamed to `to` and another file, holding `text`, takes its old name. Nothing is
     *  reported yet (`h.echo` does that). */
    swap(from: string, to: string, text: string): void
}

export interface EditorHarness {
    backend: FakeBackend
    /** The mounted note's EditorView. Throws until the editor has built its view. */
    view(): EditorView
    /** The buffer's text. */
    text(): string
    /** Append `insert` at the end of the buffer as typing does. */
    type(insert: string): void
    /** Show another note (the tab's path changes while the Editor stays mounted). */
    setPath(path: string | null): void
    /** An `editor.*` setting as it stands now. */
    editorSetting<K extends keyof Settings['editor']>(key: K): Settings['editor'][K]
    /** Change an `editor.*` setting. */
    setEditorSetting<K extends keyof Settings['editor']>(key: K, value: Settings['editor'][K]): void
    /** Tell the editor the watcher saw `paths` change. */
    echo(...paths: string[]): void
    /** Fire a window event (`beforeunload`, `pagehide`) the way the shell does. */
    windowEvent(type: string): void
    /** The window hides (a tab switch, a minimise): `visibilitychange` with `visibilityState` hidden. */
    hidePage(): void
    /** Number of times the host's `onSaved` ran. */
    saved(): number
    /** The toasts raised so far. */
    toasts(): string[]
    /** Resolve once `cond()` holds; reject with `what` after `ms`. */
    until(cond: () => boolean, what?: string, ms?: number): Promise<void>
    /** Let queued microtasks and 0 ms timers run. */
    settle(): Promise<void>
    dispose(): void
}

export interface MountOptions {
    path: string
    /** The vault's files; `path` is created empty when it is not among them. */
    files?: Record<string, string>
    /** The text handed to the Editor as `initialText`; leave it out to mount an editor that loads its own. */
    initialText?: string
    /** Mount the note as a page that is only shown. */
    readOnly?: boolean
    /** Settings to apply before the editor mounts. */
    editor?: Partial<Settings['editor']>
}

/** The version of the last change delivered. It outlives a mount, as the server's does: the
 *  `serverVersion` signal keeps the last change, and a new editor ignores a version it has seen. */
let version = 0

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

/** The happy-dom window every harness shares. Created once: a document per mount would split the
 *  listeners the app registers on `window` and `document`. */
let dom: { window: GlobalWindow; installed: string[]; customEvent: unknown } | undefined

async function installDom(): Promise<void> {
    if (dom) return
    const { GlobalWindow } = await import('happy-dom')
    const win = new GlobalWindow({ url: 'http://localhost/' })
    const installed: string[] = []
    const g = globalThis as Record<string, unknown>
    const w = win as unknown as Record<string, unknown>
    // `window` and `document` are always the happy-dom ones; the rest only fill what Bun lacks, so
    // Bun's own timers, `fetch` and `Response` stay.
    for (const key of Object.getOwnPropertyNames(win)) {
        if (key === 'window' || key === 'document' || key === 'self' || key === 'globalThis') continue
        if (key in g) continue
        try {
            g[key] = w[key]
            installed.push(key)
        } catch {
            // a read-only global: the app does not need it
        }
    }
    for (const key of ['window', 'self']) {
        installed.push(key)
        g[key] = win
    }
    installed.push('document')
    g.document = win.document
    // the window dispatches only its own events, and Bun has a `CustomEvent` too
    dom = { window: win, installed, customEvent: g.CustomEvent }
    g.CustomEvent = w.CustomEvent
}

/** Remove what `installDom` added, for the file's `afterAll`. */
export function removeDom(): void {
    if (!dom) return
    const g = globalThis as Record<string, unknown>
    for (const key of dom.installed) delete g[key]
    g.CustomEvent = dom.customEvent
    dom = undefined
}

class FakeEventSource {
    onopen: (() => void) | null = null
    onmessage: ((e: { data: string }) => void) | null = null
    onerror: ((e: unknown) => void) | null = null
    constructor(readonly url: string) {}
    close(): void {}
}

export async function mountEditor(opts: MountOptions): Promise<EditorHarness> {
    await installDom()
    installSolidRuntime()

    const [{ createSignal, createComponent }, { render }, api, serverVersion, settingsModule, toastStore, editorModule, view, { keepOrigin }] =
        await Promise.all([
            import('solid-js'),
            import('solid-js/web'),
            import('../api'),
            import('../serverVersion'),
            import('../settings'),
            import('../ui/toastStore'),
            import('../Editor'),
            import('@codemirror/view'),
            import('../fileOrigin'),
        ])

    // ── The backend: a disk and a watcher ────────────────────────────────────────────────────
    const files = new Map<string, string>(Object.entries(opts.files ?? {}))
    if (!files.has(opts.path)) files.set(opts.path, opts.initialText ?? '')
    // Which file is at a path, apart from its name, as core's `X-Bismuth-File`: a save keeps it.
    const ids = new Map<string, string>()
    let made = 0
    const idOf = (path: string): string | undefined => {
        if (files.has(path) && !ids.has(path)) ids.set(path, `file-${++made}`)
        return ids.get(path)
    }
    const writes: WriteRecord[] = []
    const keepalives: { url: string; body: unknown }[] = []
    const reads: string[] = []
    const gets: string[] = []
    let gate: Promise<void> | null = null
    let gateFail: Error | null = null
    let writeError: Error | null = null
    let source: FakeEventSource | undefined

    const emit = (...paths: string[]): void => {
        version++
        source?.onmessage?.({ data: JSON.stringify({ version, paths }) })
    }
    // A write waits at the gate while the test holds it, then lands or throws.
    let inFlight = 0
    const landing = async <T>(land: () => T): Promise<T> => {
        inFlight++
        try {
            const held = gate
            if (held) await held
            if (gateFail) throw gateFail
            if (writeError) throw writeError
            return land()
        } finally {
            inFlight--
        }
    }
    const respond = (body: unknown = {}): Response => new Response(JSON.stringify(body), { status: 200 })
    const pathOf = (url: string): string => decodeURIComponent(new URL(url, 'http://x').searchParams.get('path') ?? '')

    const transport: import('../api').Transport = {
        getJson: async <T>(path: string): Promise<T> => {
            gets.push(path)
            if (path === '/tree' || path.startsWith('/tree')) return [] as T
            throw new Error(`editor harness: unhandled GET(json) ${path}`)
        },
        getText: async (path: string) => {
            if (!path.startsWith('/file')) throw new Error(`editor harness: unhandled GET(text) ${path}`)
            const p = pathOf(path)
            reads.push(p)
            keepOrigin(p, files.get(p) ?? '', idOf(p))
            return files.get(p) ?? ''
        },
        post: async () => respond(),
        put: async (path: string, body: unknown) => {
            if (path !== '/file') throw new Error(`editor harness: unhandled PUT ${path}`)
            const { path: p, contents } = body as { path: string; contents: string }
            await landing(() => {
                files.set(p, contents)
                writes.push({ path: p, contents })
            })
            return respond()
        },
        postJson: async <T>(path: string): Promise<T> => {
            throw new Error(`editor harness: unhandled POST(json) ${path}`)
        },
        writeFileChecked: async (path, contents, baseText, opts) => {
            return landing(() => {
                const current = files.get(path) ?? ''
                const from = opts?.from
                const movedTo = from && idOf(path) !== from ? [...files.keys()].find(p => idOf(p) === from) : undefined
                if (current !== baseText || movedTo !== undefined)
                    return { conflict: true as const, current, movedTo, file: idOf(path) }
                files.set(path, contents)
                writes.push({ path, contents, baseText })
                keepOrigin(path, contents, idOf(path))
                return { conflict: false as const, file: idOf(path) }
            })
        },
        uploadAsset: async () => {
            throw new Error('editor harness: uploadAsset is not supported')
        },
        fetchAsset: async () => {
            throw new Error('editor harness: fetchAsset is not supported')
        },
        convertHeic: async () => {
            throw new Error('editor harness: convertHeic is not supported')
        },
        stageTmpFile: async () => {
            throw new Error('editor harness: stageTmpFile is not supported')
        },
        assetUrl: (target: string) => `http://localhost/asset?path=${encodeURIComponent(target)}`,
        eventsUrl: () => 'http://localhost/events',
        base: () => 'http://localhost',
    }
    api.setTransport(transport)
    // A closing page's keep-alive PUT: recorded, and never lands (the page is gone before it could).
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
        keepalives.push({ url: String(url), body: JSON.parse(String(init?.body ?? 'null')) })
        throw new Error('the page closed before the request finished')
    }) as unknown as typeof fetch

    // The stream the app listens to, fed by `emit` instead of a socket; the fallback poll never runs.
    // `start` closes the stream for good on the page's `beforeunload`, which a test fires to see an
    // editor flush; that listener is left unregistered so the next mount still has a stream.
    const pageWindow = document.defaultView as unknown as { addEventListener: (type: string, ...rest: unknown[]) => void }
    const addListener = pageWindow.addEventListener
    pageWindow.addEventListener = function (this: unknown, type: string, ...rest: unknown[]) {
        if (type !== 'beforeunload') addListener.call(this, type, ...rest)
    }
    const stopStream = serverVersion.start({
        eventSourceFactory: url => {
            source = new FakeEventSource(url)
            return source as unknown as EventSource
        },
        fetchVersion: async () => ({ version }),
        setIntervalFn: () => 0 as unknown as ReturnType<typeof setInterval>,
        clearIntervalFn: () => {},
        setTimeoutFn: () => 0 as unknown as ReturnType<typeof setTimeout>,
        clearTimeoutFn: () => {},
    })
    pageWindow.addEventListener = addListener

    const backend: FakeBackend = {
        files,
        writes,
        keepalives,
        reads,
        gets,
        writing: () => inFlight,
        hold: () => {
            let release!: () => void
            let fail!: (error: Error) => void
            gate = new Promise<void>(resolve => {
                release = () => {
                    gate = null
                    resolve()
                }
                fail = (error: Error) => {
                    gate = null
                    gateFail = error
                    resolve()
                }
            })
            return {
                release,
                fail: error => {
                    fail(error)
                    // later writes are not failed by this one's error
                    queueMicrotask(() => (gateFail = null))
                },
            }
        },
        failWrites: error => {
            writeError = error
        },
        change: (path, text) => {
            files.set(path, text)
            emit(path)
        },
        rename: (from, to) => {
            const text = files.get(from) ?? ''
            files.delete(from)
            files.set(to, text)
            emit(from, to)
        },
        swap: (from, to, text) => {
            ids.set(to, idOf(from)!)
            ids.delete(from)
            files.set(to, files.get(from)!)
            files.set(from, text)
        },
    }

    // ── Settings ─────────────────────────────────────────────────────────────────────────────
    const { setSettings } = settingsModule
    const saved: Partial<Settings['editor']> = {}
    const applyEditor = (patch: Partial<Settings['editor']>): void => {
        for (const key of Object.keys(patch) as (keyof Settings['editor'])[]) {
            if (!(key in saved)) (saved as Record<string, unknown>)[key] = settingsModule.settings.editor[key]
            setSettings('editor', key, patch[key] as never)
        }
    }
    applyEditor({ autoSaveDelay: 20, ...opts.editor })

    // ── Mount ────────────────────────────────────────────────────────────────────────────────
    const [path, setPath] = createSignal<string | null>(opts.path)
    const container = document.createElement('div')
    document.body.appendChild(container)
    let savedCount = 0
    const dispose = render(
        () =>
            createComponent(editorModule.Editor, {
                get path() {
                    return path()
                },
                initialText: opts.initialText,
                readOnly: opts.readOnly,
                onSaved: () => {
                    savedCount++
                },
                noteNames: () => [],
                memoryNames: () => [],
                tagNames: () => [],
            }),
        container,
    )

    const win = dom!.window
    const harness: EditorHarness = {
        backend,
        view: () => {
            const el = container.querySelector('.cm-editor')
            const v = el ? view.EditorView.findFromDOM(el as HTMLElement) : null
            if (!v) throw new Error('the editor has not built its view')
            return v
        },
        text: () => harness.view().state.doc.toString(),
        type: insert => {
            const v = harness.view()
            const end = v.state.doc.length
            v.dispatch({ changes: { from: end, insert }, selection: { anchor: end + insert.length }, userEvent: 'input.type' })
        },
        setPath: next => setPath(next),
        editorSetting: key => settingsModule.settings.editor[key],
        setEditorSetting: (key, value) => applyEditor({ [key]: value } as Partial<Settings['editor']>),
        echo: (...paths) => emit(...paths),
        windowEvent: type => {
            win.dispatchEvent(new win.Event(type))
        },
        hidePage: () => {
            Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
            win.document.dispatchEvent(new win.Event('visibilitychange'))
        },
        saved: () => savedCount,
        toasts: () => toastStore.toasts().map(t => t.message),
        until: async (cond, what = 'the condition', ms = 2000) => {
            const deadline = Date.now() + ms
            while (Date.now() < deadline) {
                try {
                    if (cond()) return
                } catch {
                    // not ready yet
                }
                await sleep(5)
            }
            throw new Error(`timed out waiting for ${what}`)
        },
        settle: () => sleep(30),
        dispose: () => {
            dispose()
            container.remove()
            stopStream()
            globalThis.fetch = realFetch
            Reflect.deleteProperty(document, 'visibilityState')
            applyEditor(saved)
        },
    }
    await harness.until(() => !!harness.view(), 'the editor to build its view')
    return harness
}
