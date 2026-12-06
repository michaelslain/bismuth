import { expect, test } from 'bun:test'
import { epubPaneState } from './previewPanes'

const at = (leaf: number | undefined, count: number, title?: string) =>
    epubPaneState({ path: 'a/book.epub', mode: 'text', leaf, count, title })

test('an epub pane reports its chapter as the page, as paged text with no zoom', () => {
    const s = at(1, 5, 'Where I Lived')
    expect(s).toEqual({
        path: 'a/book.epub',
        kind: 'pdf',
        page: 2,
        pageCount: 5,
        zoom: 1,
        mode: 'text',
        chapter: { index: 2, count: 5, title: 'Where I Lived' },
    })
    expect(s.page).toBe(s.chapter?.index)
})

test('before the reader reports, the chapter is the first', () => {
    expect(at(undefined, 5, 'One').chapter?.index).toBe(1)
})

test('a leaf past the last chapter clamps to it', () => {
    expect(at(99, 5, 'x').chapter?.index).toBe(5)
    expect(at(99, 5, 'x').page).toBe(5)
})

test('a book with no chapters known yet reports chapter 1 of 0', () => {
    const s = at(3, 0, undefined)
    expect(s.chapter).toEqual({ index: 1, count: 0, title: 'chapter 1' })
    expect(s.pageCount).toBe(0)
})

test('an empty title reads chapter N', () => {
    expect(at(2, 5, '').chapter?.title).toBe('chapter 3')
    expect(at(2, 5, '  ').chapter?.title).toBe('chapter 3')
})
