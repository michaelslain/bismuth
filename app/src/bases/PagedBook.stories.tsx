// Visual spec for <PagedBook>: the paged reader, whole. Five sections of Walden under one title;
// each story is the full surface (real turning, the reader's keys through `stepFromKey` the way
// BookView binds them) with the reader's report beside it. `data-paged-ready` is the settled seam
// every play waits on, `data-paged-measured` the one that says every count is exact.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal, onCleanup, onMount, Show, type Component } from 'solid-js'
import { expect, userEvent, waitFor } from 'storybook/test'
import Text from '../ui/Text'
import TextButton from '../ui/TextButton'
import { matchesKeybinding } from '../keybindings'
import { settings } from '../settings'
import { dropTheme, wearTheme } from '../themeScope'
import boldItalicUrl from '../assets/fonts/libron/Libron-BoldItalic.woff2?url'
import { bookPageUrl } from './_bookPages'
import { stepFromKey } from './bookNav'
import PagedBook, { type PagedAt, type PagedBookHandle, type PagedSection } from './PagedBook'

const PARAS = [
    'I went to the woods because I wished to live deliberately, to front only the essential facts of life, and see if I could not learn what it had to teach, and not, when I came to die, discover that I had not lived. I did not wish to live what was not life, living is so dear; nor did I wish to practise resignation, unless it was quite necessary. I wanted to live deep and suck out all the marrow of life, to live so sturdily and Spartan-like as to put to rout all that was not life, to cut a broad swath and shave close, to drive life into a corner, and reduce it to its lowest terms.',
    'For most men, it appears to me, are in a strange uncertainty about it, whether it is of the devil or of God, and have somewhat hastily concluded that it is the chief end of man here to *glorify God* and enjoy him forever.',
    'Still we live meanly, like ants; though the fable tells us that we were long ago changed into men; like pygmies we fight with cranes; it is error upon error, and clout upon clout, and our best virtue has for its occasion a superfluous and evitable wretchedness. Our life is frittered away by detail. An honest man has hardly need to count more than his ten fingers, or in extreme cases he may add his ten toes, and lump the rest. Simplicity, simplicity, simplicity! I say, let your affairs be as two or three, and not a hundred or a thousand.',
    'Why should we live with such hurry and waste of life? We are determined to be starved before we are hungry. Men say that a stitch in time saves nine, and so they take a thousand stitches to-day to save nine hundred to-morrow. As for work, we have none to speak of.',
    "Let us spend one day as deliberately as Nature, and not be thrown off the track by every nutshell and mosquito's wing that falls on the rails. Let us rise early and fast, or break fast, gently and without perturbation; let company come and let company go, let the bells ring and the children cry.",
    'Time is but the stream I go a-fishing in. I drink at it; but while I drink I see the sandy bottom and detect how shallow it is. Its thin current slides away, but eternity remains. I would drink deeper; fish in the sky, whose bottom is pebbly with stars.',
]

const NAMES = ['Economy', 'Where I Lived', 'chapter 3', 'Sounds', 'Solitude']
const resolveImage = (): string => bookPageUrl(1, { w: 400, h: 260 })

/** Section `i`: the Walden paragraphs in a different order each, the first with a figure. */
const bodyOf = (i: number, extra = 0): string => {
    const order = [0, 1, 2, 3, 4, 5, 2, 0, 5, 3].map(n => PARAS[(n + i) % PARAS.length])
    const paras = [...order, ...Array.from({ length: extra }, (_, k) => PARAS[(k + i) % PARAS.length])]
    if (i === 0) paras.splice(2, 0, '![A pond](epub:OEBPS/images/pond.png)')
    return paras.join('\n\n')
}
/** Runs set in the bold italic and code faces, which load only once a page uses them. */
const RICH = 'He was ***a man of letters*** who kept `walden.log` by the door, and ***never once*** forgot it.'
/** Enough of them (in every chapter but the one open first, so the shown spread never loads the face) that the face they load in decides how many pages a section takes. */
const RICH_RUNS = Array.from({ length: 24 }, () => RICH).join('\n\n')
const book = (extra = 0, rich = false): PagedSection[] =>
    NAMES.map((name, i) => ({
        key: `sec${i}`,
        head: name,
        opener: name,
        text: bodyOf(i, i === NAMES.length - 1 ? extra : 0) + (rich && i > 0 ? `\n\n${RICH_RUNS}` : ''),
        resolveImage,
    }))

