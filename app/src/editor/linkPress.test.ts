import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import { EditorState, Prec, type Extension } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { GlobalWindow } from 'happy-dom'
import { openOnRelease } from './linkPress'

const NAMES = [
    'window', 'document', 'Node', 'Element', 'HTMLElement', 'Text', 'Range', 'MutationObserver',
    'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'getSelection', 'Event',
    'MouseEvent', 'Window',
]
const g = globalThis as Record<string, unknown>
const saved: Record<string, unknown> = {}
beforeAll(() => {
    const win = new GlobalWindow() as unknown as Record<string, unknown>
    for (const k of NAMES) {
        saved[k] = g[k]
        g[k] = win[k]
    }
})
afterAll(() => {
    for (const k of NAMES) {
        if (saved[k] === undefined) delete g[k]
        else g[k] = saved[k]
    }
})

let opened = 0
let view: EditorView
const mount = (...more: Extension[]) => {
    opened = 0
    view = new EditorView({
        parent: document.body,
        state: EditorState.create({
            doc: 'a link',
            extensions: [more, openOnRelease(() => () => opened++)],
        }),
    })
}
beforeEach(() => mount())
afterEach(() => view.destroy())
const fire = (type: string, x: number, init: MouseEventInit = {}) => {
    const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, detail: 1, ...init })
    view.contentDOM.dispatchEvent(e)
    return e
}

test('a link opens on the release, not on the press', () => {
    // The press is held back, so the caret does not land in the link and reveal its source.
    expect(fire('mousedown', 10).defaultPrevented).toBe(true)
    expect(opened).toBe(0)
    fire('click', 12)
    expect(opened).toBe(1)
})
test('a drag opens nothing', () => {
    fire('mousedown', 10)
    fire('click', 60)
    expect(opened).toBe(0)
})
test('the middle button opens too', () => {
    fire('mousedown', 10, { button: 1 })
    fire('auxclick', 10, { button: 1 })
    expect(opened).toBe(1)
})
test('a right click, a shift click and the second press of a double click open nothing', () => {
    fire('mousedown', 10, { button: 2 })
    fire('auxclick', 10, { button: 2 })
    fire('mousedown', 10, { shiftKey: true })
    fire('click', 10, { shiftKey: true })
    fire('mousedown', 10, { detail: 2 })
    fire('click', 10, { detail: 2 })
    expect(opened).toBe(0)
})
test('a press left unfinished does not open on a later click', () => {
    view.destroy()
    let taken = false
    mount(EditorView.domEventHandlers({ mousedown: () => taken }))
    fire('mousedown', 10)
    taken = true // a fold arrow or a checkbox takes the next press
    fire('mousedown', 11)
    fire('click', 11)
    expect(opened).toBe(0)
})
test('opening a link in a view only shown leaves the focus where it was', () => {
    view.destroy()
    mount(EditorView.editable.of(false), EditorState.readOnly.of(true))
    const box = document.createElement('textarea')
    document.body.appendChild(box)
    box.focus()
    fire('mousedown', 10)
    fire('click', 10)
    expect(opened).toBe(1)
    expect(document.activeElement === box).toBe(true)
    box.remove()
})
test('only an editable view holds the press back from CodeMirror', () => {
    for (const editable of [true, false]) {
        view.destroy()
        let reached = false
        const next = EditorView.domEventHandlers({ mousedown: () => (reached = true) })
        mount(EditorView.editable.of(editable), Prec.lowest(next)) // the inbox sets only this facet
        fire('mousedown', 10)
        expect(reached).toBe(!editable)
    }
})
