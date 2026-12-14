// app/src/bases/mergeProgress.ts
// What the page sorter's head says while a newer version of a PDF is compared with the open one:
// whose pages, how far the comparison is, and about how long is left, in the shape the transcription
// readout uses (`transcribing 4 of 12 // about 2 min left`). Its steps are of two kinds (a page
// drawn, a page matched), so how far it is reads as a share, not a page count.

export type CompareProgress = { done: number; total: number }
/** The first poll that saw pages counted: the pace is measured from here, past the upload and opening. */
export type CompareSample = { at: number; done: number }

/** Steps done before the time left is shown: the first few are slow while pdf.js warms up. */
const ETA_AFTER = 3

/** Milliseconds left at the pace since `first`; undefined until there is a pace to go by. */
export function compareEtaMs(first: CompareSample | undefined, now: number, p: CompareProgress): number | undefined {
    if (!first || p.total === 0 || p.done >= p.total) return undefined
    const drawn = p.done - first.done
    if (drawn < ETA_AFTER) return undefined
    return ((now - first.at) / drawn) * (p.total - p.done)
}

/** `comparing pages with v2.pdf`, then `… // 37%` once both are open, then the time left. */
export function compareReadout(name: string, p: CompareProgress | undefined, etaMs?: number): string {
    const head = `comparing pages with ${name}`
    if (!p || p.total === 0) return head
    const counted = `${head} // ${Math.floor((100 * Math.min(p.done, p.total)) / p.total)}%`
    if (etaMs === undefined) return counted
    if (etaMs < 60_000) return `${counted} // about ${Math.max(5, Math.round(etaMs / 5000) * 5)} s left`
    return `${counted} // about ${Math.round(etaMs / 60_000)} min left`
}

/** `ai is matching pages with v2.pdf`, then `… // 24 s` from the first second and `… // 1 min 5 s` past
 *  a minute: how long it has run, since neither how far it is nor the time left is known. */
export function aiReadout(name: string, elapsedMs: number): string {
    const head = `ai is matching pages with ${name}`
    const s = Math.floor(elapsedMs / 1000)
    if (s < 1) return head
    if (s < 60) return `${head} // ${s} s`
    const rest = s % 60
    return `${head} // ${Math.floor(s / 60)} min${rest ? ` ${rest} s` : ''}`
}
