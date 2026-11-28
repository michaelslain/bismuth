// app/src/editor/posAtCoordsNoRects.test.ts
//
// Pointing at a line whose text yields no usable client rects must not throw. In the desktop app
// (native WebKit) that is a horizontal rule written as `** **`, `****` or `__ __`: live preview
// renders it as hidden syntax, and CodeMirror's `posAtCoords` (called on pointer moves and hover
// pauses) read `side.top` with neither a rect above nor below the pointer and threw
// "undefined is not an object (evaluating 'p.top')". @codemirror/view 6.43.11 guards it.
//
// happy-dom gives every Range empty client rects, which is exactly that state; the stub below
// makes it explicit so the test keeps meaning it if happy-dom starts reporting rects.
import { GlobalWindow } from 'happy-dom'
import { test, expect, beforeAll, afterAll } from 'bun:test'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'

const DOM_GLOBALS = [
    'document',
    'window',
    'navigator',
    'Node',
    'Element',
    'HTMLElement',
    'Text',
    'DocumentFragment',
    'MouseEvent',
    'getComputedStyle',
    'MutationObserver',
    'Range',
    'NodeFilter',
    'DOMRect',
    'ResizeObserver',
    'requestAnimationFrame',
    'cancelAnimationFrame',
    'getSelection',
    'Selection',
    'Window',
]
const installed: string[] = []

beforeAll(() => {
    const win = new GlobalWindow()
    for (const key of DOM_GLOBALS) {
        if (!(key in globalThis) && key in win) {
            ;(globalThis as Record<string, unknown>)[key] = (
                win as unknown as Record<string, unknown>
            )[key]
            installed.push(key)
        }
    }
})

afterAll(() => {
    for (const key of installed) delete (globalThis as Record<string, unknown>)[key]
})

test('posAtCoords over a line with no client rects returns a position instead of throwing', () => {
    const RangeProto = (globalThis as unknown as { Range: { prototype: Range } }).Range.prototype
    const original = RangeProto.getClientRects
    RangeProto.getClientRects = () => [] as unknown as DOMRectList
    const parent = document.createElement('div')
    document.body.appendChild(parent)
    const view = new EditorView({
        state: EditorState.create({ doc: '****\n****\nplain' }),
        parent,
    })
    try {
        const line = view.lineBlockAt(0)
        const y = view.documentTop + (line.top + line.bottom) / 2
        let pos: number | null = null
        expect(() => {
            pos = view.posAtCoords({ x: 5, y })
        }).not.toThrow()
        expect(pos).toBeGreaterThanOrEqual(0)
        expect(pos!).toBeLessThanOrEqual(view.state.doc.line(1).to)
    } finally {
        view.destroy()
        parent.remove()
        RangeProto.getClientRects = original
    }
})
