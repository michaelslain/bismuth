// The Anki import's worker entry point: one import per worker, off the request thread, posting
// `{ ready }` once its module loaded, `{ writing }` before the first write, then `{ result }` or
// `{ error }`. ankiImportRunner.ts starts it.
// app/scripts/build-core-sidecar.ts passes this file as an entrypoint, which is what embeds it.
import { AppError } from './error'
import { importAnki } from './ankiImport/run'
import type { AnkiImportRequest } from './ankiImportRunner'

declare const self: Worker
self.onmessage = async (e: MessageEvent<AnkiImportRequest>) => {
    const { file, ...opts } = e.data
    try {
        postMessage({ result: await importAnki(file, { ...opts, onWrite: writing => postMessage({ writing }) }) })
    } catch (err) {
        postMessage({ error: String((err as Error)?.message ?? err), status: err instanceof AppError ? err.statusCode : 400 })
    }
}
postMessage({ ready: true })