type HarnessProps = { width?: number; scale?: number; start?: { leaf: number; frac: number }; rich?: boolean }

const Harness: Component<HarnessProps> = props => {
    const [sections, setSections] = createSignal<PagedSection[]>(book(0, props.rich))
    const [at, setAt] = createSignal<PagedAt | null>(null)
    const [mounted, setMounted] = createSignal(true)
    const [start, setStart] = createSignal(props.start)
    const [width, setWidth] = createSignal(props.width ?? 1000)
    const [scale, setScale] = createSignal(props.scale ?? 1)
    let handle: PagedBookHandle | undefined
    let extra = 0

    onMount(() => {
        const onKey = (e: KeyboardEvent) => {
            const dir = stepFromKey(e, { next: settings.keybindings['book-next-page'], prev: settings.keybindings['book-prev-page'] }, matchesKeybinding)
            if (!dir) return
            e.preventDefault()
            // a held key turns without the curl
            handle?.turn(dir, { animate: !e.repeat })
        }
        window.addEventListener('keydown', onKey)
        onCleanup(() => window.removeEventListener('keydown', onKey))
    })

    const reopen = () => {
        const a = at()
        if (a) setStart({ leaf: a.leaf, frac: a.frac })
        setMounted(false)
        queueMicrotask(() => setMounted(true))
    }
    // the reader mounts before its text arrives, as BookView's does while the transcript loads
    const reopenLate = () => {
        const a = at()
        if (a) setStart({ leaf: a.leaf, frac: a.frac })
        setMounted(false)
        setSections(s => s.map(x => ({ ...x, text: '' })))
        queueMicrotask(() => setMounted(true))
    }
    const reveal = () => {
        const text = sections()[3].text
        const from = text.indexOf('Time is but the stream')
        handle?.reveal(3, from, from + 'Time is but the stream'.length)
    }

    return (
        <div style={{ display: 'flex', gap: 'var(--sp-6)', padding: 'var(--sp-6)', background: 'var(--bg)', 'align-items': 'flex-start' }}>
            <div data-stage="" style={{ width: `${width()}px`, height: '700px', flex: 'none' }}>
                <Show when={mounted()}>
                    <PagedBook
                        sections={sections()}
                        bookTitle="Walden"
                        fontFamily="var(--prose-font)"
                        textScale={scale()}
                        requested="spread"
                        start={start()}
                        onAt={setAt}
                        onSave={(key, text) => setSections(s => s.map(x => (x.key === key ? { ...x, text } : x)))}
                        ref={h => (handle = h)}
                    />
                </Show>
            </div>
            <div
                style={{ display: 'flex', 'flex-direction': 'column', gap: 'var(--sp-3)', 'max-width': '360px' }}
                data-at=""
                data-at-start={at()?.start}
                data-at-leaf={at()?.leaf}
                data-at-frac={at()?.frac}
                data-at-total={at()?.total}
                data-at-layout={at()?.layout}
                data-at-starts={at()?.starts.join(',')}
            >
                <Text size="ui" tone="muted" data-readout="">
                    {at()?.readout ?? ''}
                </Text>
                <TextButton onClick={() => setWidth(w => (w === 1000 ? 520 : 1000))}>resize</TextButton>
                <TextButton onClick={() => setScale(s => (s === 1 ? 1.3 : 1))}>text size</TextButton>
                <TextButton onClick={reopen}>reopen</TextButton>
                <TextButton onClick={reveal}>reveal</TextButton>
                <TextButton
                    onClick={() => {
                        extra += 1
                        setSections(book(extra, props.rich))
                    }}
                >
                    more
                </TextButton>
                <TextButton onClick={() => handle?.goToPage((at()?.total ?? 1) - 1)}>last page</TextButton>
                <TextButton onClick={() => handle?.toggleMark()}>highlight</TextButton>
                {/* after the buttons the older plays find by index */}
                <TextButton onClick={reopenLate}>reopen before text</TextButton>
                <TextButton onClick={() => setSections(book(extra, props.rich))}>text arrives</TextButton>
                <TextButton onClick={() => handle?.goToSection((at()?.leaf ?? 0) + 1)}>next chapter</TextButton>
                <TextButton onClick={() => handle?.goToPage(0)}>first page</TextButton>
                <pre data-companion="" style={{ margin: 0, 'white-space': 'pre-wrap', color: 'var(--fg)', 'max-height': '260px', overflow: 'auto' }}>
                    {sections()[0].text.slice(0, 900)}
                </pre>
            </div>
        </div>
    )
}

