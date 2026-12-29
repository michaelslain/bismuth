// Child process of deckViews.test.ts: mounts the real base views over a fake transport that records
// (and can refuse) writes, drives each case and prints what was left on screen and on the wire.
import { settle, host } from './_solidDom'
import type { Row } from '../../../core/src/bases/types'

const { createComponent, render } = await import('solid-js/web')
const { setTransport } = await import('../api')
const { fakeTransport } = await import('../ui/_fakeTransport')
const { toasts } = await import('../ui/toastStore')
const { ROW_CHANGED } = await import('../../../core/src/bases/rowKey')
const { settings } = await import('../settings')
const { parseBase } = await import('../../../core/src/bases/parse')
const { PaneChromeContext, createPaneChrome } = await import('../ui/paneChrome')
const { FlashcardsView } = await import('./FlashcardsView')
const { EditCardsModal } = await import('./EditCardsModal')
const { BaseSettings } = await import('./BaseSettings')
const { BaseView } = await import('./BaseView')

type Call = { path: string; body: any }
let calls: Call[] = []

/** A fresh fake server whose writes are recorded; a route in `refuse` rejects. */
function server(seed: Parameters<typeof fakeTransport>[0] = {}, refuse: string[] = []) {
    const base = fakeTransport(seed)
    calls = []
    const note = (path: string, body: unknown) => {
        calls.push({ path, body })
        if (refuse.includes(path)) throw new Error('backend restarting')
    }
    setTransport({
        ...base,
        post: async (p, b) => (note(p, b), base.post(p, b)),
        put: async (p, b) => (note(p, b), base.put(p, b)),
        writeFileChecked: async (p, c, was) => (note('/file', { path: p, contents: c }), base.writeFileChecked(p, c, was)),
    })
}

const row = (name: string, note: Record<string, unknown>, index?: number): Row => ({
    file: { name, basename: name, path: `vocab/${name}.md`, folder: 'vocab', ext: 'md', size: 1, ctime: 0, mtime: 0, tags: [], links: [] },
    note,
    formula: {},
    ...(index === undefined ? {} : { index }),
})
const deck = () => [row('a', { front: 'one', back: '1' }), row('b', { front: 'two', back: '2' })]

function mount(view: () => any, parent: HTMLElement = document.body) {
    const el = host('div', parent)
    const dispose = render(view, el)
    return { el, done: () => (dispose(), el.remove()) }
}
function key(k: string, target: EventTarget = document.body) {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }))
}
const flip = () => key(' ')
const good = () => key(settings.keybindings['flashcard-good'].split(/,\s*/)[0]!)
const grading = (el: Element) => [...el.querySelectorAll('button')].some(b => /good/i.test(b.textContent ?? ''))
const byLabel = (label: string, root: ParentNode = document.body) =>
    root.querySelector<HTMLElement>(`[aria-label="${label}"]`)
// the last match: a closed modal's leaving copy can still be in the document
const byText = (text: string) =>
    [...document.querySelectorAll('button')].findLast(b => b.textContent?.trim().endsWith(text))!
const said = (start: string) => toasts().some(t => t.message.startsWith(start))

const out: Record<string, unknown> = {}
const config = (yaml: string) => parseBase(yaml)

// ── a flashcards view over another base's rows ──
{
    const body = '---\ntype: base\nview: flashcards\nsource:\n  kind: base\n  ref: "[[Other]]"\n---\n\n- front: stored\n  back: x\n'
    server({ rows: deck(), files: { 'view.md': body } })
    const m = mount(() => createComponent(BaseView, { path: 'view.md', body }))
    await settle(150)
    flip()
    await settle()
    good()
    await settle()
    out.viewDeck = {
        shown: !!m.el.querySelector('[data-flip-card]'),
        edit: !!byLabel('Edit this card', m.el),
        cards: !!byLabel('cards', m.el),
        writes: calls.filter(c => c.path === '/cards/review' || c.path.startsWith('/row/')).map(c => c.path),
    }
    m.done()
}

// ── two decks in a split ──
{
    server()
    const pane = (focused: boolean) => {
        const leaf = host()
        leaf.setAttribute('data-pane-leaf', focused ? 'focused' : 'other')
        const chrome = createPaneChrome({ split: () => true, focused: () => focused, close() {}, startDrag() {} })
        const m = mount(
            () =>
                createComponent(PaneChromeContext.Provider, {
                    value: chrome,
                    get children() {
                        return createComponent(FlashcardsView, { rows: deck(), config: config('view: flashcards\n'), onReviewed() {} })
                    },
                }),
            leaf,
        )
        return { leaf, el: m.el, done: () => (m.done(), leaf.remove()) }
    }
    // the unfocused deck mounts first, so its window listener runs first
    const other = pane(false)
    const focused = pane(true)
    await settle()
    const dialog = host()
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('aria-modal', 'true')
    flip()
    await settle()
    const behindDialog = [grading(other.el), grading(focused.el)]
    dialog.remove()
    flip()
    await settle()
    out.split = { behindDialog, revealed: [grading(other.el), grading(focused.el)] }
    other.done()
    focused.done()
}

