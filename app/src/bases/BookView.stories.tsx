// Visual spec for <BookView> — the book base's pane. Page images are canvases drawn here and served
// through a patched `api.assetUrl` as data URLs, so a story needs no files; the PDF is a repo
// fixture. The bar slots the view pushes up are drawn in a ViewBar above the pane, as BaseView
// does. `data-turn-state` on the view's root is the settled seam.
import { EditorView } from '@codemirror/view'
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { createSignal, onCleanup, Show } from 'solid-js'
import { expect, userEvent, waitFor, within } from 'storybook/test'
import { pickRead, readRow, readState } from './_readModePick'
import { ToastHost } from '../ui/ToastHost'
import { api, setTransport, type Transport } from '../api'
import { settings, setSettings } from '../settings'
import { toasts } from '../ui/toastStore'
import { fakeTransport } from '../ui/_fakeTransport'
import { AppError } from '../../../core/src/error'
import { inkSidecarFor } from '../../../core/src/fileKinds'
import ViewBar, { Crumb, type ViewBarSlots } from '../ui/ViewBar'
import { pdfBytesPageCount } from '../../../core/src/pdfPages'
import { pagesFingerprint } from '../../../core/src/pdfFingerprint'
import pdfFixtureUrl from '../../../core/test/drawing/fixtures/pdfkit-highlights.pdf?url'
import type { Row, ViewConfig } from '../../../core/src/bases/types'
import BookView from './BookView'
import { endClosedMerges, endMergeMatch, mergeMatch, mergesUnderWay } from '../running/mergeMatches'
import { start as startServerVersion } from '../serverVersion'
import type { TranscriptionController } from './transcription'
import { fakeTranscribe, type FakeOptions, type FakeTranscription } from './_transcriptionFake'
import { bookPage, bookPageUrl } from './_bookPages'
import { jsPDF } from 'jspdf'
import type { MergeMethod } from '../../../core/src/pdfMergePlan'
import { darkRgb } from './darkPage'
import { ARTICLE_CHART, ARTICLE_PHOTO, buildArticlePdf } from '../preview/_articlePdf'
import { paneMenuItemsOf, withPaneItems } from '../paneMenuExtras'
import { ContextMenu } from '../ui/ContextMenu'

const meta = {
    title: 'Bases/BookView',
    component: BookView,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof BookView>

export default meta
type Story = StoryObj<typeof meta>


/** A typeset book page as a PNG data URL. */
const pageImage = (n: number, landscape = false): string =>
    bookPageUrl(n, landscape ? { w: 400, h: 300 } : { w: 300, h: 400 })

const IMAGES = new Map<string, string>()
const PDF_PATH = 'scans/lecture.pdf'
const ARTICLE_PATH = 'articles/rivers.pdf'
const imagePath = (n: number) => `pages/page-${n}.png`

/** `api.pdfPageInfo` answers as the server does, from the pdf being served right now. */
function fakePageInfo(): () => void {
    const original = api.pdfPageInfo
    api.pdfPageInfo = async (file: string) => {
        const bytes = new Uint8Array(await (await fetch(api.assetUrl(file))).arrayBuffer())
        return { pages: await pdfBytesPageCount(bytes, file), of: await pagesFingerprint(bytes, file) }
    }
    return () => {
        api.pdfPageInfo = original
    }
}
/** Open the sorter and wait until it has read which pages are on disk, so its controls answer. */
const openSorter = async (root: HTMLElement) => {
    const c = within(root)
    await userEvent.click(c.getByRole('button', { name: 'edit pages' }))
    await waitFor(() => expect(c.getByRole('button', { name: '+ blank page' })).toBeEnabled(), { timeout: 8000 })
}

/** Serves the fixture pages through the real `api.assetUrl` seam; any other path 404s. */
function serveFixtures(count: number, landscape = false) {
    for (let n = 1; n <= count; n++) IMAGES.set(imagePath(n), pageImage(n, landscape))
    const original = api.assetUrl
    api.assetUrl = (target: string) =>
        IMAGES.get(target) ?? (target === PDF_PATH ? pdfFixtureUrl : '/book-fixture-missing.png')
    const restoreInfo = fakePageInfo()
    return () => {
        api.assetUrl = original
        restoreInfo()
    }
}

function row(file: string, index?: number): Row {
    const name = file.split('/').pop()!
    return {
        file: {
            name,
            basename: name,
            path: `${file}.md`,
            folder: 'pages',
            ext: 'md',
            size: 64,
            ctime: 0,
            mtime: 0,
            tags: [],
            links: [],
        },
        note: { page: file },
        formula: {},
        index,
    }
}

const images = (n: number): Row[] => Array.from({ length: n }, (_, i) => row(imagePath(i + 1)))

const bookView = (over: Partial<ViewConfig> = {}): ViewConfig => ({ type: 'book', ...over }) as ViewConfig

/** The bar and the pane, sized like an editor pane. */
function Harness(props: { w: number; h?: number; paged?: boolean; onRest?: (rest: { quiet: boolean; awake: boolean }) => void; basePath?: string; files?: string[]; rows: Row[]; view?: ViewConfig; transcription?: TranscriptionController; onOuterMenu?: () => void; start?: { leaf: number; frac?: number }; onPosition?: (at: { leaf: number; frac: number }) => void }) {
    const [slots, setSlots] = createSignal<ViewBarSlots | undefined>()
    const [rest, setRest] = createSignal({ quiet: false, awake: false })
    // text opens paged unless a story says otherwise; the stories of the editable column ask for it scrolled
    const view = (): ViewConfig => {
        const v = props.view ?? bookView()
        return !props.paged && v.bookMode === 'text' && v.bookFlow === undefined ? ({ ...v, bookFlow: 'scroll' } as ViewConfig) : v
    }
    return (
        <div
            style={{ width: `${props.w}px`, height: `${props.h ?? 640}px`, display: 'flex', 'flex-direction': 'column' }}
            onContextMenu={() => props.onOuterMenu?.()}
        >
            <div data-testid="book-bar">
                <ViewBar
                    identity={<Crumb icon="BookOpen">notebook</Crumb>}
                    quiet={rest().quiet}
                    awake={rest().awake}
                    readouts={slots()?.readouts}
                    config={slots()?.config}
                    actions={slots()?.actions}
                />
            </div>
            <div style={{ flex: 1, 'min-height': 0 }}>
                <BookView
                    rows={props.rows}
                    basePath={props.basePath}
                    files={props.files}
                    view={view()}
                    ownsRows
                    onChange={() => {}}
                    onBarSlots={setSlots}
                    onBarRest={r => {
                        setRest(r)
                        props.onRest?.(r)
                    }}
                    transcription={props.transcription}
                    start={props.start}
                    onPosition={props.onPosition}
                />
            </div>
        </div>
    )
}

/** The text a person sees in the bar: the long variants only (BarLabel keeps both lengths in the DOM). */
const shown = (el: HTMLElement) => {
    const c = el.cloneNode(true) as HTMLElement
    c.querySelectorAll('[data-bar-abbr="short"]').forEach(n => n.remove())
    return c.textContent ?? ''
}
const readout = (root: HTMLElement) => {
    const n = within(root.querySelector<HTMLElement>('[data-testid="book-bar"]')!).queryByText(/^pp?\. \d/)
    // the page number is its own button; the readout line around it also holds the transcription's progress
    return n ? shown(n.closest<HTMLElement>('[data-testid="page-readout"]')?.parentElement ?? n) : undefined
}

const host = (root: HTMLElement) => root.querySelector<HTMLElement>('[data-book]')!

const ready = async (root: HTMLElement, text: string) => {
    await waitFor(() => expect(readout(root)).toBe(text), { timeout: 8000 })
    await waitFor(() => expect(root.querySelector('[data-book-page="right"]')).not.toBeNull(), { timeout: 8000 })
    await waitFor(() => expect(host(root).hasAttribute('data-book-prefetched')).toBe(true), { timeout: 8000 })
}

/** Presses next `n` times with the real key and waits for the readout. */
async function pressNext(root: HTMLElement, n: number, expected: string) {
    for (let i = 0; i < n; i++) await userEvent.keyboard('{ArrowRight}')
    await waitFor(() => expect(readout(root)).toBe(expected), { timeout: 8000 })
    await waitFor(() => expect(host(root).dataset.turnState).toBe('settled'), { timeout: 8000 })
}

export const Empty: Story = {
    render: () => <Harness w={900} rows={[]} />,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await expect(c.getByText('drop photos, scans or PDFs here')).toBeInTheDocument()
        await expect(c.getAllByText('+ pages').length).toBeGreaterThan(0)
    },
}

export const Cover: Story = {
    beforeEach: () => serveFixtures(6),
    render: () => <Harness w={900} rows={images(6)} />,
    play: async ({ canvasElement }) => ready(canvasElement, 'p. 1 / 6'),
}

export const Spread: Story = {
    beforeEach: () => serveFixtures(8),
    render: () => <Harness w={900} rows={images(8)} />,
    play: async ({ canvasElement }) => {
        await ready(canvasElement, 'p. 1 / 8')
        await pressNext(canvasElement, 1, 'pp. 2–3 / 8')
    },
}

/** Scroll: every page in one column at the pane's width; the readout follows the page at the top,
 *  and `pages` turns from that page. */
export const ScrollMode: Story = {
    name: 'Scroll mode',
    beforeEach: () => serveFixtures(6),
    render: () => <Harness w={900} h={700} rows={images(6)} view={bookView({ bookMode: 'scroll' })} />,
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.querySelectorAll('[data-book-scroll-page]')).toHaveLength(6), { timeout: 8000 })
        await waitFor(() => expect(readout(canvasElement)).toBe('p. 1 / 6'), { timeout: 8000 })
        const col = canvasElement.querySelector<HTMLElement>('[data-book-scroll]')!
        const third = canvasElement.querySelector<HTMLElement>('[data-book-scroll-page="2"]')!
        col.scrollTop = third.offsetTop - col.offsetTop + 4
        col.dispatchEvent(new Event('scroll'))
        await waitFor(() => expect(readout(canvasElement)).toBe('p. 3 / 6'), { timeout: 8000 })
        await expect(await readState(canvasElement, 'scroll or flip')).toBe('scroll')
        await pickRead(canvasElement, 'scroll or flip', 'flip')
        await waitFor(() => expect(readout(canvasElement)).toBe('pp. 2–3 / 6'), { timeout: 8000 })
        await expect(canvasElement.querySelector('[data-book-scroll]')).toBeNull()
    },
}

/** 4:3 landscape photos: the pages take the photos' aspect, not a portrait slab. */
export const LandscapePages: Story = {
    name: 'Landscape pages',
    beforeEach: () => serveFixtures(8, true),
    render: () => <Harness w={1100} rows={images(8)} />,
    play: async ({ canvasElement }) => {
        await ready(canvasElement, 'p. 1 / 8')
        await pressNext(canvasElement, 1, 'pp. 2–3 / 8')
        const r = canvasElement.querySelector('[data-book-page="right"]')!.getBoundingClientRect()
        await expect(r.width / r.height).toBeCloseTo(4 / 3, 1)
    },
}

export const Single: Story = {
    beforeEach: () => serveFixtures(8),
    render: () => <Harness w={900} rows={images(8)} view={bookView({ bookLayout: 'single' })} />,
    play: async ({ canvasElement }) => ready(canvasElement, 'p. 1 / 8'),
}

export const NarrowPane: Story = {
    beforeEach: () => serveFixtures(8),
    render: () => <Harness w={480} rows={images(8)} />,
    play: async ({ canvasElement }) => {
        await ready(canvasElement, 'p. 1 / 8')
        expect(canvasElement.querySelector('[data-book-page="left"]')).toBeNull()
        // the bar drops its controls into [≡] before it squeezes the crumb to `n…`
        const title = canvasElement.querySelector<HTMLElement>('[data-bar-title]')!
        await waitFor(() => expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth), { timeout: 8000 })
    },
}

/** The bar holds icons; the layout is a row of the display
 *  panel. Choosing `single` there turns a wide pane's spreads into one page at a time. */
export const DisplayPanel: Story = {
    name: 'Display panel',
    beforeEach: () => serveFixtures(8),
    render: () => <Harness w={900} rows={images(8)} />,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await ready(canvasElement, 'p. 1 / 8')
        for (const name of ['highlight', 'bookmarks', 'add pages', 'display'])
            await expect(c.getByRole('button', { name })).toBeInTheDocument()
        await expect(c.queryByRole('button', { name: 'transcript' })).toBeNull()
        await expect(c.queryByText('spread')).toBeNull()
        await userEvent.click(c.getByRole('button', { name: 'display' }))
        const panel = await waitFor(() => {
            const el = document.querySelector<HTMLElement>('[data-bar-settings-panel]')
            expect(el).not.toBeNull()
            return el!
        })
        await expect(within(panel).getByText('layout')).toBeInTheDocument()
        await userEvent.click(within(panel).getByText('single'))
        await waitFor(() => expect(canvasElement.querySelector('[data-book-page="left"]')).toBeNull(), { timeout: 8000 })
        await userEvent.keyboard('{Escape}')
        await pressNext(canvasElement, 1, 'p. 2 / 8')
    },
}

export const OddCountEnd: Story = {
    beforeEach: () => serveFixtures(5),
    render: () => <Harness w={900} rows={images(5)} />,
    play: async ({ canvasElement }) => {
        await ready(canvasElement, 'p. 1 / 5')
        await pressNext(canvasElement, 2, 'pp. 4–5 / 5')
    },
}

export const EvenCountEnd: Story = {
    beforeEach: () => serveFixtures(6),
    render: () => <Harness w={900} rows={images(6)} />,
    play: async ({ canvasElement }) => {
        await ready(canvasElement, 'p. 1 / 6')
        await pressNext(canvasElement, 3, 'p. 6 / 6')
    },
}

/** The cover file is gone: a paper placeholder names it. */
export const MissingPage: Story = {
    beforeEach: () => serveFixtures(4),
    render: () => <Harness w={900} rows={[row('pages/lost scan.png'), ...images(4)]} />,
    play: async ({ canvasElement }) => {
        await ready(canvasElement, 'p. 1 / 5')
        await expect(within(canvasElement).getByText('missing: lost scan.png')).toBeInTheDocument()
    },
}

/** A missing page does not stop the book turning. */
export const MissingPageStillTurns: Story = {
    beforeEach: () => serveFixtures(4),
    render: () => <Harness w={900} rows={[row('pages/lost scan.png'), ...images(4)]} />,
    play: async ({ canvasElement }) => {
        await ready(canvasElement, 'p. 1 / 5')
        await pressNext(canvasElement, 1, 'pp. 2–3 / 5')
    },
}

export const TurnForwardByKey: Story = {
    beforeEach: () => serveFixtures(6),
    render: () => <Harness w={900} rows={images(6)} />,
    play: async ({ canvasElement }) => {
        await ready(canvasElement, 'p. 1 / 6')
        await pressNext(canvasElement, 1, 'pp. 2–3 / 6')
    },
}

/** Pointer events straight at the book box, in the box's own pixels. */
function pointer(box: HTMLElement, type: string, x: number, y: number) {
    const r = box.getBoundingClientRect()
    box.dispatchEvent(
        new PointerEvent(type, {
            bubbles: true,
            pointerId: 7,
            button: 0,
            clientX: r.left + x,
            clientY: r.top + y,
        }),
    )
}
const frame = () => new Promise(r => requestAnimationFrame(() => r(null)))

async function dragFromRightEdge(root: HTMLElement, stops: number[]) {
    const box = root.querySelector<HTMLElement>('[data-book-spread]')!.parentElement!
    const w = box.getBoundingClientRect().width
    const y = box.getBoundingClientRect().height * 0.7
    pointer(box, 'pointerdown', w - 12, y)
    for (const f of stops) {
        pointer(box, 'pointermove', w * f, y)
        await frame()
    }
    pointer(box, 'pointerup', w * stops[stops.length - 1], y)
}

export const DragTurn: Story = {
    beforeEach: () => serveFixtures(6),
    render: () => <Harness w={900} rows={images(6)} />,
    play: async ({ canvasElement }) => {
        await ready(canvasElement, 'p. 1 / 6')
        await dragFromRightEdge(canvasElement, [0.9, 0.8, 0.65, 0.5, 0.42])
        await waitFor(() => expect(readout(canvasElement)).toBe('pp. 2–3 / 6'), { timeout: 8000 })
    },
}

export const DragFallBack: Story = {
    beforeEach: () => serveFixtures(6),
    render: () => <Harness w={900} rows={images(6)} />,
    play: async ({ canvasElement }) => {
        await ready(canvasElement, 'p. 1 / 6')
        await dragFromRightEdge(canvasElement, [0.9, 0.8, 0.7, 0.66])
        await waitFor(() => expect(host(canvasElement).dataset.turnState).toBe('settled'), { timeout: 8000 })
        await expect(readout(canvasElement)).toBe('p. 1 / 6')
    },
}

export const MixedImagesAndPdf: Story = {
    beforeEach: () => serveFixtures(3),
    render: () => <Harness w={900} rows={[row(imagePath(1)), row(PDF_PATH), row(imagePath(2)), row(imagePath(3))]} />,
    play: async ({ canvasElement }) => {
        await waitFor(
            () => {
                const m = readout(canvasElement)?.match(/^p\. 1 \/ (\d+)$/)
                expect(m && Number(m[1])).toBeGreaterThanOrEqual(4)
            },
            { timeout: 8000 },
        )
    },
}

export const FullBook: Story = {
    name: 'Full book',
    beforeEach: () => withText(6),
    render: () => <Harness w={1100} h={720} rows={images(6)} />,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await ready(canvasElement, 'p. 1 / 6')
        await pressNext(canvasElement, 2, 'pp. 4–5 / 6')
        // every page has text: no transcript icon, no panel, no transcribe button
        await expect(c.queryByRole('button', { name: 'transcript' })).toBeNull()
        await expect(c.queryByText(/^text \/\//)).toBeNull()
        await expect(c.queryByText(/^transcribe \d+ pages?$/)).toBeNull()
        await expect((await readRow(canvasElement, 'text')).disabled).toBe(false)
    },
}

/** A fake transport that holds the story's PDF, answering a highlight edit with 409 PDF_NOT_WRITABLE when asked. */
let pdfBytes: Uint8Array | undefined
function pdfTransport(unwritable: boolean): Transport {
    const t = fakeTransport({ binaries: { [PDF_PATH]: pdfBytes!.slice() } })
    return {
        ...t,
        postJson: (path, body) =>
            unwritable && path === '/pdf/highlights'
                ? Promise.reject(new AppError('PDF_NOT_WRITABLE', 'This PDF cannot be rewritten', 409))
                : t.postJson(path, body),
    }
}
const withPdf = (unwritable: boolean) => async () => {
    pdfBytes ??= new Uint8Array(await (await fetch(pdfFixtureUrl)).arrayBuffer())
    setTransport(pdfTransport(unwritable))
    const unserve = serveFixtures(3)
    return () => {
        unserve()
        setTransport(fakeTransport())
    }
}
const pdfBookRows = () => [row(imagePath(1)), row(PDF_PATH), row(imagePath(2)), row(imagePath(3))]
const pdfPageOne = async () => (await api.pdfHighlights(PDF_PATH)).pages[0]?.length ?? 0

/** Turns to the first PDF leaf (left page of the second spread), arms `highlight` and drags on it. */
async function dragOnPdfLeaf(root: HTMLElement) {
    await waitFor(() => expect(readout(root)).toMatch(/^p\. 1 \/ \d+$/), { timeout: 8000 })
    await waitFor(() => expect(host(root).hasAttribute('data-book-prefetched')).toBe(true), { timeout: 8000 })
    await pressNext(root, 1, readout(root)!.replace(/^p\. 1/, 'pp. 2–3'))
    await annotationsReady(root)
    await userEvent.click(within(root).getByRole('button', { name: 'highlight' }))
    const layer = root.querySelector<HTMLElement>('[data-book-highlights]')!
    const lr = layer.getBoundingClientRect()
    const pr = root.querySelector<HTMLElement>('[data-book-page="left"]')!.getBoundingClientRect()
    // across the lower middle of the left page, clear of the fixture's own highlights at the top
    const at = (fx: number, fy: number): [number, number] => [pr.left - lr.left + pr.width * fx, pr.top - lr.top + pr.height * fy]
    dragOnLayer(root, at(0.25, 0.6), at(0.75, 0.7))
}

/** A box drawn on a PDF leaf lands in the PDF itself, and Mod+Z removes it from the PDF again. */
export const PdfHighlightWritesAndUndoes: Story = {
    name: 'PDF highlight writes and undoes',
    beforeEach: withPdf(false),
    render: () => <Harness w={1100} h={720} rows={pdfBookRows()} />,
    play: async ({ canvasElement }) => {
        const before = await pdfPageOne()
        await dragOnPdfLeaf(canvasElement)
        await waitFor(async () => expect(await pdfPageOne()).toBe(before + 1), { timeout: 8000 })
        pressUndo()
        await waitFor(async () => expect(await pdfPageOne()).toBe(before), { timeout: 8000 })
    },
}


/** A press and release at `el`'s centre, on the element under that point, as a real mouse sends
 *  them: pointerdown, pointerup, click. */
function clickOn(el: HTMLElement) {
    const r = el.getBoundingClientRect()
    const x = r.left + r.width / 2
    const y = r.top + r.height / 2
    const under = (document.elementFromPoint(x, y) as HTMLElement | null) ?? el
    const at = { bubbles: true, clientX: x, clientY: y, button: 0 }
    under.dispatchEvent(new PointerEvent('pointerdown', { ...at, pointerType: 'mouse', buttons: 1 }))
    under.dispatchEvent(new PointerEvent('pointerup', { ...at, pointerType: 'mouse' }))
    under.dispatchEvent(new MouseEvent('click', at))
}
/** The pointer resting on `el`'s centre, on the element under that point. */
function hoverOver(el: HTMLElement) {
    const r = el.getBoundingClientRect()
    const x = r.left + r.width / 2
    const y = r.top + r.height / 2
    const under = (document.elementFromPoint(x, y) as HTMLElement | null) ?? el
    under.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', clientX: x, clientY: y }))
}
const cursorIsX = () => document.documentElement.hasAttribute('data-highlight-hover')
/** The toast's `undo` button, once it shows. */
const undoButton = () =>
    waitFor(() => {
        const b = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('undo'))
        expect(b).toBeTruthy()
        return b!
    })

/** A box is removed without arming: the pointer over it turns into an X, a click takes the box out
 *  of the PDF, and the toast's `undo` writes it back. Click a box on the PDF pages to try it. */