const meta = {
    title: 'Bases/PagedBook',
    component: PagedBook,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof PagedBook>

export default meta
type Story = StoryObj<typeof meta>

const reader = (root: HTMLElement) => root.querySelector<HTMLElement>('[data-paged-book]')!
const info = (root: HTMLElement) => root.querySelector<HTMLElement>('[data-at]')!
const num = (root: HTMLElement, key: string) => Number(info(root).getAttribute(`data-at-${key}`))
const readout = (root: HTMLElement) => root.querySelector('[data-readout]')!.textContent ?? ''
const heads = (root: HTMLElement) => root.querySelectorAll('[data-running-head]').length
const flows = (root: HTMLElement) => [...reader(root).querySelectorAll<HTMLElement>('[data-paged-sheet] [data-page-flow]')]

const ready = (root: HTMLElement) =>
    waitFor(() => expect(root.querySelector('[data-paged-book][data-paged-ready]')).not.toBeNull(), { timeout: 15000 })
const measured = (root: HTMLElement) =>
    waitFor(() => expect(root.querySelector('[data-paged-book][data-paged-measured]')).not.toBeNull(), { timeout: 30000 })

/** A held key: turns at once, no curl. */
const press = (key: 'ArrowRight' | 'ArrowLeft') => window.dispatchEvent(new KeyboardEvent('keydown', { key, repeat: true, bubbles: true, cancelable: true }))

/** The pages' own text, by the source offset of a character, when that character is on screen. */
function charRect(root: HTMLElement, offset: number, only?: 'left' | 'right'): DOMRect | null {
    for (const flow of flows(root)) {
        const side = flow.closest('[data-page-side]')?.getAttribute('data-page-side')
        if (only && side !== only) continue
        const box = flow.getBoundingClientRect()
        for (const u of flow.querySelectorAll<HTMLElement>('[data-from]')) {
            const from = Number(u.dataset.from)
            if (offset < from || offset >= Number(u.dataset.to)) continue
            const node = u.firstChild
            let r: DOMRect | undefined
            if (node && node.nodeType === Node.TEXT_NODE && !u.hasAttribute('data-atomic')) {
                const range = document.createRange()
                range.setStart(node, offset - from)
                range.setEnd(node, offset - from + 1)
                r = range.getClientRects()[0]
            } else r = u.getClientRects()[0]
            if (r && r.left >= box.left - 1 && r.right <= box.right + 1 && r.top >= box.top - 1 && r.bottom <= box.bottom + 1) return r
        }
    }
    return null
}
/** The word that began the left page, as the reader reports it, is on screen. */
const anchorOnScreen = (root: HTMLElement, sections: PagedSection[], only?: 'left' | 'right'): boolean => {
    const leaf = num(root, 'leaf')
    const offset = Math.round(num(root, 'frac') * sections[leaf].text.length)
    return charRect(root, offset, only) !== null
}
const TEXTS = book()

/** The book put in a theme of its own while it is open: it lays out again in that theme's faces, and so
 *  does the spread waiting beside it. */
export const ThemeOfItsOwn: Story = {
    render: () => {
        onCleanup(() => dropTheme(document.getElementById('storybook-root')!))
        return <Harness />
    },
    play: async ({ canvasElement: root }) => {
        await ready(root)
        wearTheme(root, 'blueprint')
        await waitFor(() => expect(document.querySelector('[data-composed][data-file-theme="blueprint"]')).not.toBeNull())
        await ready(root)
    },
}

export const Walden: Story = {
    render: () => <Harness />,
    play: async ({ canvasElement: root }) => {
        await ready(root)
        const s0 = num(root, 'start')
        let seen = false
        const mo = new MutationObserver(() => {
            if (reader(root).getAttribute('data-turn-state') === 'turning') seen = true
        })
        mo.observe(reader(root), { attributes: true, attributeFilter: ['data-turn-state'] })
        await userEvent.keyboard('{ArrowRight}')
        await waitFor(() => expect(num(root, 'start')).toBe(s0 + 2))
        await waitFor(() => expect(reader(root).getAttribute('data-turn-state')).toBe('idle'), { timeout: 5000 })
        await expect(seen).toBe(true)
        mo.disconnect()
        await userEvent.keyboard('{ArrowLeft}')
        await waitFor(() => expect(num(root, 'start')).toBe(s0))
        await waitFor(() => expect(reader(root).getAttribute('data-turn-state')).toBe('idle'), { timeout: 5000 })
        await ready(root)
        // a click in the right fifth turns; the middle of a page does not
        const middle = root.querySelector<HTMLElement>('[data-page-side="right"] [data-page-flow]')!
        await userEvent.click(middle)
        await expect(num(root, 'start')).toBe(s0)
        await expect(reader(root).getAttribute('data-turn-state')).toBe('idle')
        await userEvent.click(root.querySelector<HTMLElement>('[data-turn-zone="forward"]')!)
        await waitFor(() => expect(num(root, 'start')).toBe(s0 + 2))
        await waitFor(() => expect(reader(root).getAttribute('data-turn-state')).toBe('idle'), { timeout: 5000 })
        // the first spread of a section is an opener: both heads hide, and a page after it shows them
        await expect(heads(root)).toBe(2)
        for (let i = 0; i < 80 && heads(root) > 0; i++) {
            const was = num(root, 'start')
            press('ArrowRight')
            await waitFor(() => expect(num(root, 'start')).toBe(was + 2))
            await ready(root)
        }
        await expect(heads(root)).toBe(0)
        await expect(num(root, 'leaf')).toBeGreaterThan(0)
    },
}

export const WaldenNarrow: Story = {
    name: 'Walden Narrow',
    render: () => <Harness width={520} />,
    play: async ({ canvasElement: root }) => {
        await ready(root)
        await expect(info(root).getAttribute('data-at-layout')).toBe('single')
        await expect(reader(root).querySelectorAll('[data-page-side]').length).toBe(1)
        const s0 = num(root, 'start')
        await userEvent.keyboard('{ArrowRight}')
        await waitFor(() => expect(num(root, 'start')).toBe(s0 + 1))
        await userEvent.keyboard('{ArrowLeft}')
        await waitFor(() => expect(num(root, 'start')).toBe(s0))
    },
}

export const Highlight: Story = {
    render: () => <Harness />,
    play: async ({ canvasElement: root }) => {
        await ready(root)
        const s0 = num(root, 'start')
        const companion = () => root.querySelector('[data-companion]')!.textContent ?? ''
        const select = (u: HTMLElement, word: RegExp) => {
            const node = u.firstChild!
            const m = word.exec(node.textContent ?? '')!
            const range = document.createRange()
            range.setStart(node, m.index)
            range.setEnd(node, m.index + m[0].length)
            const sel = window.getSelection()!
            sel.removeAllRanges()
            sel.addRange(range)
            return m[0]
        }
        const left = root.querySelector<HTMLElement>('[data-page-side="left"]')!
        const run = [...left.querySelectorAll<HTMLElement>('span[data-from]')].find(u => (u.firstChild?.textContent ?? '').length > 40)!
        const words = select(run, /\w+ \w+ \w+/)
        await userEvent.click(root.querySelector<HTMLElement>('button')!.closest('div')!.querySelectorAll('button')[6])
        await waitFor(() => expect(companion()).toContain(`==${words}==`))
        await expect(num(root, 'start')).toBe(s0)
        await ready(root)
        const marked = [...left.querySelectorAll<HTMLElement>('span[data-from]')].find(u => u.textContent === words)!
        await expect(getComputedStyle(marked).backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
        // inside the mark: unwraps
        const inner = select(marked, /\w+/)
        await userEvent.click(root.querySelector<HTMLElement>('button')!.closest('div')!.querySelectorAll('button')[6])
        await waitFor(() => expect(companion()).not.toContain(`==${words}==`))
        await expect(inner.length).toBeGreaterThan(0)
        await expect(num(root, 'start')).toBe(s0)
    },
}

export const HighlightFirstWord: Story = {
    name: 'Highlight First Word',
    render: () => <Harness />,
    play: async ({ canvasElement: root }) => {
        await ready(root)
        press('ArrowRight')
        await waitFor(() => expect(num(root, 'start')).toBeGreaterThan(0))
        await ready(root)
        const s1 = num(root, 'start')
        const left = () => root.querySelector<HTMLElement>('[data-page-side="left"]')!
        // from the very first character of the left page: the mark opens right where the page begins
        // a flow holds every column of its section: the first run on the shown page is the first one inside the box
        const box = left().querySelector<HTMLElement>('[data-page-flow]')!.getBoundingClientRect()
        const run = [...left().querySelectorAll<HTMLElement>('span[data-from]')].find(u => {
            const r = u.getBoundingClientRect()
            return r.width > 0 && r.left >= box.left - 1 && r.right <= box.right + 1 && (u.firstChild?.textContent ?? '').length > 3
        })!
        const node = run.firstChild!
        const first = /\w+/.exec(node.textContent ?? '')!
        const range = document.createRange()
        range.setStart(node, 0)
        range.setEnd(node, first.index + first[0].length)
        const words = range.toString()
        const sel = window.getSelection()!
        sel.removeAllRanges()
        sel.addRange(range)
        await userEvent.click(buttonNamed(root, 'highlight'))
        await waitFor(() => expect([...left().querySelectorAll<HTMLElement>('span[data-from]')].some(u => u.textContent === words)).toBe(true), { timeout: 5000 })
        await ready(root)
        // the place holds: the page the reader was on is still the left page
        await expect(num(root, 'start')).toBe(s1)
        await expect(readout(root)).toContain(`${s1 + 1}`)
    },
}

const buttonNamed = (root: HTMLElement, name: string) => [...root.querySelectorAll('button')].find(b => b.textContent?.includes(name))!

export const LastSpread: Story = {
    name: 'Last Spread',
    render: () => <Harness />,
    play: async ({ canvasElement: root }) => {
        await measured(root)
        for (let i = 0; i < 8 && num(root, 'total') % 2 === 0; i++) {
            await userEvent.click(buttonNamed(root, 'more'))
            await waitFor(() => expect(root.querySelector('[data-paged-book][data-paged-measured]')).not.toBeNull(), { timeout: 30000 })
            await ready(root)
        }
        const total = num(root, 'total')
        await expect(total % 2).toBe(1)
        await userEvent.click(buttonNamed(root, 'last page'))
        await waitFor(() => expect(num(root, 'start')).toBe(Math.floor((total - 1) / 2) * 2))
        await ready(root)
        await expect(root.querySelector('[data-end-page]')?.textContent).toBe('end // Walden')
        await expect(readout(root)).toBe(`${total}/${total}`)
    },
}

export const ResizeKeepsPlace: Story = {
    name: 'Resize Keeps Place',
    tags: ['transition'],
    render: () => <Harness />,
    play: async ({ canvasElement: root }) => {
        await ready(root)
        for (let i = 0; i < 3; i++) {
            const was = num(root, 'start')
            press('ArrowRight')
            await waitFor(() => expect(num(root, 'start')).toBe(was + 2))
        }
        await ready(root)
        const leaf = num(root, 'leaf')
        const frac = num(root, 'frac')
        await expect(anchorOnScreen(root, TEXTS)).toBe(true)
        await userEvent.click(buttonNamed(root, 'resize'))
        await waitFor(() => expect(info(root).getAttribute('data-at-layout')).toBe('single'))
        await ready(root)
        await waitFor(() => expect(anchorOnScreen(root, TEXTS)).toBe(true))
        await userEvent.click(buttonNamed(root, 'resize'))
        await waitFor(() => expect(info(root).getAttribute('data-at-layout')).toBe('spread'))
        await ready(root)
        await waitFor(() => expect(anchorOnScreen(root, TEXTS)).toBe(true))
        await expect([num(root, 'leaf'), num(root, 'frac')]).toEqual([leaf, frac])
    },
}

export const Reopen: Story = {
    tags: ['transition'],
    render: () => <Harness />,
    play: async ({ canvasElement: root }) => {
        await ready(root)
        for (let i = 0; i < 3; i++) {
            const was = num(root, 'start')
            press('ArrowRight')
            await waitFor(() => expect(num(root, 'start')).toBe(was + 2))
        }
        await measured(root)
        await ready(root)
        const [leaf, frac] = [num(root, 'leaf'), num(root, 'frac')]
        await userEvent.click(buttonNamed(root, 'reopen'))
        await ready(root)
        await measured(root)
        await waitFor(() => expect(anchorOnScreen(root, TEXTS, 'left')).toBe(true))
        await expect([num(root, 'leaf'), num(root, 'frac')]).toEqual([leaf, frac])
    },
}

export const TextSize: Story = {
    name: 'Text Size',
    tags: ['transition'],
    render: () => <Harness />,
    play: async ({ canvasElement: root }) => {
        await ready(root)
        for (let i = 0; i < 3; i++) {
            const was = num(root, 'start')
            press('ArrowRight')
            await waitFor(() => expect(num(root, 'start')).toBe(was + 2))
        }
        await ready(root)
        const fontOf = () => parseFloat(getComputedStyle(flows(root)[0]).fontSize)
        const base = fontOf()
        await userEvent.click(buttonNamed(root, 'text size'))
        await waitFor(() => expect(fontOf()).toBeCloseTo(base * 1.3, 1))
        await ready(root)
        await waitFor(() => expect(anchorOnScreen(root, TEXTS)).toBe(true))
        await userEvent.click(buttonNamed(root, 'text size'))
        await waitFor(() => expect(fontOf()).toBeCloseTo(base, 1))
        await ready(root)
        await waitFor(() => expect(anchorOnScreen(root, TEXTS)).toBe(true))
    },
}

export const FindReveal: Story = {
    name: 'Find Reveal',
    render: () => <Harness />,
    play: async ({ canvasElement: root }) => {
        await ready(root)
        const from = TEXTS[3].text.indexOf('Time is but the stream')
        await userEvent.click(buttonNamed(root, 'reveal'))
        await waitFor(() => expect(num(root, 'leaf')).toBeGreaterThanOrEqual(2))
        await ready(root)
        // the flash plays only once the page is the right one: the flashed rect sits inside its page
        // box in the same frame the revealed word is on screen
        await waitFor(
            () => {
                const f = flows(root).find(x => x.childElementCount > 1)!
                expect(f).toBeTruthy()
                const box = f.getBoundingClientRect()
                const r = f.lastElementChild!.getBoundingClientRect()
                expect(r.width).toBeGreaterThan(0)
                expect(r.left).toBeGreaterThanOrEqual(box.left - 1)
                expect(r.right).toBeLessThanOrEqual(box.right + 1)
                expect(charRect(root, from)).not.toBeNull()
            },
            { timeout: 3000 },
        )
    },
}

export const Measured: Story = {
    render: () => <Harness />,
    play: async ({ canvasElement: root }) => {
        await ready(root)
        await measured(root)
        await waitFor(() => expect(readout(root)).not.toContain('~'))
        await expect(readout(root)).toMatch(/^\d+–\d+\/\d+$/)
    },
}

export const DragTurnReady: Story = {
    name: 'Drag Turn Ready',
    render: () => <Harness />,
    play: async ({ canvasElement: root }) => {
        await ready(root)
        // the next spread is laid out unseen: its picture exists before any press
        await waitFor(() => expect(Number(reader(root).getAttribute('data-paged-faces'))).toBeGreaterThanOrEqual(1), { timeout: 15000 })
        const s0 = num(root, 'start')
        const zone = root.querySelector<HTMLElement>('[data-turn-zone="forward"]')!
        const r = zone.getBoundingClientRect()
        const sheetLeft = root.querySelector<HTMLElement>('[data-paged-sheet]')!.getBoundingClientRect().left
        const at = (type: string, x: number) =>
            zone.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 7, clientX: x, clientY: r.top + r.height / 2 }))
        // a short drag falls back: the spread stays
        at('pointerdown', r.left + r.width / 2)
        at('pointermove', r.left + r.width / 2 - 30)
        // the first move: the curl layer is up with its arriving face already, so it follows the pointer
        await expect(root.querySelector('[data-paged-turn][data-turn-ready]')).not.toBeNull()
        at('pointerup', r.left + r.width / 2 - 30)
        await waitFor(() => expect(reader(root).getAttribute('data-turn-state')).toBe('idle'), { timeout: 5000 })
        await ready(root)
        await expect(num(root, 'start')).toBe(s0)
        // a drag carried across the sheet commits the turn
        await waitFor(() => expect(Number(reader(root).getAttribute('data-paged-faces'))).toBeGreaterThanOrEqual(1), { timeout: 15000 })
        at('pointerdown', r.left + r.width / 2)
        at('pointermove', r.left + r.width / 2 - 30)
        await expect(root.querySelector('[data-paged-turn][data-turn-ready]')).not.toBeNull()
        at('pointermove', sheetLeft + 10)
        at('pointerup', sheetLeft + 10)
        await waitFor(() => expect(reader(root).getAttribute('data-turn-state')).toBe('idle'), { timeout: 5000 })
        await ready(root)
        await expect(num(root, 'start')).toBe(s0 + 2)
    },
}

