// Visual spec for <PageFlow> — one section's prose as a column flow, one page on show. The stories
// build the geometry by hand (the reader's own comes from bookPages.ts) and step `page` the way the
// reader does. `data-flow-ready` on the flow's root is the settled seam every play waits on.
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createMemo, createSignal, onCleanup, onMount, type Component } from 'solid-js'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import PageFlow, { type PageFlowHandle } from './PageFlow'
import { BOOK_LINE_PX, BOOK_MEASURE_PX, BOOK_TEXT_PX, OPENER_LINES, type PageGeometry } from './bookPages'
import { toggleMarkIn } from './bookProse'
import { bookPageUrl } from './_bookPages'
import IconButton from '../ui/IconButton'
import TextButton from '../ui/TextButton'
import Text from '../ui/Text'

const meta = {
    title: 'Bases/PageFlow',
    component: PageFlow,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof PageFlow>

export default meta
type Story = StoryObj<typeof meta>

const PARAS = [
    'I went to the woods because I wished to live deliberately, to front only the essential facts of life, and see if I could not learn what it had to teach, and not, when I came to die, discover that I had not lived. I did not wish to live what was not life, living is so dear; nor did I wish to practise resignation, unless it was quite necessary. I wanted to live deep and suck out all the marrow of life, to live so sturdily and Spartan-like as to put to rout all that was not life, to cut a broad swath and shave close, to drive life into a corner, and reduce it to its lowest terms.',
    'For most men, it appears to me, are in a strange uncertainty about it, whether it is of the devil or of God, and have somewhat hastily concluded that it is the chief end of man here to *glorify God* and enjoy him forever.',
    'Still we live meanly, like ants; though the fable tells us that we were long ago changed into men; like pygmies we fight with cranes; it is error upon error, and clout upon clout, and our best virtue has for its occasion a superfluous and evitable wretchedness. Our life is frittered away by detail. An honest man has hardly need to count more than his ten fingers, or in extreme cases he may add his ten toes, and lump the rest. ==Simplicity, simplicity, simplicity!== I say, let your affairs be as two or three, and not a hundred or a thousand.',
    'Why should we live with such hurry and waste of life? We are determined to be starved before we are hungry. Men say that a stitch in time saves nine, and so they take a thousand stitches to-day to save nine hundred to-morrow. As for work, we have none to speak of.',
    'Let us spend one day as deliberately as Nature, and not be thrown off the track by every nutshell and mosquito\'s wing that falls on the rails. Let us rise early and fast, or break fast, gently and without perturbation; let company come and let company go, let the bells ring and the children cry.',
    'Time is but the stream I go a-fishing in. I drink at it; but while I drink I see the sandy bottom and detect how shallow it is. Its thin current slides away, but eternity remains. I would drink deeper; fish in the sky, whose bottom is pebbly with stars.',
]

const CHAPTER = [
    PARAS[0],
    '![A pond](epub:OEBPS/images/pond.png)',
    PARAS[1],
    '## Where I Lived',
    PARAS[2],
    PARAS[3],
    PARAS[4],
    PARAS[5],
    PARAS[0],
    PARAS[2],
].join('\n\n')

const SELECTING = PARAS.slice(0, 4).join('\n\n')

const PHRASE = 'deliberately, to front'

/** A geometry literal for one text scale: one column on a single sheet. */
function geometry(scale: number): PageGeometry {
    const font = BOOK_TEXT_PX * scale
    const line = BOOK_LINE_PX * scale
    const column = BOOK_MEASURE_PX * scale
    const lines = scale > 1 ? 11 : 14
    return { layout: 'single', font, line, column, lines, gutter: 0, sheet: { w: column + 4 * line, h: (lines + 4) * line } }
}

const POND = { url: '' }
const resolveImage = (): string => (POND.url ||= bookPageUrl(1, { w: 400, h: 260 }))

const Demo: Component<{ scale: number; text: string; opener?: string; selecting?: boolean }> = props => {
    const g = createMemo(() => geometry(props.scale))
    const [page, setPage] = createSignal(0)
    const [pages, setPages] = createSignal(1)
    const [text, setText] = createSignal(props.text)
    const [picked, setPicked] = createSignal('')
    let handle: PageFlowHandle | undefined

    const mark = () => {
        const sel = handle?.selection()
        if (sel) setText(t => toggleMarkIn(t, sel.from, sel.to))
    }

    onMount(() => {
        const update = () => {
            const sel = handle?.selection()
            setPicked(sel ? text().slice(sel.from, sel.to) : '')
        }
        document.addEventListener('selectionchange', update)
        onCleanup(() => document.removeEventListener('selectionchange', update))
    })

    return (
        <div style={{ display: 'flex', 'align-items': 'center', gap: 'var(--sp-4)', padding: 'var(--sp-4)' }}>
            <IconButton icon="ChevronLeft" label="previous page" disabled={page() === 0} onClick={() => setPage(p => Math.max(0, p - 1))} />
            <div style={{ background: 'var(--surface-2)', padding: `${g().line * 2}px` }}>
                <PageFlow
                    section={{ key: 'walden', text: text(), opener: props.opener, resolveImage }}
                    geometry={g()}
                    page={page()}
                    fontFamily="var(--prose-font)"
                    onLayout={l => setPages(l.pages)}
                    ref={h => (handle = h)}
                />
            </div>
            <IconButton icon="ChevronRight" label="next page" disabled={page() >= pages() - 1} onClick={() => setPage(p => Math.min(pages() - 1, p + 1))} />
            <Text as="span" tone="muted" data-readout="">
                {`p. ${page() + 1} // ${pages()}`}
            </Text>
            {props.selecting && (
                <div style={{ display: 'flex', 'flex-direction': 'column', gap: 'var(--sp-3)', 'max-width': '420px' }}>
                    <TextButton onClick={mark}>mark</TextButton>
                    <pre data-selected="" style={{ margin: 0, 'white-space': 'pre-wrap', color: 'var(--text-muted)' }}>
                        {picked()}
                    </pre>
                    <pre data-companion="" style={{ margin: 0, 'white-space': 'pre-wrap', color: 'var(--fg)' }}>
                        {text()}
                    </pre>
                </div>
            )}
        </div>
    )
}

/** The flow's root, once it says it is laid out. */
async function ready(canvasElement: HTMLElement): Promise<HTMLElement> {
    await waitFor(() => expect(canvasElement.querySelector('[data-page-flow][data-flow-ready]')).not.toBeNull(), { timeout: 8000 })
    return canvasElement.querySelector<HTMLElement>('[data-page-flow]')!
}

/** The distance of every body line box in the visible column from the grid, in px. */
function gridMisses(root: HTMLElement, line: number): number[] {
    const box = root.getBoundingClientRect()
    const family = getComputedStyle(root).fontFamily
    const range = document.createRange()
    const out: number[] = []
    for (const span of root.querySelectorAll<HTMLElement>('span[data-from]')) {
        if (getComputedStyle(span).fontFamily !== family || span.querySelector('.katex')) continue
        const walker = document.createTreeWalker(span, NodeFilter.SHOW_TEXT)
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            range.selectNodeContents(n)
            for (const r of range.getClientRects()) {
                if (r.width < 2 || r.left < box.left - 1 || r.right > box.right + 1) continue
                const top = r.top - (line - r.height) / 2 - box.top
                const off = ((top % line) + line) % line
                out.push(Math.min(off, line - off))
            }
        }
    }
    return out
}

