// app/src/recordError.ts
// Saves an error the app caught to core's error log (`bismuth errors`, core/src/appErrors.ts) as a
// `caught` entry: a preview that failed to load, a failure toast, a read that fell back to empty.
// Uncaught errors have their own path (errorReport.ts); this is for every catch that would
// otherwise leave no record.
//
// Pure: no framework imports. index.tsx installs the sink at boot; until then (a story, a headless
// test, the first-run intro with no backend) recording is a no-op. Never throws.
import { reportFromCaught, type AppErrorReport } from './errorReport'

type Sink = (r: AppErrorReport) => void

let sink: Sink | null = null

/** Install where caught errors go (index.tsx). Returns the uninstall function. */
export function setErrorSink(next: Sink | null): () => void {
    sink = next
    return () => {
        if (sink === next) sink = null
    }
}

/** Record an error the app caught. `where` says what was happening (`preview: image`, a failure
 *  toast's text); `error` is what was caught, or a sentence when there is no error object. */
export function recordError(where: string, error: unknown): void {
    if (!sink) return
    try {
        const r = reportFromCaught(where, error)
        if (r) sink(r)
    } catch {}
}