/** The spread's flow nodes laid out unseen beside the reader (inert, outside the stage). */
const composedFaces = (): number => [...document.querySelectorAll<HTMLElement>('[inert][data-composed]')].reduce((n, e) => n + Number(e.dataset.composed), 0)
const unseenFlows = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[inert] [data-page-flow]')]

export const NeighbourStays: Story = {
    name: 'Neighbour Stays',
    render: () => <Harness />,
    play: async ({ canvasElement: root }) => {
        await ready(root)
        await waitFor(() => expect(Number(reader(root).getAttribute('data-paged-faces'))).toBeGreaterThanOrEqual(1), { timeout: 15000 })
        const before = unseenFlows()
        await expect(before.length).toBeGreaterThan(0)
        // a counted-for-nothing mount is any new flow in the neighbour's portal (a measure flow is aria-hidden itself)
        const composed = composedFaces()
        let mounts = 0
        const obs = new MutationObserver(ms => {
            for (const m of ms)
                for (const n of m.addedNodes)
                    if (n instanceof Element) mounts += [n, ...n.querySelectorAll('[data-page-flow]')].filter(e => e.matches('[inert] [data-page-flow]:not([aria-hidden])')).length
        })
        obs.observe(document.body, { childList: true, subtree: true })
        // the background measures of the other chapters report while the neighbour sits there: every
        // report changes the counts, and the neighbour's flows must stay the very nodes they were
        await measured(root)
        await ready(root)
        // a recomposition takes two frames after the report that asks for it
        for (let i = 0; i < 4; i++) await new Promise(r => requestAnimationFrame(r))
        obs.disconnect()
        await expect(mounts).toBe(0)
        // and the picture it composed stands: no counts report recomposes an unchanged spread
        await expect(composedFaces()).toBe(composed)
        const after = unseenFlows()
        await expect(after.length).toBe(before.length)
        await expect(after.every((n, i) => n === before[i] && n.isConnected)).toBe(true)
    },
}

