// app/src/pendingPage.ts
// One-shot per-file "open at this page" channel, for a search hit on a page of a drawing or PDF. The page is
// recorded BEFORE the open, and `bismuth-reveal-page` is sent after it: a file that opens takes the page as
// it is built, one already open takes it on the event, and either way it is taken once.
import { createOneShotPathChannel } from './oneShotPathChannel'

const pages = createOneShotPathChannel<number>()

const REVEAL_PAGE = 'bismuth-reveal-page'

/** Read AND clear the page `path` was asked to open at, counted from 0. */
export const takePendingPage = (path: string): number | undefined => pages.take(path)

/** `open` the file so that it lands on `page` (from 0), whether or not it is open already. */
export function openAtPage(path: string, page: number, open: () => void): void {
    pages.set(path, page)
    open()
    window.dispatchEvent(new CustomEvent<string>(REVEAL_PAGE, { detail: path }))
}

/** Have `land` called with the page an open file is asked for. Returns the way to stop. */
export function onRevealPage(path: () => string, land: (page: number) => void): () => void {
    const on = (e: Event) => {
        const at = path()
        if ((e as CustomEvent<string>).detail !== at) return
        const page = takePendingPage(at)
        if (page !== undefined) land(page)
    }
    window.addEventListener(REVEAL_PAGE, on)
    return () => window.removeEventListener(REVEAL_PAGE, on)
}
