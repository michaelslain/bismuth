/// <reference path="./pdfjs-worker.d.ts" />
// Where a PDF's text is read. pdf.js on core's own thread held 3.6 s of the first 6 s of a boot (every
// PDF in the vault, every boot), so extraction runs in ONE persistent Bun Worker (pdfTextWorker.ts),
// created on the first job, fed FIFO, one job at a time, and unref'd while idle. The worker runs the very
// same `extractPdfPageTextsInProcess`, so the pages are byte-identical to the in-process path.
//
// In-process fallback (the same extraction on this thread): no Bun at all,
// BISMUTH_PDF_TEXT_IN_PROCESS=1, or a worker that cannot be used. Bun does NOT throw from
// `new Worker` for a missing worker file (a compile that did not list pdfTextWorker.ts as an entrypoint):
// it fires `error` and `close` afterwards, so those events fall back too, settling every job already handed
// to the worker. Logged once; every later job runs in-process. Same shape as layoutRunner.ts.

export const MAX_PDF_PAGES = 500

type PdfDoc = {
    numPages: number
    getPage(n: number): Promise<{
        getTextContent(): Promise<{ items: ({ str: string; hasEOL?: boolean } | { type: string })[] }>
        cleanup(): void
    }>
}

/** Every page's text (1-based page numbers), '' for a page without a text layer; [] when pdf.js
 *  cannot open the file. pdf.js loads here, on first use, never at import. The globals pdf.js needs
 *  under a compiled binary are set on THIS thread's globalThis, so a worker calls it as is. */
export async function extractPdfPageTextsInProcess(bytes: Uint8Array): Promise<string[]> {
    let task: { destroy(): Promise<void> } | null = null
    try {
        const g = globalThis as Record<string, unknown>
        const canvas = await import('@napi-rs/canvas')
        g.DOMMatrix ??= canvas.DOMMatrix
        g.Path2D ??= canvas.Path2D
        g.pdfjsWorker ??= await import('pdfjs-dist/legacy/build/pdf.worker.mjs')
        const warn = console.warn
        console.warn = (...a: unknown[]) => {
            if (!String(a[0]).includes('Cannot load "@napi-rs/canvas"')) warn(...a)
        }
        let pdfjs: typeof import('pdfjs-dist/legacy/build/pdf.mjs')
        try {
            pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
        } finally {
            console.warn = warn
        }
        const loading = pdfjs.getDocument({
            data: new Uint8Array(bytes),
            useWorkerFetch: false,
            disableFontFace: true,
            verbosity: 0,
        })
        task = loading
        const doc = (await loading.promise) as unknown as PdfDoc
        const out: string[] = []
        for (let i = 1; i <= Math.min(doc.numPages, MAX_PDF_PAGES); i++) {
            const page = await doc.getPage(i)
            const tc = await page.getTextContent()
            let text = ''
            for (const it of tc.items) if ('str' in it) text += it.str + (it.hasEOL ? '\n' : '')
            out.push(text.replace(/\s+/g, ' ').trim())
            page.cleanup()
        }
        return out
    } catch {
        return []
    } finally {
        await task?.destroy().catch(() => {})
    }
}

type Entry = {
    id: number
    bytes: Uint8Array
    resolve: (pages: string[]) => void
}

type Reply = { id: number; pages?: string[]; error?: string }

// core's tsconfig loads lib.dom, so the global `Worker` type is the DOM one; Bun's Worker also has these.
type BunWorker = Worker & { ref(): void; unref(): void }

export type PdfTextRunner = {
    run(bytes: Uint8Array): Promise<string[]>
}

const messageOf = (err: unknown): string => String((err as Error)?.message ?? err)

/** A worker-backed runner over the worker script at `workerUrl`. Production uses the one instance behind
 *  `extractPdfPageTexts`; tests build their own to point it at a worker that does not exist. */
export function createPdfTextRunner(workerUrl: string): PdfTextRunner {
    const queue: Entry[] = []
    let running: Entry | null = null
    let worker: BunWorker | null = null
    let unavailable = false
    let nextId = 0

    const inProcess = (entry: Entry) => {
        extractPdfPageTextsInProcess(entry.bytes).then(entry.resolve, () => entry.resolve([]))
    }

    const fallBack = (message: string) => {
        if (!unavailable) console.warn(`[pdf-text] worker unavailable, extracting in-process: ${message}`)
        unavailable = true
        const dead = worker
        worker = null
        dead?.terminate()
        const held = running ? [running, ...queue] : [...queue]
        running = null
        queue.length = 0
        for (const entry of held) inProcess(entry)
    }

    const spawn = (): BunWorker => {
        const w = new Worker(workerUrl) as BunWorker
        // A terminated worker can still deliver a late event; it must never settle the current worker's job.
        w.onmessage = (e: MessageEvent<Reply>) => {
            if (w === worker) onReply(e.data)
        }
        w.addEventListener('error', e => {
            if (w === worker) fallBack(e.message)
        })
        w.addEventListener('close', () => {
            if (w === worker) fallBack('the pdf text worker exited')
        })
        return w
    }

    const pump = () => {
        if (unavailable || running) return
        const next = queue.shift()
        if (!next) {
            // Idle: never hold the process open for a worker with nothing to do.
            worker?.unref()
            return
        }
        running = next
        if (!worker) {
            try {
                worker = spawn()
            } catch (err) {
                fallBack(messageOf(err))
                return
            }
        }
        worker.ref()
        try {
            worker.postMessage({ id: next.id, bytes: next.bytes })
        } catch {
            running = null
            next.resolve([])
            pump()
        }
    }

    const onReply = (reply: Reply) => {
        const entry = running
        if (!entry || entry.id !== reply.id) return
        running = null
        entry.resolve(reply.error !== undefined ? [] : (reply.pages ?? []))
        pump()
    }

    return {
        run(bytes) {
            if (unavailable) return extractPdfPageTextsInProcess(bytes)
            return new Promise<string[]>(resolve => {
                queue.push({ id: nextId++, bytes, resolve })
                pump()
            })
        },
    }
}

let defaultRunner: PdfTextRunner | null = null

/** Every page's text of a PDF, read off this thread (see the header): `''` for a page with no text
 *  layer, `[]` when pdf.js cannot open the file. Never rejects. */
export function extractPdfPageTexts(bytes: Uint8Array): Promise<string[]> {
    if (typeof Bun === 'undefined' || process.env.BISMUTH_PDF_TEXT_IN_PROCESS === '1')
        return extractPdfPageTextsInProcess(bytes)
    defaultRunner ??= createPdfTextRunner(
        // .js not .ts: the compiled sidecar embeds the worker only as /$bunfs/root/pdfTextWorker.js; dev + tests resolve .js to the .ts source
        new URL('./pdfTextWorker.js', import.meta.url).href,
    )
    return defaultRunner.run(bytes)
}
