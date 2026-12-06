// Page arithmetic for the paged book reader: geometry, book-wide page pairing, heads, readout.
// The types and constants are fixed here so the reader's other pieces build against them; the
// functions sit below them.

export const BOOK_TEXT_PX = 16 // body size at reader.textScale 1
export const BOOK_LINE_PX = 24 // body line at reader.textScale 1
export const BOOK_MEASURE_PX = 430 // widest text column at reader.textScale 1
export const MIN_LINE_CHARS = 45 // narrowest readable column, in average characters
export const OPENER_LINES = 3 // a chapter title's slot, in body lines

export type PagedLayout = 'spread' | 'single'

export type PageGeometry = {
    layout: PagedLayout
    font: number // px, BOOK_TEXT_PX * textScale
    line: number // px, BOOK_LINE_PX * textScale
    column: number // px width of one page's text column
    lines: number // body lines per page (>= 1)
    gutter: number // px between the two text columns of a spread (0 in single)
    sheet: { w: number; h: number } // the sheet's outer box, px
}

export type SectionCount = { pages: number; exact: boolean }

export type PageRef = { leaf: number; page: number } // page within its section, from 0

export type PagedSide = PageRef & { global: number; folio: number; opener: boolean }

export type PagedSpread = { start: number; left?: PagedSide; right?: PagedSide; endPage: boolean }

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))

export function pageGeometry(i: {
    pane: { w: number; h: number }
    requested: PagedLayout
    textScale: number
    charWidth: number // average px per character of the prose font at BOOK_TEXT_PX
    chrome: { margin: number; padX: number; padY: number; gutter: number }
}): PageGeometry {
    const { pane, textScale, chrome } = i
    const font = BOOK_TEXT_PX * textScale
    const line = BOOK_LINE_PX * textScale
    const avail = pane.w - 2 * chrome.margin
    const minColumn = MIN_LINE_CHARS * i.charWidth * textScale
    const measure = BOOK_MEASURE_PX * textScale
    const spread = i.requested === 'spread' && 2 * minColumn + 2 * chrome.padX + chrome.gutter <= avail
    const layout: PagedLayout = spread ? 'spread' : 'single'
    const gutter = spread ? chrome.gutter : 0
    const fits = spread ? (avail - 2 * chrome.padX - gutter) / 2 : avail - 2 * chrome.padX
    const column = Math.max(0, Math.min(measure, fits))
    const lines = Math.max(1, Math.floor((pane.h - 2 * chrome.margin - 2 * chrome.padY) / line) - 2)
    return {
        layout,
        font,
        line,
        column,
        lines,
        gutter,
        sheet: { w: 2 * chrome.padX + column * (spread ? 2 : 1) + gutter, h: 2 * chrome.padY + (lines + 2) * line },
    }
}

export function estimatePages(chars: number, charsPerPage: number): number {
    return Math.max(1, Math.ceil(chars / charsPerPage))
}

export function pagedTotal(counts: readonly SectionCount[]): { total: number; exact: boolean } {
    return { total: counts.reduce((n, c) => n + c.pages, 0), exact: counts.every(c => c.exact) }
}

export function sectionStarts(counts: readonly SectionCount[]): number[] {
    const out: number[] = []
    let at = 0
    for (const c of counts) {
        out.push(at)
        at += c.pages
    }
    return out
}

export function toGlobal(counts: readonly SectionCount[], at: PageRef): number {
    if (!counts.length) return 0
    const leaf = clamp(at.leaf, 0, counts.length - 1)
    const page = clamp(at.page, 0, Math.max(0, counts[leaf].pages - 1))
    return sectionStarts(counts)[leaf] + page
}

export function fromGlobal(counts: readonly SectionCount[], global: number): PageRef {
    const { total } = pagedTotal(counts)
    if (total <= 0) return { leaf: 0, page: 0 }
    const g = clamp(global, 0, total - 1)
    const starts = sectionStarts(counts)
    for (let leaf = counts.length - 1; leaf >= 0; leaf--) {
        if (counts[leaf].pages > 0 && starts[leaf] <= g) return { leaf, page: g - starts[leaf] }
    }
    return { leaf: 0, page: 0 }
}

export function spreadStartOf(global: number, total: number, layout: PagedLayout): number {
    const last = Math.max(0, total - 1)
    const g = clamp(global, 0, last)
    if (layout === 'single') return g
    return Math.min(g - (g % 2), Math.floor(last / 2) * 2)
}

export function stepPaged(start: number, total: number, layout: PagedLayout, dir: 1 | -1): number {
    const next = start + dir * (layout === 'spread' ? 2 : 1)
    return next < 0 || next >= total ? start : next
}

export function pagedSpread(
    counts: readonly SectionCount[],
    start: number,
    layout: PagedLayout,
    openers: readonly boolean[],
): PagedSpread {
    const { total } = pagedTotal(counts)
    const side = (global: number): PagedSide => {
        const ref = fromGlobal(counts, global)
        return { ...ref, global, folio: global + 1, opener: !!openers[ref.leaf] && ref.page === 0 }
    }
    if (total <= 0) return { start, endPage: false }
    const left = side(start)
    if (layout === 'single') return { start, left, endPage: false }
    if (start + 1 < total) return { start, left, right: side(start + 1), endPage: false }
    return { start, left, endPage: start + 1 === total }
}

export function runningHeads(
    s: PagedSpread,
    layout: PagedLayout,
    heads: readonly string[],
    bookTitle: string,
): { left?: string; right?: string } {
    if (s.left?.opener || s.right?.opener) return {}
    if (layout === 'single') return { left: s.left ? heads[s.left.leaf] : undefined }
    return { left: s.left ? bookTitle : undefined, right: s.right ? heads[s.right.leaf] : undefined }
}

export function pagedReadout(s: PagedSpread, total: number, exact: boolean): string {
    const of = `${exact ? '' : '~'}${total}`
    if (s.left && s.right) return `pp. ${s.left.folio}–${s.right.folio} // ${of}`
    const only = s.left ?? s.right
    return `p. ${only ? only.folio : s.start + 1} // ${of}`
}

export function endPageText(bookTitle: string): string {
    return `end // ${bookTitle}`
}

export function contentsRows(
    heads: readonly string[],
    starts: readonly number[],
    exact: boolean,
    current: number,
): { label: string; detail: string; current: boolean }[] {
    return heads.map((label, i) => ({
        label,
        detail: `${exact ? '' : '~'}${(starts[i] ?? 0) + 1}`,
        current: i === current,
    }))
}

export function fracOf(offset: number, length: number): number {
    return length <= 0 ? 0 : clamp(offset / length, 0, 1)
}

export function offsetOf(frac: number, length: number): number {
    return clamp(Math.round(frac * length), 0, Math.max(0, length))
}
