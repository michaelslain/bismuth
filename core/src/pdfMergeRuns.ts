// core/src/pdfMergeRuns.ts
// The merge plans running now, by the id the app gave its request: how many of the plan's steps are
// done (each page of both PDFs drawn, then each old page matched), and whether the app asked to stop.
// The app polls this while the page sorter says `comparing`, since a 40-page notebook takes about
// half a minute.
// Held in memory only: a run is forgotten when its plan returns or fails.
// A stop for an id no run has started yet is kept for a minute, so the run that follows starts stopped.

export type MergeRunProgress = {
    /** Steps done so far. */
    done: number
    /** Steps in all: twice the old PDF's pages plus the newer one's; 0 until both are open. */
    total: number
}

type Run = MergeRunProgress & { stopped: boolean; abort: AbortController; started?: boolean }

const runs = new Map<string, Run>()

/** Register run `id`; the returned hooks are what `planPdfMerge` reports to and asks. `signal` is
 *  aborted by `stopMergeRun`, which ends a turn the ai matcher is waiting on. */
export function startMergeRun(id: string): {
    onProgress: (p: MergeRunProgress) => void
    stopped: () => boolean
    signal: AbortSignal
} {
    const run: Run = runs.get(id) ?? { done: 0, total: 0, stopped: false, abort: new AbortController() }
    run.started = true
    runs.set(id, run)
    return {
        onProgress: p => {
            run.done = p.done
            run.total = p.total
        },
        stopped: () => run.stopped,
        signal: run.abort.signal,
    }
}

/** How far run `id` is; an unknown or finished run reads as nothing drawn yet. */
export function mergeRunProgress(id: string): MergeRunProgress {
    const run = runs.get(id)
    return run ? { done: run.done, total: run.total } : { done: 0, total: 0 }
}

/** Ask run `id` to stop at its next page, and end the turn it waits on. */
export function stopMergeRun(id: string): void {
    let run = runs.get(id)
    if (!run) {
        // the stop beat the run to the server: keep it for the run that follows, and forget it if none does
        const placeholder: Run = (run = { done: 0, total: 0, stopped: false, abort: new AbortController() })
        runs.set(id, placeholder)
        const timer = setTimeout(() => {
            if (runs.get(id) === placeholder && !placeholder.started) runs.delete(id)
        }, 60_000) as unknown as { unref?: () => void }
        timer.unref?.()
    }
    run.stopped = true
    run.abort.abort()
}

export function endMergeRun(id: string): void {
    runs.delete(id)
}
