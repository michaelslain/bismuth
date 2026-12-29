// The Anki import's worker entry point: one import per worker, off the request thread, posting
// `{ ready }` once its module loaded, `{ writing }` before the first write, then `{ result }` or
// `{ error }`. ankiImportRunner.ts starts it. What a failed import wrote is sent as `{ takeBack }`, and answered with
// `{ left }`: it is taken back standing in its folders, and a process stands in one folder with all its threads.
// app/scripts/build-core-sidecar.ts passes this file as an entrypoint, which is what embeds it.
import { AppError } from './error'
import { importAnki } from './ankiImport/run'
import type { AnkiImportRequest } from './ankiImportRunner'
import type { Written } from './writtenFiles'

declare const self: Worker
let answer: (left: string[]) => void = () => {}
self.onmessage = async (e: MessageEvent<AnkiImportRequest | { left: string[] }>) => {
    if ('left' in e.data) return answer(e.data.left)
    const { file, ...opts } = e.data
    const takeBack = (written: Written) =>
        new Promise<string[]>(done => {
            answer = done
            postMessage({ takeBack: written })
        })
    try {
        postMessage({ result: await importAnki(file, { ...opts, takeBack, onWrite: writing => postMessage({ writing }) }) })
    } catch (err) {
        postMessage({ error: String((err as Error)?.message ?? err), status: err instanceof AppError ? err.statusCode : 400 })
    }
}
postMessage({ ready: true })
