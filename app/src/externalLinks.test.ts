import { describe, expect, test } from 'bun:test'
import { GlobalWindow } from 'happy-dom'
import { installExternalLinkGuard, isExternalHref } from './externalLinks'

const o = 'http://localhost:1420'
test('external hrefs', () => {
    expect(isExternalHref('https://example.com', o)).toBe(true)
    expect(isExternalHref('mailto:a@b.c', o)).toBe(true)
    expect(isExternalHref('http://localhost:1420/x', o)).toBe(false)
    expect(isExternalHref('#heading', o)).toBe(false)
    expect(isExternalHref('notes/x.md', o)).toBe(false)
})

describe('the click guard', () => {
    const setup = () => {
        const win = new GlobalWindow({ url: o })
        const doc = win.document as unknown as Document
        doc.body.innerHTML = '<a href="https://example.com/a">a long link</a>'
        const opened: string[] = []
        installExternalLinkGuard(url => opened.push(url), doc)
        const fire = (type: string, x: number, detail = 1) =>
            doc.querySelector('a')!.dispatchEvent(
                new win.MouseEvent(type, {
                    bubbles: true,
                    cancelable: true,
                    clientX: x,
                    detail,
                }) as unknown as Event,
            )
        return { opened, fire }
    }
    test('a click opens the link', () => {
        const { opened, fire } = setup()
        fire('mousedown', 10)
        expect(opened).toEqual([])
        fire('click', 12)
        expect(opened).toEqual(['https://example.com/a'])
    })
    test('a drag along the link opens nothing', () => {
        const { opened, fire } = setup()
        fire('mousedown', 10)
        fire('click', 60)
        expect(opened).toEqual([])
    })
    test('a double click opens the link once', () => {
        const { opened, fire } = setup()
        for (const detail of [1, 2]) {
            fire('mousedown', 10, detail)
            fire('click', 10, detail)
        }
        expect(opened).toEqual(['https://example.com/a'])
    })
    test('a click from the keyboard opens, wherever the last press was', () => {
        const { opened, fire } = setup()
        fire('mousedown', 60)
        fire('click', 0, 0)
        expect(opened).toEqual(['https://example.com/a'])
    })
})
