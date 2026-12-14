// app/src/preview/mergeInk.ts
// What to write when a `.draw` sidecar changed on disk since it was read: another window drew on it, or
// the PDF's pages were rearranged under it. Pure.
import { emptyDoc, parseDoc, serializeDoc, type Bookmark, type DrawingDoc, type Page } from '../../../core/src/drawing/model'

/** `text` as a doc, written the way this version writes it, so equal ink compares equal. */
const docOf = (text: string): DrawingDoc => (text.trim() ? parseDoc(serializeDoc(parseDoc(text))) : emptyDoc())
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const NO_INK: Page = { strokes: [] }
/** What a sidecar holds by page number, or about the page order. */
const BY_PAGE = new Set(['pages', 'bookmarks', 'arranged'])

/** `theirs` with what changed from `base` to `mine`: added, edited and removed marks. */
function mergeBookmarks(base: Bookmark[], mine: Bookmark[], theirs: Bookmark[]): Bookmark[] {
    const was = new Map(base.map(b => [b.id, b]))
    const now = new Map(mine.map(b => [b.id, b]))
    const there = new Set(theirs.map(b => b.id))
    return [
        ...theirs.flatMap(b => {
            const m = now.get(b.id)
            if (!m) return was.has(b.id) ? [] : [b]
            return [same(m, was.get(b.id)) ? b : m]
        }),
        ...mine.filter(b => !there.has(b.id) && !same(b, was.get(b.id))),
    ]
}

/** The sidecar holding what `mine` changed since `base` on top of `current`, page by page: a page changed
 *  in both is `mine`. When `current` belongs to another order of the PDF's pages (`arranged`), ink and
 *  bookmarks would land on other pages, so only the rest is taken over and `lost` says whether there were
 *  any. Null when one of them cannot be read. */
export function mergeInk(base: string, mine: string, current: string): { text: string; lost: boolean } | null {
    let b: DrawingDoc, m: DrawingDoc, c: DrawingDoc
    try {
        ;[b, m, c] = [docOf(base), docOf(mine), docOf(current)]
    } catch {
        return null
    }
    const changed = Object.entries(m).filter(([k, v]) => !BY_PAGE.has(k) && !same(v, b[k as keyof DrawingDoc]))
    const out: DrawingDoc = { ...c, ...Object.fromEntries(changed) }
    for (const k of Object.keys(b)) if (!BY_PAGE.has(k) && !(k in m)) delete out[k as keyof DrawingDoc]
    const drawn = Array.from({ length: Math.max(b.pages.length, m.pages.length) }, (_, i) => !same(b.pages[i] ?? NO_INK, m.pages[i] ?? NO_INK))
    if (b.arranged !== c.arranged)
        return { text: serializeDoc(out), lost: drawn.includes(true) || !same(b.bookmarks ?? [], m.bookmarks ?? []) }
    out.pages = Array.from({ length: Math.max(m.pages.length, c.pages.length) }, (_, i) => (drawn[i] ? m.pages[i] : c.pages[i]) ?? NO_INK)
    if (b.bookmarks || m.bookmarks) out.bookmarks = mergeBookmarks(b.bookmarks ?? [], m.bookmarks ?? [], c.bookmarks ?? [])
    return { text: serializeDoc(out), lost: false }
}
