import { describe, expect, test } from 'bun:test'
import { emptyDoc, parseDoc, serializeDoc, type DrawingDoc } from '../../../core/src/drawing/model'
import { mergeInk as merge } from './mergeInk'

/** The merged text, or null when ink or bookmarks were lost. */
const mergeInk = (...args: Parameters<typeof merge>) => {
    const got = merge(...args)
    return got && !got.lost ? got.text : null
}

const stroke = (n: number) => ({ t: 'pen' as const, c: '#000', w: 2, pts: [n, n, 255] })
/** A sidecar with one page per entry, each holding a stroke per number. */
const ink = (pages: number[][], more: Partial<DrawingDoc> = {}) =>
    serializeDoc({ ...emptyDoc(), ...more, pages: pages.map(ns => ({ strokes: ns.map(stroke) })) })
const read = (text: string | null) => text && parseDoc(text).pages.map(p => p.strokes.map(s => s.pts[0]))
const mark = (id: string, page: number, label = id) => ({ id, page, label }) as NonNullable<DrawingDoc['bookmarks']>[number]
const marks = (text: string | null) => parseDoc(text!).bookmarks?.map(b => b.label)

describe('mergeInk', () => {
    test('two windows drawing on different pages keep both', () => {
        expect(read(mergeInk(ink([[1], [2], []]), ink([[1, 10], [2], []]), ink([[1], [2], [30]])))).toEqual([[1, 10], [2], [30]])
        expect(read(mergeInk('', ink([[], [10]]), ink([[20], []])))).toEqual([[20], [10]])
        expect(read(mergeInk('', ink([[10]]), ink([[]], { dark: true })))).toEqual([[10]])
    })

    test('a page drawn on in both keeps both windows\' strokes', () => {
        expect(read(mergeInk(ink([[1], [2]]), ink([[1, 10], [2]]), ink([[1, 20], [2]])))).toEqual([[1, 20, 10], [2]])
        // the base unreadable as a page (a read that failed in between): nothing on the page is dropped
        expect(read(mergeInk(ink([[1]]), ink([[1, 10, 11]]), ink([[1, 20]])))).toEqual([[1, 20, 10, 11]])
    })

    test('a stroke erased in one window is gone, and one erased in both is not taken twice', () => {
        expect(read(mergeInk(ink([[1, 2, 3]]), ink([[1, 3]]), ink([[1, 2, 3, 20]])))).toEqual([[1, 3, 20]])
        expect(read(mergeInk(ink([[1, 2, 3]]), ink([[1, 3, 10]]), ink([[1, 3]])))).toEqual([[1, 3, 10]])
        // two equal strokes, one erased: the other stays
        expect(read(mergeInk(ink([[2, 2]]), ink([[2]]), ink([[2, 2, 5]])))).toEqual([[2, 5]])
    })

    test('highlights in a sealed pdf\'s sidecar merge by id', () => {
        const hl = (id: string, c = 'hl') => ({ id, c, rects: [{ x: 1, y: 1, w: 1, h: 1 }] })
        const page = (...hs: ReturnType<typeof hl>[]) => serializeDoc({ ...emptyDoc(), pages: [{ strokes: [], highlights: hs }] })
        const ids = (t: string | null) => parseDoc(t!).pages[0]!.highlights?.map(h => `${h.id}${h.c}`)
        expect(ids(mergeInk(page(hl('a')), page(hl('a'), hl('b')), page(hl('a'), hl('c'))))).toEqual(['ahl', 'chl', 'bhl'])
        // recoloured here and removed there: the recoloured one stays, so nothing is lost
        expect(ids(mergeInk(page(hl('a'), hl('b')), page(hl('a', '#f00'), hl('b')), page(hl('b'))))).toEqual(['bhl', 'a#f00'])
        expect(ids(mergeInk(page(hl('a'), hl('b')), page(hl('b')), page(hl('a'), hl('b'))))).toEqual(['bhl'])
    })

    test('ink made for another order of the pages is refused', () => {
        expect(mergeInk(ink([[1], [], []]), ink([[1], [7], []]), ink([[1], [], []], { arranged: 'x' }))).toBeNull()
        expect(mergeInk(ink([[1]], { arranged: 'x' }), ink([[1, 2]], { arranged: 'x' }), ink([[1]], { arranged: 'y' }))).toBeNull()
        expect(read(mergeInk(ink([[1]], { arranged: 'x' }), ink([[1, 2]], { arranged: 'x' }), ink([[1], [3]], { arranged: 'x' })))).toEqual([[1, 2], [3]])
        expect(mergeInk(ink([[1]]), ink([[1, 2]]), 'not a drawing')).toBeNull()
    })

    test('a setting still goes through then, and the pages stay as they are on disk', () => {
        const got = merge(ink([[1]]), ink([[1, 2]], { dark: true }), ink([[], [1]], { arranged: 'x' }))!
        expect(got.lost).toBe(true)
        expect(read(got.text)).toEqual([[], [1]])
        expect(parseDoc(got.text)).toMatchObject({ dark: true, arranged: 'x' })
        expect(merge(ink([[1]]), ink([[1]], { dark: true }), ink([[], [1]], { arranged: 'x' }))!.lost).toBe(false)
    })

    test('a page only written differently is not a change', () => {
        const old = JSON.stringify({ ...emptyDoc(), pages: [{ strokes: [stroke(1)] }, { strokes: [], highlights: [] }] })
        expect(read(mergeInk(old, ink([[1, 10], []]), ink([[1], [20]])))).toEqual([[1, 10], [20]])
    })

    test('a setting changed here is kept, one changed there stays, one removed here goes', () => {
        const got = parseDoc(mergeInk(ink([[1]], { mergeMethod: 'ai' }), ink([[1]], { dark: true }), ink([[1]], { mergeMethod: 'ai', margin: { w: 1 } as never }))!)
        expect(got.dark).toBe(true)
        expect(got.margin).toBeDefined()
        expect(got.mergeMethod).toBeUndefined()
    })

    test('bookmarks added, renamed and removed on both sides', () => {
        const base = ink([[1]], { bookmarks: [mark('a', 0), mark('b', 1), mark('c', 2)] })
        const mine = ink([[1]], { bookmarks: [mark('a', 0, 'A'), mark('c', 2), mark('mine', 3)] })
        const theirs = ink([[1]], { bookmarks: [mark('a', 0), mark('b', 1), mark('theirs', 4)] })
        expect(marks(mergeInk(base, mine, theirs))).toEqual(['A', 'theirs', 'mine'])
        expect(marks(mergeInk(ink([[1]]), ink([[1]], { bookmarks: [mark('m', 0)] }), ink([[1]], { bookmarks: [mark('t', 2)] })))).toEqual(['t', 'm'])
    })
})