export const ContentsJump: Story = {
    name: 'Contents Jump',
    render: () => <Harness />,
    play: async ({ canvasElement: root }) => {
        await measured(root)
        await ready(root)
        // every chapter lands on its own first page, whichever side of the spread that page is on
        for (let i = 1; i < NAMES.length; i++) {
            await userEvent.click(buttonNamed(root, 'next chapter'))
            await waitFor(() => expect(num(root, 'leaf')).toBe(i))
            await ready(root)
            const openers = [...reader(root).querySelectorAll('[data-paged-sheet] [data-testid=flow-opener]')].map(e => e.textContent?.trim())
            await expect(openers).toContain(NAMES[i])
            await expect(num(root, 'frac')).toBe(0)
        }
    },
}

export const ReopenBeforeText: Story = {
    name: 'Reopen Before Text',
    tags: ['transition'],
    render: () => <Harness />,
    play: async ({ canvasElement: root }) => {
        await ready(root)
        for (let i = 0; i < 3; i++) {
            const was = num(root, 'start')
            press('ArrowRight')
            await waitFor(() => expect(num(root, 'start')).toBe(was + 2))
        }
        await measured(root)
        await ready(root)
        const [leaf, frac] = [num(root, 'leaf'), num(root, 'frac')]
        await expect(frac).toBeGreaterThan(0)
        await userEvent.click(buttonNamed(root, 'reopen before text'))
        await waitFor(() => expect(reader(root)?.querySelector('[data-paged-sheet]')).not.toBeNull())
        // the reader without text does not report the opener as the place
        await expect([num(root, 'leaf'), num(root, 'frac')]).toEqual([leaf, frac])
        await userEvent.click(buttonNamed(root, 'text arrives'))
        await ready(root)
        await measured(root)
        await waitFor(() => expect(anchorOnScreen(root, TEXTS, 'left')).toBe(true))
        await expect([num(root, 'leaf'), num(root, 'frac')]).toEqual([leaf, frac])
    },
}

