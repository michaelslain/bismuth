// The transcriptions running on this vault, whichever window or terminal started them: a terminal's own
// process tells the server how far it is. It asks when `changed` moves (the vault changed), when this window
// started one or the server says a terminal did, and then keeps asking only while something runs, so an idle
// app sends nothing.
import { createEffect, createSignal, on, onCleanup, type Accessor } from 'solid-js'
import type { TranscribeJobState } from '../../../core/src/transcribeJobTypes'
import { createRefetcher } from '../shell/statusBarFeed'

const POLL_MS = 1000

const [started, setStarted] = createSignal(0)
/** This window or a terminal just started a transcription: look at once instead of at the next change. */
export const transcriptionStarted = (): void => void setStarted(n => n + 1)

export function createTranscriptionFeed(deps: {
    fetch: () => Promise<TranscribeJobState[]>
    /** Moves on every change of the vault. */
    changed: () => unknown
}): Accessor<readonly TranscribeJobState[]> {
    const [jobs, setJobs] = createSignal<readonly TranscribeJobState[]>([])
    const refresh = createRefetcher(deps.fetch, found => {
        // an idle answer to an idle list is the same list, so nothing that reads it runs again
        if (found.length || jobs().length) setJobs(found)
    })
    createEffect(on([deps.changed, started], () => refresh()))
    createEffect(() => {
        if (jobs().length === 0) return
        const id = setInterval(refresh, POLL_MS)
        onCleanup(() => clearInterval(id))
    })
    return jobs
}