export const PdfHighlightClickRemoves: Story = {
    name: 'PDF highlight click removes',
    beforeEach: withPdf(false),
    render: () => (
        <>
            <Harness w={1100} h={720} rows={pdfBookRows()} />
            <ToastHost />
        </>
    ),
    play: async ({ canvasElement }) => {
        const before = await pdfPageOne()
        await dragOnPdfLeaf(canvasElement)
        await waitFor(async () => expect(await pdfPageOne()).toBe(before + 1), { timeout: 8000 })
        const boxes = () => [...canvasElement.querySelectorAll<HTMLElement>('[data-book-highlight-rect]')]
        const made = boxes().length
        hoverOver(boxes()[made - 1]!)
        await waitFor(() => expect(cursorIsX()).toBe(true))
        clickOn(boxes()[made - 1]!)
        await waitFor(() => expect(boxes().length).toBe(made - 1))
        await waitFor(async () => expect(await pdfPageOne()).toBe(before), { timeout: 8000 })
        await userEvent.click(await undoButton())
        await waitFor(async () => expect(await pdfPageOne()).toBe(before + 1), { timeout: 8000 })
    },
}

/** A PDF the server cannot rewrite (409 PDF_NOT_WRITABLE) keeps the box in its `.draw` sidecar. */
export const PdfHighlightUnwritableFallsBackToSidecar: Story = {
    name: 'PDF highlight unwritable falls back to sidecar',
    beforeEach: withPdf(true),
    render: () => <Harness w={1100} h={720} rows={pdfBookRows()} />,
    play: async ({ canvasElement }) => {
        const before = await pdfPageOne()
        await dragOnPdfLeaf(canvasElement)
        await waitFor(async () => expect(await api.read(inkSidecarFor(PDF_PATH))).toContain('highlights'), { timeout: 8000 })
        await expect(await pdfPageOne()).toBe(before)
    },
}

const annotationsReady = (root: HTMLElement) =>
    waitFor(() => expect(host(root).hasAttribute('data-book-annotations-ready')).toBe(true), { timeout: 8000 })

/** A drag across the book box, in the box's own pixels. */
function dragOnLayer(root: HTMLElement, from: [number, number], to: [number, number]) {
    const layer = root.querySelector<HTMLElement>('[data-book-highlights]')!
    const r = layer.getBoundingClientRect()
    const fire = (type: string, p: [number, number]) =>
        layer.dispatchEvent(
            new PointerEvent(type, { bubbles: true, pointerId: 9, button: 0, clientX: r.left + p[0], clientY: r.top + p[1] }),
        )
    fire('pointerdown', from)
    fire('pointermove', [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2])
    fire('pointermove', to)
    fire('pointerup', to)
}

/** Mod+Z on whichever platform the browser is: only the matching modifier is bound. */
function pressUndo(shift = false) {
    for (const mod of [{ metaKey: true }, { ctrlKey: true }])
        window.dispatchEvent(new KeyboardEvent('keydown', { key: shift ? 'Z' : 'z', shiftKey: shift, bubbles: true, ...mod }))
}

export const BookmarksPanelOpen: Story = {
    name: 'Bookmarks panel',
    beforeEach: () => serveFixtures(6),
    render: () => <Harness w={1100} h={720} rows={images(6)} />,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await ready(canvasElement, 'p. 1 / 6')
        await userEvent.click(c.getByRole('button', { name: 'bookmarks' }))
        await waitFor(() => expect(canvasElement.querySelector('[data-book-bookmarks]')).not.toBeNull())
        await annotationsReady(canvasElement)
        await userEvent.click(c.getByRole('button', { name: 'Bookmark this page' }))
        await waitFor(() => expect(c.getByText('Page 1')).toBeInTheDocument())
        await pressNext(canvasElement, 2, 'pp. 4–5 / 6')
        await userEvent.click(c.getByText('Page 1'))
        await waitFor(() => expect(readout(canvasElement)).toBe('p. 1 / 6'), { timeout: 8000 })
    },
}

export const RegionHighlight: Story = {
    name: 'Region highlight',
    beforeEach: () => serveFixtures(6),
    render: () => <Harness w={1100} h={720} rows={images(6)} />,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await ready(canvasElement, 'p. 1 / 6')
        await annotationsReady(canvasElement)
        await userEvent.click(c.getByRole('button', { name: 'highlight' }))
        const layer = canvasElement.querySelector<HTMLElement>('[data-book-highlights]')!
        await expect(layer.hasAttribute('data-armed')).toBe(true)
        const w = layer.getBoundingClientRect().width
        // the cover sits on the right half of the box
        dragOnLayer(canvasElement, [w / 2 + 40, 60], [w / 2 + 200, 120])
        await waitFor(() => expect(layer.querySelectorAll('[data-book-highlight-rect]')).toHaveLength(1))
        await expect(layer.hasAttribute('data-armed')).toBe(false)
        // saved to the page file's sidecar, where the image preview reads it
        await waitFor(async () => expect(await api.read('pages/page-1.png.draw')).toContain('highlights'), { timeout: 8000 })
        // Mod+Z takes the box back
        pressUndo()
        await waitFor(() => expect(layer.querySelectorAll('[data-book-highlight-rect]')).toHaveLength(0))
    },
}

// ── text mode ──

const WORDS = `I went to the woods because I wished to live deliberately, to front only the essential facts of life, and see if I could not learn what it had to teach, and not, when I came to die, discover that I had not lived.`

// ── transcription stories: a fake job client advances one page per controller tick ──
const pageText = (n: number) => `Page ${n}\nI went to the woods because I wished to live deliberately\n${WORDS}`
const LINE_TWO = 'I went to the woods because I wished to live deliberately'
let fk!: FakeTranscription

type FakeSetup = FakeOptions & { count: number; have?: number[]; auto?: boolean; math?: 'ask' | 'careful' | 'fast' }
/** Fixture pages, a fake reader and the `transcription` settings; the returned function puts it all back. */
function startFake(o: FakeSetup) {
    const fixtures = serveFixtures(o.count)
    fk = fakeTranscribe({
        text: (file, page) => pageText(Number(file.match(/(\d+)/)?.[1] ?? page)),
        lines: (_file, page) => [
            { text: `Page ${page}`, x: 0.1, y: 0.1, w: 0.2, h: 0.04 },
            { text: LINE_TWO, x: 0.1, y: 0.2, w: 0.7, h: 0.04 },
        ],
        ...o,
    })
    for (const n of o.have ?? []) fk.texts.set(`${imagePath(n)}#1`, pageText(n))
    const restore = fk.install()
    const prior = (settings as { transcription?: unknown }).transcription
    ;(setSettings as (k: string, v: unknown) => void)('transcription', { auto: o.auto ?? false, engine: 'auto', math: o.math ?? 'ask', provider: 'auto', model: '' })
    return () => {
        fixtures()
        restore()
        ;(setSettings as (k: string, v: unknown) => void)('transcription', prior)
        setSettings('reader', 'textScale', 1)
    }
}
const withText = (n: number) => startFake({ count: n, have: Array.from({ length: n }, (_, i) => i + 1) })
const textBook = (n: number, bookMode: ViewConfig['bookMode'], w = 900) => (
    <Harness w={w} rows={images(n)} view={bookView({ bookMode })} transcription={fk.controller()} />
)

const sections = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLElement>('[data-page-key]'))
const editorOf = (s: HTMLElement | undefined) => s?.querySelector<HTMLElement>('.cm-content') ?? null
const statusOf = (s: HTMLElement | undefined) => s?.querySelector('[data-page-status]')?.textContent ?? ''
const barNode = (root: HTMLElement) => root.querySelector<HTMLElement>('[data-testid="book-bar"]')!
const barText = (root: HTMLElement) => within(barNode(root))
const textReady = (root: HTMLElement, n: number) =>
    waitFor(
        () => {
            expect(sections(root).length).toBe(n)
            expect(editorOf(sections(root)[0])?.textContent).toContain('Page 1')
        },
        { timeout: 8000 },
    )
const sideReady = (root: HTMLElement, n: number) =>
    waitFor(() => {
        expect(root.querySelectorAll('[data-side-by-side] [data-row-key]').length).toBe(n)
        expect(editorOf(root.querySelector<HTMLElement>('[data-row-key]')!)?.textContent).toContain('Page 1')
    }, { timeout: 8000 })
const bodyText = () => within(document.body)
const rightClick = (el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }))
}
/** Click into a section and select its first line with the keyboard. */
async function selectFirstLine(section: HTMLElement) {
    await userEvent.click(section.querySelector<HTMLElement>('.cm-line')!)
    await userEvent.keyboard('{Home}{Shift>}{End}{/Shift}')
}
/** Scroll a text-mode column so section `i` is at its top. */
const scrollToSection = (root: HTMLElement, i: number, into = 0) => {
    const scroller = sections(root)[0].parentElement!.parentElement!
    scroller.scrollTop += sections(root)[i].getBoundingClientRect().top - scroller.getBoundingClientRect().top + into
}
const clickLayer = (row: HTMLElement, x: number, y: number) => {
    const layer = row.querySelector<HTMLElement>('[data-locate-layer]')!
    const r = layer.getBoundingClientRect()
    layer.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: r.left + x * r.width, clientY: r.top + y * r.height }))
}

/** Text mode is one scrolling column on the pane's own background: a divider row per page (its file
 *  name, the reader that produced the text), the text rendered like a note. */
export const TextMode: Story = {
    name: 'Text mode',
    beforeEach: () => withText(3),
    render: () => textBook(3, 'text'),
    play: async ({ canvasElement }) => {
        await textReady(canvasElement, 3)
        const first = sections(canvasElement)[0]
        await expect(first.textContent).toContain('page-1.png')
        // stored pages with no job record in this run show no reader
        await expect(statusOf(first)).toBe('')
        await expect(canvasElement.querySelector('[data-text-spread]')).toBeNull()
        await waitFor(() => expect(shown(barNode(canvasElement))).toContain('p. 1 / 3'))
        // one column: every section starts at the same left edge
        await expect(new Set(sections(canvasElement).map(s => Math.round(s.getBoundingClientRect().left))).size).toBe(1)
    },
}

/** Right-click a page: the three `read again` rows, and no `edit text` or `transcribe again with ai`. */
export const PageMenu: Story = {
    name: 'Page menu',
    beforeEach: () => withText(3),
    render: () => textBook(3, 'pages'),
    play: async ({ canvasElement }) => {
        await ready(canvasElement, 'p. 1 / 3')
        rightClick(canvasElement.querySelector<HTMLElement>('[data-book-page="right"]')!)
        for (const label of ['read again on-device', 'read again with the math reader', 'read again with ai'])
            await bodyText().findByText(label)
        await expect(bodyText().queryByText('edit text')).toBeNull()
        await expect(bodyText().queryByText('transcribe again with ai')).toBeNull()
    },
}

/** `read again with ai` reads only that page again, with that reader, and shows it in the cell. */
export const ReadAgainWithEngine: Story = {
    name: 'Read again with engine',
    beforeEach: () => withText(3),
    render: () => textBook(3, 'pages'),
    play: async ({ canvasElement }) => {
        await ready(canvasElement, 'p. 1 / 3')
        rightClick(canvasElement.querySelector<HTMLElement>('[data-book-page="right"]')!)
        await userEvent.click(await bodyText().findByText('read again with ai'))
        await waitFor(() => expect(fk.calls.at(-1)).toMatchObject({ file: imagePath(1), pages: [1], engine: 'ai' }))
        await fk.tick(2)
        await pickRead(canvasElement, 'read as', 'text')
        await pickRead(canvasElement, 'scroll or flip', 'scroll')
        await textReady(canvasElement, 3)
        await waitFor(() => expect(statusOf(sections(canvasElement)[0])).toBe('ai'))
        // a page with no job record shows no reader
        await expect(statusOf(sections(canvasElement)[1])).toBe('')
    },
}

/** Pages fill in place as the job reads them: queued, then reading, then the text and the reader. */
export const Transcribing: Story = {
    beforeEach: () => startFake({ count: 6, auto: true }),
    render: () => textBook(6, 'text'),
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(shown(barNode(canvasElement))).toContain('p. 1 / 6 // transcribing 1 of 6'), { timeout: 8000 })
        await waitFor(() => expect(sections(canvasElement).length).toBe(6))
        await expect(statusOf(sections(canvasElement)[3])).toBe('queued')
        await expect(sections(canvasElement)[3].querySelector('.cm-placeholder')?.textContent).toBe('no text yet')
        await fk.tick(3)
        await waitFor(() => expect(editorOf(sections(canvasElement)[0])?.textContent).toContain('Page 1'))
        await waitFor(() => expect(statusOf(sections(canvasElement)[0])).toBe('on-device'))
        // a tick finishes the page being read and starts the next job's
        await waitFor(() => expect(statusOf(sections(canvasElement)[2])).toBe('reading // on-device'))
    },
}

/** A 560px pane: the estimate and the word `transcribing` give way first, and `[ cancel ]` stays in the bar
 *  or, when the bar cannot hold it, lands in the `[≡]` panel as `cancel transcribing`. */
export const PdfTranscribingNarrow: Story = {
    name: 'Transcribing narrow',
    beforeEach: () => startFake({ count: 6, auto: true }),
    render: () => textBook(6, 'text', 560),
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(shown(barNode(canvasElement))).toContain('6'), { timeout: 8000 })
        await waitFor(() => expect(sections(canvasElement).length).toBe(6))
        const bar = barNode(canvasElement)
        const cancel = () => bar.querySelector<HTMLElement>('[data-bar-menu-label="cancel transcribing"]')
        await waitFor(() => expect(cancel(), bar.innerHTML.slice(0, 600)).not.toBeNull())
        const inBar = () => !cancel()!.hasAttribute('data-bar-hidden') && cancel()!.getClientRects().length > 0
        if (!inBar()) {
            const more = within(bar).getByLabelText('More controls')
            await userEvent.click(more)
            await waitFor(() => expect(within(document.body).getByText('cancel transcribing')).toBeTruthy())
        }
    },
}

/** `[ cancel ]` stops the run at once with a toast; pages done keep their text, the rest return to
 *  `not transcribed`, and the bar's `transcribe` button comes back. */
export const CancelTranscribing: Story = {
    name: 'Cancel transcribing',
    beforeEach: () => startFake({ count: 4, auto: true }),
    render: () => textBook(4, 'text'),
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(shown(barNode(canvasElement))).toContain('transcribing'), { timeout: 8000 })
        await fk.tick(2)
        await waitFor(() => expect(statusOf(sections(canvasElement)[0])).toBe('on-device'))
        await userEvent.click(barText(canvasElement).getByRole('button', { name: 'cancel' }))
        await waitFor(() => expect(toasts().some(t => t.message === 'stopped transcribing page-2.png')).toBe(true))
        await waitFor(() => expect(shown(barNode(canvasElement))).not.toContain('transcribing'))
        await waitFor(() => expect(statusOf(sections(canvasElement)[1])).toBe('not transcribedtranscribe'))
        await expect(statusOf(sections(canvasElement)[0])).toBe('on-device')
        await barText(canvasElement).findByRole('button', { name: 'transcribe 3 pages' })
    },
}

/** With `transcription.math` at `ask`, the prompt appears as soon as a running job reads its first math page. */
export const MathAskedMidRun: Story = {
    name: 'Math asked mid run',
    beforeEach: () => startFake({ count: 4, auto: true, mathKeys: [`${imagePath(2)}#1`] }),
    render: () => textBook(4, 'text'),
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(shown(barNode(canvasElement))).toContain('transcribing'), { timeout: 8000 })
        await fk.tick(3)
        await bodyText().findByText('this page has math')
        await expect(canvasElement.ownerDocument.querySelector('[data-math-prompt-running]')).not.toBeNull()
        await expect(shown(barNode(canvasElement))).toContain('transcribing')
        // the choice decides every running file: one decide per running file (pages 1-3); the fourth
        // file is still queued and inherits the choice when it starts
        const files = [...new Set(fk.calls.map(c => c.file))]
        await expect(files).toEqual([1, 2, 3, 4].map(imagePath))
        await userEvent.click(bodyText().getByRole('button', { name: /go fast/ }))
        await waitFor(() => expect(bodyText().queryByText('this page has math')).toBeNull())
        await waitFor(() => expect(fk.decisions).toEqual(['fast', 'fast', 'fast']))
    },
}

/** The 4th switch: each page's picture on the left, that page's section on the right, row tops aligned. */
export const SideBySide: Story = {
    name: 'Side by side',
    beforeEach: () => withText(3),
    render: () => textBook(3, 'side', 1000),
    play: async ({ canvasElement }) => {
        await sideReady(canvasElement, 3)
        const row = canvasElement.querySelector<HTMLElement>('[data-row-key]')!
        const image = row.children[0].getBoundingClientRect()
        const text = row.children[1].getBoundingClientRect()
        await expect(image.right).toBeLessThanOrEqual(text.left + 1)
        await expect(Math.abs(image.top - text.top)).toBeLessThan(2)
        await expect(image.width / row.getBoundingClientRect().width).toBeGreaterThan(0.4)
        await expect(image.width / row.getBoundingClientRect().width).toBeLessThan(0.55)
        await waitFor(() => expect(shown(barNode(canvasElement))).toContain('p. 1 / 3'))
        await waitFor(() => expect(row.querySelector('canvas')!.width).toBeGreaterThan(0))
    },
}

/** A narrow pane keeps each page beside its text, the page narrower, so the text is in view. */
export const SideBySideNarrow: Story = {
    name: 'Side by side narrow',
    beforeEach: () => withText(2),
    render: () => textBook(2, 'side', 480),
    play: async ({ canvasElement }) => {
        await sideReady(canvasElement, 2)
        const row = canvasElement.querySelector<HTMLElement>('[data-row-key]')!
        const image = row.querySelector<HTMLElement>('[data-page-image]')!.getBoundingClientRect()
        const field = editorOf(row)!.getBoundingClientRect()
        const view = canvasElement.querySelector<HTMLElement>('[data-side-by-side]')!.getBoundingClientRect()
        await expect(image.right).toBeLessThanOrEqual(field.left + 1)
        await expect(field.top).toBeLessThan(view.bottom - 40)
        await expect(field.width).toBeGreaterThan(image.width)
    },
}

/** Side by side: right-clicking the picture offers the page's rows, and clicking the text just edits it. */
export const SideBySidePageMenu: Story = {
    name: 'Side by side page menu',
    beforeEach: () => withText(3),
    render: () => textBook(3, 'side', 1000),
    play: async ({ canvasElement }) => {
        await sideReady(canvasElement, 3)
        const row = canvasElement.querySelector<HTMLElement>('[data-row-key]')!
        await userEvent.click(row.querySelector<HTMLElement>('.cm-line')!)
        await expect(editorOf(row)?.contains(document.activeElement)).toBe(true)
        ;(document.activeElement as HTMLElement).blur()
        rightClick(row.querySelector<HTMLElement>('[data-page-image]')!)
        for (const label of ['read again on-device', 'read again with the math reader', 'read again with ai'])
            await bodyText().findByText(label)
        await expect(bodyText().queryByText('edit text')).toBeNull()
        await userEvent.keyboard('{Escape}')
    },
}

/** Records what a page turn did under `el`, which is over too fast to poll for: whether the picture
 *  curled and whether the text did. */
function watchTurn(el: HTMLElement) {
    const seen = { picture: false, text: false }
    new MutationObserver(() => {
        seen.picture ||= !!el.querySelector('[data-page-image] [data-turn-state]')
        seen.text ||= !!el.querySelector('[data-text-turn] [data-turn-state]')
    }).observe(el, { subtree: true, childList: true })
    return seen
}

/** A page at a time: a turn swaps pages built ahead (the same picture comes back), the picture fits the pane, the text scrolls alone. */
export const SideBySideFlipTurn: Story = {
    name: 'Side by side flip turn',
    beforeEach: () => {
        const undo = withText(3)
        fk.texts.set(`${imagePath(1)}#1`, Array.from({ length: 60 }, (_, n) => `Line ${n} of a long page`).join('\n\n'))
        return undo
    },
    render: () => <Harness w={1000} rows={images(3)} view={bookView({ bookMode: 'side', bookFlow: 'flip' })} transcription={fk.controller()} />,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        const scroller = () => canvasElement.querySelector<HTMLElement>('[data-side-by-side]')!
        const shown = () => canvasElement.querySelector<HTMLElement>('[data-row-key]')!
        await waitFor(() => expect(shown()?.querySelector('canvas')!.width).toBeGreaterThan(0), { timeout: 8000 })
        const first = shown()
        await expect(canvasElement.querySelectorAll('[data-row-key]').length).toBe(1)
        await expect(scroller().scrollHeight).toBeLessThanOrEqual(scroller().clientHeight)
        const pic = first.querySelector<HTMLElement>('[data-page-image]')!.getBoundingClientRect()
        await expect(pic.bottom).toBeLessThanOrEqual(scroller().getBoundingClientRect().bottom + 1)
        const text = first.children[1] as HTMLElement
        await waitFor(() => expect(text.scrollHeight).toBeGreaterThan(text.clientHeight))
        text.scrollTop = 300
        await expect(first.querySelector<HTMLElement>('[data-page-image]')!.getBoundingClientRect().top).toBe(pic.top)

        // the open spread turns one leaf and settles; the curl draws
        // the next page's face, so it waits for that page, built ahead while hidden, to be painted
        await waitFor(() => {
            for (const cv of canvasElement.querySelectorAll('canvas')) expect(cv.width).not.toBe(300)
        }, { timeout: 8000 })
        const seen = watchTurn(canvasElement)
        await userEvent.click(c.getByRole('button', { name: 'next page' }))
        await waitFor(() => expect(shown()).not.toBe(first))
        // one leaf over the spine, not a curl per column
        await waitFor(() => expect(seen).toEqual({ picture: false, text: true }))
        await waitFor(() => expect(shown().querySelector('[data-turn-state]')).toBeNull(), { timeout: 4000 })
        await waitFor(() => expect(canvasElement.querySelector('[data-text-turn]')).toBeNull(), { timeout: 4000 })
        await expect(shown().querySelector('canvas')!.width).toBeGreaterThan(0)
        await expect(editorOf(shown())).not.toBeNull()
        await userEvent.click(c.getByRole('button', { name: 'previous page' }))
        await waitFor(() => expect(shown()).toBe(first))
        await expect(text.scrollTop).toBe(0)
    },
}

/** The page keys move side by side a page at a time, scrolling the column to the next page. */
export const SideBySideKeys: Story = {
    name: 'Side by side keys',
    beforeEach: () => withText(3),
    render: () => textBook(3, 'side', 1000),
    play: async ({ canvasElement }) => {
        await sideReady(canvasElement, 3)
        await waitFor(() => expect(shown(barNode(canvasElement))).toContain('p. 1 / 3'))
        await userEvent.keyboard('{ArrowRight}')
        await waitFor(() => expect(shown(barNode(canvasElement))).toContain('p. 2 / 3'))
        const scroller = canvasElement.querySelector<HTMLElement>('[data-side-by-side]')!
        const second = canvasElement.querySelectorAll<HTMLElement>('[data-row-key]')[1]
        await waitFor(() => expect(Math.abs(second.getBoundingClientRect().top - scroller.getBoundingClientRect().top)).toBeLessThan(40))
        await userEvent.keyboard('{ArrowLeft}')
        await waitFor(() => expect(shown(barNode(canvasElement))).toContain('p. 1 / 3'))
    },
}

