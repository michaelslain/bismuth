// app/src/preview/mergeInk.ts
// What to write when a `.draw` sidecar changed on disk since it was read: another window drew on it, or
// the PDF's pages were rearranged under it. Pure.
import { emptyDoc, parseDoc, serializeDoc, type DrawingDoc, type Page } from '../../../core/src/drawing/model'

/** `text` as a doc, written the way this version writes it, so equal ink compares equal. */
const docOf = (text: string): DrawingDoc => (text.trim() ? parseDoc(serializeDoc(parseDoc(text))) : emptyDoc())
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const NO_INK: Page = { strokes: [] }
/** What a sidecar holds by page number, or about the page order. */
const BY_PAGE = new Set(['pages', 'bookmarks', 'arranged'])

/** `theirs` with what changed from `base` to `mine`, mark by mark: marks `mine` drew are added, marks it
 *  erased are taken out of `theirs`, and the rest of `theirs` stays. Marks are told apart by value, so two
 *  windows drawing on one page keep both windows' strokes; one erased in either window is gone. */
function mergeMarks<T>(base: T[], mine: T[], theirs: T[]): T[] {
    const count = (xs: T[]) => {
        const n = new Map<string, number>()
        for (const x of xs) n.set(JSON.stringify(x), (n.get(JSON.stringify(x)) ?? 0) + 1)
        return n
    }
    const was = count(base)
    const now = count(mine)
    // how many of each mark mine erased since base
    const erased = new Map<string, number>()
    for (const [k, n] of was) if (n > (now.get(k) ?? 0)) erased.set(k, n - (now.get(k) ?? 0))
    const out = theirs.filter(x => {
        const k = JSON.stringify(x)
        const n = erased.get(k) ?? 0
        if (n === 0) return true
        erased.set(k, n - 1)
        return false
    })
    // what mine drew since base, in the order it drew them
    const kept = new Map(was)
    for (const x of mine) {
        const k = JSON.stringify(x)
        const n = kept.get(k) ?? 0
        if (n > 0) kept.set(k, n - 1)
        else out.push(x)
    }
    return out
}

/** `theirs` with what `mine` changed since `base`, for marks with an id (highlights, bookmarks): added,
 *  edited and removed ones, an edit taking `mine`. */
function mergeById<T extends { id: string }>(base: T[], mine: T[], theirs: T[]): T[] {
    const was = new Map(base.map(h => [h.id, h]))
    const now = new Map(mine.map(h => [h.id, h]))
    const there = new Set(theirs.map(h => h.id))
    return [
        ...theirs.flatMap(h => {
            const m = now.get(h.id)
            if (!m) return was.has(h.id) ? [] : [h]
            return [same(m, was.get(h.id)) ? h : m]
        }),
        ...mine.filter(h => !there.has(h.id) && !same(h, was.get(h.id))),
    ]
}

/** One page of `theirs` with what `mine` drew, erased or highlighted on it since `base`. */
export function mergePage(base: Page, mine: Page, theirs: Page): Page {
    if (same(base, mine)) return theirs
    if (same(base, theirs)) return mine
    const out: Page = { strokes: mergeMarks(base.strokes, mine.strokes, theirs.strokes) }
    const images = mergeMarks(base.images ?? [], mine.images ?? [], theirs.images ?? [])
    if (images.length) out.images = images
    const highlights = mergeById(base.highlights ?? [], mine.highlights ?? [], theirs.highlights ?? [])
    if (highlights.length) out.highlights = highlights
    return out
}

/** The pages of `theirs` with what `mine` changed on each since `base`, mark by mark. */
export const mergePages = (base: Page[], mine: Page[], theirs: Page[]): Page[] =>
    Array.from({ length: Math.max(base.length, mine.length, theirs.length) }, (_, i) =>
        mergePage(base[i] ?? NO_INK, mine[i] ?? NO_INK, theirs[i] ?? NO_INK),
    )

/** `current` with what `mine` changed since `base`: settings `mine` changed, and on every page the marks
 *  each one drew or erased. All three belong to one order of the PDF's pages. */
export function mergeDoc(b: DrawingDoc, m: DrawingDoc, c: DrawingDoc): DrawingDoc {
    const out = takeSettings(b, m, c)
    out.pages = mergePages(b.pages, m.pages, c.pages)
    while (out.pages.length > Math.max(m.pages.length, c.pages.length) && same(out.pages.at(-1), NO_INK)) out.pages.pop()
    if (b.bookmarks || m.bookmarks) out.bookmarks = mergeById(b.bookmarks ?? [], m.bookmarks ?? [], c.bookmarks ?? [])
    return out
}

/** `c` with the settings (everything but pages, bookmarks and the page order) `m` changed since `b`. */
function takeSettings(b: DrawingDoc, m: DrawingDoc, c: DrawingDoc): DrawingDoc {
    const changed = Object.entries(m).filter(([k, v]) => !BY_PAGE.has(k) && !same(v, b[k as keyof DrawingDoc]))
    const out: DrawingDoc = { ...c, ...Object.fromEntries(changed) }
    for (const k of Object.keys(b)) if (!BY_PAGE.has(k) && !(k in m)) delete out[k as keyof DrawingDoc]
    return out
}

/** The sidecar holding what `mine` changed since `base` on top of `current` (`mergeDoc`). When `current`
 *  belongs to another order of the PDF's pages (`arranged`), ink and bookmarks would land on other pages,
 *  so only the settings are taken over and `lost` says whether there was ink or a bookmark to lose. Null
 *  when one of them cannot be read. */
export function mergeInk(base: string, mine: string, current: string): { text: string; lost: boolean } | null {
    let b: DrawingDoc, m: DrawingDoc, c: DrawingDoc
    try {
        ;[b, m, c] = [docOf(base), docOf(mine), docOf(current)]
    } catch {
        return null
    }
    if (b.arranged === c.arranged) return { text: serializeDoc(mergeDoc(b, m, c)), lost: false }
    const drawn = Array.from({ length: Math.max(b.pages.length, m.pages.length) }, (_, i) => !same(b.pages[i] ?? NO_INK, m.pages[i] ?? NO_INK))
    return { text: serializeDoc(takeSettings(b, m, c)), lost: drawn.includes(true) || !same(b.bookmarks ?? [], m.bookmarks ?? []) }
}