function selectPhrase(root: HTMLElement, phrase: string): void {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const at = (n as Text).data.indexOf(phrase)
        if (at < 0) continue
        const range = document.createRange()
        range.setStart(n, at)
        range.setEnd(n, at + phrase.length)
        const sel = window.getSelection()!
        sel.removeAllRanges()
        sel.addRange(range)
        return
    }
    throw new Error(`no text node holds "${phrase}"`)
}

async function checkFlow(canvasElement: HTMLElement, g: PageGeometry, step: boolean): Promise<void> {
    const root = await ready(canvasElement)
    const checkPage = (min: number) => {
        const misses = gridMisses(root, g.line)
        expect(misses.length).toBeGreaterThan(min)
        expect(Math.max(...misses)).toBeLessThanOrEqual(1)
    }
    expect(Math.abs(root.getBoundingClientRect().height - g.lines * g.line)).toBeLessThanOrEqual(1)
    checkPage(8)
    const gap = (g.sheet.w - g.column) / 2
    const flow = root.firstElementChild as HTMLElement
    const columns = Math.round((flow.scrollWidth + gap) / (g.column + gap))
    const readout = canvasElement.querySelector('[data-readout]')!
    await waitFor(() => expect(readout.textContent).toBe(`p. 1 // ${columns}`))
    expect(columns).toBeGreaterThan(1)
    if (step) {
        const view = within(canvasElement)
        await userEvent.click(view.getByRole('button', { name: 'next page' }))
        await waitFor(() => expect(readout.textContent).toBe(`p. 2 // ${columns}`))
        checkPage(0)
    }
}