/** Text read a page at a time is the paged reader: pages turn by key, the readout counts book pages. */
export const TextFlip: Story = {
    name: 'Text flip',
    beforeEach: () => withText(3),
    render: () => <Harness paged w={900} rows={images(3)} view={bookView({ bookMode: 'text', bookFlow: 'flip' })} transcription={fk.controller()} />,
    play: async ({ canvasElement }) => {
        await paged(canvasElement)
        await expect(await readState(canvasElement, 'scroll or flip')).toBe('flip')
        await expect(sections(canvasElement).length).toBe(0)
        await waitFor(() => expect(shown(barNode(canvasElement))).toMatch(/pp\. 1–2\s*\/\/\s*3/))
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', repeat: true, bubbles: true, cancelable: true }))
        await waitFor(() => expect(shown(barNode(canvasElement))).toMatch(/p\. 3\s*\/\/\s*3/), { timeout: 8000 })
    },
}

/** Side by side a page at a time: one page beside its text; switching to scroll keeps the page. */
export const SideBySideFlip: Story = {
    name: 'Side by side flip',
    beforeEach: () => withText(3),
    render: () => <Harness w={1000} rows={images(3)} view={bookView({ bookMode: 'side', bookFlow: 'flip' })} transcription={fk.controller()} />,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await waitFor(() => expect(canvasElement.querySelectorAll('[data-side-by-side] [data-row-key]').length).toBe(1), { timeout: 8000 })
        await userEvent.click(c.getByRole('button', { name: 'next page' }))
        await waitFor(() => expect(editorOf(canvasElement.querySelector<HTMLElement>('[data-row-key]')!)?.textContent).toContain('Page 2'), { timeout: 8000 })
        await pickRead(canvasElement, 'scroll or flip', 'scroll')
        await sideReady(canvasElement, 3)
        await waitFor(() => expect(shown(barNode(canvasElement))).toContain('p. 2 / 3'))
        await expect(c.queryByRole('button', { name: 'next page' })).toBeNull()
    },
}

/** Selecting text in a section boxes its lines on that page's picture, and clears when the selection empties. */
export const LocateFromText: Story = {
    name: 'Locate from text',
    beforeEach: () => withText(2),
    render: () => textBook(2, 'side', 1000),
    play: async ({ canvasElement }) => {
        await sideReady(canvasElement, 2)
        const row = canvasElement.querySelector<HTMLElement>('[data-row-key]')!
        await selectFirstLine(row)
        await waitFor(() => expect(row.querySelectorAll('[data-locate-box]').length).toBeGreaterThan(0), { timeout: 8000 })
        await userEvent.keyboard('{ArrowRight}')
        await waitFor(() => expect(row.querySelectorAll('[data-locate-box]').length).toBe(0), { timeout: 8000 })
    },
}

/** Dragging a selection updates it many times before the page's line boxes arrive: one read, since each read starts a helper process. */
export const LocateDragReadsOnce: Story = {
    name: 'Locate drag reads once',
    beforeEach: () => withText(2),
    render: () => textBook(2, 'side', 1000),
    play: async ({ canvasElement }) => {
        await sideReady(canvasElement, 2)
        const row = canvasElement.querySelector<HTMLElement>('[data-row-key]')!
        const view = EditorView.findFromDOM(editorOf(row)!)!
        for (let head = 2; head < 6; head++) view.dispatch({ selection: { anchor: 0, head } })
        await waitFor(() => expect(row.querySelectorAll('[data-locate-box]').length).toBeGreaterThan(0), { timeout: 8000 })
        await expect(fk.lineReads).toEqual([`${imagePath(1)}#1`])
    },
}

/** Clicking a line on the picture puts the caret at the start of that line's text and tints it. */
export const LocateFromPage: Story = {
    name: 'Locate from page',
    beforeEach: () => withText(2),
    render: () => textBook(2, 'side', 1000),
    play: async ({ canvasElement }) => {
        await sideReady(canvasElement, 2)
        const row = canvasElement.querySelector<HTMLElement>('[data-row-key]')!
        clickLayer(row, 0.3, 0.22)
        await waitFor(() => expect(row.querySelector('.cm-tr-flash')?.textContent).toContain('I went to the woods'), { timeout: 8000 })
        await waitFor(() => expect(row.querySelector('.cm-tr-flash')).toBeNull(), { timeout: 4000 })
    },
}

/** In text mode, right-click with a selection offers `show on page` first; it opens side by side at that page with the boxes drawn. */
export const ShowOnPage: Story = {
    name: 'Show on page',
    beforeEach: () => withText(3),
    render: () => textBook(3, 'text'),
    play: async ({ canvasElement }) => {
        await textReady(canvasElement, 3)
        await selectFirstLine(sections(canvasElement)[0])
        rightClick(editorOf(sections(canvasElement)[0])!)
        const show = await bodyText().findByText('show on page')
        await expect(show.compareDocumentPosition(await bodyText().findByText('read again on-device')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
        await userEvent.click(show)
        await sideReady(canvasElement, 3)
        await waitFor(() => expect(canvasElement.querySelectorAll('[data-locate-box]').length).toBeGreaterThan(0), { timeout: 8000 })
    },
}

/** With a selection the bar's highlight button wraps it in `==…==`; saved on the page. */
export const HighlightSelection: Story = {
    name: 'Highlight selection',
    beforeEach: () => withText(2),
    render: () => textBook(2, 'text'),
    play: async ({ canvasElement }) => {
        await textReady(canvasElement, 2)
        await selectFirstLine(sections(canvasElement)[0])
        await userEvent.click(barText(canvasElement).getByRole('button', { name: 'highlight' }))
        await waitFor(() => expect(fk.saves.at(-1)).toMatchObject({ file: imagePath(1), page: 1 }), { timeout: 8000 })
        await expect(fk.saves.at(-1)!.text).toContain('==Page 1==')
        await expect(fk.saves.every(s => s.file === imagePath(1))).toBe(true)
    },
}

/** Flipped, the highlight button marks the page in view, not a hidden neighbour still holding a selection. */
export const SideBySideFlipHighlight: Story = {
    name: 'Side by side flip highlight',
    beforeEach: () => withText(3),
    render: () => <Harness w={1000} rows={images(3)} view={bookView({ bookMode: 'side', bookFlow: 'flip' })} transcription={fk.controller()} />,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        const shownRow = () => canvasElement.querySelector<HTMLElement>('[data-row-key]')!
        await waitFor(() => expect(editorOf(shownRow())?.textContent).toContain('Page 1'), { timeout: 8000 })
        await selectFirstLine(shownRow())
        await userEvent.click(c.getByRole('button', { name: 'next page' }))
        await waitFor(() => expect(editorOf(shownRow())?.textContent).toContain('Page 2'), { timeout: 8000 })
        await selectFirstLine(shownRow())
        await userEvent.click(barText(canvasElement).getByRole('button', { name: 'highlight' }))
        await waitFor(() => expect(fk.saves.at(-1)?.text).toContain('==Page 2=='), { timeout: 8000 })
        await expect(fk.saves.some(s => s.text.includes('==Page 1=='))).toBe(false)
    },
}

class FakeEventSource {
    onopen: (() => void) | null = null
    onmessage: ((e: { data: string }) => void) | null = null
    onerror: ((e: unknown) => void) | null = null
    close() {}
    emit(payload: unknown) {
        this.onmessage?.({ data: JSON.stringify(payload) })
    }
}

/** Text changed from outside reaches the open page; a page with typing not yet saved keeps the typing. */
export const OutsideChange: Story = {
    name: 'Outside change',
    beforeEach: () => withText(2),
    render: () => textBook(2, 'text'),
    play: async ({ canvasElement }) => {
        await textReady(canvasElement, 2)
        let source: FakeEventSource | undefined
        startServerVersion({
            eventSourceFactory: () => (source = new FakeEventSource()) as unknown as EventSource,
            fetchVersion: async () => ({ version: 0 }),
            setIntervalFn: () => 0 as unknown as ReturnType<typeof setInterval>,
            clearIntervalFn: () => {},
        })
        await expect(source).toBeDefined()
        const changed = (version: number) => source!.emit({ version, paths: [`${imagePath(1)}.md`], dirty: { graph: false, tree: false } })
        fk.texts.set(`${imagePath(1)}#1`, 'Rewritten by an agent')
        changed(2)
        await waitFor(() => expect(editorOf(sections(canvasElement)[0])?.textContent).toContain('Rewritten by an agent'), { timeout: 4000 })
        await userEvent.click(sections(canvasElement)[0].querySelector<HTMLElement>('.cm-line')!)
        await userEvent.keyboard('{End}TYPED')
        fk.texts.set(`${imagePath(1)}#1`, 'Rewritten again')
        changed(3)
        await new Promise(r => setTimeout(r, 200))
        await expect(editorOf(sections(canvasElement)[0])?.textContent).toContain('TYPED')
    },
}

/** text -> pages -> side by side -> text keeps the page. */
export const SwitchKeepsPlace: Story = {
    name: 'Switch keeps place',
    beforeEach: () => withText(6),
    render: () => textBook(6, 'text'),
    play: async ({ canvasElement }) => {
        await textReady(canvasElement, 6)
        // the column settles after mounting, and sections measure as they mount: scroll until it holds
        await new Promise(r => setTimeout(r, 400))
        let at = 0
        await waitFor(() => {
            scrollToSection(canvasElement, 3, 60)
            at = Number(/p\. (\d+) \/ 6/.exec(barNode(canvasElement).textContent ?? '')?.[1])
            expect(at).toBeGreaterThan(2)
        })
        await pickRead(canvasElement, 'read as', 'pages')
        await waitFor(() => {
            const m = /pp?\. (\d+)(?:–(\d+))? \/ 6/.exec(barNode(canvasElement).textContent ?? '')
            expect(Number(m?.[1])).toBeLessThanOrEqual(at)
            expect(Number(m?.[2] ?? m?.[1])).toBeGreaterThanOrEqual(at)
        }, { timeout: 8000 })
        await pickRead(canvasElement, 'read as', 'side by side')
        await sideReady(canvasElement, 6)
        await waitFor(() => expect(shown(barNode(canvasElement))).toContain(`p. ${at} / 6`), { timeout: 8000 })
        await pickRead(canvasElement, 'read as', 'text')
        await textReady(canvasElement, 6)
        await waitFor(() => expect(shown(barNode(canvasElement))).toContain(`p. ${at} / 6`), { timeout: 8000 })
    },
}

/** Until a page has text, and while nothing is transcribing, `text` and `side by side` are disabled and say why. */
export const TextDisabledWithoutTranscripts: Story = {
    name: 'Text disabled without transcripts',
    beforeEach: () => startFake({ count: 3 }),
    render: () => textBook(3, 'pages'),
    play: async ({ canvasElement }) => {
        await ready(canvasElement, 'p. 1 / 3')
        for (const name of ['text', 'side by side']) {
            const row = await readRow(canvasElement, name)
            await expect(row.disabled).toBe(true)
            await expect(row.text).toContain('no page is transcribed yet')
        }
    },
}

/** Dark pages turn the side-by-side pictures dark; text mode keeps the pane's own background. */
export const DarkText: Story = {
    name: 'Dark text',
    beforeEach: () => withText(2),
    render: () => (
        <Harness w={1000} rows={images(2)} view={bookView({ bookMode: 'side', bookDark: true })} transcription={fk.controller()} />
    ),
    play: async ({ canvasElement }) => {
        await sideReady(canvasElement, 2)
        const canvas = canvasElement.querySelector<HTMLCanvasElement>('[data-row-key] canvas')!
        // a blank canvas is 300x150 and transparent: wait until the page is really drawn, then read its paper
        await waitFor(
            () => {
                const px = canvas.getContext('2d')!.getImageData(4, 4, 1, 1).data
                expect(px[3]).toBeGreaterThan(0)
                // the fixture's paper is the pane background; dark pages draw it through the PDF viewer's transform
                const paper = bookPage(1).getContext('2d')!.getImageData(4, 4, 1, 1).data
                const want = darkRgb(paper[0], paper[1], paper[2])
                expect(Math.abs(px[0] - want[0]) + Math.abs(px[1] - want[1]) + Math.abs(px[2] - want[2])).toBeLessThanOrEqual(6)
                expect([px[0], px[1], px[2]]).not.toEqual([paper[0], paper[1], paper[2]])
            },
            { timeout: 4000 },
        )
        // text mode keeps the pane's own background
        await pickRead(canvasElement, 'read as', 'text')
        await textReady(canvasElement, 2)
        await expect(canvasElement.querySelector('[data-text-page]')).toBeNull()
    },
}

/** Pages mode with dark pages: a PDF's white paper is drawn near-black. */
export const DarkPages: Story = {
    name: 'Dark pages',
    beforeEach: () => serveFixtures(0),
    render: () => <Harness w={1100} h={720} rows={[row(PDF_PATH)]} view={bookView({ bookDark: true })} />,
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(readout(canvasElement)).toMatch(/^p\. 1 \/ \d+$/), { timeout: 8000 })
        await waitFor(() => expect(host(canvasElement).hasAttribute('data-book-prefetched')).toBe(true), { timeout: 8000 })
        const canvas = canvasElement.querySelector<HTMLCanvasElement>('[data-book-page="right"] canvas')!
        await waitFor(() => expect(canvas.width).toBeGreaterThan(10), { timeout: 8000 })
        // a corner of the page is paper: dark once the page is turned dark
        const px = canvas.getContext('2d')!.getImageData(4, 4, 1, 1).data
        await expect((px[0] + px[1] + px[2]) / 3).toBeLessThan(60)
    },
}

/** Dark pages keep photos as they are: an article's page turns near-black, its photo keeps its
 *  own colours (a blue sky stays blue), and its chart on white turns dark with the paper. */
export const DarkPagesKeepPhotos: Story = {
    name: 'Dark pages keep photos',
    beforeEach: () => {
        const url = URL.createObjectURL(new Blob([buildArticlePdf()], { type: 'application/pdf' }))
        const original = api.assetUrl
        api.assetUrl = (target: string) => (target === ARTICLE_PATH ? url : original(target))
        return () => {
            api.assetUrl = original
            URL.revokeObjectURL(url)
        }
    },
    render: () => <Harness w={1100} h={720} rows={[row(ARTICLE_PATH)]} view={bookView({ bookDark: true })} />,
    play: async ({ canvasElement }) => {
        // the sharp window covers the face, so it is the one that has to keep the photos
        const canvas = () => canvasElement.querySelector<HTMLCanvasElement>('[data-book-page="right"] [data-page-sharp] canvas')
        await waitFor(
            () => expect(canvasElement.querySelector('[data-book-page="right"] [data-page-sharp]')?.getAttribute('data-sharp')).toMatch(/^\d+x\d+$/),
            { timeout: 8000 },
        )
        const at = (x: number, y: number) => {
            const c = canvas()!
            return Array.from(c.getContext('2d')!.getImageData(Math.round((x / 612) * c.width), Math.round((y / 792) * c.height), 1, 1).data)
        }
        await waitFor(() => {
            const [r, , b] = at(ARTICLE_PHOTO.x + ARTICLE_PHOTO.w / 2, ARTICLE_PHOTO.y + 20) // the sky
            expect(b).toBeGreaterThan(r)
            expect(b).toBeLessThan(160) // as printed: a deep blue, not its light inverse
        }, { timeout: 8000 })
        const paper = at(ARTICLE_CHART.x + ARTICLE_CHART.w - 10, ARTICLE_CHART.y + 10) // the chart's white
        await expect((paper[0] + paper[1] + paper[2]) / 3).toBeLessThan(60)
    },
}

/** The display panel still sets text mode's size: a larger step grows the section's type. */
export const ProseFace: Story = {
    name: 'Prose face',
    beforeEach: () => withText(2),
    render: () => textBook(2, 'text'),
    play: async ({ canvasElement }) => {
        await textReady(canvasElement, 2)
        const size = () => parseFloat(getComputedStyle(editorOf(sections(canvasElement)[0])!.closest('.cm-scroller')!).fontSize)
        const before = size()
        await userEvent.click(barText(canvasElement).getByRole('button', { name: 'display' }))
        await userEvent.click(await bodyText().findByRole('button', { name: 'larger text' }))
        await waitFor(() => expect(size()).toBeGreaterThan(before))
    },
}

/** A 300 page book opens at once, mounts only the sections near the view, and saves one page when one page is edited. */
export const TextMode300Pages: Story = {
    name: 'Text mode 300 pages',
    beforeEach: () => startFake({ count: 3, have: Array.from({ length: 300 }, (_, i) => i + 1) }),
    render: () => textBook(300, 'text'),
    play: async ({ canvasElement }) => {
        await textReady(canvasElement, 300)
        await expect(canvasElement.querySelectorAll('[data-page-key] .cm-content').length).toBeLessThan(30)
        await new Promise(r => setTimeout(r, 400))
        const scroller = sections(canvasElement)[0].parentElement!.parentElement!
        await waitFor(() => {
            scroller.scrollTop = scroller.scrollHeight
            expect(editorOf(sections(canvasElement)[299])?.textContent ?? '').toContain('Page 300')
        })
        await waitFor(() => {
            scrollToSection(canvasElement, 279)
            expect(editorOf(sections(canvasElement)[279])?.textContent ?? '').toContain('Page 280')
        })
        await userEvent.click(sections(canvasElement)[279].querySelector<HTMLElement>('.cm-line')!)
        await userEvent.keyboard('edited ')
        await waitFor(() => expect(fk.saves.length).toBe(1), { timeout: 4000 })
        await expect(fk.saves[0]).toMatchObject({ file: imagePath(280), page: 1 })
    },
}

/** Inside a pane, the page's rows join the pane's own menu rather than replacing it. */
export const PageRowsJoinPaneMenu: Story = {
    name: 'Page rows join the pane menu',
    beforeEach: () => withText(4),
    render: () => (
        <div
            data-pane-leaf="leaf-1"
            onContextMenu={e => {
                e.preventDefault()
                const rows = withPaneItems(paneMenuItemsOf(e), [{ label: 'Split right' }, { label: 'Close pane' }])
                document.body.dataset.paneMenu = rows.map(r => r.label).join('|')
            }}
        >
            {textBook(4, 'pages', 1100)}
        </div>
    ),
    play: async ({ canvasElement }) => {
        await ready(canvasElement, 'p. 1 / 4')
        delete document.body.dataset.paneMenu
        rightClick(canvasElement.querySelector<HTMLElement>('[data-book-page="right"]')!)
        await waitFor(() =>
            expect(document.body.dataset.paneMenu).toBe(
                'read again on-device|read again with the math reader|read again with ai|Split right|Close pane',
            ),
        )
        await expect(within(document.body).queryByRole('menu')).toBeNull()
    },
}

let rowWrites: string[] = []
/** A base's sorter: remove page 2 (and undo puts it back), remove it again, save: one row delete. */
export const EditPages: Story = {
    name: 'Edit pages',
    beforeEach: () => {
        const restore = serveFixtures(5)
        rowWrites = []
        const original = { del: api.rowDelete, move: api.rowReorder }
        api.rowDelete = async (file: string, index: number) => {
            rowWrites.push(`delete ${file} ${index}`)
            return { ok: true } as never
        }
        api.rowReorder = async (file: string, from: number, to: number) => {
            rowWrites.push(`move ${file} ${from} ${to}`)
            return { ok: true } as never
        }
        return () => {
            restore()
            api.rowDelete = original.del
            api.rowReorder = original.move
        }
    },
    render: () => (
        <Harness w={1100} h={720} basePath="notebook.base.jsonl" rows={images(5).map((r, i) => ({ ...r, index: i }))} />
    ),
    play: async ({ canvasElement }) => {
        await ready(canvasElement, 'p. 1 / 5')
        await userEvent.click(within(canvasElement).getByRole('button', { name: 'edit pages' }))
        // the settings for reading are away while the sorter is up: no mode reads as chosen behind it
        await waitFor(() => expect(within(canvasElement).queryByRole('button', { name: 'display' })).toBeNull())
        const tiles = () => canvasElement.querySelectorAll('[data-book-edit-tile]')
        await waitFor(() => expect(tiles().length).toBe(5))
        await waitFor(() => expect(canvasElement.querySelectorAll('[data-book-edit-tile] canvas').length).toBe(5), { timeout: 8000 })
        const remove = () => within(tiles()[1] as HTMLElement).getByRole('button', { name: 'remove page' })
        // the [x] shows on hover; a synthetic pointer does not hover, so press it directly
        remove().click()
        await waitFor(() => expect(tiles().length).toBe(4))
        const toast = await waitFor(() => {
            const t = toasts().find(x => x.message === 'removed page 2')
            expect(t?.action?.label).toBe('undo')
            return t!
        })
        toast.action!.onClick()
        await waitFor(() => expect(tiles().length).toBe(5))
        remove().click()
        await userEvent.click(within(canvasElement).getByRole('button', { name: 'save' }))
        await waitFor(() => expect(canvasElement.querySelector('[data-book-page-editor]')).toBeNull(), { timeout: 8000 })
        await expect(rowWrites).toEqual(['delete notebook.base.jsonl 1'])
    },
}

let pdfOrders: unknown[] = []
let inkReads = 0
/** Count the reads of the open pdf's ink from here on. */
function countInkReads(): () => void {
    inkReads = 0
    const read = api.read
    api.read = async (path: string) => {
        if (path === `${PDF_PATH}.draw`) inkReads++
        return read(path)
    }
    return () => {
        api.read = read
    }
}
/** A PDF read on its own: its sorter has one tile per PDF page and `+ blank page`; adding a blank
 *  page, removing page 1 and saving rewrites the PDF as the rest of its pages and the blank one. */
