// The merges of a newer PDF into an open one, from the pick to the save, by the open PDF's path. They
// live here and not in the page sorter because only the tab on screen is mounted: the sorter goes away
// when you look at another page, while its match runs on and is laid out when you come back. A match
// belongs to one view at a time (`held`), and a PDF has one match at a time, so a second pane on the same
// PDF neither opens a sorter on it nor replaces it. A match nobody holds is taken by whichever view shows
// its PDF (`waitingMerge`).
// Nothing here writes to the PDF: that is the sorter's `save`.
import { createSignal } from 'solid-js'
import type { MergeMethod } from '../../../core/src/pdfMergePlan'
import type { api } from '../api'
import type { Staged } from '../bases/book/saveBookRows'
import type { CompareProgress, CompareSample } from '../bases/mergeProgress'

export type MergeClient = Pick<typeof api, 'pdfMergePlan' | 'pdfMergeProgress' | 'pdfMergeStop'>
export type MergePlanned = Awaited<ReturnType<MergeClient['pdfMergePlan']>>

/** `at`: when it ended, to tell whether the pages were read before or after. */
export type MergeOutcome =
    | { ok: true; plan: MergePlanned; bytes: Uint8Array; data: string; at: number }
    | { ok: false; error: Error; at: number }

export type MergeMatch = {
    id: string
    /** The open PDF. */
    file: string
    /** The newer PDF that was picked. */
    source: File
    method: MergeMethod
    progress?: CompareProgress
    /** Where the pace is measured from. */
    first?: CompareSample
    elapsedMs: number
    /** When it was asked for: the plan is of the pages the PDF had from then on. */
    startedAt: number
    outcome?: MergeOutcome
    /** A view shows it. */
    held: boolean
    /** Its pages are being written: no view takes it over until that failed. */
    saving?: boolean
    /** The sorter as it was left, with what was moved, added and removed by hand since it was laid out,
     *  and as `undo merge` puts it back. */
    draft?: { staged: Staged[]; before: Staged[] }
}

/** How often it asks how far the comparison is, and how often the ai's seconds count moves. */
const POLL_MS = 250

const [matches, setMatches] = createSignal<ReadonlyMap<string, MergeMatch>>(new Map())
const clients = new Map<string, MergeClient>()

/** The match of `file`, running or ended and not yet dealt with. Reactive. */
export const mergeMatch = (file: string | undefined): MergeMatch | undefined => (file ? matches().get(file) : undefined)

/** The match a view holds, by its id. Reactive. */
export const mergeMatchById = (id: string | undefined): MergeMatch | undefined => (id ? [...matches().values()].find(m => m.id === id) : undefined)

/** The match of `file` that no view shows and that is not being saved. Reactive. */
export const waitingMerge = (file: string | undefined): MergeMatch | undefined => {
    const m = mergeMatch(file)
    return m && !m.held && !m.saving ? m : undefined
}

/** Every match still comparing. Reactive. */
export const mergesUnderWay = (): MergeMatch[] => [...matches().values()].filter(m => !m.outcome)

const patch = (id: string, change: Partial<MergeMatch>) =>
    setMatches(all => {
        const m = [...all.values()].find(x => x.id === id)
        return m ? new Map(all).set(m.file, { ...m, ...change }) : all
    })
const alive = (id: string) => !!mergeMatchById(id)

/** Compare the pages of `source` with `file`'s. The view that starts it holds it, by the id it gets back;
 *  undefined when the PDF has a match already, which another view shows or saves. */
export function startMergeMatch(file: string, source: File, method: MergeMethod, client: MergeClient, base64Of: (f: File) => Promise<string>): string | undefined {
    if (matches().has(file)) return undefined
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
    const started = Date.now()
    clients.set(id, client)
    setMatches(all => new Map(all).set(file, { id, file, source, method, elapsedMs: 0, startedAt: started, held: true }))
    void compare(id, file, source, method, client, base64Of)
    return id
}

async function compare(id: string, file: string, source: File, method: MergeMethod, client: MergeClient, base64Of: (f: File) => Promise<string>): Promise<void> {
    const started = Date.now()
    const timer = setInterval(() => {
        if (!alive(id)) return clearInterval(timer)
        if (method === 'ai') return patch(id, { elapsedMs: Date.now() - started })
        void client.pdfMergeProgress(id).then(
            p => {
                const first = mergeMatchById(id)?.first ?? (p.total > 0 ? { at: Date.now(), done: p.done } : undefined)
                patch(id, { progress: p, ...(first ? { first } : {}) })
            },
            // a missed poll is caught up by the next one
            () => {},
        )
    }, POLL_MS)
    try {
        const bytes = new Uint8Array(await source.arrayBuffer())
        const data = await base64Of(source)
        // stopped while the file was read: the stop is sent, so no plan is asked for
        if (!alive(id)) return
        const plan = await client.pdfMergePlan(file, { data, name: source.name }, { id, method })
        // stopped while it ran: `patch` finds nothing, and the late answer is dropped
        patch(id, { outcome: { ok: true, plan, bytes, data, at: Date.now() } })
    } catch (e) {
        patch(id, { outcome: { ok: false, error: e as Error, at: Date.now() } })
    } finally {
        clearInterval(timer)
    }
}

/** The sorter is done with a match (cancelled, undone or saved), or its tab closed: one still comparing is
 *  stopped on the server, and what came back is forgotten. */
export function endMergeMatch(id: string): void {
    const m = mergeMatchById(id)
    if (!m) return
    const client = clients.get(id)
    clients.delete(id)
    setMatches(all => {
        const next = new Map(all)
        next.delete(m.file)
        return next
    })
    if (!m.outcome) void client?.pdfMergeStop(id).catch(() => {})
}

/** A view takes over a match that waits; false when another has it. */
export function holdMergeMatch(id: string): boolean {
    const m = mergeMatchById(id)
    if (!m || m.held || m.saving) return false
    patch(id, { held: true })
    return true
}

/** The view that shows a match goes away; the match runs on. `draft` is a merge laid out there, kept as it
 *  was left. */
export const releaseMergeMatch = (id: string, draft?: MergeMatch['draft']): void =>
    void patch(id, { held: false, ...(draft ? { draft } : {}) })

/** The match's pages are being written (`true`), or that failed (`false`). */
export const savingMergeMatch = (id: string, saving: boolean): void => void patch(id, { saving })

/** The matches follow a PDF, or a folder of them, to its new path. */
export function moveMergeMatches(renamed: (path: string) => string): void {
    if (![...matches().keys()].some(f => renamed(f) !== f)) return
    setMatches(all => new Map([...all.values()].map(m => [renamed(m.file), { ...m, file: renamed(m.file) }])))
}

/** End every match whose PDF is not open any more: with no tab to come back to, nobody would see it. One
 *  a view shows is left, whatever that view sits in. */
export function endClosedMerges(isOpen: (file: string) => boolean): void {
    for (const m of matches().values()) if (!m.held && !isOpen(m.file)) endMergeMatch(m.id)
}
