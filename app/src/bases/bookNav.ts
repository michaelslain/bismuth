// app/src/bases/bookNav.ts
// Pure navigation maths for the book view: how big a page is in a pane, which layout the pane can
// hold, which leaf stays on screen when the layout changes, and what a key press means. No
// framework imports.
import { clamp } from '../math'
import {
    spreadFor,
    type BookLayout,
    type Spread,
} from '../../../core/src/bases/bookPages'

/** Narrowest a page may be before the pane drops to one page. */
export const PAGE_MIN_W = 280
/** Width over height of a page. */
export const PAGE_ASPECT = 3 / 4
/** A text page's width over height when the scans are no reading shape (a wide photo). */
export const TEXT_PAGE_ASPECT = 2 / 3

/** One odd photo cannot make a book unreadable: a page is never narrower or wider than this. */
export const PAGE_ASPECT_MIN = 0.5
export const PAGE_ASPECT_MAX = 1.6

/** A page aspect kept inside [PAGE_ASPECT_MIN, PAGE_ASPECT_MAX]; the default when not a number. */
export function clampAspect(aspect: number): number {
    if (!Number.isFinite(aspect) || aspect <= 0) return PAGE_ASPECT
    return clamp(aspect, PAGE_ASPECT_MIN, PAGE_ASPECT_MAX)
}

export type BookFit = {
    layout: BookLayout
    /** True when the pane cannot hold two pages at `PAGE_MIN_W` each. */
    spreadDisabled: boolean
    /** One page, CSS px. */
    pageSize: { w: number; h: number }
}

/** Fits the requested layout into `pane`: falls back to single when two pages would be narrower
 *  than `PAGE_MIN_W`, and scales the pages to the height or the width, whichever binds. */
export function fitBook(
    pane: { w: number; h: number },
    requested: BookLayout,
    pageAspect: number = PAGE_ASPECT,
): BookFit {
    const aspect = clampAspect(pageAspect)
    const spreadDisabled = pane.w < PAGE_MIN_W * 2
    const layout: BookLayout =
        requested === 'spread' && !spreadDisabled ? 'spread' : 'single'
    const pages = layout === 'spread' ? 2 : 1
    const w = Math.max(0, Math.min(pane.w / pages, pane.h * aspect))
    return { layout, spreadDisabled, pageSize: { w, h: w / aspect } }
}

/** The leaf to keep when the layout changes from `from` to `to`: the right page of the spread on
 *  screen (the only page, in single layout), so the page being read stays on screen. */
export function retargetLeaf(
    leaf: number,
    count: number,
    from: BookLayout,
    to: BookLayout,
): number {
    if (from === to) return leaf
    const s = spreadFor(leaf, count, from)
    return s.right ?? s.left ?? 0
}

/** +1 for the next-page binding, -1 for the previous-page binding, null for any other key.
 *  `match` is `matchesKeybinding`, injected so this stays framework-free. */
export function stepFromKey<E>(
    e: E,
    bindings: { next: string | undefined; prev: string | undefined },
    match: (e: E, setting: string | undefined) => boolean,
): 1 | -1 | null {
    if (match(e, bindings.next)) return 1
    if (match(e, bindings.prev)) return -1
    return null
}

/** The bar readout for the spread on screen: `p. 1 / 48`, or `pp. 2–3 / 48` for two pages. */
/** The page number under the book, the way a reading app prints it: `16–17 of 31` on a spread,
 *  `1 of 31` for a lone page. */
export function folioFor(spread: Spread, count: number): string {
    const { left, right } = spread
    if (left !== undefined && right !== undefined) return `${left + 1}–${right + 1} of ${count}`
    return `${(right ?? left ?? 0) + 1} of ${count}`
}

/** True once every PDF among `refs` has answered with its page count (a failed count answers 0). */
export const pageCountsKnown = (refs: { file: string; kind: string }[], counts: ReadonlyMap<string, number>): boolean =>
    refs.every(r => (r.kind !== 'pdf' && r.kind !== 'epub') || counts.has(r.file))

/** Whether a server change touched `file`'s text, which lives in its companion note. No paths says only that something changed. */
export const transcriptChanged = (paths: string[], file: string): boolean => paths.length === 0 || paths.includes(`${file}.md`)

/** Where you are in a document: page (from 1) of count, the one counter every reader shows. */
export const pageReadout = (page: number, count: number): string => `p. ${page} / ${count}`

export function readoutFor(spread: Spread, count: number): string {
    const { left, right } = spread
    if (left !== undefined && right !== undefined)
        return `pp. ${left + 1}–${right + 1} / ${count}`
    const only = right ?? left ?? 0
    return pageReadout(only + 1, count)
}

/** Where you are in an epub: chapter (from 1) of count, the epub's form of `pageReadout`. */
export const chapterReadout = (chapter: number, count: number): string => `ch. ${chapter} / ${count}`

/** An epub section's divider label: the chapter's title, `chapter N` when the book names none. */
export const chapterLabel = (index: number, title: string | undefined): string => title?.trim() || `chapter ${index}`

/** Marks that carry no words in a heading line: emphasis stars and underscores, code ticks, link syntax. */
const plainHeading = (line: string): string =>
    line
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/[*_`]+/g, '')
        .replace(/\s+/g, ' ')
        .trim()

/** An all-caps title read as a sentence (`TECHNOLOGY AND POWER` becomes `Technology and power`); one word stays. */
const sentenceCase = (t: string): string => {
    if (!/\s/.test(t) || t !== t.toUpperCase() || t === t.toLowerCase()) return t
    const lower = t.toLowerCase()
    return lower.charAt(0).toUpperCase() + lower.slice(1)
}

/** The plain text of a section's first heading, when its first block is one. */
export const leadingHeading = (text: string): string | undefined => {
    const first = text.split('\n').find(l => l.trim())
    const m = first && /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/.exec(first)
    const plain = m ? plainHeading(m[1]!) : ''
    return plain ? sentenceCase(plain) : undefined
}

/** A section holding only a picture: an epub's cover jacket. */
export const isImageOnly = (text: string): boolean => {
    if (!/!\[[^\]]*\]\([^)]*\)/.test(text)) return false
    const rest = text
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .split('\n')
        .filter(l => !/^\s{0,3}#{1,6}\s/.test(l))
        .join('')
    return !rest.trim()
}

/** The cover is the epub's first section when it is only a picture: no opener, folio or running head. */
export const isCoverSection = (index: number, text: string): boolean => index === 1 && isImageOnly(text)

/**
 * An epub section's title, for its opener, running head and contents row: the book's own chapter title,
 * else its first heading when the section opens on one. None when it has neither, so no opener is printed
 * (`chapterLabel` is then only the fallback for a readout). The cover has no title.
 */
export const sectionTitle = (index: number, navTitle: string | undefined, text: string): string | undefined => {
    if (isCoverSection(index, text)) return undefined
    return navTitle?.trim() || leadingHeading(text)
}