export const PdfEditPages: Story = {
    name: 'PDF edit pages',
    beforeEach: () => {
        const restore = serveFixtures(0)
        pdfOrders = []
        const uncount = countInkReads()
        const original = api.pdfPages
        api.pdfPages = async (_file: string, order: unknown[]) => {
            pdfOrders.push(order)
            return { pages: order.length }
        }
        return () => {
            restore()
            uncount()
            api.pdfPages = original
        }
    },
    render: () => {
        const [slots, setSlots] = createSignal<ViewBarSlots | undefined>()
        return (
            <div style={{ width: '1100px', height: '720px', display: 'flex', 'flex-direction': 'column' }}>
                <div data-testid="book-bar">
                    <ViewBar identity={<Crumb icon="FileText">lecture.pdf</Crumb>} readouts={slots()?.readouts} config={slots()?.config} actions={slots()?.actions} />
                </div>
                <div style={{ flex: 1, 'min-height': 0 }}>
                    <BookView rows={[]} files={[PDF_PATH]} view={bookView()} ownsRows={false} onChange={() => {}} onBarSlots={setSlots} />
                </div>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await waitFor(() => expect(readout(canvasElement)).toMatch(/^p\. 1 \/ \d+$/), { timeout: 8000 })
        const pages = Number(readout(canvasElement)!.match(/\/ (\d+)$/)![1])
        await waitFor(() => expect(inkReads).toBeGreaterThan(0))
        const reads = inkReads
        await openSorter(canvasElement)
        await waitFor(() => expect(canvasElement.querySelectorAll('[data-book-edit-tile]').length).toBe(pages))
        // the pages are the ones the reader drew: its ink stays, undo and all
        await expect(inkReads).toBe(reads)
        await userEvent.click(c.getByRole('button', { name: '+ blank page' }))
        within(canvasElement.querySelectorAll<HTMLElement>('[data-book-edit-tile]')[0]).getByRole('button', { name: 'remove page' }).click()
        await userEvent.click(c.getByRole('button', { name: 'save' }))
        await waitFor(() => expect(pdfOrders.length).toBe(1), { timeout: 8000 })
        await expect(pdfOrders[0]).toEqual([...Array.from({ length: pages - 1 }, (_, i) => ({ page: i + 2 })), { blank: true }])
    },
}

/** Serve a pdf of `n` pages, each with its number on it, as what is on disk now. */
function servePages(n: number): () => void {
    const doc = new jsPDF()
    for (let p = 1; p <= n; p++) {
        if (p > 1) doc.addPage()
        doc.setFontSize(40)
        doc.text(`disk ${p}`, 20, 60)
    }
    const url = URL.createObjectURL(new Blob([doc.output('arraybuffer')], { type: 'application/pdf' }))
    const served = api.assetUrl
    api.assetUrl = (target: string) => (target === PDF_PATH ? url : served(target))
    return () => {
        api.assetUrl = served
        URL.revokeObjectURL(url)
    }
}

/** A PDF page per entry of `bars`, each with a black bar that many times as wide, so a page is known by how
 *  much of it is black. */
function barsPdf(bars: number[]): Uint8Array {
    const doc = new jsPDF()
    bars.forEach((n, i) => {
        if (i) doc.addPage()
        doc.rect(20, 20, 30 * n, 60, 'F')
    })
    return new Uint8Array(doc.output('arraybuffer'))
}
/** Which of `barsPdf`'s pages a canvas shows. */
const barOf = (c: HTMLCanvasElement | null | undefined) => {
    if (!c?.width) return undefined
    const px = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data
    let black = 0
    for (let i = 0; i < px.length; i += 4) if (px[i]! < 60 && px[i + 3]! > 200) black++
    return Math.round(((black / (c.width * c.height)) * (210 * 297)) / (30 * 60))
}
let barsUrl = ''
let fileEvents: FakeEventSource | undefined
let eventVersion = 0
/** The vault holds `barsPdf(bars)` now. */
const putBars = (bars: number[]) => {
    const bytes = barsPdf(bars)
    if (barsUrl) URL.revokeObjectURL(barsUrl)
    barsUrl = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/pdf' }))
    setTransport(fakeTransport({ binaries: { [PDF_PATH]: bytes } }))
}
const saidChanged = (paths = [PDF_PATH]) => fileEvents!.emit({ version: ++eventVersion, paths, dirty: { graph: false, tree: false } })
/** Another program saves the PDF over with these pages, and the server says the file changed. */
const rewriteOutside = (bars: number[], paths = [PDF_PATH]) => {
    putBars(bars)
    saidChanged(paths)
}
const serveBars = (bars: number[]) => {
    const restore = serveFixtures(0)
    const served = api.assetUrl
    putBars(bars)
    api.assetUrl = (target: string) => (target === PDF_PATH ? barsUrl : served(target))
    startServerVersion({
        eventSourceFactory: () => (fileEvents = new FakeEventSource()) as unknown as EventSource,
        fetchVersion: async () => ({ version: 0 }),
        setIntervalFn: () => 0 as unknown as ReturnType<typeof setInterval>,
        clearIntervalFn: () => {},
    })
    return () => {
        api.assetUrl = served
        restore()
        setTransport(fakeTransport())
    }
}
const boxesOnDisk = async () => (await api.pdfHighlights(PDF_PATH)).pages.map(p => p.length)
const coverBar = (root: HTMLElement) => barOf(root.querySelector<HTMLCanvasElement>('[data-book-page="right"] canvas') ?? root.querySelector<HTMLCanvasElement>('canvas[data-book-page="right"]'))
/** Arm `highlight` and draw a box in the cover's lower half. */
const boxOnCover = async (root: HTMLElement) => {
    await userEvent.click(within(root).getByRole('button', { name: 'highlight' }))
    const r = root.querySelector<HTMLElement>('[data-book-highlights]')!.getBoundingClientRect()
    dragOnLayer(root, [r.width * 0.65, r.height * 0.6], [r.width * 0.85, r.height * 0.7])
}

/** Another program rearranges a PDF that is open in a book: the book draws its pages anew. A box drawn
 *  before it has is not kept, since it would land on another page; one drawn on a page that stayed is. */
export const PdfRearrangedOutside: Story = {
    name: 'PDF rearranged by another program',
    beforeEach: () => serveBars([1, 2, 3]),
    render: () => <Harness w={1100} h={720} rows={[row(PDF_PATH)]} />,
    play: async ({ canvasElement }) => {
        await ready(canvasElement, 'p. 1 / 3')
        await annotationsReady(canvasElement)
        await expect(coverBar(canvasElement)).toBe(1)
        // while the book asks which pages the file has now, it still shows the old ones
        const info = api.pdfPageInfo
        let answer = () => {}
        const slow = () => {
            const asked = new Promise<void>(go => (answer = go))
            api.pdfPageInfo = async file => {
                await asked
                return info(file)
            }
        }
        try {
            slow()
            rewriteOutside([3, 1, 2])
            await boxOnCover(canvasElement)
            answer()
            await waitFor(() => expect(coverBar(canvasElement)).toBe(3), { timeout: 8000 })
            await waitFor(() => expect(toasts().some(t => t.message.startsWith('the pages of lecture.pdf were rearranged'))).toBe(true), { timeout: 8000 })
            await expect(await boxesOnDisk()).toEqual([0, 0, 0])
            await ready(canvasElement, 'p. 1 / 3')
            await annotationsReady(canvasElement)
            // saved over with the same pages: the box waits for the answer, then stays
            slow()
            rewriteOutside([3, 1, 2])
            await boxOnCover(canvasElement)
            answer()
            await waitFor(async () => expect(await boxesOnDisk()).toEqual([1, 0, 0]), { timeout: 8000 })
            await expect(coverBar(canvasElement)).toBe(3)
        } finally {
            api.pdfPageInfo = info
        }
        // the server names the box's own save first, which the book takes as its own
        saidChanged()
        // fewer pages
        rewriteOutside([2, 3])
        await waitFor(() => expect(coverBar(canvasElement)).toBe(2), { timeout: 8000 })
        await waitFor(() => expect(readout(canvasElement)).toBe('p. 1 / 2'), { timeout: 8000 })
        // the server knows only that something in the vault changed
        putBars([3, 2])
        fileEvents!.emit({ version: ++eventVersion, paths: [], dirty: { graph: true, tree: true } })
        await waitFor(() => expect(coverBar(canvasElement)).toBe(3), { timeout: 8000 })
    },
}

/** What is done to a page while the book asks whether a rewritten PDF still holds it: an undo takes back
 *  the box before it, not one saved earlier, and a box is dropped even when the file is saved over twice. */
export const PdfRewrittenMidEdit: Story = {
    name: 'PDF rewritten in the middle of an edit',
    beforeEach: () => serveBars([1, 2, 3]),
    render: () => <Harness w={1100} h={720} rows={[row(PDF_PATH)]} />,
    play: async ({ canvasElement }) => {
        await ready(canvasElement, 'p. 1 / 3')
        await annotationsReady(canvasElement)
        const { pdfPageInfo, pdfHighlights } = api
        let answer = () => {}
        const slow = () => {
            const asked = new Promise<void>(go => (answer = go))
            api.pdfPageInfo = async file => (await asked, pdfPageInfo(file))
        }
        try {
            slow()
            rewriteOutside([1, 2, 3])
            await boxOnCover(canvasElement)
            await userEvent.keyboard('{Meta>}z{/Meta}')
            answer()
            await annotationsReady(canvasElement)
            await new Promise(go => setTimeout(go, 1500))
            await expect(await boxesOnDisk()).toEqual([0, 0, 0])
            // saved over twice: the second is told of while the first's highlights are being read
            slow()
            rewriteOutside([3, 1, 2])
            await boxOnCover(canvasElement)
            let marks = () => {}
            const held = new Promise<void>(go => (marks = go))
            api.pdfHighlights = async file => (await held, pdfHighlights(file))
            answer()
            await waitFor(() => expect(coverBar(canvasElement)).toBe(3), { timeout: 8000 })
            saidChanged()
            await new Promise(go => setTimeout(go, 500))
            marks()
            api.pdfHighlights = pdfHighlights
            await new Promise(go => setTimeout(go, 1500))
            await expect(await boxesOnDisk()).toEqual([0, 0, 0])
            await expect(canvasElement.querySelectorAll('[data-book-highlight-rect]').length).toBe(0)
            await expect(toasts().filter(t => t.message.startsWith('the pages of lecture.pdf were rearranged')).length).toBe(1)
            // the server cannot say which pages it has: the box is kept
            await annotationsReady(canvasElement)
            api.pdfPageInfo = async () => {
                throw new Error('could not read the PDF')
            }
            saidChanged()
            await boxOnCover(canvasElement)
            await waitFor(async () => expect(await boxesOnDisk()).toEqual([1, 0, 0]), { timeout: 12000 })
        } finally {
            Object.assign(api, { pdfPageInfo, pdfHighlights })
        }
    },
}

/** Three PDF pages side by side with their text. */
const pdfTextSetup = {
    beforeEach: () => {
        const bars = serveBars([1, 2, 3])
        const text = startFake({ count: 0, pageCount: () => 3 })
        const served = api.assetUrl
        api.assetUrl = (target: string) => (target === PDF_PATH ? barsUrl : served(target))
        ;[1, 2, 3].forEach(n => fk.texts.set(`${PDF_PATH}#${n}`, `Page ${n}`))
        return () => {
            api.assetUrl = served
            text()
            bars()
        }
    },
    render: () => <Harness w={1100} h={720} rows={[row(PDF_PATH)]} view={bookView({ bookMode: 'side' })} transcription={fk.controller()} />,
} satisfies Story

/** A PDF loses the page being typed on: the typing is saved before the page goes, never dropped. */
export const PdfLosesTypedPage: Story = {
    ...pdfTextSetup,
    name: 'PDF loses the page being typed on',
    play: async ({ canvasElement }) => {
        await sideReady(canvasElement, 3)
        const last = () => canvasElement.querySelectorAll<HTMLElement>('[data-row-key]')[2]
        last()!.scrollIntoView({ block: 'center' })
        await waitFor(() => expect(editorOf(last())).toBeTruthy(), { timeout: 8000 })
        await userEvent.click(last()!.querySelector<HTMLElement>('.cm-line')!)
        await userEvent.keyboard('{End} TYPED')
        rewriteOutside([1, 2])
        await waitFor(() => expect(canvasElement.querySelectorAll('[data-row-key]').length).toBe(2), { timeout: 8000 })
        await expect(fk.saves).toEqual([{ file: PDF_PATH, page: 3, text: 'Page 3 TYPED' }])
    },
}

/** Another window rearranges a PDF whose text is being typed in: the pages and their text are read again,
 *  and typing made on the older order is refused, with a button that copies it. */
export const PdfRearrangedWhileTyping: Story = {
    name: 'PDF rearranged while typing',
    ...pdfTextSetup,
    play: async ({ canvasElement }) => {
        await sideReady(canvasElement, 3)
        const rowAt = (i: number) => canvasElement.querySelectorAll<HTMLElement>('[data-row-key]')[i]
        const barAt = (i: number) => barOf(rowAt(i)?.querySelector<HTMLCanvasElement>('[data-page-image] canvas'))
        await waitFor(() => expect(barAt(0)).toBe(1), { timeout: 8000 })
        await userEvent.click(rowAt(0)!.querySelector<HTMLElement>('.cm-line')!)
        await userEvent.keyboard('{End} TYPED')
        fk.arranged.set(PDF_PATH, 'moved')
        ;[3, 1, 2].forEach((n, i) => fk.texts.set(`${PDF_PATH}#${i + 1}`, `Page ${n}`))
        rewriteOutside([3, 1, 2], [PDF_PATH, `${PDF_PATH}.md`])
        await waitFor(() => expect(barAt(0)).toBe(3), { timeout: 8000 })
        await waitFor(() => expect(editorOf(rowAt(0))?.textContent).toBe('Page 3'), { timeout: 8000 })
        await waitFor(() => expect(barAt(1)).toBe(1), { timeout: 8000 })
        await expect(fk.saves).toEqual([])
        const told = toasts().filter(t => t.message.includes('what you typed on page 1 was not saved'))
        await expect(told.length).toBe(1)
        await expect(told[0]!.action?.label).toBe('copy the text')
        // typing on the pages as they are now saves
        await userEvent.click(rowAt(0)!.querySelector<HTMLElement>('.cm-line')!)
        await userEvent.keyboard('{End} again')
        await waitFor(() => expect(fk.saves).toEqual([{ file: PDF_PATH, page: 1, text: 'Page 3 again' }]), { timeout: 4000 })
    },
}

let textsRead: () => void = () => {}
/** Typing on a page before the PDF's text was read is saved once the read ends, all of it. */
export const PdfTypedBeforeTextRead: Story = {
    ...pdfTextSetup,
    name: 'PDF typed on before its text was read',
    render: () => <Harness w={1100} h={720} rows={[]} files={[PDF_PATH]} view={bookView({ bookMode: 'side' })} transcription={fk.controller()} />,
    beforeEach: () => {
        const undo = pdfTextSetup.beforeEach()
        fk.texts.clear()
        const stored = api.storedTranscript
        const read = new Promise<void>(go => (textsRead = go))
        api.storedTranscript = async file => {
            await read
            return stored(file)
        }
        return () => {
            api.storedTranscript = stored
            undo()
        }
    },
    play: async ({ canvasElement }) => {
        const first = () => canvasElement.querySelector<HTMLElement>('[data-side-by-side] [data-row-key]') ?? undefined
        await waitFor(() => expect(editorOf(first())).toBeTruthy(), { timeout: 8000 })
        await userEvent.click(first()!.querySelector<HTMLElement>('.cm-line')!)
        await userEvent.keyboard('abc')
        // past the wait before a save, so each half is saved on its own
        await new Promise(go => setTimeout(go, 900))
        await userEvent.keyboard('def')
        await new Promise(go => setTimeout(go, 900))
        await expect(fk.saves).toEqual([])
        textsRead()
        await waitFor(() => expect(fk.saves).toEqual([{ file: PDF_PATH, page: 1, text: 'abcdef' }]), { timeout: 4000 })
        await expect(editorOf(first())?.textContent).toBe('abcdef')
        await expect(toasts().filter(t => t.message.includes('was not saved')).length).toBe(0)
    },
}

let growBack: (() => void)[] = []
/** Another program adds pages to the pdf, once before its sorter opens and once while it is open. The
 *  sorter opens on every page on disk; the save made from the older pages is refused, and the sorter
 *  starts over with the new page in it. */
export const PdfEditPagesChangedOnDisk: Story = {
    name: 'PDF edit pages changed on disk',
    beforeEach: () => {
        const restore = serveFixtures(0)
        pdfOrders = []
        growBack = []
        const uncount = countInkReads()
        const original = api.pdfPages
        api.pdfPages = async (file, order, _with, expect) => {
            pdfOrders.push(order)
            if (expect !== (await api.pdfPageInfo(file)).of)
                throw new Error('lecture.pdf has other pages now than when they were read, so nothing was saved; read its pages again')
            return { pages: order.length }
        }
        return () => {
            for (const back of growBack.reverse()) back()
            restore()
            uncount()
            api.pdfPages = original
        }
    },
    render: () => {
        const [slots, setSlots] = createSignal<ViewBarSlots | undefined>()
        return (
            <div style={{ width: '1100px', height: '720px', display: 'flex', 'flex-direction': 'column' }}>
                <div data-testid="book-bar">
                    <ViewBar identity={<Crumb icon="FileText">lecture.pdf</Crumb>} readouts={slots()?.readouts} config={slots()?.config} actions={slots()?.actions} />
                </div>
                <div style={{ flex: 1, 'min-height': 0 }}>
                    <BookView rows={[]} files={[PDF_PATH]} view={bookView()} ownsRows={false} onChange={() => {}} onBarSlots={setSlots} />
                </div>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await waitFor(() => expect(readout(canvasElement)).toMatch(/^p\. 1 \/ \d+$/), { timeout: 8000 })
        growBack.push(servePages(6))
        const reads = inkReads
        await openSorter(canvasElement)
        // the ink is read again with the pages: kept from the older ones, it would be saved over the file
        await waitFor(() => expect(inkReads).toBeGreaterThan(reads))
        await waitFor(() => expect(tileCount(canvasElement)).toBe(6), { timeout: 8000 })
        growBack.push(servePages(7))
        const remove = within(canvasElement.querySelectorAll<HTMLElement>('[data-book-edit-tile]')[0]!).getByRole('button', { name: 'remove page' })
        await waitFor(() => expect(remove).toBeEnabled())
        remove.click()
        await waitFor(() => expect(tileCount(canvasElement)).toBe(5))
        await userEvent.click(c.getByRole('button', { name: 'save' }))
        await waitFor(() => expect(tileCount(canvasElement)).toBe(7), { timeout: 8000 })
        await expect(toasts().some(t => t.message.startsWith("couldn't save the pages: lecture.pdf has other pages now"))).toBe(true)
        await expect(c.getByRole('button', { name: 'save' })).toBeDisabled()
        await waitFor(() => expect(canvasElement.querySelectorAll('[data-book-edit-tile] canvas').length).toBe(7), { timeout: 8000 })
        await expect(pdfOrders.length).toBe(1)
        // the removal's undo stands for the pages before: it is gone with them
        await expect(toasts().some(t => t.message === 'removed page 1')).toBe(false)
    },
}

let mergeCalls: { order: unknown[]; with: unknown; expect?: string }[] = []
let mergePages = 0
/** What the fake server names the open pdf's pages as matched. */
const PLAN_OF = 'pages-of-lecture'
/** A PDF read on its own merges a newer copy of itself: the sorter lays out the plan with the newer
 *  pages drawn from the picked file, `undo merge` puts the pages back, and save sends the order
 *  with the picked bytes. */
export const PdfMergeVersion: Story = {
    name: 'PDF merge a new version',
    beforeEach: () => {
        const restore = serveFixtures(0)
        mergeCalls = []
        const original = { pages: api.pdfPages, plan: api.pdfMergePlan, progress: api.pdfMergeProgress }
        api.pdfMergeProgress = async () => ({ done: 0, total: 0 })
        api.pdfMergePlan = async () => {
            const n = mergePages
            return {
                method: 'algorithm' as const,
                of: PLAN_OF,
                steps: [
                    ...Array.from({ length: n - 1 }, (_, i) => ({ kind: 'keep' as const, page: i, from: i })),
                    { kind: 'update' as const, page: n - 1, from: n - 1 },
                    { kind: 'add' as const, from: n },
                    { kind: 'add' as const, from: n + 1 },
                ],
                pages: n + 2, kept: n - 1, updated: 1, added: 2, only: 0,
            }
        }
        api.pdfPages = async (_file: string, order: unknown[], w?: unknown, expect?: string) => {
            mergeCalls.push({ order, with: w, expect })
            return { pages: order.length }
        }
        return () => {
            restore()
            api.pdfPages = original.pages
            api.pdfMergePlan = original.plan
            api.pdfMergeProgress = original.progress
        }
    },
    render: () => {
        const [slots, setSlots] = createSignal<ViewBarSlots | undefined>()
        return (
            <div style={{ width: '1100px', height: '720px', display: 'flex', 'flex-direction': 'column' }}>
                <div data-testid="book-bar">
                    <ViewBar identity={<Crumb icon="FileText">lecture.pdf</Crumb>} readouts={slots()?.readouts} config={slots()?.config} actions={slots()?.actions} />
                </div>
                <div style={{ flex: 1, 'min-height': 0 }}>
                    <BookView rows={[]} files={[PDF_PATH]} view={bookView()} ownsRows={false} onChange={() => {}} onBarSlots={setSlots} />
                </div>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await waitFor(() => expect(readout(canvasElement)).toMatch(/^p\. 1 \/ \d+$/), { timeout: 8000 })
        mergePages = Number(readout(canvasElement)!.match(/\/ (\d+)$/)![1])
        const n = mergePages
        await openSorter(canvasElement)
        await waitFor(() => expect(canvasElement.querySelectorAll('[data-book-edit-tile]').length).toBe(n))
        // the newer copy: the same pages, the last one written on, and two more
        const doc = new jsPDF()
        for (let p = 1; p <= n + 2; p++) {
            if (p > 1) doc.addPage()
            doc.setFontSize(40)
            doc.text(p === n ? `page ${p}, written on` : `page ${p}`, 20, 60)
        }
        const file = new File([doc.output('arraybuffer')], 'lecture v2.pdf', { type: 'application/pdf' })
        // the last page is matched and written on, so the head names no fallback
        const summary = 'merging lecture v2.pdf // 1 updated // 2 new'
        const input = canvasElement.querySelector<HTMLInputElement>('input[type=file][accept="application/pdf,.pdf"]')!
        await userEvent.upload(input, file)
        await waitFor(() => expect(c.getByText(summary)).toBeTruthy(), { timeout: 8000 })
        await expect(c.getByText(`${n} // updated`)).toBeTruthy()
        await expect(c.getByText(`${n + 2} // new`)).toBeTruthy()
        // the newer pages are drawn from the picked file, not left as name cards
        await waitFor(() => expect(canvasElement.querySelectorAll('[data-book-edit-tile] canvas').length).toBe(n + 2), { timeout: 8000 })
        // undo puts the pages back as they were; merging again lays the plan out again
        await userEvent.click(c.getByRole('button', { name: 'undo merge' }))
        await waitFor(() => expect(canvasElement.querySelectorAll('[data-book-edit-tile]').length).toBe(n))
        await expect(c.getByText('drag a page to move it')).toBeTruthy()
        await expect(c.getByRole('button', { name: 'save' })).toBeDisabled()
        // the pages on disk are read again first
        await waitFor(() => expect(c.getByRole('button', { name: 'merge a new version' })).toBeEnabled())
        await userEvent.upload(canvasElement.querySelector<HTMLInputElement>('input[type=file][accept="application/pdf,.pdf"]')!, file)
        await waitFor(() => expect(c.getByText(summary)).toBeTruthy(), { timeout: 8000 })
        await userEvent.click(c.getByRole('button', { name: 'save' }))
        await waitFor(() => expect(mergeCalls.length).toBe(1), { timeout: 8000 })
        await expect(mergeCalls[0]!.order).toEqual([
            // kept pages take the newer picture and keep their own text and marks
            ...Array.from({ length: n - 1 }, (_, i) => ({ with: i + 1, marksOf: i + 1, textOf: i + 1 })),
            { with: n, marksOf: n },
            { with: n + 1 },
            { with: n + 2 },
        ])
        await expect((mergeCalls[0]!.with as { name: string }).name).toBe('lecture v2.pdf')
        // the save names the pages the plan was made from, so a pdf changed since is refused
        await expect(mergeCalls[0]!.expect).toBe(PLAN_OF)
    },
}

/** A newer copy being compared: the server draws every page of both and matches them, so the sorter's
 *  head says how far it is (here a sixth more a poll, about a second and a half in all) beside moving dots,
 *  and the time left once there is a pace; at the end the sorter lays the newer page out after the
 *  others. `cancel` stops it on the server and closes the sorter; a plan that comes back after that
 *  lays out nothing. */
let compareStops: string[] = []
let finishCompare: () => void = () => {}
export const PdfMergeComparing: Story = {
    name: 'PDF merge comparing',
    beforeEach: () => {
        const restore = serveFixtures(0)
        compareStops = []
        const original = { plan: api.pdfMergePlan, progress: api.pdfMergeProgress, stop: api.pdfMergeStop }
        let polls = 0
        api.pdfMergeProgress = async () => {
            polls++
            const done = Math.min(12, Math.max(0, polls - 1) * 2)
            if (done === 12) finishCompare()
            return { done, total: polls > 1 ? 12 : 0 }
        }
        api.pdfMergeStop = async (id: string) => {
            compareStops.push(id)
            return { ok: true as const }
        }
        // the plan comes back once the count has reached the end (or when a play() lets it go)
        api.pdfMergePlan = () => {
            polls = 0
            return new Promise(resolve => {
                finishCompare = () => resolve({ method: 'algorithm' as const, of: PLAN_OF, steps: [{ kind: 'keep' as const, page: 0, from: 0 }, { kind: 'add' as const, from: 1 }], pages: 2, kept: 1, updated: 0, added: 1, only: 0 })
            })
        }
        return () => {
            restore()
            api.pdfMergePlan = original.plan
            api.pdfMergeProgress = original.progress
            api.pdfMergeStop = original.stop
        }
    },
    render: () => {
        const [slots, setSlots] = createSignal<ViewBarSlots | undefined>()
        return (
            <div style={{ width: '1100px', height: '720px', display: 'flex', 'flex-direction': 'column' }}>
                <div data-testid="book-bar">
                    <ViewBar identity={<Crumb icon="FileText">lecture.pdf</Crumb>} readouts={slots()?.readouts} config={slots()?.config} actions={slots()?.actions} />
                </div>
                <div style={{ flex: 1, 'min-height': 0 }}>
                    <BookView rows={[]} files={[PDF_PATH]} view={bookView()} ownsRows={false} onChange={() => {}} onBarSlots={setSlots} />
                </div>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await waitFor(() => expect(readout(canvasElement)).toMatch(/^p\. 1 \/ \d+$/), { timeout: 8000 })
        await openSorter(canvasElement)
        const doc = new jsPDF()
        doc.text('page 1', 20, 60)
        doc.addPage()
        doc.text('page 2', 20, 60)
        const file = new File([doc.output('arraybuffer')], 'lecture v2.pdf', { type: 'application/pdf' })
        await userEvent.upload(canvasElement.querySelector<HTMLInputElement>('input[type=file][accept="application/pdf,.pdf"]')!, file)
        // the share climbs as the polls come back, and the dots move beside it
        await waitFor(() => expect(c.getByText(/^comparing pages with lecture v2\.pdf \/\/ \d+%/)).toBeTruthy(), { timeout: 8000 })
        await expect(c.getByRole('status')).toBeTruthy()
        await expect(c.getByRole('button', { name: 'save' })).toBeDisabled()
        await userEvent.click(c.getByRole('button', { name: 'cancel' }))
        await waitFor(() => expect(canvasElement.querySelector('[data-book-page-editor]')).toBeNull())
        await expect(compareStops.length).toBe(1)
        // the plan arriving after the cancel opens nothing
        finishCompare()
        await new Promise(r => setTimeout(r, 300))
        await expect(canvasElement.querySelector('[data-book-page-editor]')).toBeNull()
        // picked again and left to run, it counts to the end and lays the merge out
        await openSorter(canvasElement)
        await userEvent.upload(canvasElement.querySelector<HTMLInputElement>('input[type=file][accept="application/pdf,.pdf"]')!, file)
        await waitFor(() => expect(c.getByText('merging lecture v2.pdf // 0 updated // 1 new')).toBeTruthy(), { timeout: 10000 })
        await expect(c.queryByRole('status')).toBeNull()
        await expect(c.getByText('2 // new')).toBeTruthy()
    },
}

// ── merge method: what matches the pages, picked in the display panel ──
type MergePlan = Awaited<ReturnType<typeof api.pdfMergePlan>>
/** Every `api.pdfMergePlan` call, waiting for the play() to answer it: nothing resolves on a timer. */
type MatchCall = { method?: MergeMethod; id?: string; withName: string; resolve: (p: MergePlan) => void; reject: (e: Error) => void }
let matchCalls: MatchCall[] = []
let matchStops: string[] = []
let matchPolls = 0
let matchPages = 0
/** A save is refused as the server refuses a pdf whose pages changed after the match. */
let refuseSave = false
/** Takes the merge view out of the page and puts it back, as another page coming to the front does. */
let showMerge: (on: boolean) => void = () => {}
/** The plan of `method` for a PDF of `matchPages` pages and a newer one of two more: both update the last page;
 *  the algorithm adds the two newer pages, the ai only the first of them. */
const planFor = (method: MergeMethod): MergePlan => {
    const n = matchPages
    const keep = Array.from({ length: n - 1 }, (_, i) => ({ kind: 'keep' as const, page: i, from: i }))
    const add = method === 'ai' ? [n] : [n, n + 1]
    return {
        method,
        of: PLAN_OF,
        steps: [...keep, { kind: 'update' as const, page: n - 1, from: n - 1 }, ...add.map(from => ({ kind: 'add' as const, from }))],
        pages: n + add.length,
        kept: keep.length,
        updated: 1,
        added: add.length,
        only: 0,
    }
}
const answerMatch = (i: number, method: MergeMethod) => matchCalls[i]!.resolve(planFor(method))
function installMatchFakes(method: MergeMethod) {
    const restore = serveFixtures(0)
    matchCalls = []
    matchStops = []
    matchPolls = 0
    const original = { pages: api.pdfPages, plan: api.pdfMergePlan, progress: api.pdfMergeProgress, stop: api.pdfMergeStop }
    const method0 = settings.pdfMerge.method
    setSettings('pdfMerge', 'method', method)
    mergeCalls = []
    api.pdfMergeProgress = async () => {
        matchPolls++
        return { done: 0, total: 0 }
    }
    api.pdfMergeStop = async (id: string) => {
        matchStops.push(id)
        return { ok: true as const }
    }
    api.pdfMergePlan = (_file, w, o) =>
        new Promise((resolve, reject) => matchCalls.push({ method: o?.method, id: o?.id, withName: 'name' in w ? w.name : '', resolve, reject }))
    refuseSave = false
    api.pdfPages = async (_file: string, order: unknown[], w?: unknown, expect?: string) => {
        mergeCalls.push({ order, with: w, expect })
        if (refuseSave) throw new Error('lecture.pdf changed since its pages were matched, so nothing was saved; merge again')
        return { pages: order.length }
    }
    return () => {
        endMergeMatch(mergeMatch(PDF_PATH)?.id ?? '')
        restore()
        setSettings('pdfMerge', 'method', method0)
        api.pdfPages = original.pages
        api.pdfMergePlan = original.plan
        api.pdfMergeProgress = original.progress
        api.pdfMergeStop = original.stop
    }
}
const renderMerge = () => {
    const [slots, setSlots] = createSignal<ViewBarSlots | undefined>()
    const [open, setOpen] = createSignal(true)
    showMerge = setOpen
    return (
        <>
            <div style={{ width: '1100px', height: '720px', display: 'flex', 'flex-direction': 'column' }}>
                <div data-testid="book-bar">
                    <ViewBar identity={<Crumb icon="FileText">lecture.pdf</Crumb>} readouts={slots()?.readouts} config={slots()?.config} actions={slots()?.actions} />
                </div>
                <div style={{ flex: 1, 'min-height': 0 }}>
                    <Show when={open()}>
                        <BookView rows={[]} files={[PDF_PATH]} view={bookView()} ownsRows={false} onChange={() => {}} onBarSlots={setSlots} />
                    </Show>
                </div>
            </div>
            <ToastHost />
        </>
    )
}
/** Open the sorter on the fixture pdf and pick a newer copy of it (two pages more) to merge in. */
const openAndPick = async (root: HTMLElement) => {
    await waitFor(() => expect(readout(root)).toMatch(/^p\. 1 \/ \d+$/), { timeout: 8000 })
    matchPages = Number(readout(root)!.match(/\/ (\d+)$/)![1])
    await openSorter(root)
    await waitFor(() => expect(root.querySelectorAll('[data-book-edit-tile]').length).toBe(matchPages))
    const doc = new jsPDF()
    for (let p = 1; p <= matchPages + 2; p++) {
        if (p > 1) doc.addPage()
        doc.setFontSize(40)
        doc.text(`page ${p}`, 20, 60)
    }
    const file = new File([doc.output('arraybuffer')], 'lecture v2.pdf', { type: 'application/pdf' })
    await userEvent.upload(root.querySelector<HTMLInputElement>('input[type=file][accept="application/pdf,.pdf"]')!, file)
}
const tileCount = (root: HTMLElement) => root.querySelectorAll('[data-book-edit-tile]').length
const summaryOf = (method: MergeMethod) => `merging lecture v2.pdf // 1 updated // ${method === 'ai' ? '1' : '2'} new`
/** The display panel open, its `merge by` row in reach. */
const panelOf = () => document.querySelector<HTMLElement>('[data-bar-settings-panel]')
const openDisplay = async (root: HTMLElement) => {
    await userEvent.click(within(root).getByRole('button', { name: 'display' }))
    return waitFor(() => {
        const p = panelOf()
        expect(p).toBeTruthy()
        return p!
    })
}
const closeDisplay = async () => {
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(panelOf()).toBeNull())
}
const mergeBy = (panel: HTMLElement) =>
    ['algorithm', 'ai'].filter(name => within(panel).getByRole('button', { name }).getAttribute('aria-pressed') === 'true')

/** The method lives in the display panel, not in the sorter's head. It starts on the setting; `ai` picked
 *  there matches this pdf's next merge, whose head counts the ai's seconds and then says only what the merge
 *  holds. The panel is away while the sorter is open and whole again, the pick kept, once it closes. */
export const PdfMergeMethodInDisplay: Story = {
    name: 'PDF merge method in the display panel',
    beforeEach: () => installMatchFakes('algorithm'),
    render: renderMerge,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await waitFor(() => expect(readout(canvasElement)).toMatch(/^p\. 1 \/ \d+$/), { timeout: 8000 })
        const reading = await openDisplay(canvasElement)
        await expect(within(reading).getByText('move by')).toBeTruthy()
        await expect(within(reading).getByText('merge by')).toBeTruthy()
        await expect(mergeBy(reading)).toEqual(['algorithm'])
        await userEvent.click(within(reading).getByRole('button', { name: 'ai' }))
        await waitFor(() => expect(mergeBy(panelOf()!)).toEqual(['ai']))
        await closeDisplay()
        // the setting is the default only: this pdf's pick leaves it alone
        await expect(settings.pdfMerge.method).toBe('algorithm')
        await openAndPick(canvasElement)
        await waitFor(() => expect(c.getByText(/^ai is matching pages with lecture v2\.pdf( \/\/ \d+ s)?$/)).toBeTruthy(), { timeout: 8000 })
        await waitFor(() => expect(matchCalls.map(m => m.method)).toEqual(['ai']))
        answerMatch(0, 'ai')
        await waitFor(() => expect(c.getByText(summaryOf('ai'))).toBeTruthy())
        await expect(tileCount(canvasElement)).toBe(matchPages + 1)
        const head = canvasElement.querySelector<HTMLElement>('[data-book-page-editor]')!.firstElementChild as HTMLElement
        for (const name of ['algorithm', 'ai']) await expect(within(head).queryByRole('button', { name })).toBeNull()
        // the panel is the reader's: away while the sorter is open, whole again after it
        await expect(c.queryByRole('button', { name: 'display' })).toBeNull()
        await userEvent.click(c.getByRole('button', { name: 'cancel' }))
        await waitFor(() => expect(canvasElement.querySelector('[data-book-page-editor]')).toBeNull())
        const after = await openDisplay(canvasElement)
        for (const row of ['show', 'move by', 'layout', 'text size', 'merge by']) await expect(within(after).getByText(row)).toBeTruthy()
        await expect(mergeBy(after)).toEqual(['ai'])
    },
}

/** The ai failing on the first match: a failure toast with its message and `use the algorithm`, which
 *  matches the same picked file again with the algorithm, with no second pick. */
export const PdfMergeAiFails: Story = {
    name: 'PDF merge ai fails',
    beforeEach: () => installMatchFakes('ai'),
    render: renderMerge,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await openAndPick(canvasElement)
        await waitFor(() => expect(matchCalls.length).toBe(1), { timeout: 8000 })
        matchCalls[0]!.reject(new Error('ai gave an answer that is not a page match'))
        await waitFor(() => expect(toasts().some(t => t.message === 'ai gave an answer that is not a page match')).toBe(true))
        await expect(c.queryByRole('status')).toBeNull()
        await expect(c.getByText('drag a page to move it')).toBeTruthy()
        await userEvent.click(within(document.body).getByRole('button', { name: 'use the algorithm' }))
        await waitFor(() => expect(matchCalls.length).toBe(2))
        await expect(matchCalls[1]!.method).toBe('algorithm')
        await expect(matchCalls[1]!.withName).toBe('lecture v2.pdf')
        await waitFor(() => expect(c.getByText(/^comparing pages with lecture v2\.pdf/)).toBeTruthy())
        answerMatch(1, 'algorithm')
        await waitFor(() => expect(c.getByText(summaryOf('algorithm'))).toBeTruthy())
    },
}

/** A save the server refuses, because the pdf's pages changed after they were matched, says so and keeps
 *  the sorter open with the pages as they are; what was sent names the pages the plan was made from. */
export const PdfMergeSaveRefused: Story = {
    name: 'PDF merge save refused',
    beforeEach: () => installMatchFakes('algorithm'),
    render: renderMerge,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await openAndPick(canvasElement)
        await waitFor(() => expect(matchCalls.length).toBe(1), { timeout: 8000 })
        answerMatch(0, 'algorithm')
        await waitFor(() => expect(c.getByText(summaryOf('algorithm'))).toBeTruthy())
        refuseSave = true
        await userEvent.click(c.getByRole('button', { name: 'save' }))
        await waitFor(() => expect(toasts().some(t => t.message.startsWith("couldn't save the pages: lecture.pdf changed since"))).toBe(true))
        await expect(mergeCalls.length).toBe(1)
        await expect(mergeCalls[0]!.expect).toBe(PLAN_OF)
        await expect(canvasElement.querySelector('[data-book-page-editor]')).toBeTruthy()
        await expect(tileCount(canvasElement)).toBe(matchPages + 2)
        await expect(c.getByText(summaryOf('algorithm'))).toBeTruthy()
        await waitFor(() => expect(c.getByRole('button', { name: 'save' })).toBeEnabled())
    },
}

