// A left press on an embed's own frame shows its source; what is inside the frame keeps its press.
import { afterEach, expect, test } from 'bun:test'
import { mountEditor, type EditorHarness } from './_editorHarness'

let h: EditorHarness | undefined
afterEach(() => {
    h?.dispose()
    h = undefined
})

const TEXT = 'above\n\n![[papers/handbook.pdf]]\n\nbelow\n'

async function mount(text: string, readOnly = false): Promise<HTMLElement> {
    h = await mountEditor({ path: 'a.md', files: { 'a.md': text }, initialText: text, readOnly })
    await h.until(() => !!h!.view().dom.querySelector('.cm-embed'), 'the embed is drawn')
    return h.view().dom
}

/** The words the note shows, the embed's own left out. */
const lines = (dom: HTMLElement) => [...dom.querySelectorAll('.cm-line')].map(l => l.textContent)

/** Press and let go of a button on `el`, with any keys in `held` down. */
function press(el: Element, button = 0, held: MouseEventInit = {}): void {
    const at = { bubbles: true, cancelable: true, button, ...held }
    const w = window as unknown as { PointerEvent: typeof PointerEvent; MouseEvent: typeof MouseEvent }
    el.dispatchEvent(new w.PointerEvent('pointerdown', at))
    el.dispatchEvent(new w.MouseEvent('mousedown', at))
    window.dispatchEvent(new w.PointerEvent('pointerup', at))
    el.dispatchEvent(new w.MouseEvent('mouseup', at))
    el.dispatchEvent(new w.MouseEvent('click', at))
}

const nameOf = (dom: HTMLElement) =>
    [...dom.querySelectorAll('.cm-embed *')].filter(e => e.textContent === 'papers/handbook.pdf').pop()!

test('a press on the file name of a PDF card shows its source, and writes nothing into the note', async () => {
    const dom = await mount(TEXT)
    // a box that is gone measures 0, which must not be taken for a new size
    for (const [side, px] of [['clientWidth', 600], ['clientHeight', 520]] as const)
        Object.defineProperty(dom.querySelector('.cm-embed')!, side, { get(this: Element) { return this.isConnected ? px : 0 } })
    h!.view().focus()
    await h!.settle()
    press(nameOf(dom))
    await h!.until(() => lines(dom).includes('![[papers/handbook.pdf]]'), 'the source shows')
    expect(h!.view().state.selection.main.head).toBe(TEXT.indexOf('![['))
    expect(h!.text()).toBe(TEXT)
})

test('the pages, the header controls, the box itself, a right press and a press with a key held keep their own', async () => {
    const dom = await mount(TEXT)
    const own = [...dom.querySelectorAll('.cm-embed [data-embed-own-click]')]
    expect(own.length).toBe(2)
    h!.view().focus()
    await h!.settle()
    const drawn = async () => {
        await h!.settle()
        expect(lines(dom)).not.toContain('![[papers/handbook.pdf]]')
    }
    for (const el of [...own, dom.querySelector('.cm-embed-resizable')!]) {
        press(el)
        await drawn()
    }
    press(nameOf(dom), 2)
    await drawn()
    for (const key of ['ctrlKey', 'shiftKey', 'metaKey', 'altKey']) {
        press(nameOf(dom), 0, { [key]: true })
        await drawn()
    }
})

test('a press on an image does not show its source', async () => {
    const dom = await mount('above\n\n![[photo.png]]\n\nbelow\n')
    h!.view().focus()
    await h!.settle()
    press(dom.querySelector('.cm-embed img')!)
    await h!.settle()
    expect(dom.querySelector('.cm-embed img')).not.toBeNull()
})

test('a note that is only read keeps its embeds drawn', async () => {
    const dom = await mount(TEXT, true)
    press(nameOf(dom))
    await h!.settle()
    expect(dom.querySelector('.cm-embed')).not.toBeNull()
})

test('inside a note shown in a note, the source shows in that note and the page keeps drawing it', async () => {
    const page = '![[Inner]]\n\nbelow\n'
    h = await mountEditor({ path: 'a.md', files: { 'a.md': page, 'Inner.md': TEXT }, initialText: page })
    const dom = h.view().dom
    await h.until(() => !!dom.querySelector('.cm-embed-live .cm-embed-resizable'), 'the inner embed is drawn')
    const inner = dom.querySelector<HTMLElement>('.cm-embed-live .cm-content')!
    inner.focus()
    await h.settle()
    press(nameOf(dom))
    await h.until(() => lines(dom).includes('![[papers/handbook.pdf]]'), 'the source shows')
    expect(lines(dom)).not.toContain('![[Inner]]')
})
