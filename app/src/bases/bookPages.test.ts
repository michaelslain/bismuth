import { describe, expect, test } from 'bun:test'
import {
    BOOK_MEASURE_PX,
    MIN_LINE_CHARS,
    contentsRows,
    endPageText,
    estimatePages,
    fracOf,
    fromGlobal,
    offsetOf,
    pageGeometry,
    pagedReadout,
    pagedSpread,
    pagedTotal,
    runningHeads,
    sectionStarts,
    spreadStartOf,
    stepPaged,
    toGlobal,
} from './bookPages'

const ex = (...pages: number[]) => pages.map(p => ({ pages: p, exact: true }))

describe('book-wide pages', () => {
    const counts = ex(3, 1, 5)
    test('totals and starts', () => {
        expect(pagedTotal(counts)).toEqual({ total: 9, exact: true })
        expect(pagedTotal([...counts, { pages: 2, exact: false }]).exact).toBe(false)
        expect(sectionStarts(counts)).toEqual([0, 3, 4])
    })
    test('toGlobal/fromGlobal round-trip and clamp', () => {
        for (let g = 0; g < 9; g++) expect(toGlobal(counts, fromGlobal(counts, g))).toBe(g)
        expect(fromGlobal(counts, 99)).toEqual({ leaf: 2, page: 4 })
        expect(fromGlobal(counts, -4)).toEqual({ leaf: 0, page: 0 })
        expect(toGlobal(counts, { leaf: 1, page: 7 })).toBe(3)
    })
    test('estimatePages', () => {
        expect(estimatePages(0, 100)).toBe(1)
        expect(estimatePages(250, 100)).toBe(3)
    })
})

describe('spreads', () => {
    test('N = 7 ends on start 6 with one page', () => {
        const c = ex(7)
        expect(spreadStartOf(99, 7, 'spread')).toBe(6)
        const s = pagedSpread(c, 6, 'spread', [false])
        expect(s.left?.folio).toBe(7)
        expect(s.right).toBeUndefined()
        expect(s.endPage).toBe(true)
        expect(pagedReadout(s, 7, true)).toBe('p. 7 // 7')
    })
    test('N = 8 ends on start 6 with two pages', () => {
        const s = pagedSpread(ex(8), 6, 'spread', [false])
        expect(spreadStartOf(7, 8, 'spread')).toBe(6)
        expect(s.endPage).toBe(false)
        expect(pagedReadout(s, 8, true)).toBe('pp. 7–8 // 8')
    })
    test('single layout fills left only', () => {
        const s = pagedSpread(ex(5), 3, 'single', [false])
        expect(s.left?.global).toBe(3)
        expect(s.right).toBeUndefined()
        expect(s.endPage).toBe(false)
        expect(spreadStartOf(9, 5, 'single')).toBe(4)
    })
    test('stepPaged stays put at both ends', () => {
        expect(stepPaged(0, 8, 'spread', -1)).toBe(0)
        expect(stepPaged(6, 8, 'spread', 1)).toBe(6)
        expect(stepPaged(0, 8, 'spread', 1)).toBe(2)
        expect(stepPaged(0, 3, 'single', -1)).toBe(0)
        expect(stepPaged(2, 3, 'single', 1)).toBe(2)
    })
    test('opener only on a section first page', () => {
        const s = pagedSpread(ex(2, 2), 1, 'spread', [true, true])
        expect(s.left?.opener).toBe(false)
        expect(s.right?.opener).toBe(true)
    })
})

describe('heads, readout, contents', () => {
    const heads = ['One', 'Two']
    test('spread heads', () => {
        const s = pagedSpread(ex(2, 2), 1, 'spread', [false, false])
        expect(runningHeads(s, 'spread', heads, 'Walden')).toEqual({ left: 'Walden', right: 'Two' })
    })
    test('single head', () => {
        const s = pagedSpread(ex(2, 2), 2, 'single', [false, false])
        expect(runningHeads(s, 'single', heads, 'Walden')).toEqual({ left: 'Two' })
    })
    test('hidden when the right page is an opener', () => {
        const s = pagedSpread(ex(2, 2), 1, 'spread', [false, true])
        expect(runningHeads(s, 'spread', heads, 'Walden')).toEqual({})
    })
    test('hidden when the left page is an opener', () => {
        const s = pagedSpread(ex(2, 2), 0, 'spread', [true, false])
        expect(runningHeads(s, 'spread', heads, 'Walden')).toEqual({})
    })
    test('estimates carry a tilde', () => {
        const s = pagedSpread(ex(8), 0, 'spread', [false])
        expect(pagedReadout(s, 412, false)).toBe('pp. 1–2 // ~412')
        expect(contentsRows(heads, [0, 6], false, 1)).toEqual([
            { label: 'One', detail: '~1', current: false },
            { label: 'Two', detail: '~7', current: true },
        ])
        expect(contentsRows(heads, [0, 6], true, 0)[1].detail).toBe('7')
    })
    test('end page text', () => expect(endPageText('Walden')).toBe('end // Walden'))
})

describe('offsets', () => {
    test('fracOf and offsetOf clamp', () => {
        expect(fracOf(5, 10)).toBe(0.5)
        expect(fracOf(50, 10)).toBe(1)
        expect(fracOf(-1, 10)).toBe(0)
        expect(fracOf(3, 0)).toBe(0)
        expect(offsetOf(0.55, 10)).toBe(6)
        expect(offsetOf(2, 10)).toBe(10)
        expect(offsetOf(-1, 10)).toBe(0)
    })
})

describe('pageGeometry', () => {
    const chrome = { margin: 16, padX: 32, padY: 24, gutter: 48 }
    const charWidth = 8
    const geo = (w: number, textScale = 1, h = 800) =>
        pageGeometry({ pane: { w, h }, requested: 'spread', textScale, charWidth, chrome })
    // two 45-char columns plus the sheet's padding and gutter, plus the pane margins
    const edge = (ts: number) => 2 * MIN_LINE_CHARS * charWidth * ts + 2 * chrome.padX + chrome.gutter + 2 * chrome.margin

    test('falls to single exactly where two columns stop fitting', () => {
        for (const ts of [1, 1.25]) {
            expect(geo(edge(ts), ts).layout).toBe('spread')
            expect(geo(edge(ts) - 1, ts).layout).toBe('single')
        }
        const s = geo(edge(1) - 1)
        expect(s.gutter).toBe(0)
    })
    test('column never exceeds the measure', () => {
        for (const ts of [1, 1.5]) {
            expect(geo(3000, ts).column).toBeLessThanOrEqual(BOOK_MEASURE_PX * ts)
            expect(geo(300, ts).column).toBeLessThanOrEqual(BOOK_MEASURE_PX * ts)
        }
    })
    test('sheet height is a whole number of lines plus padding', () => {
        for (const ts of [1, 1.25]) {
            for (const h of [500, 777, 1200]) {
                const g = geo(1400, ts, h)
                expect(g.lines * g.line + 2 * g.line + 2 * chrome.padY).toBe(g.sheet.h)
            }
        }
    })
    test('sheet width and font scale', () => {
        const g = geo(1400, 1.25)
        expect(g.font).toBe(20)
        expect(g.line).toBe(30)
        expect(g.sheet.w).toBe(2 * chrome.padX + 2 * g.column + g.gutter)
        expect(geo(500).sheet.w).toBe(2 * chrome.padX + geo(500).column)
    })
    test('lines never below 1', () => {
        expect(geo(1400, 1, 10).lines).toBe(1)
    })
})