/** The pdf on disk changed between opening the sorter and the plan (three pages more): the plan is of the
 *  new pages, so the grid reads the pdf again and the `only` tile draws the page it names. */
let diskPdfUrl: string | undefined
export const PdfMergeDiskChanged: Story = {
    name: 'PDF merge pdf changed on disk',
    beforeEach: () => {
        const restoreFakes = installMatchFakes('algorithm')
        diskPdfUrl = undefined
        const served = api.assetUrl
        api.assetUrl = (target: string) => (target === PDF_PATH && diskPdfUrl ? diskPdfUrl : served(target))
        return () => {
            api.assetUrl = served
            if (diskPdfUrl) URL.revokeObjectURL(diskPdfUrl)
            diskPdfUrl = undefined
            restoreFakes()
        }
    },
    render: renderMerge,
    play: async ({ canvasElement }) => {
        await openAndPick(canvasElement)
        await waitFor(() => expect(matchCalls.length).toBe(1), { timeout: 8000 })
        const n = matchPages
        const doc = new jsPDF()
        for (let p = 1; p <= n + 3; p++) {
            if (p > 1) doc.addPage()
            doc.setFontSize(40)
            doc.text(`disk ${p}`, 20, 60)
        }
        diskPdfUrl = URL.createObjectURL(new Blob([doc.output('arraybuffer')], { type: 'application/pdf' }))
        // the plan is of the pdf as it is now: the newer copy's pages kept, the last old page only the old copy has
        matchCalls[0]!.resolve({
            method: 'algorithm',
            of: 'pages-changed',
            steps: [...Array.from({ length: n + 2 }, (_, i) => ({ kind: 'keep' as const, page: i, from: i })), { kind: 'only' as const, page: n + 2 }],
            pages: n + 3,
            kept: n + 2,
            updated: 0,
            added: 0,
            only: 1,
        })
        await waitFor(() => expect(tileCount(canvasElement)).toBe(n + 3))
        // every tile draws, the `only` one from the page that is on disk now
        await waitFor(() => expect(canvasElement.querySelectorAll('[data-book-edit-tile] canvas').length).toBe(n + 3), { timeout: 8000 })
        // undo merge puts back every page on disk now, not the n the sorter opened with
        await userEvent.click(within(canvasElement).getByRole('button', { name: 'undo merge' }))
        await waitFor(() => expect(tileCount(canvasElement)).toBe(n + 3))
        await waitFor(() => expect(canvasElement.querySelectorAll('[data-book-edit-tile] canvas').length).toBe(n + 3), { timeout: 8000 })
    },
}

/** The tab closing during an ai match (App ends the matches of pdfs that are no longer open) stops it on
 *  the server, and the answer that arrives late changes nothing. */
export const PdfMergeUnmountWhileMatching: Story = {
    name: 'PDF merge closed while matching',
    beforeEach: () => installMatchFakes('ai'),
    render: renderMerge,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await openAndPick(canvasElement)
        await waitFor(() => expect(matchCalls.length).toBe(1), { timeout: 8000 })
        await waitFor(() => expect(c.getByRole('status')).toBeTruthy())
        showMerge(false)
        await waitFor(() => expect(canvasElement.querySelector('[data-book-page-editor]')).toBeNull())
        // out of sight it runs on; only the closed tab stops it
        await expect(matchStops).toEqual([])
        endClosedMerges(() => false)
        await expect(matchStops).toEqual([matchCalls[0]!.id!])
        const toastsBefore = toasts().length
        answerMatch(0, 'ai')
        // a macrotask later, the late plan has been read and dropped
        await new Promise(r => setTimeout(r, 0))
        await expect(canvasElement.querySelector('[data-book-page-editor]')).toBeNull()
        await expect(toasts().length).toBe(toastsBefore)
    },
}

/** Another page comes to the front while the pages are compared: the match runs on, listed as under way, and
 *  coming back opens the sorter on it. Finished out of sight, it is laid out on the way back, twice over. */
export const PdfMergeLeftAndBack: Story = {
    name: 'PDF merge left and come back to',
    beforeEach: () => installMatchFakes('algorithm'),
    render: renderMerge,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        const sorter = () => canvasElement.querySelector('[data-book-page-editor]')
        await openAndPick(canvasElement)
        await waitFor(() => expect(matchCalls.length).toBe(1), { timeout: 8000 })
        showMerge(false)
        await waitFor(() => expect(sorter()).toBeNull())
        await expect(mergesUnderWay().map(m => m.file)).toEqual([PDF_PATH])
        showMerge(true)
        await waitFor(() => expect(c.getByText(/^comparing pages with lecture v2\.pdf/)).toBeTruthy(), { timeout: 8000 })
        showMerge(false)
        await waitFor(() => expect(sorter()).toBeNull())
        // the pages on disk are the ones the plan matched
        const info = api.pdfPageInfo
        api.pdfPageInfo = async () => ({ pages: matchPages, of: PLAN_OF })
        try {
            answerMatch(0, 'algorithm')
            await waitFor(() => expect(mergesUnderWay()).toEqual([]))
            for (let i = 0; i < 2; i++) {
                showMerge(true)
                await waitFor(() => expect(c.getByText(summaryOf('algorithm'))).toBeTruthy(), { timeout: 8000 })
                await expect(tileCount(canvasElement)).toBe(matchPages + 2)
                if (i === 0) {
                    showMerge(false)
                    await waitFor(() => expect(sorter()).toBeNull())
                }
            }
            await expect(matchCalls.length).toBe(1)
            await expect(matchStops).toEqual([])
            // cancelled, it is over: the sorter does not come back by itself
            await userEvent.click(c.getByRole('button', { name: 'cancel' }))
            await expect(mergeMatch(PDF_PATH)).toBeUndefined()
        } finally {
            api.pdfPageInfo = info
        }
    },
}

/** The pdf changed on disk after the match ended out of sight: the plan is of pages that are gone, so the
 *  same file is matched again on the way back. */
export const PdfMergeStaleOnReturn: Story = {
    name: 'PDF merge matched again after a change',
    beforeEach: () => installMatchFakes('algorithm'),
    render: renderMerge,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await openAndPick(canvasElement)
        await waitFor(() => expect(matchCalls.length).toBe(1), { timeout: 8000 })
        showMerge(false)
        answerMatch(0, 'algorithm')
        await waitFor(() => expect(mergesUnderWay()).toEqual([]))
        await new Promise(r => setTimeout(r, 5))
        const info = api.pdfPageInfo
        api.pdfPageInfo = async () => ({ pages: matchPages, of: 'changed-since' })
        try {
            showMerge(true)
            await waitFor(() => expect(matchCalls.length).toBe(2), { timeout: 8000 })
            await expect(matchCalls[1]!.withName).toBe('lecture v2.pdf')
            answerMatch(1, 'algorithm')
            await waitFor(() => expect(c.getByText(summaryOf('algorithm'))).toBeTruthy(), { timeout: 8000 })
        } finally {
            api.pdfPageInfo = info
        }
    },
}

/** The merge laid out after `openAndPick`, with the pages on disk answered as `pagesNow()` says. */
const layOutMerge = async (root: HTMLElement) => {
    await openAndPick(root)
    await waitFor(() => expect(matchCalls.length).toBe(1), { timeout: 8000 })
    answerMatch(0, 'algorithm')
    await waitFor(() => expect(within(root).getByText(summaryOf('algorithm'))).toBeTruthy(), { timeout: 8000 })
}
let diskPages: () => Promise<{ pages: number; of: string }> = async () => ({ pages: matchPages, of: PLAN_OF })
const mergeOnDisk = () => {
    const restore = installMatchFakes('algorithm')
    const info = api.pdfPageInfo
    diskPages = async () => ({ pages: matchPages, of: PLAN_OF })
    api.pdfPageInfo = () => diskPages()
    return () => {
        api.pdfPageInfo = info
        restore()
    }
}
const sorterOf = (root: HTMLElement) => root.querySelector('[data-book-page-editor]')

