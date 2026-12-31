// When the heading left out under the title may come and go in a mounted editor: never under a press.
import { GlobalWindow } from 'happy-dom'
import { afterAll, beforeAll, expect, jest, test } from 'bun:test'
import { EditorView, WidgetType } from '@codemirror/view'
import { noteTitleField } from './noteTitleField'

// Another file's globals are put back as they were: a name that was absent is removed again.
const NAMES = ['window', 'document', 'navigator', 'MouseEvent', 'KeyboardEvent', 'Event', 'MutationObserver', 'Element', 'Node', 'HTMLElement', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']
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

class Stub extends WidgetType {
    toDOM(): HTMLElement {
        return document.createElement('div')
    }
}

const NOTE = '---\ntags: [food]\n---\n# Groceries\n- milk\n'
const HEADING = NOTE.indexOf('# Groceries')

const mounted = (run: (view: EditorView, shown: () => boolean) => void) => {
    jest.useFakeTimers()
    const view = new EditorView({ doc: NOTE, extensions: [noteTitleField(() => 'Groceries', () => new Stub())], parent: document.body })
    try {
        run(view, () => view.contentDOM.textContent!.includes('Groceries'))
    } finally {
        view.destroy()
        jest.useRealTimers()
    }
}
const press = (view: EditorView, button = 0) => view.contentDOM.dispatchEvent(new MouseEvent('mousedown', { button, bubbles: true, cancelable: true }))
const caret = (view: EditorView, anchor: number) => view.dispatch({ selection: { anchor } })

test('the heading leaves only once a click, and a second one after it, is over', () =>
    mounted((view, shown) => {
        caret(view, HEADING)
        press(view)
        caret(view, NOTE.length)
        expect(shown()).toBe(true)
        jest.advanceTimersByTime(5000)
        expect(shown()).toBe(true)
        window.dispatchEvent(new MouseEvent('mouseup'))
        jest.advanceTimersByTime(300)
        press(view)
        jest.advanceTimersByTime(5000)
        expect(shown()).toBe(true)
        window.dispatchEvent(new MouseEvent('mouseup'))
        jest.advanceTimersByTime(600)
        expect(shown()).toBe(false)
    }))

test('a selection dragged over the heading and back leaves it shown until the press is over', () =>
    mounted((view, shown) => {
        press(view)
        expect(shown()).toBe(false)
        view.dispatch({ selection: { anchor: NOTE.length, head: HEADING } })
        expect(shown()).toBe(true)
        caret(view, NOTE.length)
        expect(shown()).toBe(true)
        window.dispatchEvent(new MouseEvent('mouseup'))
        jest.advanceTimersByTime(600)
        expect(shown()).toBe(false)
    }))

test('a key ends a press whose mouseup never came, and the right button starts none', () =>
    mounted((view, shown) => {
        caret(view, HEADING)
        press(view)
        caret(view, NOTE.length)
        view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true }))
        expect(shown()).toBe(false)
        caret(view, HEADING)
        press(view, 2)
        caret(view, NOTE.length)
        expect(shown()).toBe(false)
    }))

test('an editor closed before the wait is over is left alone', () =>
    mounted(view => {
        caret(view, HEADING)
        press(view)
        window.dispatchEvent(new MouseEvent('mouseup'))
        view.destroy()
        expect(() => jest.advanceTimersByTime(600)).not.toThrow()
    }))