/** Every transform the sheet's style takes while `act` runs and its nudge plays out. */
const transformsDuring = async (root: HTMLElement, act: () => void): Promise<string[]> => {
    const sheet = reader(root).querySelector<HTMLElement>('[data-paged-sheet]')!
    const seen: string[] = []
    const mo = new MutationObserver(() => sheet.style.transform && seen.push(sheet.style.transform))
    mo.observe(sheet, { attributes: true, attributeFilter: ['style'] })
    act()
    await waitFor(() => expect(seen.length).toBeGreaterThan(0), { timeout: 2000 })
    await waitFor(() => expect(sheet.style.transform).toBe(''), { timeout: 2000 })
    mo.disconnect()
    return seen
}
const key = (k: 'ArrowRight' | 'ArrowLeft') => window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }))

export const KeyNudge: Story = {
    name: 'Key Nudge',
    render: () => <Harness />,
    play: async ({ canvasElement: root }) => {
        await measured(root)
        await userEvent.click(buttonNamed(root, 'last page'))
        const total = num(root, 'total')
        await waitFor(() => expect(num(root, 'start')).toBe(Math.floor((total - 1) / 2) * 2))
        await ready(root)
        const last = num(root, 'start')
        // the turn key at the last spread nudges the sheet toward the edge and back, as a click does
        await expect(await transformsDuring(root, () => key('ArrowRight'))).toContain('translateX(4px)')
        await expect(num(root, 'start')).toBe(last)
        await userEvent.click(buttonNamed(root, 'first page'))
        await waitFor(() => expect(num(root, 'start')).toBe(0))
        await ready(root)
        await expect(await transformsDuring(root, () => key('ArrowLeft'))).toContain('translateX(-4px)')
        await expect(num(root, 'start')).toBe(0)
    },
}