/** A page added and a page removed after the merge was laid out are still so on the way back, and `save`
 *  writes them. */
export const PdfMergeEditsKept: Story = {
    name: 'PDF merge edits kept while away',
    beforeEach: mergeOnDisk,
    render: renderMerge,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await layOutMerge(canvasElement)
        await userEvent.click(c.getByRole('button', { name: '+ blank page' }))
        await expect(tileCount(canvasElement)).toBe(matchPages + 3)
        showMerge(false)
        await waitFor(() => expect(sorterOf(canvasElement)).toBeNull())
        showMerge(true)
        await waitFor(() => expect(tileCount(canvasElement)).toBe(matchPages + 3), { timeout: 8000 })
        await userEvent.click(c.getByRole('button', { name: 'save' }))
        await waitFor(() => expect(mergeCalls.length).toBe(1))
        await expect(mergeCalls[0]!.order.length).toBe(matchPages + 3)
        await expect(mergeCalls[0]!.order).toContainEqual({ blank: true })
        await waitFor(() => expect(sorterOf(canvasElement)).toBeNull())
        await expect(mergeMatch(PDF_PATH)).toBeUndefined()
    },
}

/** The pages cannot be read on the way back: the merge is kept, and opening the sorter again has it. */
export const PdfMergeKeptOnReadError: Story = {
    name: 'PDF merge kept when a read fails',
    beforeEach: mergeOnDisk,
    render: renderMerge,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await layOutMerge(canvasElement)
        showMerge(false)
        await waitFor(() => expect(sorterOf(canvasElement)).toBeNull())
        const failures = () => toasts().filter(t => t.message.includes('half written')).length
        const readable = diskPages
        diskPages = async () => {
            throw new Error('half written')
        }
        showMerge(true)
        await waitFor(() => expect(failures()).toBe(1), { timeout: 8000 })
        await waitFor(() => expect(sorterOf(canvasElement)).toBeNull())
        // it does not open and fail over and over
        await new Promise(r => setTimeout(r, 300))
        await expect(sorterOf(canvasElement)).toBeNull()
        await expect(failures()).toBe(1)
        await expect(matchStops).toEqual([])
        diskPages = readable
        await openSorter(canvasElement)
        await waitFor(() => expect(c.getByText(summaryOf('algorithm'))).toBeTruthy(), { timeout: 8000 })
        await expect(matchCalls.length).toBe(1)
    },
}

/** Left while the merge is saved: it does not come back as unsaved, and a save that fails gives it back. */
export const PdfMergeLeftWhileSaving: Story = {
    name: 'PDF merge left while saving',
    beforeEach: mergeOnDisk,
    render: renderMerge,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await layOutMerge(canvasElement)
        const saves: PromiseWithResolvers<{ pages: number }>[] = []
        api.pdfPages = async () => {
            saves.push(Promise.withResolvers())
            return saves.at(-1)!.promise
        }
        const saveAndLeave = async (n: number) => {
            await userEvent.click(c.getByRole('button', { name: 'save' }))
            await waitFor(() => expect(saves.length).toBe(n))
            showMerge(false)
            await waitFor(() => expect(sorterOf(canvasElement)).toBeNull())
            showMerge(true)
            await waitFor(() => expect(readout(canvasElement)).toMatch(/^p\. 1/), { timeout: 8000 })
            await new Promise(r => setTimeout(r, 200))
            await expect(sorterOf(canvasElement)).toBeNull()
        }
        await saveAndLeave(1)
        saves[0]!.reject(new Error('disk full'))
        await waitFor(() => expect(c.getByText(summaryOf('algorithm'))).toBeTruthy(), { timeout: 8000 })
        await saveAndLeave(2)
        diskPages = async () => ({ pages: matchPages + 2, of: 'merged' })
        saves[1]!.resolve({ pages: matchPages + 2 })
        await waitFor(() => expect(mergeMatch(PDF_PATH)).toBeUndefined())
        await new Promise(r => setTimeout(r, 200))
        await expect(sorterOf(canvasElement)).toBeNull()
        await expect(matchCalls.length).toBe(1)
    },
}

/** The pdf changed while its pages were compared, and the reader came back before that ended: the plan is of
 *  the pages before the change, so they are matched again, once. */
export const PdfMergeChangedWhileMatching: Story = {
    name: 'PDF merge matched again after a change meanwhile',
    beforeEach: mergeOnDisk,
    render: renderMerge,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await openAndPick(canvasElement)
        await waitFor(() => expect(matchCalls.length).toBe(1), { timeout: 8000 })
        showMerge(false)
        await waitFor(() => expect(sorterOf(canvasElement)).toBeNull())
        await new Promise(r => setTimeout(r, 5))
        diskPages = async () => ({ pages: matchPages, of: 'changed-meanwhile' })
        showMerge(true)
        await waitFor(() => expect(c.getByText(/^comparing pages with lecture v2\.pdf/)).toBeTruthy(), { timeout: 8000 })
        await waitFor(() => expect(c.getByRole('button', { name: 'cancel' })).toBeTruthy())
        await new Promise(r => setTimeout(r, 100))
        answerMatch(0, 'algorithm')
        await waitFor(() => expect(matchCalls.length).toBe(2), { timeout: 8000 })
        answerMatch(1, 'algorithm')
        await waitFor(() => expect(c.getByText(summaryOf('algorithm'))).toBeTruthy(), { timeout: 8000 })
        await expect(matchCalls.length).toBe(2)
    },
}

/** Two panes on one pdf: the merge is one pane's, the other cannot start its own, and takes it over when
 *  the first pane closes. */
let closeFirst: () => void = () => {}
export const PdfMergeTwoPanes: Story = {
    name: 'PDF merge with two panes on the pdf',
    beforeEach: mergeOnDisk,
    render: () => {
        const [first, setFirst] = createSignal(true)
        closeFirst = () => setFirst(false)
        return (
            <>
                <Show when={first()}>
                    <div data-testid="pane-a">{renderMerge()}</div>
                </Show>
                <div data-testid="pane-b">{renderMerge()}</div>
            </>
        )
    },
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        const a = c.getByTestId('pane-a')
        const b = c.getByTestId('pane-b')
        await layOutMerge(a)
        await expect(sorterOf(b)).toBeNull()
        await openAndPick(b)
        await waitFor(() => expect(toasts().some(t => t.message.startsWith('another pane is merging'))).toBe(true))
        await expect(matchCalls.length).toBe(1)
        await expect(within(a).getByText(summaryOf('algorithm'))).toBeTruthy()
        // b's own sorter goes without touching a's merge
        await userEvent.click(within(b).getByRole('button', { name: 'cancel' }))
        await expect(sorterOf(b)).toBeNull()
        await expect(mergeMatch(PDF_PATH)?.held).toBe(true)
        closeFirst()
        await waitFor(() => expect(within(b).getByText(summaryOf('algorithm'))).toBeTruthy(), { timeout: 8000 })
        await expect(tileCount(b)).toBe(matchPages + 2)
        await expect(matchCalls.length).toBe(1)
    },
}

/** Pages changed by hand after an ai failure: `use the algorithm` would replace them, so it asks to save or
 *  cancel first and matches nothing. The failure toast stays until it is dismissed. */
export const PdfMergeAiFailsThenEdit: Story = {
    name: 'PDF merge ai fails after an edit',
    beforeEach: () => installMatchFakes('ai'),
    render: renderMerge,
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        await openAndPick(canvasElement)
        await waitFor(() => expect(matchCalls.length).toBe(1), { timeout: 8000 })
        matchCalls[0]!.reject(new Error('ai is not installed'))
        await waitFor(() => expect(toasts().some(t => t.message === 'ai is not installed')).toBe(true))
        await expect(toasts().find(t => t.message === 'ai is not installed')!.persistent).toBe(true)
        await userEvent.click(c.getByRole('button', { name: '+ blank page' }))
        await userEvent.click(within(document.body).getByRole('button', { name: 'use the algorithm' }))
        await waitFor(() => expect(toasts().some(t => t.message === 'save or cancel these changes first')).toBe(true))
        await expect(matchCalls.length).toBe(1)
        await expect(tileCount(canvasElement)).toBe(matchPages + 1)
    },
}

/** Saving a reorder rewrites the pdf, so its pages are counted again and the book holds one stand-in
 *  page meanwhile. A prefetch of the spreads either side, queued before the save and run while idle,
 *  must not ask that one-page book for its old pages. The idle callbacks are held here and let go
 *  just after the save, the moment that once threw `reading 'ref'`. */
let heldIdle: (() => void)[] = []
let idleRejections: string[] = []
export const PdfSaveWhilePrefetchWaits: Story = {
    name: 'PDF save while a prefetch waits',
    beforeEach: () => {
        // six pages, so there are spreads either side to prefetch
        const doc = new jsPDF()
        for (let p = 1; p <= 6; p++) {
            if (p > 1) doc.addPage()
            doc.setFontSize(40)
            doc.text(`page ${p}`, 20, 60)
        }
        const url = URL.createObjectURL(new Blob([doc.output('arraybuffer')], { type: 'application/pdf' }))
        const originalAsset = api.assetUrl
        api.assetUrl = (target: string) => (target === PDF_PATH ? url : originalAsset(target))
        const restoreInfo = fakePageInfo()
        const restore = () => {
            restoreInfo()
            api.assetUrl = originalAsset
            URL.revokeObjectURL(url)
        }
        heldIdle = []
        idleRejections = []
        const originalIdle = window.requestIdleCallback
        window.requestIdleCallback = cb => {
            heldIdle.push(() => cb({ didTimeout: true, timeRemaining: () => 0 }))
            return 0
        }
        const onRejection = (e: PromiseRejectionEvent) => idleRejections.push(String(e.reason))
        window.addEventListener('unhandledrejection', onRejection)
        const original = api.pdfPages
        api.pdfPages = async (_file: string, order: unknown[]) => {
            // runs once the save has cleared the page count, before the pdf is counted again
            setTimeout(() => {
                const run = heldIdle
                heldIdle = []
                for (const cb of run) cb()
            }, 0)
            return { pages: order.length }
        }
        return () => {
            restore()
            api.pdfPages = original
            window.requestIdleCallback = originalIdle
            window.removeEventListener('unhandledrejection', onRejection)
        }
    },
    render: () => {
        const [slots, setSlots] = createSignal<ViewBarSlots | undefined>()
        return (
            <div style={{ width: '1100px', height: '720px', display: 'flex', 'flex-direction': 'column' }}>
                <div data-testid="book-bar">
                    <ViewBar identity={<Crumb icon="FileText">lecture.pdf</Crumb>} readouts={slots()?.readouts} config={slots()?.config} actions={slots()?.actions} />
                </div>
                <div style={{ flex: 1, 'min-height': 0 }}>
                    <BookView rows={[]} files={[PDF_PATH]} view={bookView()} ownsRows={false} onChange={() => {}} onBarSlots={setSlots} />
                </div>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const c = within(canvasElement)
        const pages = 6
        await waitFor(() => expect(readout(canvasElement)).toBe(`p. 1 / ${pages}`), { timeout: 8000 })
        // the spreads either side are waiting for an idle moment
        await waitFor(() => expect(heldIdle.length).toBeGreaterThan(0), { timeout: 8000 })
        await openSorter(canvasElement)
        await waitFor(() => expect(canvasElement.querySelectorAll('[data-book-edit-tile]').length).toBe(pages))
        within(canvasElement.querySelectorAll<HTMLElement>('[data-book-edit-tile]')[0]).getByRole('button', { name: 'remove page' }).click()
        await userEvent.click(c.getByRole('button', { name: 'save' }))
        await waitFor(() => expect(canvasElement.querySelector('[data-book-page-editor]')).toBeNull(), { timeout: 8000 })
        // the book is counted again and shows its first page, and nothing threw on the way
        await waitFor(() => expect(readout(canvasElement)).toBe(`p. 1 / ${pages}`), { timeout: 8000 })
        await new Promise(r => setTimeout(r, 300))
        await expect(idleRejections).toEqual([])
    },
}

/** Four quick presses while the first page turns: none cuts the one before short, all four land,
 *  and every turn of the burst runs on the one turn layer (one WebGL context, not four). */
export const BurstTurns: Story = {
    name: 'Burst of turns',
    beforeEach: () => serveFixtures(12),
    render: () => <Harness w={1100} h={720} rows={images(12)} />,
    play: async ({ canvasElement }) => {
        await ready(canvasElement, 'p. 1 / 12')
        const layers = new Set<Element>()
        const watch = new MutationObserver(() => {
            const l = canvasElement.querySelector('[data-book] [data-turn-state] canvas')
            if (l) layers.add(l)
        })
        watch.observe(canvasElement, { subtree: true, childList: true, attributes: true })
        for (let i = 0; i < 4; i++) {
            await userEvent.keyboard('{ArrowRight}')
            await new Promise(r => setTimeout(r, 40))
        }
        await waitFor(() => expect(readout(canvasElement)).toBe('pp. 8–9 / 12'), { timeout: 8000 })
        await waitFor(() => expect(host(canvasElement).dataset.turnState).toBe('settled'), { timeout: 8000 })
        watch.disconnect()
        await expect(layers.size).toBe(1)
    },
}


// ── restored and added reader stories (fix round 2d) ──
const pagesBook = (n: number, w = 1100) => <Harness w={w} h={720} rows={images(n)} transcription={fk.controller()} />
const transcribeBtn = (root: HTMLElement, name: string) => barText(root).findByRole('button', { name })
const transcribeRe = /^transcribe \d+ pages?$/
const GARBLED = ['Limit', "Sn't S= (1) doint converge", 'lim s n', 'n5-6 =nsa', 'IN#6NnZN 1351-515'].join('\n')

/** Pages 4 to 6 have no text and nothing runs: the bar's `transcribe 3 pages` starts one run per file, and the button goes when they end. */
export const TranscribeButton: Story = {
    name: 'Transcribe button',
    beforeEach: () => startFake({ count: 6, have: [1, 2, 3] }),
    render: () => pagesBook(6),
    play: async ({ canvasElement }) => {
        await ready(canvasElement, 'p. 1 / 6')
        const button = await transcribeBtn(canvasElement, 'transcribe 3 pages')
        await expect(fk.calls.length).toBe(0)
        await userEvent.click(button)
        await waitFor(() => expect(readout(canvasElement)).toContain('transcribing 1 of 3'), { timeout: 8000 })
        await expect(barText(canvasElement).queryByRole('button', { name: transcribeRe })).toBeNull()
        // grouped per file: one request each for pages 4 to 6, no engine chosen
        await waitFor(() => expect(fk.calls.map(c => c.file).sort()).toEqual([imagePath(4), imagePath(5), imagePath(6)]))
        await expect(fk.calls.every(c => !c.engine)).toBe(true)
        await fk.tick(8)
        await waitFor(() => expect(readout(canvasElement)).toBe('p. 1 / 6'), { timeout: 8000 })
        await expect(barText(canvasElement).queryByRole('button', { name: transcribeRe })).toBeNull()
    },
}

/** One page without text says `transcribe 1 page`. */
export const TranscribeOnePage: Story = {
    name: 'Transcribe one page',
    beforeEach: () => startFake({ count: 4, have: [1, 2, 3] }),
    render: () => pagesBook(4, 900),
    play: async ({ canvasElement }) => {
        await ready(canvasElement, 'p. 1 / 4')
        await transcribeBtn(canvasElement, 'transcribe 1 page')
    },
}

/** `transcription.auto` on: opening a book with untranscribed pages transcribes them with no click. */
export const AutoTranscribes: Story = {
    name: 'Auto transcribes',
    beforeEach: () => startFake({ count: 4, have: [1], auto: true }),
    render: () => pagesBook(4, 900),
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(readout(canvasElement)).toContain('transcribing 1 of 3'), { timeout: 8000 })
        await expect(barText(canvasElement).queryByRole('button', { name: transcribeRe })).toBeNull()
        await expect(fk.calls.length).toBe(3)
        await expect(fk.calls.every(c => !c.engine)).toBe(true)
        await fk.tick(8)
        await waitFor(() => expect(readout(canvasElement)).toBe('p. 1 / 4'), { timeout: 8000 })
    },
}

/** `transcription.auto` off: nothing runs on open; the button is the only way to start. */
export const AutoOff: Story = {
    name: 'Auto off',
    beforeEach: () => startFake({ count: 4 }),
    render: () => pagesBook(4, 900),
    play: async ({ canvasElement }) => {
        await ready(canvasElement, 'p. 1 / 4')
        const button = await transcribeBtn(canvasElement, 'transcribe 4 pages')
        await expect(fk.calls.length).toBe(0)
        await expect((await readRow(canvasElement, 'text')).disabled).toBe(true)
        await userEvent.click(button)
        await waitFor(() => expect(fk.calls.length).toBe(4), { timeout: 8000 })
    },
}

/** A page whose stored text looks like math (read on-device before math was looked for): opening the book asks once, and `read it properly` re-reads only that page with ai. */
export const StoredMathAsks: Story = {
    name: 'Stored math asks',
    beforeEach: () => {
        const undo = startFake({ count: 2, have: [1, 2], auto: true })
        fk.texts.set(`${imagePath(1)}#1`, GARBLED)
        return undo
    },
    render: () => pagesBook(2, 900),
    play: async () => {
        const body = within(document.body)
        await expect(await body.findByText('this page has math', undefined, { timeout: 8000 })).toBeInTheDocument()
        await userEvent.click(body.getByRole('button', { name: /read it properly/ }))
        await waitFor(() => expect(fk.calls.map(c => [c.file, c.pages, c.math])).toEqual([[imagePath(1), [1], 'ai']]), { timeout: 8000 })
    },
}

/** The math reader is missing: the prompt says the math reader downloads first, and choosing it installs it before the choice reaches the run. */
export const MathPromptInstallsReader: Story = {
    name: 'Math prompt installs the reader',
    beforeEach: () => startFake({ count: 3, auto: true, markerInstalled: false, mathKeys: [`${imagePath(1)}#1`] }),
    render: () => textBook(3, 'text'),
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(shown(barNode(canvasElement))).toContain('transcribing'), { timeout: 8000 })
        await fk.tick(1)
        const body = within(document.body)
        await expect(await body.findByText(/first time only: the math reader downloads/, undefined, { timeout: 8000 })).toBeInTheDocument()
        await userEvent.click(body.getByRole('button', { name: /math reader/ }))
        // install first, then a careful decide for each running file
        await waitFor(() => expect(fk.events.filter(e => e.startsWith('decide')).length).toBeGreaterThan(0), { timeout: 8000 })
        const files = [...new Set(fk.calls.map(c => c.file))]
        await expect(fk.events).toEqual(['install', ...files.map(() => 'decide:careful')])
    },
}

/** The prompt's count grows while the run goes on, and one choice answers every file waiting on it. */
export const MathCountGrows: Story = {
    name: 'Math count grows',
    beforeEach: () => startFake({ count: 6, auto: true, mathKeys: [2, 3].map(n => `${imagePath(n)}#1`) }),
    render: () => textBook(6, 'text'),
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(shown(barNode(canvasElement))).toContain('transcribing'), { timeout: 8000 })
        const body = within(document.body)
        // the files start in whatever order their transcripts load: tick until the prompt shows
        for (let i = 0; i < 14 && !body.queryByText('this page has math'); i++) await fk.tick()
        await body.findByText('this page has math')
        for (let i = 0; i < 14 && !body.queryByText('2 pages have math'); i++) await fk.tick()
        await body.findByText('2 pages have math')
        await userEvent.click(body.getByRole('button', { name: /go fast/ }))
        await waitFor(() => expect(body.queryByText('2 pages have math')).toBeNull())
        await fk.tick(12)
        await waitFor(() => expect(shown(barNode(canvasElement))).not.toContain('transcribing'), { timeout: 8000 })
        await expect(body.queryByText(/have math|has math/)).toBeNull()
        await expect(fk.decisions.length).toBeGreaterThan(0)
        await expect(fk.decisions.every(d => d === 'fast')).toBe(true)
    },
}

/** Text mode with page 2 untranscribed: its section is empty and says `not transcribed`, the neighbours hold their text. */
export const PlaceholderPage: Story = {
    name: 'Placeholder page',
    beforeEach: () => startFake({ count: 4, have: [1, 3, 4] }),
    render: () => textBook(4, 'text'),
    play: async ({ canvasElement }) => {
        await textReady(canvasElement, 4)
        await waitFor(() => expect(statusOf(sections(canvasElement)[1])).toBe('not transcribedtranscribe'))
        await expect(editorOf(sections(canvasElement)[2])?.textContent).toContain('Page 3')
        await expect(editorOf(sections(canvasElement)[1])?.textContent ?? '').not.toContain('Page 2')
    },
}

/** Math in a transcript is typeset in text mode. */
export const MathText: Story = {
    name: 'Math text',
    beforeEach: () => {
        const undo = startFake({ count: 2 })
        for (const n of [1, 2]) fk.texts.set(`${imagePath(n)}#1`, `Page ${n}\n\nwith $a^2 + b^2 = c^2$ inline\n\n$$\\lim_{n \\to \\infty} \\frac{1}{n^2} = 0$$`)
        return undo
    },
    render: () => textBook(2, 'text'),
    play: async ({ canvasElement }) => {
        await textReady(canvasElement, 2)
        await waitFor(() => expect(canvasElement.querySelectorAll('.katex').length).toBeGreaterThan(1), { timeout: 8000 })
    },
}

/** A page that fails shows `failed // <reason>` and `[ retry ]`, and retry asks for just that page again. */
export const FailedPageRetry: Story = {
    name: 'Failed page retry',
    beforeEach: () => startFake({ count: 3, auto: true, failKeys: [`${imagePath(2)}#1`] }),
    render: () => textBook(3, 'text'),
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(shown(barNode(canvasElement))).toContain('transcribing'), { timeout: 8000 })
        await fk.tick(8)
        await waitFor(() => expect(statusOf(sections(canvasElement)[1])).toContain('failed // the reader returned nothing for this page'), { timeout: 8000 })
        const before = fk.calls.length
        await userEvent.click(within(sections(canvasElement)[1]).getByRole('button', { name: 'retry' }))
        await waitFor(() => expect(fk.calls.length).toBe(before + 1))
        await expect(fk.calls.at(-1)).toMatchObject({ file: imagePath(2), pages: [1] })
    },
}