export const Chapter: Story = {
    render: () => <Demo scale={1} text={CHAPTER} opener="Where I Lived, and What I Lived For" />,
    play: async ({ canvasElement }) => {
        const g = geometry(1)
        await checkFlow(canvasElement, g, true)
        const opener = canvasElement.querySelector('[data-testid="flow-opener"]')!
        expect(Math.abs(opener.getBoundingClientRect().height - OPENER_LINES * g.line)).toBeLessThanOrEqual(1)
        const figure = canvasElement.querySelector('[data-testid="flow-figure"]')!
        const h = figure.getBoundingClientRect().height
        expect(Math.abs(h / g.line - Math.round(h / g.line))).toBeLessThan(0.02)
        expect(h).toBeLessThanOrEqual(g.lines * g.line + 1)
    },
}

export const Selection: Story = {
    render: () => <Demo scale={1} text={SELECTING} selecting />,
    play: async ({ canvasElement }) => {
        const root = await ready(canvasElement)
        const picked = canvasElement.querySelector('[data-selected]')!
        const companion = canvasElement.querySelector('[data-companion]')!
        const markButton = within(canvasElement).getByRole('button', { name: /mark/ })
        selectPhrase(root, PHRASE)
        await waitFor(() => expect(picked.textContent).toBe(PHRASE))
        await userEvent.click(markButton)
        await waitFor(() => expect(companion.textContent).toContain(`==${PHRASE}==`))
        await ready(canvasElement)
        selectPhrase(root, 'to front')
        await waitFor(() => expect(picked.textContent).toBe('to front'))
        await userEvent.click(markButton)
        await waitFor(() => expect(companion.textContent).not.toContain(`==${PHRASE}==`))
        expect(companion.textContent).toContain(PHRASE)
    },
}

export const LargeText: Story = {
    name: 'Large text',
    render: () => <Demo scale={1.5} text={CHAPTER} opener="Where I Lived, and What I Lived For" />,
    play: async ({ canvasElement }) => {
        await checkFlow(canvasElement, geometry(1.5), false)
    },
}

export const DoubledTitle: Story = {
    name: 'Opener repeats its title',
    render: () => <Demo scale={1} text={`# 4 Where I Lived, and What I Lived For\n\n${CHAPTER}`} opener="4. Where I Lived, and What I Lived For" />,
    play: async ({ canvasElement }) => {
        const root = await ready(canvasElement)
        expect(canvasElement.querySelectorAll('[data-testid="flow-opener"]').length).toBe(1)
        expect(root.querySelectorAll('h1').length).toBe(1)
        expect(root.textContent).not.toContain('4 Where I Lived')
    },
}