export const CountsHold: Story = {
    name: 'Counts Hold',
    tags: ['transition'],
    render: () => <Harness rich />,
    play: async ({ canvasElement: root }) => {
        await ready(root)
        await measured(root)
        const starts = info(root).getAttribute('data-at-starts')
        // a bold italic face that is registered but not yet loaded, set at another width than the
        // loaded one: the counts a cold open takes must wait for it and equal a warm open's
        const face = new FontFace('Libron', `url(${boldItalicUrl})`, { style: 'italic', weight: '700', sizeAdjust: '55%' } as FontFaceDescriptors)
        document.fonts.add(face)
        try {
            await userEvent.click(buttonNamed(root, 'reopen'))
            await ready(root)
            await measured(root)
            await expect(face.status).toBe('loaded')
            const cold = [info(root).getAttribute('data-at-starts'), info(root).getAttribute('data-at-total')]
            await userEvent.click(buttonNamed(root, 'reopen'))
            await ready(root)
            await measured(root)
            await expect([info(root).getAttribute('data-at-starts'), info(root).getAttribute('data-at-total')]).toEqual(cold)
        } finally {
            document.fonts.delete(face)
        }
        // the loaded faces are the registered ones again: the counts hold across a resize and back
        await userEvent.click(buttonNamed(root, 'reopen'))
        await ready(root)
        await measured(root)
        await userEvent.click(buttonNamed(root, 'resize'))
        await waitFor(() => expect(info(root).getAttribute('data-at-layout')).toBe('single'))
        await measured(root)
        await userEvent.click(buttonNamed(root, 'resize'))
        await waitFor(() => expect(info(root).getAttribute('data-at-layout')).toBe('spread'))
        await ready(root)
        await measured(root)
        await expect(info(root).getAttribute('data-at-starts')).toBe(starts)
    },
}