/** With the selection inside a mark, the bar's highlight button unwraps it. */
export const HighlightUnwraps: Story = {
    name: 'Highlight unwraps',
    beforeEach: () => {
        const undo = startFake({ count: 2, have: [1, 2] })
        fk.texts.set(`${imagePath(1)}#1`, '==Page 1==\nthe rest of the page')
        return undo
    },
    render: () => textBook(2, 'text'),
    play: async ({ canvasElement }) => {
        await textReady(canvasElement, 2)
        await waitFor(() => expect(sections(canvasElement)[0].querySelector('.cm-tr-mark')).not.toBeNull())
        await selectFirstLine(sections(canvasElement)[0])
        await userEvent.click(barText(canvasElement).getByRole('button', { name: 'highlight' }))
        await waitFor(() => expect(fk.saves.at(-1)).toMatchObject({ file: imagePath(1), page: 1 }), { timeout: 8000 })
        await expect(fk.saves.at(-1)!.text).not.toContain('==')
        await waitFor(() => expect(sections(canvasElement)[0].querySelector('.cm-tr-mark')).toBeNull())
    },
}

/** A book of images and one PDF: text mode labels the PDF's pages `<file name> // page N`, the images show no divider. */
export const MixedBookText: Story = {
    name: 'Mixed book text',
    beforeEach: () => {
        const undo = startFake({ count: 3, have: [1, 2, 3] })
        fk.texts.set(`${PDF_PATH}#1`, 'Page 1 of the lecture')
        return undo
    },
    render: () => <Harness w={900} rows={[row(imagePath(1)), row(PDF_PATH), row(imagePath(2)), row(imagePath(3))]} view={bookView({ bookMode: 'text' })} transcription={fk.controller()} />,
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(sections(canvasElement).length).toBeGreaterThanOrEqual(4), { timeout: 8000 })
        await waitFor(() => expect(canvasElement.textContent).toContain('lecture.pdf // page 1'), { timeout: 8000 })
        await expect(sections(canvasElement)[0].textContent).not.toMatch(/^page \d|page-1\.png \/\/ page/)
    },
}

/** The same mixed book side by side: each row carries its `<file name> // page N` label beside its picture. */
export const MixedBookSideBySide: Story = {
    name: 'Mixed book side by side',
    beforeEach: () => {
        const undo = startFake({ count: 3, have: [1, 2, 3] })
        fk.texts.set(`${PDF_PATH}#1`, 'Page 1 of the lecture')
        return undo
    },
    render: () => <Harness w={1000} rows={[row(imagePath(1)), row(PDF_PATH), row(imagePath(2)), row(imagePath(3))]} view={bookView({ bookMode: 'side' })} transcription={fk.controller()} />,
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.querySelectorAll('[data-side-by-side] [data-row-key]').length).toBeGreaterThanOrEqual(4), { timeout: 8000 })
        await waitFor(() => expect(canvasElement.textContent).toContain('lecture.pdf // page 1'), { timeout: 8000 })
    },
}

const [remountOn, setRemountOn] = createSignal(true)
/** Unmount the reader mid-run and mount it again with a fresh controller: the running jobs are picked up, so progress and `[ cancel ]` work. */
export const RemountMidRun: Story = {
    name: 'Remount mid run',
    beforeEach: () => {
        setRemountOn(true)
        return startFake({ count: 6 })
    },
    render: () => {
        const first = fk.controller()
        let mounts = 0
        const Mount = () => {
            const ctl = mounts++ === 0 ? first : fk.controller()
            return <Harness w={1100} h={720} rows={images(6)} transcription={ctl} />
        }
        return <Show when={remountOn()}><Mount /></Show>
    },
    play: async ({ canvasElement }) => {
        await ready(canvasElement, 'p. 1 / 6')
        await userEvent.click(await transcribeBtn(canvasElement, 'transcribe 6 pages'))
        await waitFor(() => expect(readout(canvasElement)).toContain('transcribing 1 of 6'), { timeout: 8000 })
        await fk.tick(4)
        // pages done so far, whatever order the files started in
        const mid = /transcribing \d+ of 6/.exec(readout(canvasElement) ?? '')![0]
        await expect(mid).not.toBe('transcribing 1 of 6')
        const callsBefore = fk.calls.length
        setRemountOn(false)
        await waitFor(() => expect(canvasElement.querySelector('[data-book]')).toBeNull())
        setRemountOn(true)
        // nothing was posted again: the new controller found the running jobs itself
        // finished jobs started with the running ones stay in the count
        await waitFor(() => expect(readout(canvasElement)).toMatch(/transcribing \d+ of 6\b/), { timeout: 8000 })
        await expect(fk.calls.length).toBe(callsBefore)
        await userEvent.click(barText(canvasElement).getByRole('button', { name: 'cancel' }))
        await waitFor(() => expect(toasts().some(t => t.message.startsWith('stopped transcribing'))).toBe(true))
        await waitFor(() => expect(readout(canvasElement)).not.toMatch(/transcribing/))
    },
}

let bumpRows!: () => void
/** The parent rerenders with fresh `rows` and `view` objects: the focused section's editor is the same DOM node. */
export const RerenderKeepsEditor: Story = {
    name: 'Rerender keeps the editor',
    beforeEach: () => withText(3),
    render: () => {
        const [rows, setRows] = createSignal(images(3))
        const [view, setView] = createSignal(bookView({ bookMode: 'text' }))
        bumpRows = () => {
            setRows(images(3))
            setView(bookView({ bookMode: 'text' }))
        }
        return <Harness w={900} rows={rows()} view={view()} transcription={fk.controller()} />
    },
    play: async ({ canvasElement }) => {
        await textReady(canvasElement, 3)
        const node = editorOf(sections(canvasElement)[0])!
        await userEvent.click(node)
        await expect(node.contains(document.activeElement)).toBe(true)
        bumpRows()
        await expect(editorOf(sections(canvasElement)[0])).toBe(node)
        await expect(node.isConnected).toBe(true)
        await expect(node.contains(document.activeElement)).toBe(true)
    },
}

/** Inside a pane: a right-click bubbles up to PaneLeaf, which opens the pane's own menu, and only
 *  one menu is open at a time (activeMenu.ts). The stand-in does what PaneLeaf + App do — a real
 *  ContextMenu with the pane's rows — so the `highlight` button has to claim its right-click for
 *  the colour menu to stay up. Picking a colour arms the highlighter in it. */
export const HighlightColorsInPane: Story = {
    name: 'Highlight colours in a pane',
    beforeEach: () => serveFixtures(8),
    render: () => {
        const [paneMenu, setPaneMenu] = createSignal<{ x: number; y: number } | null>(null)
        return (
            <div
                data-pane-leaf="leaf-1"
                onContextMenu={e => {
                    e.preventDefault()
                    setPaneMenu({ x: e.clientX, y: e.clientY })
                }}
            >
                <Harness w={900} rows={images(8)} />
                <Show when={paneMenu()}>
                    {m => (
                        <ContextMenu
                            x={m().x}
                            y={m().y}
                            items={[{ label: 'Split right' }, { label: 'Close pane' }]}
                            onClose={() => setPaneMenu(null)}
                        />
                    )}
                </Show>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        await ready(canvasElement, 'p. 1 / 8')
        const btn = within(canvasElement).getByRole('button', { name: 'highlight' })
        const rows = () =>
            Array.from(document.querySelectorAll<HTMLElement>('[data-popover-row]')).map(r => r.textContent ?? '')
        rightClick(btn)
        await waitFor(() => expect(rows().some(t => t.includes('green'))).toBe(true))
        await expect(rows().some(t => t.includes('Split right'))).toBe(false)
        const green = Array.from(document.querySelectorAll<HTMLElement>('[data-popover-row]')).find(r =>
            r.textContent?.includes('green'),
        )!
        await userEvent.click(green)
        await waitFor(() => expect(btn.getAttribute('aria-pressed')).toBe('true'))
        await waitFor(() => expect(rows()).toEqual([]))

        // a right-click on the page is still the pane's
        rightClick(canvasElement.querySelector<HTMLElement>('[data-book-page="right"]')!)
        await waitFor(() => expect(rows()).toEqual(['Split right', 'Close pane']))
        // left at rest: the menu closes
        await userEvent.keyboard('{Escape}')
        await waitFor(() => expect(rows()).toEqual([]))
    },
}

// ── review checks: lines a reader may have misread ──

const UNSURE_LINE = 'and see if I could not learn what it had to teech'
const GARBLED_LINE = 'to frnot only the esentail facts of lfie'
const checkedText = (n: number) => `Page ${n}\n${LINE_TWO}\n${GARBLED_LINE}\n${UNSURE_LINE}`
/** Three pages: page 1 has an unsure and a garbled line, page 2 came back empty from the reader,
 *  page 3 reads clean. Line boxes put each flagged line on the page, so the popup shows its strip. */
function withChecks() {
    const restore = startFake({
        count: 3,
        lines: () => [
            { text: 'Page 1', x: 0.1, y: 0.06, w: 0.2, h: 0.04 },
            { text: LINE_TWO, x: 0.1, y: 0.12, w: 0.8, h: 0.04 },
            { text: GARBLED_LINE, x: 0.1, y: 0.17, w: 0.8, h: 0.04 },
            { text: UNSURE_LINE, x: 0.1, y: 0.22, w: 0.8, h: 0.04 },
        ],
    })
    fk.texts.set(`${imagePath(1)}#1`, checkedText(1))
    fk.checks.set(`${imagePath(1)}#1`, [
        { line: GARBLED_LINE, level: 'garbled' },
        { line: UNSURE_LINE, level: 'unsure' },
    ])
    fk.texts.set(`${imagePath(2)}#1`, '')
    fk.checks.set(`${imagePath(2)}#1`, [{ line: '', level: 'garbled' }])
    fk.texts.set(`${imagePath(3)}#1`, pageText(3))
    return restore
}
const glyphs = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLElement>('[data-transcript-check]'))
const popover = () => document.querySelector<HTMLElement>('[data-check-popover]')
const pressGlyph = (el: HTMLElement) => el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }))

/** Text mode with review checks: a yellow glyph after an unsure line, a red one after a garbled
 *  line, a red one in the divider of a page read as nothing. Press a glyph: the popup shows the
 *  strip of the page the line came from, `[ looks right ]` and `[ retype ]`. */
export const ReviewChecks: Story = {
    name: 'Review checks',
    beforeEach: withChecks,
    render: () => textBook(3, 'text'),
    play: async ({ canvasElement }) => {
        await textReady(canvasElement, 3)
        await waitFor(() => expect(glyphs(canvasElement).map(g => g.dataset.transcriptCheck)).toEqual(['garbled', 'unsure']))
        const [garbled, unsure] = glyphs(canvasElement)
        await expect(getComputedStyle(garbled).color).not.toBe(getComputedStyle(unsure).color)
        // the glyph sits after its line's text, on the same row
        const line = garbled.closest('.cm-line')!
        await expect(line.textContent).toContain(GARBLED_LINE)
        // the empty page shows its red glyph and no `not transcribed`
        const second = sections(canvasElement)[1]
        await expect(second.querySelector('[data-page-check="garbled"]')).not.toBeNull()
        await expect(statusOf(second)).not.toContain('not transcribed')
    },
}

/** Press the unsure glyph, then `[ looks right ]`: the glyph goes and the approval is written. */
export const ReviewCheckApprove: Story = {
    name: 'Review check approve',
    beforeEach: withChecks,
    render: () => textBook(3, 'text'),
    play: async ({ canvasElement }) => {
        await textReady(canvasElement, 3)
        await waitFor(() => expect(glyphs(canvasElement).length).toBe(2))
        pressGlyph(glyphs(canvasElement)[1])
        await waitFor(() => expect(popover()).not.toBeNull())
        await expect(popover()!.textContent).toContain(UNSURE_LINE)
        await expect(popover()!.textContent).toContain('not sure of this line')
        await waitFor(() => expect(popover()!.querySelector('[data-check-crop]')?.getAttribute('data-check-crop')).toBe('ready'), { timeout: 8000 })
        await userEvent.click(popover()!.querySelector<HTMLElement>('[data-check-approve]')!)
        await waitFor(() => expect(glyphs(canvasElement).map(g => g.dataset.transcriptCheck)).toEqual(['garbled']))
        await expect(fk.approvals).toEqual([`${imagePath(1)}#1:${UNSURE_LINE}`])
        await expect(popover()).toBeNull()
    },
}

/** Press the garbled glyph, then `[ retype ]`: the line is selected, and typing over it clears the
 *  glyph with no approval at all. */
export const ReviewCheckRetype: Story = {
    name: 'Review check retype',
    beforeEach: withChecks,
    render: () => textBook(3, 'text'),
    play: async ({ canvasElement }) => {
        await textReady(canvasElement, 3)
        await waitFor(() => expect(glyphs(canvasElement).length).toBe(2))
        pressGlyph(glyphs(canvasElement)[0])
        await waitFor(() => expect(popover()).not.toBeNull())
        await expect(popover()!.textContent).toContain('this line read badly')
        await userEvent.click(popover()!.querySelector<HTMLElement>('[data-check-retype]')!)
        await waitFor(() => expect(window.getSelection()?.toString()).toBe(GARBLED_LINE))
        await userEvent.keyboard('to front only the essential facts of life')
        await waitFor(() => expect(glyphs(canvasElement).map(g => g.dataset.transcriptCheck)).toEqual(['unsure']))
        await expect(fk.approvals).toEqual([])
        await waitFor(() => expect(fk.saves.at(-1)?.text).toContain('to front only the essential facts of life'), { timeout: 3000 })
    },
}

/** Side by side carries the same glyphs beside the page, and the popup opens over the text column. */
export const ReviewChecksSideBySide: Story = {
    name: 'Review checks side by side',
    beforeEach: withChecks,
    render: () => textBook(3, 'side', 1000),
    play: async ({ canvasElement }) => {
        await sideReady(canvasElement, 3)
        await waitFor(() => expect(glyphs(canvasElement).length).toBe(2))
        await waitFor(() => expect(canvasElement.querySelector('[data-page-check="garbled"]')).not.toBeNull())
    },
}

/** Rests with the garbled line's popup open over text mode, the scan strip drawn. */
export const ReviewCheckOpen: Story = {
    name: 'Review check open',
    beforeEach: withChecks,
    render: () => textBook(3, 'text'),
    play: async ({ canvasElement }) => {
        await textReady(canvasElement, 3)
        await waitFor(() => expect(glyphs(canvasElement).length).toBe(2))
        pressGlyph(glyphs(canvasElement)[0])
        await waitFor(() => expect(popover()?.querySelector('[data-check-crop]')?.getAttribute('data-check-crop')).toBe('ready'), { timeout: 8000 })
    },
}

const LONG_PDF = 'scans/long.pdf'
/** Twelve pages served as a real PDF, so the page count arrives after the first render as it does in the app. */
const serveLongPdf = () => {
    const pdf = new jsPDF({ unit: 'pt', format: 'letter' })
    for (let n = 1; n <= 12; n++) {
        if (n > 1) pdf.addPage()
        pdf.setFontSize(40)
        pdf.text(`page ${n}`, 72, 120)
    }
    const url = URL.createObjectURL(new Blob([pdf.output('arraybuffer')], { type: 'application/pdf' }))
    const original = api.assetUrl
    api.assetUrl = (target: string) => (target === LONG_PDF ? url : original(target))
    return () => {
        api.assetUrl = original
        URL.revokeObjectURL(url)
    }
}

const positions: number[] = []
const reopenStory = (bookMode: ViewConfig['bookMode'], expected: string): Story => ({
    beforeEach: () => {
        positions.length = 0
        return serveLongPdf()
    },
    render: () => <Harness w={1000} rows={[row(LONG_PDF)]} view={bookView({ bookMode })} start={{ leaf: 7 }} onPosition={at => positions.push(at.leaf)} />,
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(readout(canvasElement)).toBe(expected), { timeout: 8000 })
        await expect(positions.filter(l => l === 0)).toEqual([])
    },
})

/** Back to a tab on page 8 of a flipped PDF: page 8 again, and the place is never saved as page 1 on the way. */
export const ReopensOnItsPageFlipped: Story = { ...reopenStory(undefined, 'pp. 8–9 / 12') }

/** The same for text read as one column. */
export const ReopensOnItsPageInText: Story = { ...reopenStory('text', 'p. 8 / 12') }

/** The bar's page number takes a typed page: press it, type, Enter. */
export const TypeAPageNumber: Story = {
    beforeEach: () => serveFixtures(10),
    render: () => <Harness w={900} rows={images(10)} />,
    play: async ({ canvasElement }) => {
        await ready(canvasElement, 'p. 1 / 10')
        await userEvent.click(barText(canvasElement).getByRole('button', { name: /go to page/i }))
        const input = barText(canvasElement).getByRole('textbox')
        await userEvent.clear(input)
        await userEvent.type(input, '7{Enter}')
        await waitFor(() => expect(readout(canvasElement)).toBe('pp. 6–7 / 10'), { timeout: 8000 })
    },
}

// ── page zoom: flipped pages and side by side grow past fit and pan both ways ──

/** Click the bar's `+` `n` times, letting each glide land (preview/createPreviewZoom). */
async function zoomSteps(root: HTMLElement, n: number) {
    for (let i = 0; i < n; i++) {
        await userEvent.click(within(barNode(root)).getByLabelText('Zoom in'))
        await new Promise(r => setTimeout(r, 200))
    }
    for (let i = 0; i < 2; i++) await new Promise(r => requestAnimationFrame(r))
}
const zoomReadout = (root: HTMLElement) => within(barNode(root)).getByTestId('pdf-zoom-steps').textContent?.match(/\d+%/)?.[0]
const stageOf = (root: HTMLElement) => root.querySelector<HTMLElement>('[data-page-scroll]')!

/** A PDF's flipped pages at 249%: the open book is larger than the pane, which scrolls to pan it, the
 *  page is drawn sharp at that size (the window over the face), and `fit` brings it back. */
export const PageZoomFlip: Story = {
    name: 'Page zoom flip',
    beforeEach: () => serveFixtures(1),
    render: () => <Harness w={1000} h={700} rows={[row(PDF_PATH)]} view={bookView({ bookLayout: 'single' })} />,
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.querySelector('[data-book-page="right"] canvas')).not.toBeNull(), { timeout: 8000 })
        const stage = stageOf(canvasElement)
        await expect(zoomReadout(canvasElement)).toBe('100%')
        await expect(stage.scrollWidth).toBeLessThanOrEqual(stage.clientWidth + 1)
        const fitW = canvasElement.querySelector<HTMLElement>('[data-zoom-box]')!.getBoundingClientRect().width
        await zoomSteps(canvasElement, 5)
        await waitFor(() => expect(zoomReadout(canvasElement)).toBe('249%'))
        const box = canvasElement.querySelector<HTMLElement>('[data-zoom-box]')!
        await expect(box.getBoundingClientRect().width / fitW).toBeCloseTo(2.488, 1)
        await expect(stage.scrollHeight).toBeGreaterThan(stage.clientHeight + 100)
        // a sharp window is on the page, at the display density, not the face stretched
        await waitFor(() => expect(box.querySelector('[data-page-sharp]')?.getAttribute('data-sharp')).toMatch(/^\d+x\d+$/), { timeout: 8000 })
        const sharp = box.querySelector<HTMLCanvasElement>('[data-page-sharp] canvas')!
        await expect(sharp.width).toBeGreaterThan(sharp.getBoundingClientRect().width * 0.9)
        // the pane pans both ways, and the window follows the view
        stage.scrollTop = 150
        stage.scrollLeft = Math.max(0, stage.scrollWidth - stage.clientWidth)
        await new Promise(r => setTimeout(r, 300))
        await expect(stage.scrollTop).toBeGreaterThan(0)
        await userEvent.click(within(barNode(canvasElement)).getByLabelText('Fit width'))
        await waitFor(() => expect(zoomReadout(canvasElement)).toBe('100%'), { timeout: 4000 })
        await waitFor(() => expect(stage.scrollWidth).toBeLessThanOrEqual(stage.clientWidth + 1))
    },
}

/** Side by side at 249%: the page's picture column grows, the text column keeps its width, and the
 *  pane pans both ways; the picture is drawn sharp at the size shown. */
export const PageZoomSideBySide: Story = {
    name: 'Page zoom side by side',
    beforeEach: () => withText(3),
    render: () => textBook(3, 'side', 1000),
    play: async ({ canvasElement }) => {
        await sideReady(canvasElement, 3)
        const scroller = canvasElement.querySelector<HTMLElement>('[data-side-by-side]')!
        const img = () => canvasElement.querySelector<HTMLElement>('[data-page-image]')!
        const text = canvasElement.querySelector<HTMLElement>('[data-side-text]')!
        const fitW = img().getBoundingClientRect().width
        const textW = text.getBoundingClientRect().width
        await zoomSteps(canvasElement, 5)
        await waitFor(() => expect(zoomReadout(canvasElement)).toBe('249%'))
        await expect(img().getBoundingClientRect().width / fitW).toBeCloseTo(2.488, 1)
        await expect(text.getBoundingClientRect().width).toBeCloseTo(textW, 0)
        await expect(scroller.scrollWidth).toBeGreaterThan(scroller.clientWidth + 100)
        await waitFor(() => expect(img().querySelector('[data-page-sharp]')?.getAttribute('data-sharp')).toMatch(/^\d+x\d+$/), { timeout: 8000 })
        scroller.scrollLeft = 300
        await expect(scroller.scrollLeft).toBeGreaterThan(0)
        await userEvent.click(within(barNode(canvasElement)).getByLabelText('Fit width'))
        await waitFor(() => expect(zoomReadout(canvasElement)).toBe('100%'), { timeout: 4000 })
        await waitFor(() => expect(scroller.scrollWidth).toBeLessThanOrEqual(scroller.clientWidth + 1))
    },
}

/** A narrow pane: `−`/`+` leave the bar for `[≡]` under `page zoom`, and the menu still zooms. */
export const PageZoomNarrow: Story = {
    name: 'Page zoom narrow',
    beforeEach: () => serveFixtures(4),
    render: () => <Harness w={420} h={600} rows={images(4)} />,
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.querySelector('[data-book-page="right"] canvas')).not.toBeNull(), { timeout: 8000 })
        const bar = barNode(canvasElement)
        const steps = bar.querySelector<HTMLElement>('[data-testid="pdf-zoom-steps"]')!
        await waitFor(() => expect(steps.hasAttribute('data-bar-hidden')).toBe(true), { timeout: 6000 })
        await userEvent.click(within(bar).getByLabelText('More controls'))
        const row = await waitFor(() => {
            const el = document.querySelector<HTMLElement>('[data-popover] [data-testid="pdf-zoom-steps"]')
            if (!el) throw new Error('page zoom is not in the menu')
            return el
        })
        await expect(row.getAttribute('data-bar-menu-label')).toBe('page zoom')
        await userEvent.click(within(row).getByLabelText('Zoom in'))
        await waitFor(() => expect(row.textContent).toMatch(/120%/), { timeout: 3000 })
        await expect(stageOf(canvasElement).scrollHeight).toBeGreaterThan(0)
    },
}


// ── an epub: its chapters are the pages, read as text ──
const EPUB_PATH = 'books/walden.epub'
const epubText = (n: number): string =>
    n === 2
        ? `Where I lived, and what I lived for.\n\n![A pond at dawn](epub:OEBPS/images/pond.png)\n\n${WORDS}`
        : `Chapter ${n} opens here.\n\n${WORDS}\n\n${WORDS}`

