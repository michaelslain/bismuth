// core/src/pdfMergeRuns.ts
// The merge plans running now, by the id the app gave its request: how many of the plan's steps are
// done (each page of both PDFs drawn, then each old page matched), and whether the app asked to stop.
// The app polls this while the page sorter says `comparing`, since a 40-page notebook takes about
// half a minute.
// Held in memory only: a run is forgotten when its plan returns or fails.

export type MergeRunProgress = {
    /** Steps done so far. */
    done: number
    /** Steps in all: twice the old PDF's pages plus the newer one's; 0 until both are open. */
    total: number
}

type Run = MergeRunProgress & { stopped: boolean }

const runs = new Map<string, Run>()

/** Register run `id`; the returned hooks are what `planPdfMerge` reports to and asks. */
export function startMergeRun(id: string): { onProgress: (p: MergeRunProgress) => void; stopped: () => boolean } {
    const run: Run = { done: 0, total: 0, stopped: false }
    runs.set(id, run)
    return {
        onProgress: p => {
            run.done = p.done
            run.total = p.total
        },
        stopped: () => run.stopped,
    }
}

/** How far run `id` is; an unknown or finished run reads as nothing drawn yet. */
export function mergeRunProgress(id: string): MergeRunProgress {
    const run = runs.get(id)
    return run ? { done: run.done, total: run.total } : { done: 0, total: 0 }
}

/** Ask run `id` to stop at its next page. */
export function stopMergeRun(id: string): void {
    const run = runs.get(id)
    if (run) run.stopped = true
}

export function endMergeRun(id: string): void {
    runs.delete(id)
}
