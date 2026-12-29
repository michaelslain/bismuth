// Runs one Anki import for the app's dialog in its own Bun worker: unzipping, hashing and converting
// a whole collection holds a thread for seconds, and on the request thread it would stall every
// other request. A worker that never loads (a compile without its entrypoint) falls back to this
// thread. Once it has loaded it may have written files, so its death is an error, never a second run.
import { AppError } from './error'
import type { AnkiImportResult } from './ankiImport/run'
import { WrittenFiles, type Written } from './writtenFiles'

export type AnkiImportRequest = { file: string; vault: string; into?: string; dryRun?: boolean }

type Message = { ready?: true; writing?: string[]; takeBack?: Written; result?: AnkiImportResult; error?: string; status?: number }

const inProcess = async (
    { file, ...opts }: AnkiImportRequest,
    onWrite?: (paths: string[]) => void,
): Promise<AnkiImportResult> => {
    const { importAnki } = await import('./ankiImport/run')
    return importAnki(file, { ...opts, onWrite })
}

/** Runs the import. A refusal rejects with the 400 the request deserves, a failure with a 500.
 *  `onWrite` gets every vault path before the first is written. */

export function runAnkiImport(
    req: AnkiImportRequest,
    onWrite?: (paths: string[]) => void,
    // Beside this file and never in a subfolder: the compiled sidecar puts every worker at its root.
    // .js not .ts: the compiled sidecar embeds the worker under its .js path; dev and tests resolve it to the source
    workerUrl = new URL('./ankiImportWorker.js', import.meta.url).href,
): Promise<AnkiImportResult> {
    return new Promise((resolve, reject) => {
        let ready = false
        let settled = false
        const worker = new Worker(workerUrl)
        const settle = (done: () => void) => {
            if (settled) return
            settled = true
            worker.terminate()
            done()
        }
        const died = (why: string) =>
            settle(() => {
                if (ready) {
                    console.error(`[anki import] worker died: ${why}`)
                    return reject(
                        new AppError('ANKI_IMPORT_STOPPED', 'the import stopped partway; run it again to finish it', 500),
                    )
                }
                console.warn(`[anki import] worker unavailable, importing in-process: ${why}`)
                inProcess(req, onWrite).then(resolve, reject)
            })
        worker.onmessage = (e: MessageEvent<Message>) => {
            const m = e.data
            if (m.ready) {
                ready = true
                worker.postMessage(req)
            } else if (m.writing) onWrite?.(m.writing)
            else if (m.takeBack) worker.postMessage({ left: WrittenFiles.of(m.takeBack).undo() })
            else if (m.result) settle(() => resolve(m.result!))
            else settle(() => reject(new AppError('ANKI_IMPORT', m.error ?? 'the import failed', m.status ?? 500)))
        }
        worker.addEventListener('error', e => died(e.message))
        worker.addEventListener('close', () => died('the worker exited'))
    })
}
