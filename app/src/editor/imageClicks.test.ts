// Which images of the text a click opens, and which clicks stay with the text around them.
import { GlobalWindow } from 'happy-dom'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { EditorView } from '@codemirror/view'
import { imageClicks } from './imageClicks'

// Another file's globals are put back as they were: a name that was absent is removed again.
const NAMES = ['window', 'document', 'navigator', 'MouseEvent', 'MutationObserver', 'Element', 'Node', 'HTMLElement', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']
const saved = new Map<string, PropertyDescriptor | undefined>()

beforeAll(() => {
    const win = new GlobalWindow() as unknown as Record<string, unknown>
    for (const name of NAMES) {
        saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
        Object.defineProperty(globalThis, name, { value: name === 'window' ? win : win[name], configurable: true, writable: true })
    }
})
afterAll(() => {
    for (const [name, was] of saved) {
        if (was) Object.defineProperty(globalThis, name, was)
        else delete (globalThis as Record<string, unknown>)[name]
    }
})

let opened: Element[]
let inner: string[]
let paneTook: number
let paneClaimed: boolean
let links: string[]
beforeEach(() => {
    opened = []
    inner = []
    paneTook = 0
    paneClaimed = false
    links = []
})

/** An editor with `html` in it as a widget would draw it, whose own listeners log to `inner`. */
function mount(html: string, doc = ''): { img: HTMLImageElement; view: EditorView } {
    const pane = document.createElement('div')
    document.body.appendChild(pane)
    pane.addEventListener('mousedown', e => {
        paneTook++
        paneClaimed = e.defaultPrevented
    })
    const view = new EditorView({ parent: pane, doc, extensions: [imageClicks(img => opened.push(img), url => links.push(url))] })
    const widget = document.createElement('div')
    widget.innerHTML = html
    for (const type of ['mousedown', 'click'])
        widget.addEventListener(type, e => {
            inner.push(type)
            e.stopPropagation()
        })
    view.dom.appendChild(widget)
    const img = widget.querySelector('img')!
    Object.defineProperty(img, 'complete', { value: true, configurable: true })
    Object.defineProperty(img, 'naturalWidth', { value: 40, configurable: true })
    return { img, view }
}

function click(el: Element, init: MouseEventInit = {}, releaseX = 0): void {
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, ...init }))
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: releaseX, ...init }))
}

const EMBED = '<div class="cm-embed-block"><img class="cm-embed-img" src="a.png"></div>'
const INLINE = '<span class="cm-embed-inline"><img class="cm-embed-img" src="a.png"></span>'

describe('imageClicks', () => {
    for (const [what, html] of [
        ['an embed', EMBED],
        ['a table cell', '<div class="cm-table-wrap"><table><tr><td><img src="a.png"></td></tr></table></div>'],
        ['raw html', '<div class="cm-html-block"><img src="a.png"></div>'],
        ['a callout', '<div class="cm-callout-wrap"><img src="a.png"></div>'],
    ])
        test(`a click on an image in ${what} opens it, and the widget sees nothing`, () => {
            const { img, view } = mount(html!)
            click(img)
            expect(opened).toEqual([img])
            expect(inner).toEqual([])
            expect(paneTook).toBe(1)
            // a board card around the editor reads this as its press taken
            expect(paneClaimed).toBe(true)
            view.destroy()
        })

    test('a click with a modifier key, or another button, is the widget’s', () => {
        const { img, view } = mount(EMBED)
        for (const init of [{ shiftKey: true }, { metaKey: true }, { ctrlKey: true }, { altKey: true }, { button: 2 }]) click(img, init)
        expect(opened).toEqual([])
        expect(inner).toHaveLength(10)
        view.destroy()
    })

    test('a drag that starts on an image opens nothing', () => {
        const { img, view } = mount(EMBED)
        click(img, {}, 40)
        expect(opened).toEqual([])
        view.destroy()
    })

    test('an image inside a link opens the link', () => {
        const { img, view } = mount('<div class="cm-html-block"><a href="https://example.com"><img src="a.png"></a></div>')
        click(img)
        expect(opened).toEqual([])
        expect(inner).toEqual(['mousedown', 'click'])
        view.destroy()
    })

    test('an image of a live block, or one that did not load, is left alone', () => {
        const live = mount(`<div class="bismuth-query-block">${EMBED}</div>`)
        click(live.img)
        live.view.destroy()
        const broken = mount(EMBED)
        Object.defineProperty(broken.img, 'naturalWidth', { value: 0, configurable: true })
        click(broken.img)
        broken.view.destroy()
        expect(opened).toEqual([])
    })

    test('an image in an editor inside this one is that editor’s', () => {
        const { img, view } = mount(`<div class="cm-editor">${EMBED}</div>`)
        click(img)
        expect(opened).toEqual([])
        view.destroy()
    })

    test('an image that is a markdown link’s words opens the address', () => {
        const doc = '[![b](a.png)](https://example.com/ci "title")![c](c.png)'
        const { img, view } = mount(INLINE, doc)
        view.posAtDOM = () => 1
        click(img)
        click(img, { detail: 2 })
        expect(opened).toEqual([])
        expect(links).toEqual(['https://example.com/ci'])
        // the image right after the link is not in it
        view.posAtDOM = () => doc.indexOf('![c]')
        click(img)
        expect(opened).toEqual([img])
        view.destroy()
    })

    test('another pane gives the keyboard up, an editor around this one keeps it', () => {
        const { img, view } = mount(EMBED)
        const other = document.createElement('input')
        document.body.appendChild(other)
        other.focus()
        click(img)
        expect(document.activeElement).not.toBe(other)

        const outer = document.createElement('div')
        outer.className = 'cm-editor'
        outer.append(other, view.dom)
        document.body.appendChild(outer)
        other.focus()
        click(img)
        expect(document.activeElement).toBe(other)
        view.destroy()
    })
})
