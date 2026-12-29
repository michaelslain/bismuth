// app/src/pendingPage.ts
// One-shot per-file "open at this page" channel, for a search hit on a page of a drawing or PDF. The page is
// recorded BEFORE the open, and `bismuth-reveal-page` is sent after it, naming the pane the file opened in: a
// file that opens takes the page as it is built, one already open takes it on the event, and either way it is
// taken once.
import { createOneShotPathChannel } from './oneShotPathChannel'

/** Longer than a file takes to open. A page nobody took by then (the file did not load) is forgotten. */
const WAIT_MS = 30_000
const pages = createOneShotPathChannel<{ page: number; at: number }>()

const REVEAL_PAGE = 'bismuth-reveal-page'
type Reveal = { path: string; pane?: string }

/** Read AND clear the page `path` was asked to open at, counted from 0. */
export function takePendingPage(path: string): number | undefined {
    const asked = pages.take(path)
    return asked && Date.now() - asked.at < WAIT_MS ? asked.page : undefined
}

/** `open` the file so that it lands on `page` (from 0), whether or not it is open already. `open` gives the
 *  pane it opened in, so that another pane showing the same file stays where it is. */
export function openAtPage(path: string, page: number, open: () => string | void): void {
    pages.set(path, { page, at: Date.now() })
    const pane = open() || undefined
    window.dispatchEvent(new CustomEvent<Reveal>(REVEAL_PAGE, { detail: { path, pane } }))
}

/** Have `land` called with the page an open file is asked for. Returns the way to stop. */
export function onRevealPage(path: () => string, pane: () => string | undefined, land: (page: number) => void): () => void {
    const on = (e: Event) => {
        const at = path()
        const asked = (e as CustomEvent<Reveal>).detail
        const here = pane()
        if (asked.path !== at || (asked.pane && here && asked.pane !== here)) return
        const page = takePendingPage(at)
        if (page !== undefined) land(page)
    }
    window.addEventListener(REVEAL_PAGE, on)
    return () => window.removeEventListener(REVEAL_PAGE, on)
}