// ── a deck in a render root of its own inside a pane (a ```query block) ──
{
    server()
    const leaf = host()
    leaf.setAttribute('data-pane-leaf', 'note')
    const m = mount(() => createComponent(FlashcardsView, { rows: deck(), config: config('view: flashcards\n'), onReviewed() {} }), leaf)
    await settle()
    flip()
    await settle()
    const fromOutside = grading(m.el)
    flip()
    key(' ', m.el)
    await settle()
    out.block = { fromOutside, fromInside: grading(m.el) }
    m.done()
    leaf.remove()
}

// ── a refused review and a refused reset ──
{
    server({}, ['/cards/review', '/row/update'])
    let bar: any
    const m = mount(() =>
        createComponent(FlashcardsView, {
            rows: deck(),
            config: config('view: flashcards\n'),
            basePath: 'refused.md',
            onReviewed() {},
            onBarSlots: (s: any) => (bar = s ?? bar),
        }),
    )
    await settle()
    const tally = mount(() => bar.readouts)
    flip()
    await settle()
    good()
    await settle()
    const text = tally.el.textContent ?? ''
    byLabel("Reset this card's progress", m.el)!.click()
    await settle()
    out.refused = {
        good: /GOOD\S*\s*(\d)/.exec(text)?.[1],
        review: said('Could not save the review'),
        reset: said('Could not reset the card'),
    }
    tally.done()
    m.done()
}

// ── the settings panel's reset ──
for (const [name, yaml] of [['plain', 'view: table\n'], ['ordered', 'view: table\norder:\n  - front\n']] as const) {
    const file = `---\ntype: base\n${yaml}---\n`
    server({ files: { 'b.md': file } })
    const m = mount(() =>
        createComponent(BaseSettings, {
            type: 'table',
            config: config(yaml),
            basePath: 'b.md',
            rows: deck(),
            onClose() {},
            onSaved() {},
        }),
    )
    await settle()
    byText('reset').click()
    await settle()
    byText('save').click()
    await settle()
    out[`reset_${name}`] = calls.map(c => [c.path, c.body.key, c.body.value ?? null])
    m.done()
}

// ── the cards list after a card was changed elsewhere ──
{
    server()
    const base = fakeTransport()
    setTransport({
        ...base,
        post: async () => {
            throw new Error(ROW_CHANGED)
        },
        getText: async () => '{"type":"base"}\n{"front":"theirs","back":"1"}\n{"front":"two","back":"2"}\n',
    })
    const m = mount(() =>
        createComponent(EditCardsModal, {
            rows: deck(),
            basePath: 'cards.base.jsonl',
            frontField: 'front',
            backField: 'back',
            onClose() {},
            onChanged() {},
        }),
    )
    await settle()
    byLabel("Reset this card's progress")!.click()
    await settle()
    out.changedElsewhere = [...document.querySelectorAll<HTMLTextAreaElement>('[data-cell="front"] textarea')].map(t => t.value).filter(Boolean)
    m.done()
}

// ── the cards list after a refused reorder ──
{
    server({}, ['/row/reorder'])
    const m = mount(() =>
        createComponent(EditCardsModal, {
            rows: deck(),
            basePath: 'cards.md',
            frontField: 'front',
            backField: 'back',
            onClose() {},
            onChanged() {},
        }),
    )
    await settle()
    byLabel('move card 1')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    await settle()
    byLabel("Reset this card's progress")!.click()
    await settle()
    out.cards = {
        row0: calls.find(c => c.path === '/row/update')?.body.note.front,
        said: said('Could not save the cards'),
    }
    m.done()
}

// ── heatmap: a cleared day that writes nothing, and a refused write ──
{
    const d = new Date()
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const square = (el: HTMLElement) => el.querySelector<HTMLElement>(`[data-bucket="${today}"]`)!
    const value = (el: HTMLElement) => square(el).getAttribute('aria-label')!.split(': ')[1]

    const notes = '---\ntype: base\nview: heatmap\nsource: notes\nx: date\ny: mood\naggregate: sum\n---\n'
    server({ rows: [row('daily', { date: today, mood: 4 })], files: { 'n.md': notes } })
    const m = mount(() => createComponent(BaseView, { path: 'n.md', body: notes }))
    await settle(150)
    square(m.el).click()
    await settle()
    const input = document.querySelector<HTMLInputElement>(`input[aria-label^="Value for"]`)!
    input.value = ''
    input.dispatchEvent(new Event('input', { bubbles: true }))
    key('Enter', input)
    await settle(80)
    out.cleared = { value: value(m.el), writes: calls.filter(c => /property|row\//.test(c.path)).length }
    m.done()

    const own = '---\ntype: base\nview: heatmap\nx: date\n---\n'
    server({ rows: [row('r', { date: today }, 0)], files: { 'h.md': own } }, ['/row/delete'])
    const h = mount(() => createComponent(BaseView, { path: 'h.md', body: own }))
    await settle(150)
    const before = value(h.el)
    square(h.el).click()
    await settle(80)
    out.refusedDay = { before, after: value(h.el), tried: calls.some(c => c.path === '/row/delete') }
    h.done()
}

console.log('RESULT ' + JSON.stringify(out))
process.exit(0)