/** The chapters as the epub transcript holds them, the way a PDF's pages are served. */
function startEpub() {
    fk = fakeTranscribe({ pageCount: () => 5 })
    for (let n = 1; n <= 5; n++) fk.texts.set(`${EPUB_PATH}#${n}`, epubText(n))
    const restore = fk.install()
    return () => {
        restore()
        setSettings('reader', 'textScale', 1)
    }
}
const epubBook = (w = 900, h = 640) => (
    <Harness w={w} h={h} rows={[]} files={[EPUB_PATH]} view={bookView({ bookMode: 'text' })} transcription={fk.controller()} />
)
const epubReady = (root: HTMLElement) =>
    waitFor(
        () => {
            expect(sections(root).length).toBe(5)
            expect(editorOf(sections(root)[0])?.textContent).toContain('Chapter 1')
        },
        { timeout: 8000 },
    )

/** An epub reads in text mode: a divider per chapter titled by the chapter, `ch. N / M` in the bar,
 *  the figure inline, and none of a scan's controls. */
export const EpubText: Story = {
    name: 'Epub Text',
    beforeEach: startEpub,
    render: () => epubBook(),
    play: async ({ canvasElement }) => {
        await epubReady(canvasElement)
        const labels = sections(canvasElement).map(s => s.querySelector('[data-page-label], [data-divider]')?.textContent ?? s.textContent ?? '')
        await expect(labels[0]).toContain('Economy')
        await expect(labels[1]).toContain('Where I Lived')
        await expect(labels[2]).toContain('chapter 3')
        await waitFor(() => expect(shown(barNode(canvasElement))).toContain('ch. 1 / 5'))
        const bar = barText(canvasElement)
        for (const gone of ['dark pages', 'edit pages', 'add pages']) await expect(bar.queryByRole('button', { name: gone })).toBeNull()
        await expect(bar.queryByText(/^transcribe/)).toBeNull()
        await expect(canvasElement.querySelector('[data-page-status]')?.textContent ?? '').toBe('')
        await userEvent.click(bar.getByRole('button', { name: 'bookmarks' }))
        await waitFor(() => expect(canvasElement.querySelector('[data-book-bookmarks]')).not.toBeNull())
        await waitFor(() => expect(within(canvasElement).getByRole('button', { name: 'Bookmark this chapter' })).toBeEnabled(), { timeout: 8000 })
        await userEvent.click(within(canvasElement).getByRole('button', { name: 'Bookmark this chapter' }))
        await waitFor(() => expect(within(canvasElement.querySelector<HTMLElement>('[data-book-bookmarks]')!).getByText('Economy')).toBeInTheDocument())
        scrollToSection(canvasElement, 1)
        await waitFor(() => expect(canvasElement.querySelector('img[alt="A pond at dawn"]')).not.toBeNull(), { timeout: 5000 })
        const img = canvasElement.querySelector<HTMLElement>('img[alt="A pond at dawn"]')!
        const col = sections(canvasElement)[1].getBoundingClientRect()
        await expect(img.getBoundingClientRect().width).toBeLessThanOrEqual(col.width + 1)
    },
}

/** Highlight on a chapter's words: they are wrapped in `==…==` in the companion text beside the reader. */
// the highlight-text key (Mod+Shift+H) is the bar's highlight button: in text it marks the selection
export const EpubHighlightKey: Story = {
    name: 'Epub Highlight Key',
    beforeEach: startEpub,
    render: () => epubBook(760),
    play: async ({ canvasElement }) => {
        await epubReady(canvasElement)
        await selectFirstLine(sections(canvasElement)[0])
        const mac = /Mac|iPhone|iPad/.test(navigator.platform)
        const target = document.activeElement ?? canvasElement
        target.dispatchEvent(new KeyboardEvent('keydown', { key: 'H', code: 'KeyH', shiftKey: true, metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true }))
        await waitFor(() => expect(fk.saves.at(-1)).toMatchObject({ file: EPUB_PATH, page: 1 }), { timeout: 8000 })
        await expect(fk.saves.at(-1)!.text).toContain('==Chapter 1 opens here.==')
    },
}

export const EpubHighlight: Story = {
    name: 'Epub Highlight',
    beforeEach: startEpub,
    render: () => {
        const [companion, setCompanion] = createSignal('')
        const poll = setInterval(() => setCompanion(fk.texts.get(`${EPUB_PATH}#1`) ?? ''), 100)
        onCleanup(() => clearInterval(poll))
        return (
            <div style={{ display: 'flex', gap: '16px' }}>
                {epubBook(760)}
                <pre data-companion style={{ width: '360px', 'white-space': 'pre-wrap', overflow: 'auto', height: '640px', 'margin-top': 'var(--sp-4)' }}>
                    {companion()}
                </pre>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        await epubReady(canvasElement)
        await selectFirstLine(sections(canvasElement)[0])
        const button = barText(canvasElement).getByRole('button', { name: 'highlight' })
        await userEvent.click(button)
        await waitFor(() => expect(fk.saves.at(-1)).toMatchObject({ file: EPUB_PATH, page: 1 }), { timeout: 8000 })
        await expect(fk.saves.at(-1)!.text).toContain('==Chapter 1 opens here.==')
        // left at rest: no tooltip over the first divider
        await userEvent.unhover(button)
        await waitFor(() => expect(canvasElement.querySelector('[data-companion]')?.textContent).toContain('==Chapter 1 opens here.=='))
    },
}


// ── the paged reader: an epub (or a PDF read as text) laid out as the pages of a book ──
const pagedReady = (root: HTMLElement) =>
    waitFor(() => expect(root.querySelector('[data-paged-book][data-paged-ready]')).not.toBeNull(), { timeout: 15000 })
const pagedMeasured = (root: HTMLElement) =>
    waitFor(() => expect(root.querySelector('[data-paged-book][data-paged-measured]')).not.toBeNull(), { timeout: 30000 })
const paged = async (root: HTMLElement) => {
    await pagedReady(root)
    await pagedMeasured(root)
}
const sheetText = (root: HTMLElement) => root.querySelector('[data-paged-sheet]')?.textContent ?? ''
const bar = (root: HTMLElement) => shown(barNode(root))
const heldKey = (key: string) => window.dispatchEvent(new KeyboardEvent('keydown', { key, repeat: true, bubbles: true, cancelable: true }))
const mac = () => /Mac|iPhone|iPad/.test(navigator.platform)
const leftFlow = (root: HTMLElement) => root.querySelector<HTMLElement>('[data-page-side="left"] [data-page-flow]')!
/** A long first chapter, so it runs over several pages. */
const startEpubLong = () => {
    const undo = startEpub()
    fk.texts.set(`${EPUB_PATH}#1`, Array.from({ length: 16 }, () => WORDS).join('\n\n'))
    return undo
}
const pagedEpub = (w = 900, h = 640) => (
    <Harness paged w={w} h={h} rows={[]} files={[EPUB_PATH]} view={bookView({ bookMode: 'text' })} transcription={fk.controller()} />
)
/** Select `word` inside the first run of `scope` that holds it. */
function selectIn(scope: HTMLElement, word: RegExp): string {
    const u = [...scope.querySelectorAll<HTMLElement>('span[data-from]')].find(x => word.test(x.firstChild?.textContent ?? '') && (x.firstChild?.textContent ?? '').length > 40)!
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

/** An epub opens paged: a spread with the chapter title, `Economy // pp. 1–2 // N`, and no `~` once every chapter is measured. */
export const EpubPaged: Story = {
    name: 'Epub Paged',
    beforeEach: startEpub,
    render: () => pagedEpub(),
    play: async ({ canvasElement }) => {
        await paged(canvasElement)
        await waitFor(() => expect(bar(canvasElement)).toMatch(/Economy\s*\/\/\s*pp\. 1–2\s*\/\/\s*\d+/))
        await expect(bar(canvasElement)).not.toContain('~')
        await expect(canvasElement.querySelectorAll('[data-page-side]').length).toBe(2)
        await expect(sections(canvasElement).length).toBe(0)
    },
}

/** A narrow pane holds one page. */
export const EpubPagedNarrow: Story = {
    name: 'Epub Paged Narrow',
    beforeEach: startEpub,
    render: () => pagedEpub(480),
    play: async ({ canvasElement }) => {
        await paged(canvasElement)
        await waitFor(() => expect(bar(canvasElement)).toMatch(/p\. 1\s*\/\/\s*\d+/))
        await expect(canvasElement.querySelectorAll('[data-page-side]').length).toBe(1)
    },
}

/** A pane too narrow for the chapter part: it drops with its own separator, so the readout never opens or closes on `//`. */
export const EpubPagedBarNarrow: Story = {
    name: 'Epub Paged Bar Narrow',
    beforeEach: startEpub,
    render: () => pagedEpub(300),
    play: async ({ canvasElement }) => {
        await paged(canvasElement)
        const line = () =>
            within(barNode(canvasElement)).queryByText(/^p\. 1/)?.closest<HTMLElement>('[data-testid="page-readout"]')?.parentElement ?? undefined
        await waitFor(() => expect(line()).toBeDefined())
        // innerText skips what the bar hid: the chapter part is gone and so is its separator
        await waitFor(() => expect(line()!.innerText).not.toContain('Economy'))
        await expect(line()!.innerText.trim()).not.toMatch(/^\/\//)
    },
}

const GREAT_POWERS = 'TECHNOLOGY AND THE RISE OF GREAT POWERS'
/** An untitled chapter that opens on a heading: the heading's text is the opener (in sentence case), printed once. */
export const EpubPagedUntitledHeading: Story = {
    name: 'Epub Paged Untitled Heading',
    beforeEach: () => {
        const undo = startEpub()
        fk.texts.set(`${EPUB_PATH}#3`, `# ${GREAT_POWERS}\n\n${WORDS}\n\n${WORDS}`)
        return undo
    },
    render: () => (
        <Harness paged w={900} h={640} rows={[]} files={[EPUB_PATH]} view={bookView({ bookMode: 'text' })} transcription={fk.controller()} start={{ leaf: 2 }} />
    ),
    play: async ({ canvasElement }) => {
        await paged(canvasElement)
        await waitFor(() => expect(canvasElement.querySelector('[data-page-side="left"] [data-testid="flow-opener"]')?.textContent).toBe('Technology and the rise of great powers'))
        await expect(canvasElement.querySelectorAll('[data-page-side="left"] [data-testid="flow-opener"]').length).toBe(1)
        // the heading is the opener, not printed a second time in the page's text
        const flowText = canvasElement.querySelector<HTMLElement>('[data-page-side="left"] [data-page-flow]')!.innerText.toLowerCase()
        await expect(flowText.split('rise of great powers').length - 1).toBe(1)
        await expect(sheetText(canvasElement)).not.toContain('chapter 3')
    },
}

/** A first section that is only a picture is the jacket: no opener, no folio and no running head on its side. */
export const EpubPagedCover: Story = {
    name: 'Epub Paged Cover',
    beforeEach: () => {
        const undo = startEpub()
        fk.texts.set(`${EPUB_PATH}#1`, '![Jacket](epub:OEBPS/images/pond.png)')
        return undo
    },
    render: () => pagedEpub(),
    play: async ({ canvasElement }) => {
        await paged(canvasElement)
        const left = () => canvasElement.querySelector<HTMLElement>('[data-page-side="left"]')!
        await waitFor(() => expect(left().querySelector('img')).not.toBeNull())
        await expect(left().querySelector('[data-testid="flow-opener"]')).toBeNull()
        await expect(left().querySelector('[data-folio]')).toBeNull()
        await expect(left().querySelector('[data-running-head]')).toBeNull()
        await expect(left().textContent?.trim()).toBe('')
    },
}

/** Words selected on the left page and the bar's highlight: they are wrapped in `==…==` in the companion text beside the book,
 *  the readout does not move, and the key on a selection inside the mark takes it off. */
export const EpubPagedHighlight: Story = {
    name: 'Epub Paged Highlight',
    beforeEach: startEpub,
    render: () => {
        const [companion, setCompanion] = createSignal('')
        const poll = setInterval(() => setCompanion(fk.texts.get(`${EPUB_PATH}#1`) ?? ''), 100)
        onCleanup(() => clearInterval(poll))
        return (
            <div style={{ display: 'flex', gap: '16px' }}>
                {pagedEpub(900)}
                <pre data-companion style={{ width: '360px', 'white-space': 'pre-wrap', overflow: 'auto', height: '640px', 'margin-top': 'var(--sp-4)' }}>
                    {companion()}
                </pre>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        await paged(canvasElement)
        const before = bar(canvasElement).match(/pp\. \d+–\d+/)?.[0]
        const words = selectIn(leftFlow(canvasElement), /\w+ \w+ \w+ \w+/)
        await userEvent.click(barText(canvasElement).getByRole('button', { name: 'highlight' }))
        await waitFor(() => expect(fk.saves.at(-1)).toMatchObject({ file: EPUB_PATH, page: 1 }), { timeout: 8000 })
        await expect(fk.saves.at(-1)!.text).toContain(`==${words}==`)
        await waitFor(() => expect(canvasElement.querySelector('[data-companion]')?.textContent).toContain(`==${words}==`))
        await expect(bar(canvasElement).match(/pp\. \d+–\d+/)?.[0]).toBe(before)
        // the key on a selection inside the mark takes it off
        await pagedReady(canvasElement)
        const marked = [...leftFlow(canvasElement).querySelectorAll<HTMLElement>('span[data-from]')].find(u => u.textContent === words)!
        await expect(getComputedStyle(marked).backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
        const inner = document.createRange()
        inner.setStart(marked.firstChild!, 1)
        inner.setEnd(marked.firstChild!, 4)
        window.getSelection()!.removeAllRanges()
        window.getSelection()!.addRange(inner)
        leftFlow(canvasElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'H', code: 'KeyH', shiftKey: true, metaKey: mac(), ctrlKey: !mac(), bubbles: true, cancelable: true }))
        await waitFor(() => expect(fk.saves.at(-1)!.text).not.toContain(`==${words}==`), { timeout: 8000 })
    },
}

/** `move by` flip, scroll, flip in one pane: the same chapter each time, and the sections are editors in scroll. */
export const EpubFlipToScroll: Story = {
    name: 'Epub Flip To Scroll',
    beforeEach: startEpub,
    render: () => pagedEpub(),
    play: async ({ canvasElement }) => {
        await paged(canvasElement)
        await userEvent.click(barText(canvasElement).getByRole('button', { name: 'contents' }))
        await userEvent.click(await waitFor(() => within(document.body).getAllByText('Where I Lived').at(-1)!))
        await waitFor(() => expect(sheetText(canvasElement)).toContain('Where I Lived'))
        await pickRead(canvasElement, 'scroll or flip', 'scroll')
        await waitFor(() => expect(sections(canvasElement).length).toBe(5), { timeout: 8000 })
        await expect(canvasElement.querySelector('[data-paged-book]')).toBeNull()
        await waitFor(() => expect(bar(canvasElement)).toMatch(/ch\. [123] \/ 5/))
        await pickRead(canvasElement, 'scroll or flip', 'flip')
        await pagedReady(canvasElement)
        await waitFor(() => expect(sheetText(canvasElement)).toContain('Where I Lived'))
        await expect(sections(canvasElement).length).toBe(0)
    },
}

/** The open context menu: the parent of its rows. The unseen neighbour sheets repeat chapter text in the document, so a
 *  chapter name is looked up inside the menu, never across the body. */
const openMenu = () =>
    waitFor(() => {
        const row = document.querySelector<HTMLElement>('[data-popover-row]')
        if (!row?.parentElement) throw new Error('no menu open')
        return row.parentElement
    })

/** `contents` lists the chapters with their book page; picking one goes to its first page, opener and all. */
export const EpubContents: Story = {
    name: 'Epub Contents',
    beforeEach: startEpub,
    render: () => pagedEpub(),
    play: async ({ canvasElement }) => {
        await paged(canvasElement)
        await userEvent.click(barText(canvasElement).getByRole('button', { name: 'contents' }))
        const menu = await openMenu()
        const sounds = within(menu).getByText('Sounds')
        await expect(within(menu).getAllByText('Economy').length).toBeGreaterThan(0)
        await userEvent.click(sounds)
        await pagedReady(canvasElement)
        await waitFor(() => expect(sheetText(canvasElement)).toContain('Sounds'))
    },
}

/** The find key opens the find row; a word and Enter bring the page that holds it. */
export const EpubFind: Story = {
    name: 'Epub Find',
    beforeEach: startEpub,
    render: () => pagedEpub(),
    play: async ({ canvasElement }) => {
        await paged(canvasElement)
        leftFlow(canvasElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', metaKey: mac(), ctrlKey: !mac(), bubbles: true, cancelable: true }))
        const field = await waitFor(() => {
            const el = canvasElement.querySelector<HTMLInputElement>('[data-book-find] input')
            if (!el) throw new Error('no find row')
            return el
        })
        await userEvent.type(field, 'Chapter 4{Enter}')
        await pagedReady(canvasElement)
        await waitFor(() => expect(sheetText(canvasElement)).toContain('Chapter 4 opens here'), { timeout: 8000 })
        await userEvent.keyboard('{Escape}')
        await waitFor(() => expect(canvasElement.querySelector('[data-book-find]')).toBeNull())
    },
}

/** In `move by: scroll` each find step flashes its own match in the chapter's editor and leaves focus in the find
 *  field: Enter keeps meaning "next match", nothing is typed into the transcript, and the second flash sits below the first. */
export const EpubFindScroll: Story = {
    name: 'Epub Find Scroll',
    beforeEach: () => {
        const undo = startEpub()
        fk.texts.set(`${EPUB_PATH}#1`, `Chapter 1 opens here.\n\nThe first zephyrword drifts in.\n\n${WORDS}\n\n${WORDS}\n\nThe second zephyrword follows.\n\n${WORDS}`)
        return undo
    },
    render: () => epubBook(),
    play: async ({ canvasElement }) => {
        await epubReady(canvasElement)
        const field = await waitFor(
            () => {
                sections(canvasElement)[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', metaKey: mac(), ctrlKey: !mac(), bubbles: true, cancelable: true }))
                const el = canvasElement.querySelector<HTMLInputElement>('[data-book-find] input')
                if (!el) throw new Error('no find row')
                return el
            },
            { timeout: 4000 },
        )
        const saved = fk.saves.length
        // a flash's top within its editor, so a scroll between two reads does not change it
        const flashAt = () => {
            const f = canvasElement.querySelector<HTMLElement>('.cm-tr-flash')
            if (!f) throw new Error('no flash')
            return f.getBoundingClientRect().top - f.closest<HTMLElement>('.cm-content')!.getBoundingClientRect().top
        }
        await userEvent.type(field, 'zephyrword{Enter}')
        const first = await waitFor(flashAt, { timeout: 4000 })
        await expect(document.activeElement).toBe(field)
        await userEvent.keyboard('{Enter}')
        const second = await waitFor(
            () => {
                const at = flashAt()
                if (at === first) throw new Error('still on the first match')
                return at
            },
            { timeout: 4000 },
        )
        await expect(second).toBeGreaterThan(first)
        await expect(document.activeElement).toBe(field)
        await expect(fk.saves.length).toBe(saved)
        await userEvent.keyboard('{Escape}')
        await waitFor(() => expect(canvasElement.querySelector('[data-book-find]')).toBeNull())
    },
}

/** A bookmark by chapter, made from the third page of a long chapter: jumping back opens the chapter's first page. */
export const EpubBookmark: Story = {
    name: 'Epub Bookmark',
    beforeEach: startEpubLong,
    render: () => pagedEpub(),
    play: async ({ canvasElement }) => {
        await paged(canvasElement)
        heldKey('ArrowRight')
        await waitFor(() => expect(bar(canvasElement)).toMatch(/pp\. 3–4/), { timeout: 8000 })
        await userEvent.click(barText(canvasElement).getByRole('button', { name: 'bookmarks' }))
        await waitFor(() => expect(within(canvasElement).getByRole('button', { name: 'Bookmark this chapter' })).toBeEnabled(), { timeout: 8000 })
        await userEvent.click(within(canvasElement).getByRole('button', { name: 'Bookmark this chapter' }))
        const panel = () => canvasElement.querySelector<HTMLElement>('[data-book-bookmarks]')!
        await waitFor(() => expect(within(panel()).getByText('Economy')).toBeInTheDocument())
        await userEvent.click(barText(canvasElement).getByRole('button', { name: 'contents' }))
        await userEvent.click(within(await openMenu()).getByText('Sounds'))
        await waitFor(() => expect(bar(canvasElement)).toContain('Sounds'))
        await userEvent.click(within(panel()).getByText('Economy'))
        await waitFor(() => expect(bar(canvasElement)).toMatch(/Economy\s*\/\/\s*pp?\. 1/), { timeout: 8000 })
    },
}

/** A PDF read as text is paged too: the file name is the book's running head, `page N` the section's, no opener,
 *  and a page with no text shows its status. */
export const PdfTextPaged: Story = {
    name: 'Pdf Text Paged',
    beforeEach: () => {
        const undo = startFake({ count: 1, have: [] })
        fk.texts.set(`${PDF_PATH}#1`, `Page 1 of the lecture\n\n${Array.from({ length: 14 }, () => WORDS).join('\n\n')}`)
        return undo
    },
    render: () => <Harness paged w={900} rows={[row(PDF_PATH)]} view={bookView({ bookMode: 'text' })} transcription={fk.controller()} />,
    play: async ({ canvasElement }) => {
        await pagedReady(canvasElement)
        const heads = () => [...canvasElement.querySelectorAll('[data-running-head]')].map(h => h.textContent)
        await waitFor(() => expect(heads()).toEqual(expect.arrayContaining(['lecture', 'page 1'])), { timeout: 8000 })
        await expect(bar(canvasElement)).toMatch(/pp?\. 1/)
        await expect(bar(canvasElement)).not.toContain('chapter')
    },
}

/** A page with no text shows its status, centred in the text box, on the page where its text would be. */
export const PagedEmptyPage: Story = {
    name: 'Paged Empty Page',
    beforeEach: () => startFake({ count: 2, have: [1] }),
    render: () => <Harness paged w={900} rows={images(2)} view={bookView({ bookMode: 'text' })} transcription={fk.controller()} />,
    play: async ({ canvasElement }) => {
        await paged(canvasElement)
        const status = await waitFor(
            () => {
                const el = [...canvasElement.querySelectorAll<HTMLElement>('[data-page-side] [data-page-flow] > :nth-child(2)')].find(x => (x.textContent ?? '').trim() !== '')
                if (!el) throw new Error('no page shows a status')
                return el
            },
            { timeout: 8000 },
        )
        const box = status.parentElement!.getBoundingClientRect()
        const words = document.createRange()
        words.selectNodeContents(status)
        const t = words.getBoundingClientRect()
        await expect(Math.abs(t.left + t.width / 2 - (box.left + box.width / 2))).toBeLessThanOrEqual(2)
        await expect(Math.abs(t.top + t.height / 2 - (box.top + box.height / 2))).toBeLessThanOrEqual(2)
    },
}
