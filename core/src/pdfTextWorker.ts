// The pdf text worker's entry point: reads one PDF's page texts per message, off core's thread, and posts
// back `{ id, pages }` or `{ id, error }`. pdfText.ts owns the queue and the in-process fallback.
// app/scripts/build-core-sidecar.ts passes this file as a `bun build --compile` entrypoint beside
// layoutWorker.ts: without that the compiled sidecar has no worker to load.
import { extractPdfPageTextsInProcess } from './pdfText'

declare const self: Worker
self.onmessage = async (e: MessageEvent<{ id: number; bytes: Uint8Array }>) => {
    const { id, bytes } = e.data
    try {
        postMessage({ id, pages: await extractPdfPageTextsInProcess(bytes) })
    } catch (err) {
        postMessage({ id, error: String((err as Error)?.message ?? err) })
    }
}
