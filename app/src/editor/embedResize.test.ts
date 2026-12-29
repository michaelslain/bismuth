// Dragging an embed's corner writes the new size and leaves the embed drawn, the caret where it was.
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test'
import { redo, undo } from '@codemirror/commands'
import { Transaction, type TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { mountEditor, type EditorHarness } from './_editorHarness'
import { columnEditors } from './columnHost'

// the first mount loads the whole editor, seconds on a busy machine
setDefaultTimeout(30_000)

let h: EditorHarness | undefined
afterEach(() => {
    h?.dispose()
    h = undefined
})

const AFTER = '\n\nbelow\n' + 'more\n'.repeat(40)

async function mount(embed: string) {
    const text = `above\n\n${embed}${AFTER}`
    h = await mountEditor({ path: 'a.md', files: { 'a.md': text }, initialText: text })
    await h.until(() => !!h!.view().dom.querySelector('.cm-embed'), 'the embed is drawn')
    const view = h.view()
    view.focus()
    await h.settle()
    view.dispatch({ selection: { anchor: text.length } })
    return { text, view }
}

/** Drags the corner of the drawn embed until its box is `to` wide and high. */
async function drag(from: [number, number], to: [number, number]): Promise<void> {
    const wrap = h!.view().dom.querySelector<HTMLElement>('.cm-embed')!
    let size = from
    Object.defineProperty(wrap, 'clientWidth', { configurable: true, get: () => size[0] })
    Object.defineProperty(wrap, 'clientHeight', { configurable: true, get: () => size[1] })
    const w = window as unknown as { PointerEvent: typeof PointerEvent }
    const corner = wrap.querySelector('.cm-embed-handle') ?? wrap
    corner.dispatchEvent(new w.PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
    size = to
    window.dispatchEvent(new w.PointerEvent('pointerup', { bubbles: true }))
    await h!.settle()
}

const isDrawn = () => !!h!.view().dom.querySelector('.cm-embed')

/** Runs `command` and returns the place it scrolls to. */
function scrolledBy(command: typeof undo): number | undefined {
    const view = h!.view()
    return scrollsOf(view, () => expect(command(view)).toBe(true)).at(-1)
}

/** The places `run` scrolls `view` to; -1 for a scroll to the caret. With `keep` it
 *  goes on after `run`. */
function scrollsOf(view: EditorView, run: () => void, places: number[] = [], keep = false): number[] {
    const dispatch = view.dispatch
    view.dispatch = ((...specs: (Transaction | TransactionSpec)[]) => {
        for (const tr of specs) {
            if (tr.scrollIntoView && !(tr instanceof Transaction)) places.push(-1)
            for (const e of [tr.effects ?? []].flat()) {
                const { range } = (e.value ?? {}) as { range?: { head: number } }
                if (range) places.push(range.head)
            }
        }
        ;(dispatch as (...s: unknown[]) => void).call(view, ...specs)
    }) as typeof view.dispatch
    run()
    if (!keep) view.dispatch = dispatch
    return places
}

for (const [what, embed, resized] of [
    ['an image', '![[photo.png|200]]', '![[photo.png|300]]'],
    ['a PDF', '![[papers/handbook.pdf|200x200]]', '![[papers/handbook.pdf|300x250]]'],
    ['a markdown PDF', '![paper|200x200](doc.pdf)', '![paper|300x250](doc.pdf)'],
    ['a markdown image', '![a photo|200](https://example.com/p.png)', '![a photo|300](https://example.com/p.png)'],
] as const)
    test(`${what} stays drawn after its corner is dragged, and after undo and redo`, async () => {
        const { text, view } = await mount(embed)
        await drag([200, 200], [300, 250])
        expect(h!.text()).toBe(text.replace(embed, resized))
        expect(isDrawn()).toBe(true)
        expect(view.state.selection.main.head).toBe(view.state.doc.length)

        // the caret is at the end of the note; undo shows the embed
        const box = view.dom.querySelector<HTMLElement>('.cm-embed')!
        expect(scrolledBy(undo)).toBe(text.indexOf(embed))
        expect(h!.text()).toBe(text)
        expect(isDrawn()).toBe(true)
        if (what.endsWith('PDF')) {
            // the same box at its old size, so the PDF is not loaded again
            expect(view.dom.querySelector('.cm-embed') === box).toBe(true)
            expect([box.style.width, box.style.height]).toEqual(['200px', '200px'])
        }
        expect(scrolledBy(redo)).toBe(text.indexOf(embed))
        expect(h!.text()).toBe(text.replace(embed, resized))
        expect(isDrawn()).toBe(true)
    })

test('undo scrolls to the embed after text was added above it', async () => {
    const { text, view } = await mount('![[photo.png|200]]')
    await drag([200, 200], [300, 250])
    // a change from outside the history, as a reload of the note is
    view.dispatch({ changes: { from: 0, insert: 'new\n' }, annotations: Transaction.addToHistory.of(false) })
    expect(scrolledBy(undo)).toBe(text.indexOf('![[') + 4)
})

test('undo of a resize in a column scrolls to the embed in it, wherever the caret is', async () => {
    const block = '<!-- columns -->\n\nleft\n\n![[photo.png|200]]\n\ntail\n\n<!-- column -->\n\nright\n\n<!-- /columns -->'
    const { text, view } = await mount(block)
    const col = columnEditors(view)[0]!
    for (const inColumn of [false, true]) {
        if (inColumn) {
            col.focus()
            col.dispatch({ selection: { anchor: col.state.doc.length } })
            await h!.settle()
        }
        await drag([200, 200], [300, 250])
        expect(h!.text()).toBe(text.replace('|200', '|300'))
        const inCol: number[] = []
        const own = col.dispatch
        scrollsOf(col, () => {}, inCol, true)
        expect(scrolledBy(undo)).toBe(text.indexOf('![['))
        await h!.settle()
        col.dispatch = own
        expect(inCol).toEqual([col.state.doc.toString().indexOf('![[')])
        expect(h!.text()).toBe(text)
    }
})
