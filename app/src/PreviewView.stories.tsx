// Visual spec for <PreviewView> — the read-only preview tab for non-note files (images, PDFs,
// code/text, and unrenderable binaries), routed from PaneContent by `previewKind()`.
//
// FIXTURE SEAM: `code` kind fetches its body via `api.read(path)` (GET /file), so a `Code`
// story must layer `setTransport(fakeTransport({ files: {...} }))` (app/src/ui/_fakeTransport.ts)
// on top of the Storybook-wide transport, same pattern as FileTree.stories.tsx — each story
// below sets its own so none depends on another story having run first in the session.
//
// IMAGE / PDF ARE HONEST FAILURES HERE, NOT A GAP: `assetUrl()` builds `${apiBase()}/asset?path=…`,
// and the fake transport's `base()` returns `"fake://storybook"` — an <img src> or a `fetch()`
// pointed at that URL genuinely cannot load, exactly like a moved/unresolved asset in the real
// app. The `Image` story below exercises PreviewView's OWN handling of that (`onError` ->
// `imgFailed` -> the "Couldn't load image" EmptyState); `Pdf` exercises PdfPages' equivalent —
// its `load()` seam calls `fetch(assetUrl())`, which rejects against the unfetchable
// `fake://storybook` scheme, so PdfPages' own "Couldn't load PDF" EmptyState is what renders.
// Real PDF rendering is covered by Preview/PdfPages.stories.tsx, which feeds PdfPages a real
// in-browser-generated PDF through the same `load()` seam instead — and, at THIS level, by the
// stories below that pass one through PreviewView's own `pdfLoad` seam (parent churn, and the
// highlights / margin / bookmarks wiring over the real annotation store).
//
// `isTauri()` is false in a Storybook browser tab, so the bar's open / reveal buttons never
// render here unless a story passes `showNativeActions` — an accurate state (the web build has no
// Tauri shell either), not a gap to patch.
import { batch, createSignal, For, onCleanup, Show } from 'solid-js'
import type { Meta, StoryObj } from 'storybook-solidjs-vite'
import { expect, fireEvent, userEvent, waitFor, within } from 'storybook/test'
import { pickRead, readState } from './bases/_readModePick'
import { ToastHost } from './ui/ToastHost'
import { jsPDF } from 'jspdf'
import { PreviewView } from './PreviewView'
import { openAtPage } from './pendingPage'
import { previewPane } from './preview/previewPanes'
import { api, setTransport, type Transport } from './api'
import bookPdfUrl from '../../core/test/drawing/fixtures/pdfkit-highlights.pdf?url'
import { settings, setSettings } from './settings'
import { fakeTransport } from './ui/_fakeTransport'
import { clearPreviewView, loadPreviewView, savePreviewView } from './preview/previewViewMemory'
import { fakeTranscribe, type FakeOptions, type FakeTranscription } from './bases/_transcriptionFake'
import { bookPageUrl } from './bases/_bookPages'
import { toasts } from './ui/toastStore'
import { anchorAt, positionAt } from './preview/pageLayout'
import { ZOOM_TWEEN_MS } from './preview/zoomGesture'
import { inkSidecarFor } from '../../core/src/fileKinds'
import {
    emptyDoc,
    parseDoc,
    serializeDoc,
    type DrawingDoc,
    type Stroke,
} from '../../core/src/drawing/model'
import {
    containRect,
    fitImage,
    logicalToScreen,
    pageBoxFor,
} from '../../core/src/drawing/pageInk'
import { DEFAULT_MARGIN_RATIO } from '../../core/src/drawing/pageMargin'
import {
    applyPdfHighlightEdits,
    pdfHighlightId,
    readPdfHighlights,
    rectsToQuads,
    type PdfHighlightEdits,
} from '../../core/src/drawing/pdfHighlights'
import {
    editPdfHighlights,
    migrateSidecarHighlights,
    type HighlightIO,
} from '../../core/src/pdfHighlightStore'
import encryptedFixtureUrl from '../../core/test/drawing/fixtures/encrypted.pdf?url'
import pdfkitFixtureUrl from '../../core/test/drawing/fixtures/pdfkit-highlights-lines.pdf?url'
import {
    addHighlight,
    mergeLineRects,
} from '../../core/src/drawing/pageHighlights'
import styles from './PreviewView.module.css'
import pdfPagesStyles from './preview/PdfPages.module.css'
import PdfPages from './preview/PdfPages'
import { rectsToPages } from './preview/selectionRects'
import { setHighlightColor } from './preview/highlightColor'
import {
    barItems,
    probeBar,
} from './ui/_previewBarAssertions'
import TextButton from './ui/TextButton'
import { buildArticlePdf } from './preview/_articlePdf'
import Text from './ui/Text'
import { ContextMenu } from './ui/ContextMenu'

const meta = {
    title: 'App/PreviewView',
    component: PreviewView,
    parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof PreviewView>

export default meta
type Story = StoryObj<typeof meta>

// PreviewView's `tagNames` (companion-note tag autocomplete, not exercised by any story here —
// see Preview/CompanionFrontmatter.stories.tsx) — a fixed empty candidate list is enough to
// satisfy the prop.
/** The text a person sees in a bar: the long variants only (BarLabel keeps both lengths in the DOM). */
const shown = (el: HTMLElement) => {
    const c = el.cloneNode(true) as HTMLElement
    c.querySelectorAll('[data-bar-abbr="short"]').forEach(n => n.remove())
    return c.textContent ?? ''
}
const NO_TAGS = () => [] as string[]

const CODE_PATH = 'src/example.ts'
const CODE_CONTENT = `export function greet(name: string): string {
    // return a friendly, capitalized greeting
    return \`Hello, \${name}!\`
}

export function farewell(name: string): string {
    return \`Goodbye, \${name}.\`
}
`

/** A code/text file, found via extension (\`.ts\` -> CODE_EXT). Shows the read-only monospace
 *  body with no find bar open (PreviewView's rest state). */
export const Code: Story = {
    render: () => {
        setTransport(fakeTransport({ files: { [CODE_PATH]: CODE_CONTENT } }))
        return <PreviewView path={CODE_PATH} tagNames={NO_TAGS} />
    },
}

/** Interactive: Cmd/Ctrl+F opens the real find bar (settings.keybindings.find defaults to
 *  "Mod+F"), typing "return" highlights all THREE occurrences, and Next/Previous step the
 *  active match — driving the actual find pipeline (findMatches/segmentText), not a canned
 *  highlighted render.
 *
 *  THREE, NOT TWO, AND THE FIRST ONE IS INSIDE A COMMENT. This story asserted `1/2` for a while,
 *  on the reading that the `// return a friendly, capitalized greeting` line was not a "real"
 *  occurrence. There is no such distinction to make: `preview/findMatches.ts` is a literal
 *  `hay.indexOf(needle)` substring scan over the raw file text, with no lexer and no notion of a
 *  comment — the same contract as the browser's own Cmd+F, which is the whole point of a find bar
 *  over a read-only code preview. Counting 3 is the component being correct, so the expectation
 *  moved rather than the implementation, and the comment hit is asserted BY POSITION below so a
 *  future change that starts skipping comments fails here instead of quietly editing 3 back to 2. */
export const CodeFind: Story = {
    render: () => {
        setSettings('editor', 'findAsksAi', false)
        setTransport(fakeTransport({ files: { [CODE_PATH]: CODE_CONTENT } }))
        return <PreviewView path={CODE_PATH} tagNames={NO_TAGS} />
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const root = canvasElement.querySelector(
            `.${styles['preview-app']}`,
        ) as HTMLElement
        // Wait for the code body to load before opening find, matching how a user would.
        await canvas.findByText(/export function greet/)
        fireEvent.keyDown(root, { key: 'f', ctrlKey: true })

        const input = await canvas.findByPlaceholderText('find')
        await fireEvent.input(input, { target: { value: 'return' } })

        await waitFor(() => expect(canvas.getByText('1/3')).toBeInTheDocument())
        const marks = canvasElement.querySelectorAll('[data-find-match]')
        await expect(marks.length).toBe(3)
        await expect(marks[0]).toHaveAttribute('data-active')
        // Match #1 is the one in the `// return a friendly…` comment — the text run immediately
        // before it ends in the comment opener. Pinned here so "find stops matching in comments"
        // can only ever show up as a failure, never as a quietly-decremented count.
        await expect(marks[0]?.previousSibling?.textContent).toContain('//')

        await fireEvent.click(canvas.getByLabelText('Next match (↵)'))
        await waitFor(() => expect(canvas.getByText('2/3')).toBeInTheDocument())
        await expect(marks[1]).toHaveAttribute('data-active')
        await expect(marks[0]).not.toHaveAttribute('data-active')
    },
}

/** A search with no hits — the "No results" count label instead of an N/M count, and the
 *  Previous/Next steppers disabled since there is nothing to step through. */
export const CodeFindNoResults: Story = {
    render: () => {
        setSettings('editor', 'findAsksAi', false)
        setTransport(fakeTransport({ files: { [CODE_PATH]: CODE_CONTENT } }))
        return <PreviewView path={CODE_PATH} tagNames={NO_TAGS} />
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const root = canvasElement.querySelector(
            `.${styles['preview-app']}`,
        ) as HTMLElement
        await canvas.findByText(/export function greet/)
        fireEvent.keyDown(root, { key: 'f', ctrlKey: true })
        const input = await canvas.findByPlaceholderText('find')
        await fireEvent.input(input, { target: { value: 'zzz-nomatch' } })
        await waitFor(() =>
            expect(canvas.getByText('No results')).toBeInTheDocument(),
        )
        await expect(canvas.getByLabelText('Next match (↵)')).toBeDisabled()
    },
}

/** A code preview with `editor.findAsksAi` set to `asks`, for asking the find bar a question. */
function codeAskStory(path: string, asks = true): Story['render'] {
    return () => {
        setSettings('editor', 'findAsksAi', asks)
        setTransport(fakeTransport({ files: { [path]: CODE_CONTENT } }))
        return <PreviewView {...{ path }} tagNames={NO_TAGS} />
    }
}

async function openCodeFindWith(canvasElement: HTMLElement, query: string) {
    const canvas = within(canvasElement)
    const root = canvasElement.querySelector(`.${styles['preview-app']}`) as HTMLElement
    await canvas.findByText(/export function greet/)
    fireEvent.keyDown(root, { key: 'f', ctrlKey: true })
    const input = (await canvas.findByPlaceholderText('find')) as HTMLInputElement
    await fireEvent.input(input, { target: { value: query } })
    return { canvas, input }
}

const codeAnswer = (canvasElement: HTMLElement) =>
    canvasElement.querySelector<HTMLElement>('[data-testid="find-answer"]')

/** `editor.findAsksAi` on, a query with no literal match: `no results` in the danger tone, then a
 *  muted `↵ ask`. Nothing is asked until Enter (CodeFindAsksAndAnswers). */
export const CodeFindNoResultsAsksAi: Story = {
    render: codeAskStory(CODE_PATH),
    play: async ({ canvasElement }) => {
        const { canvas } = await openCodeFindWith(canvasElement, 'how does it greet someone?')
        await waitFor(() => expect(canvas.getByText('↵ ask')).toBeInTheDocument())
        await expect(canvas.getByText(/no results/)).toBeInTheDocument()
        await expect(codeAnswer(canvasElement)).toBeNull()
    },
}

/** Enter on `no results ↵ ask` asks the question about the file: `asking…` under the bar, then the
 *  answer, with the passages it rests on marked like matches, the best one active, the bar reading
 *  `ai 1/2` and Enter stepping on. Typing again drops the answer and the marks. Live: ask your own
 *  question (the fake ai matches words by their first four letters). */
export const CodeFindAsksAndAnswers: Story = {
    render: codeAskStory(CODE_PATH),
    play: async ({ canvasElement }) => {
        const { canvas, input } = await openCodeFindWith(canvasElement, 'how does it greet someone?')
        fireEvent.keyDown(input, { key: 'Enter' })
        await waitFor(() => expect(codeAnswer(canvasElement)?.textContent).toBe('asking…'))
        await waitFor(() => expect(codeAnswer(canvasElement)?.textContent).toContain('greet'))
        await waitFor(() => expect(canvas.getByText('ai 1/2')).toBeInTheDocument())
        const marks = canvasElement.querySelectorAll('[data-find-match]')
        await expect(marks.length).toBe(2)
        await expect(marks[0]).toHaveAttribute('data-active')
        await expect(marks[0]?.textContent).toContain('export function greet')
        // the answer is a row of the bar, under it and no wider than it
        const barBox = codeAnswer(canvasElement)!.parentElement!.getBoundingClientRect()
        const box = codeAnswer(canvasElement)!.getBoundingClientRect()
        await expect(box.top).toBeGreaterThan(input.getBoundingClientRect().bottom)
        await expect(box.right).toBeLessThanOrEqual(barBox.right + 0.5)
        // while the answer shows the bar is opaque, so the file's lines stop showing through it
        const barEl = codeAnswer(canvasElement)!.parentElement!
        await expect(getComputedStyle(barEl).backgroundColor).toMatch(/^rgb\(/)
        fireEvent.keyDown(input, { key: 'Enter' })
        await waitFor(() => expect(canvas.getByText('ai 2/2')).toBeInTheDocument())
        await fireEvent.click(canvas.getByLabelText('Previous match (shift ↵)'))
        await waitFor(() => expect(canvas.getByText('ai 1/2')).toBeInTheDocument())
        await fireEvent.input(input, { target: { value: 'zzz' } })
        await waitFor(() => expect(codeAnswer(canvasElement)).toBeNull())
        await expect(getComputedStyle(barEl).backgroundColor).toMatch(/^rgba\(/)
        await expect(canvasElement.querySelectorAll('[data-find-match]').length).toBe(0)
        // asked again, it ends answered: the state to try
        await fireEvent.input(input, { target: { value: 'how does it greet someone?' } })
        fireEvent.keyDown(input, { key: 'Enter' })
        await waitFor(() => expect(canvas.getByText('ai 1/2')).toBeInTheDocument())
    },
}

/** A file hidden from ai: the answer row gives the reason in the danger tone and nothing is marked. */
export const CodeFindAskRefused: Story = {
    render: codeAskStory('Hidden/example.ts'),
    play: async ({ canvasElement }) => {
        const { input } = await openCodeFindWith(canvasElement, 'what does it return?')
        fireEvent.keyDown(input, { key: 'Enter' })
        await waitFor(() => expect(codeAnswer(canvasElement)?.textContent).toBe('this file is hidden from ai'))
        await expect(canvasElement.querySelectorAll('[data-find-match]').length).toBe(0)
    },
}

/** An image path (`.png`) — see the file-level note: this genuinely fails to load against the
 *  fake transport's `fake://storybook` base, so PreviewView's own `onError` -> "Couldn't load
 *  image" EmptyState is what renders, not a canned broken-image story. */
export const ImageLoadFails: Story = {
    render: () => {
        setTransport(fakeTransport({}))
        return <PreviewView path="assets/diagram.png" tagNames={NO_TAGS} />
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(() =>
            expect(canvas.getByText("Couldn't load image")).toBeInTheDocument(),
        )
        // The ANNOTATE hand-off is retired: ink is drawn in place. Entering draw mode is now the
        // bar's own DRAW toggle (PreviewBar) or the toggle-draw-mode key — there is no separate
        // ANNOTATE button routing to another mode.
        await expect(canvas.queryByText('ANNOTATE')).not.toBeInTheDocument()
        // Companion tags strip (Task 2): image is an "inkable" kind, so the frontmatter strip
        // mounts under the ViewBar independently of whether the PICTURE itself loaded — a fresh
        // companion shows the EMPTY_FRONTMATTER template. See Preview/CompanionFrontmatter for
        // the strip's own dedicated coverage (load/edit/write).
        await waitFor(() => {
            const strip = canvasElement.querySelector(
                '[data-companion-frontmatter]',
            )
            expect(strip?.textContent).toContain('tags')
        })
        // Flush with the body (final review): the strip's left/right edges must equal
        // `.preview-body`'s, not sit inset from it.
        await waitFor(() => {
            const strip = canvasElement.querySelector(
                '[data-companion-frontmatter]',
            ) as HTMLElement
            const body = canvasElement.querySelector(
                `.${styles['preview-body']}`,
            ) as HTMLElement
            const s = strip.getBoundingClientRect()
            const b = body.getBoundingClientRect()
            expect(Math.abs(s.left - b.left)).toBeLessThanOrEqual(1)
            expect(Math.abs(s.right - b.right)).toBeLessThanOrEqual(1)
        })
    },
}

/** A real picture, loaded through the `imageSrc` data seam (see the file-level note on why the
 *  fake transport can never serve `/asset`) — so this page can be judged as DESIGN, not just "did
 *  it render": `photoPng()` is a 1600×900 gradient-plus-shapes picture, not a flat colour block.
 *  Asserts the bar's size readout (Task 2's `imageSize` slot) and the desk ground (`--editor`,
 *  Task 4). Wrapped in a height-bounded div like its siblings, so the image is height-constrained
 *  as it is in a real pane. */
export const Image: Story = {
    render: () => {
        setTransport(fakeTransport({}))
        return (
            <div style={{ height: '100vh' }}>
                <PreviewView
                    path="assets/photo.png"
                    tagNames={NO_TAGS}
                    imageSrc={photoPng}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(() =>
            expect(
                canvas.queryByText("Couldn't load image"),
            ).not.toBeInTheDocument(),
        )
        const img = await waitFor(() => {
            const el = canvasElement.querySelector(
                '[data-testid="preview-image"]',
            ) as HTMLImageElement | null
            expect(el).not.toBeNull()
            expect(el!.naturalWidth).toBeGreaterThan(0)
            return el!
        })
        await expect(img.naturalWidth).toBe(1600)
        await expect(img.naturalHeight).toBe(900)
        // The size readout (`imageSize` -> PreviewBar) fires off the `load` event, which lands
        // after `naturalWidth` is already set — so it must be awaited on its own, not assumed
        // ready the instant naturalWidth is.
        await waitFor(() =>
            expect(canvas.getByText('1600 × 900')).toBeInTheDocument(),
        )
        // Desk ground: the body behind the image is the shared `--editor` desk (Task 4), matching
        // PdfPages' own `.pdf-scroll` and no longer the old `--surface-2`.
        const body = canvasElement.querySelector(
            `.${styles['preview-body']}`,
        ) as HTMLElement
        const editorHex = getComputedStyle(document.documentElement)
            .getPropertyValue('--editor')
            .trim()
        await expect(rgbOf(getComputedStyle(body).backgroundColor)).toEqual(
            hexToRgb(editorHex),
        )
    },
}

/** Pinch-zooming an image opened as its own tab: ctrl+wheel (how Chrome reports a trackpad pinch)
 *  zooms in proportion and keeps the spot under the pointer under it, the body scrolls to pan the
 *  zoomed picture, the ink layer's page slot stays on the picture, and `fit` glides back. */
export const ImagePinchZoom: Story = {
    render: () => {
        setTransport(fakeTransport({}))
        return (
            <div style={{ height: '100vh' }}>
                <PreviewView
                    path="assets/photo.png"
                    tagNames={NO_TAGS}
                    imageSrc={photoPng}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(() =>
            expect(canvas.getByText('1600 × 900')).toBeInTheDocument(),
        )
        const img = () => canvasElement.querySelector('img') as HTMLImageElement
        const body = canvasElement.querySelector(
            '[data-testid="preview-body"]',
        ) as HTMLElement
        const r0 = img().getBoundingClientRect()
        const x = r0.left + r0.width * 0.3
        const y = r0.top + r0.height * 0.4
        for (let i = 0; i < 30; i++) {
            body.dispatchEvent(
                new WheelEvent('wheel', {
                    deltaY: -3,
                    ctrlKey: true,
                    clientX: x,
                    clientY: y,
                    bubbles: true,
                    cancelable: true,
                }),
            )
        }
        await waitFor(() => expect(canvas.getByText('246%')).toBeInTheDocument())
        const r1 = img().getBoundingClientRect()
        expect(r1.width / r0.width).toBeCloseTo(2.46, 1)
        expect(Math.abs(r1.left + 0.3 * r1.width - x)).toBeLessThan(2)
        expect(Math.abs(r1.top + 0.4 * r1.height - y)).toBeLessThan(2)
        // Zoomed past the pane, the body scrolls to pan.
        expect(body.scrollWidth).toBeGreaterThan(body.clientWidth)
        expect(body.scrollLeft).toBeGreaterThan(0)
        // Ink lands on the picture: the ink layer's page slot IS the zoomed image's rect.
        const slot = canvasElement
            .querySelector('[data-testid="ink-page-0"]')!
            .getBoundingClientRect()
        expect(Math.abs(slot.left - r1.left)).toBeLessThanOrEqual(1)
        expect(Math.abs(slot.width - r1.width)).toBeLessThanOrEqual(1)
        fireEvent.click(canvas.getByRole('button', { name: 'Fit width' }))
        await waitFor(() => expect(canvas.getByText('100%')).toBeInTheDocument())
        await waitFor(() =>
            expect(img().getBoundingClientRect().width).toBeCloseTo(r0.width, 0),
        )
    },
}

// ── Leave an image and come back ────────────────────────────────────────────────────────────────
// The user's report: "PDF/image previews dont save scroll on cmd+shift+t ... it should save scroll
// always, so that when u come back it comes back to the same place". `[ image ]` / `[ note ]`
// unmount and remount PreviewView the way a tab switch or a closed-and-reopened tab does;
// `pdfViewKey` opts this story into the view memory under a key of its own. Try it by hand: pinch
// (ctrl+wheel) in, scroll somewhere, switch to the note, switch back. The play() below does the
// same once and checks the same picture point is back under the centre of the view.
const IMAGE_RETURN_KEY = 'story:image-leave-and-return'

export const ImageLeaveAndReturnKeepsPlace: Story = {
    render: () => {
        setTransport(fakeTransport({}))
        clearPreviewView(IMAGE_RETURN_KEY)
        const [tab, setTab] = createSignal<'image' | 'note'>('image')
        return (
            <div style={{ height: '100vh', display: 'flex', 'flex-direction': 'column' }}>
                <div style={{ display: 'flex', gap: '8px', padding: '8px' }}>
                    <TextButton
                        variant={tab() === 'image' ? 'selected' : 'unselected'}
                        data-testid="image-return-tab-image"
                        onClick={() => setTab('image')}
                    >
                        image
                    </TextButton>
                    <TextButton
                        variant={tab() === 'note' ? 'selected' : 'unselected'}
                        data-testid="image-return-tab-note"
                        onClick={() => setTab('note')}
                    >
                        note
                    </TextButton>
                </div>
                <div style={{ flex: '1', 'min-height': '0' }}>
                    <Show
                        when={tab() === 'image'}
                        fallback={
                            <div style={{ padding: '16px' }}>
                                <Text tone="muted">
                                    a note // the image is unmounted while this is open
                                </Text>
                            </div>
                        }
                    >
                        <PreviewView
                            path="assets/photo.png"
                            tagNames={NO_TAGS}
                            imageSrc={photoPng}
                            pdfViewKey={IMAGE_RETURN_KEY}
                        />
                    </Show>
                </div>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const img = () => canvasElement.querySelector('img') as HTMLImageElement
        const body = () =>
            canvasElement.querySelector('[data-testid="preview-body"]') as HTMLElement
        const frames = async (n: number) => {
            for (let i = 0; i < n; i++) await new Promise(r => requestAnimationFrame(r))
        }
        /** The picture point under the centre of the body, as fractions of the picture. */
        const centrePoint = () => {
            const r = img().getBoundingClientRect()
            const b = body().getBoundingClientRect()
            return {
                fx: (b.left + body().clientWidth / 2 - r.left) / r.width,
                fy: (b.top + body().clientHeight / 2 - r.top) / r.height,
            }
        }
        await waitFor(() => expect(canvas.getByText('1600 × 900')).toBeInTheDocument())
        const r0 = img().getBoundingClientRect()
        for (let i = 0; i < 30; i++) {
            body().dispatchEvent(
                new WheelEvent('wheel', {
                    deltaY: -3,
                    ctrlKey: true,
                    clientX: r0.left + r0.width * 0.3,
                    clientY: r0.top + r0.height * 0.4,
                    bubbles: true,
                    cancelable: true,
                }),
            )
        }
        await waitFor(() => expect(canvas.getByText('246%')).toBeInTheDocument())
        // Pan somewhere off the zoom's own anchor, then let the scroll event and its save land.
        body().scrollLeft = body().scrollWidth * 0.6
        body().scrollTop = body().scrollHeight * 0.5
        await frames(3)
        const before = centrePoint()

        fireEvent.click(canvas.getByTestId('image-return-tab-note'))
        await waitFor(() => expect(canvasElement.querySelector('img')).toBeNull())
        fireEvent.click(canvas.getByTestId('image-return-tab-image'))

        await waitFor(() => expect(canvas.getByText('246%')).toBeInTheDocument())
        await waitFor(() => {
            const after = centrePoint()
            expect(Math.abs(after.fx - before.fx)).toBeLessThan(0.005)
            expect(Math.abs(after.fy - before.fy)).toBeLessThan(0.005)
        })
    },
}

/** Click the bar's `+` once and let its glide (preview/createPreviewZoom) LAND. The glide is a
 *  fixed-length animation, so its own duration plus two frames is when it has applied its last
 *  value — waiting on the label alone is not enough: it rounds to 120% mid-glide, and a glide still
 *  running reflows the stack after the story has moved on. */
async function zoomInOnceAndLand(root: HTMLElement) {
    const pageW = () =>
        (root.querySelector('[data-pdf-page="0"]') as HTMLElement).getBoundingClientRect().width
    const before = pageW()
    await fireEvent.click(within(root).getByLabelText('Zoom in'))
    await new Promise(r => setTimeout(r, ZOOM_TWEEN_MS))
    for (let i = 0; i < 2; i++) await new Promise(r => requestAnimationFrame(r))
    await expect(pageW()).toBeCloseTo(before * 1.2, 1)
    await expect(within(root).getByText('120%')).toBeInTheDocument()
}

// A data URI a browser fails to decode as an image (no valid image bytes), so the `<img>`'s
// `onError` fires the same as a moved/unresolved real asset — used only to force the FAILED state
// below, never a stand-in for a real broken-asset URL in production.
const BROKEN_IMG_SRC = 'data:,'
let readoutSwitchSetState:
    | ((fn: (s: { path: string; src: string }) => { path: string; src: string }) => void)
    | undefined

/** Review Focus 5: the size readout must never show a STALE value across a path switch — neither
 *  the old image's size while the new one is still loading, nor after the new one fails. Switches
 *  BOTH `path` and `imageSrc` together (a real file switch, not a parent-churn rebuild) from the
 *  real `photoPng()` picture to a broken src, then to a SECOND real picture of a different size
 *  (`measuredPhotoPng()`, 200×150) — proving the readout picks up the new image's own size rather
 *  than replaying the first path's 1600×900. */
export const ImageReadoutResetsOnSwitch: Story = {
    render: () => {
        setTransport(fakeTransport({}))
        const [state, setState] = createSignal({
            path: 'assets/photo-a.png',
            src: photoPng(),
        })
        readoutSwitchSetState = setState
        return (
            <PreviewView
                path={state().path}
                tagNames={NO_TAGS}
                imageSrc={() => state().src}
            />
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(() =>
            expect(canvas.getByText('1600 × 900')).toBeInTheDocument(),
        )
        readoutSwitchSetState!(() => ({
            path: 'assets/broken.png',
            src: BROKEN_IMG_SRC,
        }))
        await waitFor(() =>
            expect(canvas.getByText("Couldn't load image")).toBeInTheDocument(),
        )
        await expect(canvas.queryByText('1600 × 900')).not.toBeInTheDocument()
        readoutSwitchSetState!(() => ({
            path: 'assets/other.png',
            src: measuredPhotoPng(),
        }))
        await waitFor(() =>
            expect(
                canvas.getByText(`${MEASURED_IMG_W} × ${MEASURED_IMG_H}`),
            ).toBeInTheDocument(),
        )
        await expect(canvas.queryByText('1600 × 900')).not.toBeInTheDocument()
        await expect(
            canvas.queryByText("Couldn't load image"),
        ).not.toBeInTheDocument()
    },
}

/** A PDF path — the ViewBar zoom controls plus PdfPages' own load failure (see the header). No
 *  separate ANNOTATE button: ink on a PDF is drawn in place, entered via the bar's own DRAW
 *  toggle (PreviewBar) or the toggle-draw-mode key. */
export const PdfLoadFails: Story = {
    render: () => {
        setTransport(fakeTransport({}))
        return <PreviewView path="docs/handbook.pdf" tagNames={NO_TAGS} />
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        // The ViewBar zoom controls (config region) only render for the pdf kind; the retired
        // ANNOTATE hand-off is gone.
        await expect(canvas.queryByText('ANNOTATE')).not.toBeInTheDocument()
        await expect(canvas.getByLabelText('Zoom in')).toBeInTheDocument()
        await expect(canvas.getByLabelText('Zoom out')).toBeInTheDocument()
        await expect(canvas.getByText('fit')).toBeInTheDocument()
        // PdfPages' own load() seam (fetch(assetUrl())) genuinely fails against the fake
        // transport's unfetchable base — see the file header — so its "Couldn't load PDF"
        // EmptyState is what should render here, not a blank pane.
        await waitFor(() =>
            expect(canvas.getByText("Couldn't load PDF")).toBeInTheDocument(),
        )
        // Companion tags strip (Task 2): pdf is the other "inkable" kind — mounts under the
        // ViewBar the same as Image, independent of PdfPages' own load failure.
        await waitFor(() => {
            const strip = canvasElement.querySelector(
                '[data-companion-frontmatter]',
            )
            expect(strip?.textContent).toContain('tags')
        })
        // Flush with the body (final review): same edge-alignment check as the Image story above,
        // for the PDF kind.
        await waitFor(() => {
            const strip = canvasElement.querySelector(
                '[data-companion-frontmatter]',
            ) as HTMLElement
            const body = canvasElement.querySelector(
                `.${styles['preview-body']}`,
            ) as HTMLElement
            const s = strip.getBoundingClientRect()
            const b = body.getBoundingClientRect()
            expect(Math.abs(s.left - b.left)).toBeLessThanOrEqual(1)
            expect(Math.abs(s.right - b.right)).toBeLessThanOrEqual(1)
        })
    },
}

/** How long a story waits for a PDF page to be read and drawn: past the default second, which a busy
 *  machine overruns. */
const PAGE_WAIT = { timeout: 8000 }

/** Real pages, loaded through the `pdfLoad` data seam (reusing `buildChurnTestPdf` — the same
 *  6-page jsPDF builder `PdfSurvivesParentChurn` below already uses), so this page can be judged
 *  as DESIGN rather than "did it render": a real rasterized page, not PdfPages' own load-failure
 *  EmptyState. Asserts the desk ground (`--editor`, Task 4) and the page readout. Wrapped in a
 *  height-bounded div like its siblings, so the page stack actually scrolls instead of showing
 *  every page at once. */
export const Pdf: Story = {
    render: () => {
        setTransport(fakeTransport({}))
        return (
            <div style={{ height: '100vh' }}>
                <PreviewView
                    path="docs/real.pdf"
                    tagNames={NO_TAGS}
                    pdfLoad={() => Promise.resolve(buildChurnTestPdf())}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(() =>
            expect(
                canvasElement.querySelectorAll('[data-pdf-page]').length,
            ).toBeGreaterThanOrEqual(1),
            PAGE_WAIT,
        )
        await expect(
            canvas.queryByText("Couldn't load PDF"),
        ).not.toBeInTheDocument()
        const readoutBtn = () =>
            canvasElement.querySelector(
                '[data-testid="page-readout"] button',
            ) as HTMLButtonElement | null
        await waitFor(() => expect(readoutBtn()?.textContent).toBe('1/6'), PAGE_WAIT)
        // Desk ground: the body behind the page stack is the shared `--editor` desk (Task 4) —
        // PdfPages' own `.pdf-scroll` paints it, not `.preview-body` itself for this kind, but the
        // body must agree so no seam shows where one ends and the other begins.
        const body = canvasElement.querySelector(
            `.${styles['preview-body']}`,
        ) as HTMLElement
        const editorHex = getComputedStyle(document.documentElement)
            .getPropertyValue('--editor')
            .trim()
        await expect(rgbOf(getComputedStyle(body).backgroundColor)).toEqual(
            hexToRgb(editorHex),
        )
    },
}

/** A PDF read as a book: `pages` swaps the viewer and its bar for the book reader over this one
 *  file, with the same view icons and `move by` row; `pages` with `scroll` brings the viewer back as it was. */
export const PdfReadAsBook: Story = {
    name: 'Pdf read as a book',
    render: () => {
        setTransport(fakeTransport({}))
        clearPreviewView('docs/real.pdf')
        const original = api.assetUrl
        api.assetUrl = (target: string) => (target === 'docs/real.pdf' ? bookPdfUrl : original(target))
        onCleanup(() => (api.assetUrl = original))
        return (
            <div style={{ height: '100vh' }}>
                <PreviewView path="docs/real.pdf" tagNames={NO_TAGS} pdfLoad={() => Promise.resolve(buildChurnTestPdf())} />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(() => expect(canvasElement.querySelectorAll('[data-pdf-page]').length).toBeGreaterThanOrEqual(1), PAGE_WAIT)
        await expect(await readState(canvasElement, 'scroll or flip')).toBe('scroll')
        await pickRead(canvasElement, 'scroll or flip', 'flip')
        await waitFor(() => expect(canvasElement.querySelector('[data-preview-book] [data-book]')).not.toBeNull(), PAGE_WAIT)
        await waitFor(() => expect(canvas.getByTestId('page-readout')).toHaveTextContent(/^1\/\d+$/), PAGE_WAIT)
        await expect(canvasElement.querySelector('[data-testid="page-readout"] button')).not.toBeNull()
        await expect(await readState(canvasElement, 'scroll or flip')).toBe('flip')
        // the flipped book rests its bar quiet
        await waitFor(() => expect(canvasElement.querySelector('[data-bar-quiet]')).not.toBeNull(), PAGE_WAIT)
        await pickRead(canvasElement, 'scroll or flip', 'scroll')
        await waitFor(() => expect(canvasElement.querySelector('[data-preview-book]')).toBeNull(), PAGE_WAIT)
        await waitFor(() => expect(canvasElement.querySelector('[data-testid="page-readout"] button')?.textContent).toBe('1/6'), PAGE_WAIT)
    },
}

/** An unrenderable binary (`.psd`) — the "Preview not available" EmptyState naming the
 *  extension. */
export const External: Story = {
    render: () => {
        setTransport(fakeTransport({}))
        return <PreviewView path="design/mockup.psd" tagNames={NO_TAGS} />
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await expect(canvas.getByText(/This \.PSD file/)).toBeInTheDocument()
        await expect(canvas.queryByText('ANNOTATE')).not.toBeInTheDocument()
        // `.psd` is `external`, not `inkable` — no companion tags strip for it (unrenderable
        // binaries other than images/PDFs are out of scope for Task 2 per the plan's rulings).
        await expect(
            canvasElement.querySelector('[data-companion-frontmatter]'),
        ).not.toBeInTheDocument()
    },
}

// ── Image ink lands at the REAL measured rect (chunk-1 review) ─────────────────────────────────
// `measureImage` (PreviewView.tsx) is the ONLY production code that turns a real `<img>` into
// `imagePages` — padding/border subtraction, `containRect` letterboxing, body scroll/clientLeft.
// No other story exercises it: Preview/PageInk's own image stories hand-place a KNOWN rect and
// pass it straight to PageInk's `pages` prop, bypassing measureImage entirely. This story uses
// the `imageSrc` data seam (above `PreviewView`'s props) to load a REAL image inside a real
// `.preview-image` (real `padding: 0` + `max-width/max-height: calc(100% - 2 * var(--sp-6))` +
// `margin: auto` — the inset moved off padding so the checkerboard no longer rings an opaque
// picture, see `.preview-image`'s comment in preview/ImagePane.module.css), then re-derives the SAME
// geometry from the SAME live DOM (not a hand-placed rect) and checks a seeded stroke paints
// within 2px of that.
//
// MEASURED, NOT ASSUMED: Chrome auto-sizes an unconstrained `<img>` with `object-fit: contain`
// so its CONTENT box (inside the padding) already matches the natural aspect ratio — so
// `containRect` rarely needs to shrink further here, and this story does NOT assert that it
// does. What it DOES prove is the IMG-RECT OFFSET: `.preview-image` now carries no padding of
// its own (`padL`/`padT` are asserted to be exactly 0 below), but `margin: auto` inside the
// `max-width/max-height` inset still centres the img's rendered rect at least `--sp-6` in from
// `.preview-body`'s edge — far more than the 2px ink tolerance — so a `measureImage` that read
// the body's own origin instead of the img's rect would miss by well over that tolerance and
// fail this story, which is exactly the "off-by-padding" risk the review named.
const MEASURED_IMG_W = 200
const MEASURED_IMG_H = 150
let measuredPngUrl: string | undefined
function measuredPhotoPng(): string {
    if (measuredPngUrl) return measuredPngUrl
    const c = document.createElement('canvas')
    c.width = MEASURED_IMG_W
    c.height = MEASURED_IMG_H
    const ctx = c.getContext('2d')!
    ctx.fillStyle = '#3a6ea5'
    ctx.fillRect(0, 0, MEASURED_IMG_W, MEASURED_IMG_H)
    ctx.fillStyle = '#d9a441'
    ctx.fillRect(0, MEASURED_IMG_H / 2, MEASURED_IMG_W, MEASURED_IMG_H / 2)
    measuredPngUrl = c.toDataURL('image/png')
    return measuredPngUrl
}

// A 1600×900 picture with real content — a diagonal gradient plus a few filled shapes and a line
// of text — so `Image` below can be judged as design (a flat colour block can't show whether the
// desk/page-edge/frontmatter strip read as one system; a photo can). Memoised the same way as
// `measuredPhotoPng` above (module-level cache, built once per Storybook session).
const PHOTO_PNG_W = 1600
const PHOTO_PNG_H = 900
let photoPngUrl: string | undefined
function photoPng(): string {
    if (photoPngUrl) return photoPngUrl
    const c = document.createElement('canvas')
    c.width = PHOTO_PNG_W
    c.height = PHOTO_PNG_H
    const ctx = c.getContext('2d')!
    const grad = ctx.createLinearGradient(0, 0, PHOTO_PNG_W, PHOTO_PNG_H)
    grad.addColorStop(0, '#264653')
    grad.addColorStop(0.5, '#2a9d8f')
    grad.addColorStop(1, '#e9c46a')
    ctx.fillStyle = grad
    ctx.fillRect(0, 0, PHOTO_PNG_W, PHOTO_PNG_H)
    ctx.fillStyle = '#e76f51'
    ctx.beginPath()
    ctx.arc(PHOTO_PNG_W * 0.25, PHOTO_PNG_H * 0.35, 140, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = '#f4a261'
    ctx.fillRect(PHOTO_PNG_W * 0.55, PHOTO_PNG_H * 0.5, 360, 220)
    ctx.strokeStyle = 'rgba(255,255,255,0.8)'
    ctx.lineWidth = 6
    ctx.beginPath()
    ctx.moveTo(0, PHOTO_PNG_H * 0.8)
    ctx.lineTo(PHOTO_PNG_W, PHOTO_PNG_H * 0.65)
    ctx.stroke()
    ctx.fillStyle = '#ffffff'
    ctx.font = 'bold 64px sans-serif'
    ctx.fillText('Bismuth', 80, 140)
    photoPngUrl = c.toDataURL('image/png')
    return photoPngUrl
}

const MEASURED_IMAGE_PATH = 'assets/measured.png'
// A strokes-only (new-shape) sidecar — one short horizontal stroke at a known logical point.
const MEASURED_STROKE: Stroke = {
    t: 'pen',
    c: 'fg',
    w: 8,
    pts: [260, 420, 200, 420, 420, 200],
}
function measuredImageDoc(): DrawingDoc {
    const d = emptyDoc()
    d.paper.bg = 'blank'
    d.pages = [{ strokes: [MEASURED_STROKE] }]
    return d
}

/** True if any pixel within `tol` CSS px of (cssX, cssY) — in the canvas's OWN client rect —
 *  carries ink (alpha above PageInk's own faint threshold). Mirrors Preview/PageInk.stories.tsx's
 *  inkedPct/inkCentre alpha check, converting CSS px to device px via `canvas.width/clientWidth`. */
function inkedNear(
    canvas: HTMLCanvasElement,
    cssX: number,
    cssY: number,
    tol = 2,
): boolean {
    if (!canvas.clientWidth || !canvas.clientHeight) return false
    const ctx = canvas.getContext('2d')
    if (!ctx) return false
    const sx = canvas.width / canvas.clientWidth
    const sy = canvas.height / canvas.clientHeight
    const cx = Math.round(cssX * sx)
    const cy = Math.round(cssY * sy)
    const rx = Math.max(1, Math.ceil(tol * sx))
    const ry = Math.max(1, Math.ceil(tol * sy))
    const x0 = Math.max(0, cx - rx)
    const y0 = Math.max(0, cy - ry)
    const x1 = Math.min(canvas.width, cx + rx + 1)
    const y1 = Math.min(canvas.height, cy + ry + 1)
    if (x1 <= x0 || y1 <= y0) return false
    const { data } = ctx.getImageData(x0, y0, x1 - x0, y1 - y0)
    for (let i = 3; i < data.length; i += 4)
        if ((data[i] ?? 0) > 16) return true
    return false
}

export const ImageInkLandsAtRealMeasuredRect: Story = {
    render: () => {
        setTransport(
            fakeTransport({
                files: {
                    [inkSidecarFor(MEASURED_IMAGE_PATH)]:
                        serializeDoc(measuredImageDoc()),
                },
            }),
        )
        // A small wrapper — the 200x150 image must scale DOWN to fit (max-width/max-height:100%
        // actually constrains it), exercising the auto-sizing path a full-bleed container would
        // skip.
        return (
            <div style={{ width: '900px', height: '260px' }}>
                <PreviewView
                    path={MEASURED_IMAGE_PATH}
                    tagNames={NO_TAGS}
                    imageSrc={measuredPhotoPng}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const img = (await canvas.findByAltText(
            'measured.png',
        )) as HTMLImageElement

        // Wait for the ink canvas to actually paint — proves measureImage ran (imagePages > 0)
        // and PageInk mounted, not just that the <img> itself loaded.
        let committed: HTMLCanvasElement | null = null
        await waitFor(
            () => {
                committed = canvasElement.querySelector<HTMLCanvasElement>(
                    '[data-testid="ink-page-0"] [data-testid="ink-canvas-committed"]',
                )
                expect(committed).not.toBeNull()
            },
            { timeout: 5000 },
        )

        // Recompute the SAME geometry measureImage computes, from the SAME live DOM — NOT a
        // hand-placed rect. If measureImage forgot the padding subtraction, read the wrong
        // element, or never remeasured, this predicted rect (and the assertion below) would not
        // match where the component actually painted the stroke.
        const body = canvasElement.querySelector(
            `.${styles['preview-body']}`,
        ) as HTMLElement
        const br = body.getBoundingClientRect()
        const ir = img.getBoundingClientRect()
        const cs = getComputedStyle(img)
        const px = (v: string) => parseFloat(v) || 0
        const padL = px(cs.borderLeftWidth) + px(cs.paddingLeft)
        const padT = px(cs.borderTopWidth) + px(cs.paddingTop)
        const padR = px(cs.borderRightWidth) + px(cs.paddingRight)
        const padB = px(cs.borderBottomWidth) + px(cs.paddingBottom)
        const content = {
            left: ir.left - br.left - body.clientLeft + body.scrollLeft + padL,
            top: ir.top - br.top - body.clientTop + body.scrollTop + padT,
            w: ir.width - padL - padR,
            h: ir.height - padT - padB,
        }
        const rendered = containRect(content, MEASURED_IMG_W, MEASURED_IMG_H)
        // `.preview-image` carries no padding of its own any more — the inset moved to
        // `max-width/max-height: calc(100% - 2 * var(--sp-6))` + `margin: auto` (so the
        // checkerboard no longer rings an opaque picture and the outline hairline lands on the
        // painted edge). `measureImage` still subtracts whatever padding it reads off the img,
        // and 0 is the correct value here — a real offset still exists, it just moved off this
        // element's own box, so the offset proof below asserts it a different way.
        await expect(padL).toBe(0)
        await expect(padT).toBe(0)

        // IMG-RECT OFFSET PROOF (replaces the old padding-offset proof): the img's own rendered
        // rect is still at least one `--sp-6` in from `.preview-body`'s content-box edge, because
        // `margin: auto` centres the (now smaller-by-2*sp-6) box inside it. That is well over the
        // 2px tolerance the ink check uses below, so a `measureImage` that read the body's own
        // origin instead of the img's own rect would miss by more than 2px, not by a rounding
        // error.
        const inset = parseFloat(
            getComputedStyle(body).getPropertyValue('--sp-6'),
        )
        await expect(Number.isFinite(inset)).toBe(true)
        await expect(
            ir.left - br.left - body.clientLeft + body.scrollLeft,
        ).toBeGreaterThanOrEqual(inset - 0.5)

        const box = fitImage(MEASURED_IMG_W, MEASURED_IMG_H)
        const want = logicalToScreen(
            { x: MEASURED_STROKE.pts[0]!, y: MEASURED_STROKE.pts[1]! },
            rendered,
            box,
        )
        // `want` is body-relative (same space `rendered` was computed in); the canvas itself is
        // positioned at `rendered.left/top` within that same body-relative host (PageInk's host
        // is `inset: 0` over `.preview-body`), so the canvas-LOCAL point is the difference.
        const localX = want.x - rendered.left
        const localY = want.y - rendered.top
        if (!inkedNear(committed!, localX, localY)) {
            const cr = committed!.getBoundingClientRect()
            throw new Error(
                `ink not near: want=${JSON.stringify(want)} rendered=${JSON.stringify(rendered)} local=${localX},${localY} canvasClientRect=${JSON.stringify(cr)} canvasWH=${committed!.width}x${committed!.height}`,
            )
        }

        // The image bar's Draw button actually turns draw mode on (the review finding this story
        // closes: nothing previously proved the image DRAW toggle works). `annotReady` is gated
        // on the annotation store, not the <img> load, and the store is already 'ready' by this
        // point (the seeded stroke above painted through it) — so Draw must be enabled.
        const drawBtn = canvas.getByLabelText('Draw') as HTMLButtonElement
        await waitFor(() => expect(drawBtn.disabled).toBe(false))
        await expect(drawBtn.getAttribute('aria-pressed')).toBe('false')
        await fireEvent.click(drawBtn)
        await waitFor(() => expect(drawBtn.getAttribute('aria-pressed')).toBe('true'))
        // PageInk's live (drawable) canvas only accepts pointer input once its `.page-ink` host
        // wears the `active` class — `pointer-events: auto` is that CSS effect, and it is the
        // same signal PageInk.module.css itself gates on, so this proves draw mode is REALLY on,
        // not just that the button's own aria-pressed flipped.
        await waitFor(() => {
            const live = canvasElement.querySelector<HTMLElement>(
                '[data-testid="ink-page-0"] [data-testid="ink-canvas-live"]',
            )
            expect(live).not.toBeNull()
            expect(getComputedStyle(live!).pointerEvents).toBe('auto')
        })
    },
}

/** The toggle-draw-mode keybinding on a PDF/image preview, as a real keydown on the preview root.
 *  PreviewView catches it in the CAPTURE phase and CONSUMES it for the ink kinds — that is what
 *  keeps the key from reaching App.tsx's window handler and the browser. A code preview has no
 *  ink, so the same key must pass through untouched. (The ink layer itself cannot mount here:
 *  the page never loads against the fake transport. Preview/PageInk proves the drawing.)
 *  Never a hardcoded combo in the component — the settings store is the source of truth; this
 *  story sends the default `Mod+Shift+I` the way Editor.stories.tsx does. */
const toggleDrawKey = (target: HTMLElement): boolean =>
    target.dispatchEvent(
        new KeyboardEvent('keydown', {
            key: 'I',
            code: 'KeyI',
            metaKey: true,
            shiftKey: true,
            bubbles: true,
            cancelable: true,
        }),
    )

/** The `highlight-text` default (Mod+Shift+H) on `target`; `false` once PreviewView took it. */
const highlightKey = (target: HTMLElement): boolean =>
    target.dispatchEvent(
        new KeyboardEvent('keydown', {
            key: 'H',
            code: 'KeyH',
            metaKey: true,
            shiftKey: true,
            bubbles: true,
            cancelable: true,
        }),
    )

/** Mod+Z / Mod+Shift+Z on the preview root — PreviewView's capture-phase `onKey`, the OUTSIDE-
 *  draw-mode half of undo/redo (PageInk's own `onHostKey` binds the same keys while draw mode is
 *  ON). `dispatchEvent`'s return is `false` once `preventDefault()` runs, same convention as
 *  `toggleDrawKey`. */
const undoKey = (target: HTMLElement): boolean =>
    target.dispatchEvent(
        new KeyboardEvent('keydown', {
            key: 'z',
            code: 'KeyZ',
            metaKey: true,
            bubbles: true,
            cancelable: true,
        }),
    )
const redoKey = (target: HTMLElement): boolean =>
    target.dispatchEvent(
        new KeyboardEvent('keydown', {
            key: 'z',
            code: 'KeyZ',
            metaKey: true,
            shiftKey: true,
            bubbles: true,
            cancelable: true,
        }),
    )

export const DrawModeKeyOnlyOnInkKinds: Story = {
    render: () => {
        setTransport(fakeTransport({ files: { [CODE_PATH]: CODE_CONTENT } }))
        return (
            <div style={{ display: 'flex', height: '100%' }}>
                <div style={{ flex: '1' }} data-testid="pdf-preview">
                    <PreviewView path="docs/handbook.pdf" tagNames={NO_TAGS} />
                </div>
                <div style={{ flex: '1' }} data-testid="code-preview">
                    <PreviewView path={CODE_PATH} tagNames={NO_TAGS} />
                </div>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const rootIn = (id: string) =>
            canvasElement.querySelector(
                `[data-testid="${id}"] .${styles['preview-app']}`,
            ) as HTMLElement
        await waitFor(() => expect(rootIn('pdf-preview')).not.toBeNull())
        await waitFor(() => expect(rootIn('code-preview')).not.toBeNull())
        // dispatchEvent returns FALSE when a listener called preventDefault.
        await expect(toggleDrawKey(rootIn('pdf-preview'))).toBe(false)
        await expect(toggleDrawKey(rootIn('code-preview'))).toBe(true)
    },
}

// ── A click that only refocuses the pane must not reboot the PDF (Task 1) ──────────────────────
// Reproduces the exact bug: App.tsx's PaneTree `onFocus` rebuilds the ACTIVE TAB object on every
// pane mousedown, even when the clicked pane is already focused (`updateActiveTab(tab => ({
// ...tab, focusId }))` with no equality check). `path={...}` reaches PreviewView through a JSX
// getter chain exactly like the real one (App -> PaneTree -> PaneContent -> PreviewView), so a
// parent-level object churn with the SAME path string looks — to any naive `props.path` read
// inside PreviewView — indistinguishable from switching files. `state` below stands in for that
// active-tab object; the play() step below rebuilds it into a brand-new object holding the
// identical path, mirroring the mousedown rebuild.
function buildChurnTestPdf(): ArrayBuffer {
    const pdf = new jsPDF({ unit: 'pt', format: 'letter' })
    for (let i = 0; i < 6; i++) {
        if (i > 0) pdf.addPage('letter')
        pdf.setFontSize(32)
        pdf.text(`Page ${i + 1}`, 72, 100)
    }
    return pdf.output('arraybuffer')
}
let churnPdfBytes: ArrayBuffer | undefined
let churnLoadCalls = 0
async function countingChurnLoad(): Promise<ArrayBuffer> {
    churnLoadCalls++
    churnPdfBytes ??= buildChurnTestPdf()
    return churnPdfBytes.slice(0)
}

const CHURN_PDF_PATH = 'docs/churn.pdf'
type ParentState = { root: { content: string } }
let setParentState: ((fn: (s: ParentState) => ParentState) => void) | undefined

export const PdfSurvivesParentChurn: Story = {
    render: () => {
        setTransport(fakeTransport({}))
        churnLoadCalls = 0
        const [state, setState] = createSignal<ParentState>({
            root: { content: CHURN_PDF_PATH },
        })
        setParentState = setState
        return (
            <div style={{ height: '100vh' }}>
                <PreviewView
                    path={state().root.content}
                    tagNames={NO_TAGS}
                    pdfLoad={countingChurnLoad}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(
            () => {
                expect(canvasElement.querySelectorAll('[data-pdf-page]').length).toBeGreaterThan(0)
                expect(readoutPageCount(canvasElement)).toBe(6)
            },
            { timeout: 5000 },
        )
        await expect(churnLoadCalls).toBe(1)

        const scrollEl = canvasElement.querySelector(
            `.${pdfPagesStyles['pdf-scroll']}`,
        ) as HTMLElement
        await expect(scrollEl).not.toBeNull()
        // The page boxes render at width/height 0 for one tick until PdfPages' ResizeObserver
        // reports the scroll container's real width (fit-width layout depends on it) — wait for
        // the content to actually become taller than the viewport before trusting scrollTop.
        await waitFor(
            () =>
                expect(scrollEl.scrollHeight).toBeGreaterThan(
                    scrollEl.clientHeight + 200,
                ),
            { timeout: 5000 },
        )
        // Put every path-reset piece of state AWAY from its default first — otherwise a churn
        // that wrongly resets it lands back on the value it started with and nothing can fail:
        // zoom off fit-width (one Zoom in = 120%), draw mode on, the bookmarks panel open.
        const root = canvasElement.querySelector(
            `.${styles['preview-app']}`,
        ) as HTMLElement
        await zoomInOnceAndLand(canvasElement)
        const pageW = () =>
            (canvasElement.querySelector('[data-pdf-page="0"]') as HTMLElement)
                .getBoundingClientRect().width
        const widthBeforePanel = pageW()
        await fireEvent.click(bookmarksBtn(canvasElement))
        await expect(pressedOf(bookmarksBtn(canvasElement))).toBe('true')
        // The panel narrows the page stack once its ResizeObserver reports — scrolling before that
        // would set an offset the reflow then (correctly) re-anchors away from.
        await waitFor(() => expect(pageW()).toBeLessThan(widthBeforePanel - 1))
        const liveCanvas = () =>
            canvasElement.querySelector('[data-testid="ink-canvas-live"]')
        await expect(toggleDrawKey(root)).toBe(false)
        await waitFor(() => expect(liveCanvas()).not.toBeNull(), {
            timeout: 3000,
        })
        scrollEl.scrollTop = 400
        await fireEvent.scroll(scrollEl)
        await waitFor(() => expect(scrollEl.scrollTop).toBe(400))

        const assertSurvived = async () => {
            await expect(churnLoadCalls).toBe(1)
            await expect(scrollEl.scrollTop).toBe(400)
            await expect(scrollElOf(canvasElement)).toBe(scrollEl)
            await expect(canvas.getByText('120%')).toBeInTheDocument()
            await expect(pressedOf(bookmarksBtn(canvasElement))).toBe('true')
        }
        // The churn: a NEW parent object, the SAME path string — exactly what App.tsx's
        // `onFocus` produces today on a mousedown of the already-focused pane.
        const churn = async () => {
            setParentState!(s => ({ root: { content: s.root.content } }))
            await new Promise<void>(r => requestAnimationFrame(() => r()))
        }

        await churn()
        await assertSurvived()
        await expect(liveCanvas()).not.toBeNull()

        // Draw and an armed highlight exclude each other, so arming gets its own churn (no text
        // is selected, so the press ARMS rather than highlighting on the spot).
        const hlBtn = canvas.getByLabelText(
            'highlight',
        ) as HTMLButtonElement
        await waitFor(() => expect(hlBtn.disabled).toBe(false))
        await fireEvent.click(hlBtn)
        await expect(pressedOf(hlBtn)).toBe('true')
        await churn()
        await assertSurvived()
        await expect(pressedOf(hlBtn)).toBe('true')
    },
}

// ── Highlights, margin and bookmarks, wired through the REAL annotation store (Task 6) ─────────
// Every story below seeds the sidecar through the fake transport's GET /file and watches the
// store's writes on PUT /file, so what runs is PreviewView's own `createAnnotationStore` — the
// debounce, the load gate and the serializer — not an in-story stub.

/** Four US-Letter pages, real text on page 1 (for the text layer) and a real embedded outline
 *  (jspdf's outline plugin writes page-ref destinations, the shape real PDFs use). */
function buildAnnotatedPdf(): ArrayBuffer {
    const pdf = new jsPDF({ unit: 'pt', format: 'letter' })
    ;['Part one', 'Part two', 'Results', 'Section four'].forEach((label, i) => {
        if (i > 0) pdf.addPage('letter')
        pdf.setFontSize(24)
        pdf.text(`${label}: highlight test line`, 72, 100)
        pdf.text('A second line of body text', 72, 140)
    })
    const part = pdf.outline.add(null, 'Part one', { pageNumber: 1 })
    pdf.outline.add(part, 'Section four', { pageNumber: 4 })
    pdf.outline.add(null, 'Part two', { pageNumber: 2 })
    return pdf.output('arraybuffer')
}
let annotatedBytes: ArrayBuffer | undefined
async function annotatedLoad(): Promise<ArrayBuffer> {
    annotatedBytes ??= buildAnnotatedPdf()
    return annotatedBytes.slice(0)
}

const ANNOT_PDF_PATH = 'docs/annotated.pdf'
const ANNOT_SIDECAR = inkSidecarFor(ANNOT_PDF_PATH)

/** Every sidecar write the store makes, parsed, in order. */
let sidecarPuts: DrawingDoc[] = []
/** Every PDF-highlight route call that succeeded, in order, with its request body and response. */
let hlCalls: { url: string; body: any; result: any }[] = []
/** The fake transport, with PUT /file and the PDF-highlight routes observed on the way through
 *  (they still do their work). `binaries` seeds the server-side PDF bytes the routes rewrite. */
function recordingTransport(
    files: Record<string, string>,
    binaries?: Record<string, Uint8Array>,
): Transport {
    const t = fakeTransport({ files, binaries })
    const put = t.put
    // The fake transport keeps its PDF bytes private, so the two highlight routes run here over
    // a map the story can read back (`servedPdf`): the same core functions, the same text files.
    served = new Map(Object.entries(binaries ?? {}))
    const io: HighlightIO = {
        readBinary: async rel => served.get(rel) ?? null,
        writeBinary: async (rel, bytes) => void served.set(rel, bytes),
        readText: async rel =>
            (await t.getText(`/file?path=${encodeURIComponent(rel)}`)) || null,
        writeText: async (rel, text) => {
            await put('/file', { path: rel, contents: text })
        },
    }
    return {
        ...t,
        writeFileChecked: async (path, contents, baseText) => {
            if (path === ANNOT_SIDECAR) sidecarPuts.push(parseDoc(contents))
            return t.writeFileChecked(path, contents, baseText)
        },
        postJson: async <T,>(path: string, body: unknown) => {
            if (path !== '/pdf/highlights' && path !== '/pdf/highlights/migrate')
                return t.postJson<T>(path, body)
            const p = (body as { path: string }).path
            const result =
                path === '/pdf/highlights'
                    ? await editPdfHighlights(io, p, (body as { edits: PdfHighlightEdits }).edits)
                    : await migrateSidecarHighlights(io, p)
            hlCalls.push({ url: path, body, result })
            return result as T
        },
    }
}
/** The server-side PDF bytes `recordingTransport`'s highlight routes read and rewrite. */
let served = new Map<string, Uint8Array>()

const scrollElOf = (root: HTMLElement) =>
    root.querySelector(`.${pdfPagesStyles['pdf-scroll']}`) as HTMLElement | null
const pressedOf = (el: HTMLElement) => el.getAttribute('aria-pressed')
/** The loaded document's page count, off the bar's page readout (`3/10`). Page rows exist
 *  only for the visible window, so counting `[data-pdf-page]` says nothing about the document. */
const readoutPageCount = (root: HTMLElement) =>
    Number(
        root.querySelector('[data-testid="page-readout"]')?.textContent?.match(/\/\s*(\d+)/)?.[1] ??
            0,
    )
/** Page `k`'s row, scrolling down until the visible window mounts it. */
async function revealRow(root: HTMLElement, k: number): Promise<HTMLElement> {
    await waitFor(
        async () => {
            const row = root.querySelector<HTMLElement>(`[data-pdf-page="${k}"]`)
            if (!row) {
                const el = scrollElOf(root)!
                el.scrollTop += el.clientHeight / 2
                await fireEvent.scroll(el)
            }
            expect(row).not.toBeNull()
        },
        { timeout: 5000 },
    )
    return root.querySelector<HTMLElement>(`[data-pdf-page="${k}"]`)!
}
/** The bar's BOOKMARKS toggle — by role, since the open panel's own section is also labelled
 *  "bookmarks". */
const bookmarksBtn = (root: HTMLElement) =>
    root.querySelector('button[aria-label="bookmarks"]') as HTMLButtonElement

/** WCAG relative luminance of an sRGB colour. */
function luminance(r: number, g: number, b: number): number {
    const f = (c: number) => {
        const v = c / 255
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
    }
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
}
const contrastRatio = (a: number, b: number) =>
    (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
const rgbOf = (css: string): [number, number, number] => {
    const m = css.match(/rgba?\(([^)]+)\)/)
    const [r, g, b] = (m?.[1] ?? '').split(',').map(v => parseFloat(v))
    return [r ?? NaN, g ?? NaN, b ?? NaN]
}
const hexToRgb = (hex: string): [number, number, number] => {
    const n = parseInt(hex.replace('#', ''), 16)
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

/** Mean colour of the opaque-ish ink pixels of `canvas` inside a horizontal CSS-px band, and how
 *  many there were. */
function inkInBand(
    canvas: HTMLCanvasElement,
    x0Css: number,
    x1Css: number,
): { n: number; rgb: [number, number, number] } {
    const ctx = canvas.getContext('2d')
    if (!ctx || !canvas.width || !canvas.clientWidth)
        return { n: 0, rgb: [0, 0, 0] }
    const s = canvas.width / canvas.clientWidth
    const x0 = Math.max(0, Math.round(x0Css * s))
    const x1 = Math.min(canvas.width, Math.round(x1Css * s))
    if (x1 <= x0) return { n: 0, rgb: [0, 0, 0] }
    const { data } = ctx.getImageData(x0, 0, x1 - x0, canvas.height)
    let n = 0
    let r = 0
    let g = 0
    let b = 0
    for (let i = 0; i < data.length; i += 4) {
        if ((data[i + 3] ?? 0) < 200) continue
        n++
        r += data[i]!
        g += data[i + 1]!
        b += data[i + 2]!
    }
    return n ? { n, rgb: [r / n, g / n, b / n] } : { n: 0, rgb: [0, 0, 0] }
}

/** The seeded sidecar: a highlight over page 1's first line, the scratch paper on, a pen stroke
 *  drawn entirely IN the margin, and a bookmark on page 3. At DEFAULT_MARGIN_RATIO (0.4) the
 *  scratch paper spans logical x 816..816+816×0.4 ≈ 1142 beside the 816-wide page box, so the
 *  stroke stays well inside that (880..1070 — it was authored for the old 0.6 ratio and ran off
 *  the paper's right edge). `firstLine` replaces the hand-typed highlight rects with ones measured off the real text
 *  layer (see `SeededAnnotatedPreview`) — a hand-typed rect overhung the line in the critique. */
function annotatedDoc(firstLine?: DrawingDoc): DrawingDoc {
    const d = emptyDoc()
    d.paper.bg = 'blank'
    d.pages = [
        {
            strokes: [
                {
                    t: 'pen',
                    c: 'fg',
                    w: 10,
                    pts: [880, 300, 220, 1060, 300, 220, 1060, 420, 220],
                },
            ],
            highlights: [
                {
                    id: 'hl-seed',
                    c: 'hl',
                    rects: [{ x: 90, y: 100, w: 420, h: 40 }],
                    text: 'Part one: highlight test line',
                },
            ],
        },
    ]
    d.margin = { right: DEFAULT_MARGIN_RATIO }
    d.bookmarks = [{ id: 'bm-seed', page: 2, label: 'Results' }]
    const measured = firstLine?.pages[0]?.highlights
    if (measured?.length) d.pages[0]!.highlights = measured
    return d
}

/** The first text-layer span of page 0, as a highlight in LOGICAL page space — measured, not typed.
 *  Renders the same PDF in an invisible PdfPages, waits for pdf.js's text layer, selects the span
 *  (`range.selectNodeContents`, what a drag-select produces) and runs its client rects through
 *  `rectsToPages` + `mergeLineRects`, the exact pipeline HighlightLayer uses for a live selection.
 *  Logical space is width-independent, so the measuring stack's width does not have to match the
 *  preview's. Calls `done` once with a doc holding just that highlight. */
function MeasureFirstLine(props: { done: (doc: DrawingDoc) => void }) {
    let sizes: { w: number; h: number }[] = []
    let boxes: { left: number; top: number; w: number; h: number }[] = []
    let finished = false
    const tick = () => {
        if (finished) return
        const pageEl = document.querySelector<HTMLElement>(
            '[data-testid="measure-first-line"] [data-pdf-page="0"]',
        )
        const span = pageEl?.querySelector<HTMLElement>('span')
        const box = boxes[0]
        if (!pageEl || !span || !box || !span.getBoundingClientRect().width)
            return
        finished = true
        const pr = pageEl.getBoundingClientRect()
        const hostOrigin = { left: pr.left - box.left, top: pr.top - box.top }
        const pages = boxes.map((b, i) => ({
            rendered: { left: b.left, top: b.top, w: b.w, h: b.h },
            nat: sizes[i] ?? { w: b.w, h: b.h },
        }))
        const range = document.createRange()
        range.selectNodeContents(span)
        const byPage = rectsToPages(
            Array.from(range.getClientRects()),
            hostOrigin,
            pages,
            i => pageBoxFor(emptyDoc(), i, pages[i]!.nat.w, pages[i]!.nat.h),
        )
        let doc = emptyDoc()
        for (const [page, rects] of byPage) {
            doc = addHighlight(doc, page, mergeLineRects(rects), {
                id: 'hl-seed',
                text: span.textContent ?? undefined,
            })
        }
        props.done(doc)
    }
    const timer = setInterval(tick, 50)
    onCleanup(() => clearInterval(timer))
    return (
        <div
            data-testid="measure-first-line"
            style={{
                position: 'absolute',
                left: '0',
                top: '0',
                width: '800px',
                height: '600px',
                visibility: 'hidden',
                'pointer-events': 'none',
            }}
        >
            <PdfPages
                load={annotatedLoad}
                zoom={1}
                onLayout={l => {
                    boxes = l.boxes
                    sizes = l.sizes
                }}
            />
        </div>
    )
}

/** Mounts PreviewView over the annotated PDF once its seeded highlight has been MEASURED (see
 *  MeasureFirstLine) — the fake transport is installed only then, so the store's first GET /file
 *  already sees the measured sidecar. */
function SeededAnnotatedPreview(props: { width: string; dark?: boolean }) {
    const [seeded, setSeeded] = createSignal(false)
    return (
        <>
            <Show when={!seeded()}>
                <MeasureFirstLine
                    done={line => {
                        seededLine = line
                        setTransport(
                            recordingTransport({
                                [ANNOT_SIDECAR]: serializeDoc({
                                    ...annotatedDoc(line),
                                    ...(props.dark === undefined ? {} : { dark: props.dark }),
                                }),
                            }),
                        )
                        setSeeded(true)
                    }}
                />
            </Show>
            <Show when={seeded()}>
                <div style={{ height: '100vh', width: props.width }}>
                    <PreviewView
                        path={ANNOT_PDF_PATH}
                        tagNames={NO_TAGS}
                        pdfLoad={annotatedLoad}
                    />
                </div>
            </Show>
        </>
    )
}
/** The measured first-line highlight the last SeededAnnotatedPreview seeded. */
let seededLine: DrawingDoc | undefined

/** A PDF with a pre-seeded sidecar, end to end: the highlight is painted, the margin is the raised
 *  `--surface-1` note surface, one step above the `--editor` desk, with ink in it that actually
 *  CONTRASTS (scratch-notes decision 3 — note
 *  ink, not the page's own light bucket), the pages rasterize, and the bookmarks panel lists the
 *  bookmark above the PDF's own outline — clicking either scrolls the page stack to that page. */
export const PdfHighlightMarginBookmarks: Story = {
    render: () => {
        sidecarPuts = []
        seededLine = undefined
        setTransport(recordingTransport({}))
        return <SeededAnnotatedPreview width="1000px" />
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        // The measuring stack (SeededAnnotatedPreview) renders the same 4-page PDF first — wait
        // for it to be gone and the PREVIEW's own pages to be up, so nothing below measures it.
        await waitFor(
            () => {
                expect(
                    canvasElement.querySelector('[data-testid="measure-first-line"]'),
                ).toBeNull()
                expect(
                    canvasElement.querySelectorAll(
                        `.${styles['preview-body']} [data-pdf-page]`,
                    ).length,
                ).toBeGreaterThan(0)
                expect(readoutPageCount(canvasElement)).toBe(4)
            },
            { timeout: 8000 },
        )

        // Full-height story frame (final review — this story used to sit in a fixed 700px div
        // inside Storybook's fullscreen canvas, leaving a dark band below it): the preview body's
        // own bottom edge reaches the viewport bottom, matching the app's `.preview-body` (flex:1
        // inside a 100%-height column, no fixed height anywhere in the PDF path).
        const bodyEl = canvasElement.querySelector(
            `.${styles['preview-body']}`,
        ) as HTMLElement
        await expect(
            Math.abs(bodyEl.getBoundingClientRect().bottom - window.innerHeight),
        ).toBeLessThanOrEqual(1)

        // The toggles reflect the loaded sidecar: scratch paper on, nothing else.
        const marginBtn = canvas.getByLabelText(
            'Scratch paper',
        ) as HTMLButtonElement
        await waitFor(() => expect(pressedOf(marginBtn)).toBe('true'), {
            timeout: 5000,
        })
        await expect(marginBtn.disabled).toBe(false)
        await expect(pressedOf(canvas.getByLabelText('highlight'))).toBe(
            'false',
        )

        // Pre-seeded highlight painted, and it covers page 1's first line EXACTLY — the seed was
        // measured off the text layer (SeededAnnotatedPreview), so the painted rect must sit on
        // the live span edge to edge, not overhang it the way the old hand-typed rect did.
        await expect(seededLine?.pages[0]?.highlights?.length).toBe(1)
        await waitFor(
            () => {
                const rects = canvasElement.querySelectorAll<HTMLElement>(
                    '[data-testid="highlight-rect"]',
                )
                expect(rects.length).toBe(1)
                const r = rects[0]!.getBoundingClientRect()
                const span = canvasElement.querySelector<HTMLElement>(
                    '[data-pdf-page="0"] span',
                )
                expect(span).not.toBeNull()
                const sr = span!.getBoundingClientRect()
                expect(sr.width).toBeGreaterThan(50)
                expect(Math.abs(r.left - sr.left)).toBeLessThan(3)
                expect(Math.abs(r.right - sr.right)).toBeLessThan(3)
                expect(r.top).toBeLessThanOrEqual(sr.top + 0.5)
                expect(r.bottom).toBeGreaterThanOrEqual(sr.bottom - 0.5)
            },
            { timeout: 5000 },
        )

        // Scratch paper on every page, RAISED off the desk (`--surface-1`, Task 3/4) — never the
        // PDF page's own white (scratch-notes decision 3: the strip is a note surface, not a
        // continuation of the page) and never the desk's own `--editor` ground either (Task 4
        // makes `--editor` the shared desk behind the page AND the image; the strip is the one
        // thing raised above it) — separated from the page by the `--rule-soft` hairline.
        await expect(canvasElement.querySelectorAll('[data-pdf-margin]').length).toBe(
            canvasElement.querySelectorAll('[data-pdf-page]').length,
        )
        const marginEl = canvasElement.querySelector(
            '[data-pdf-margin="0"]',
        ) as HTMLElement
        const surface1Hex = getComputedStyle(document.documentElement)
            .getPropertyValue('--surface-1')
            .trim()
        await expect(rgbOf(getComputedStyle(marginEl).backgroundColor)).toEqual(
            hexToRgb(surface1Hex),
        )
        const borderSoftHex = getComputedStyle(document.documentElement)
            .getPropertyValue('--border-soft')
            .trim()
        await expect(
            rgbOf(getComputedStyle(marginEl).borderLeftColor),
        ).toEqual(hexToRgb(borderSoftHex))

        // The page itself rasterized (pdf.js canvas, not the ink overlay).
        await waitFor(
            () => {
                const c = canvasElement.querySelector<HTMLCanvasElement>(
                    '[data-pdf-page="0"] canvas',
                )
                expect(c).not.toBeNull()
                const { data } = c!
                    .getContext('2d')!
                    .getImageData(0, 0, c!.width, c!.height)
                let text = 0
                for (let i = 0; i < data.length; i += 16) {
                    // painted AND not page-white: real glyphs, not an unrendered transparent canvas
                    if (data[i + 3]! > 0 && data[i]! < 128) text++
                }
                expect(text).toBeGreaterThan(0)
            },
            { timeout: 5000 },
        )

        // Margin ink: painted in the margin band of page 0's ink canvas, and legible against the
        // margin's own painted ground (WCAG contrast of the mean ink colour vs the paper).
        const pageEl = canvasElement.querySelector(
            '[data-pdf-page="0"]',
        ) as HTMLElement
        let band = { n: 0, rgb: [0, 0, 0] as [number, number, number] }
        await waitFor(
            () => {
                const c = canvasElement.querySelector<HTMLCanvasElement>(
                    '[data-testid="ink-page-0"] [data-testid="ink-canvas-committed"]',
                )
                expect(c).not.toBeNull()
                const pageW = pageEl.getBoundingClientRect().width
                const marginW = marginEl.getBoundingClientRect().width
                band = inkInBand(c!, pageW + 2, pageW + marginW - 2)
                expect(band.n).toBeGreaterThan(20)
                // and it is ALL on the paper: nothing in the paper's last 15%, so no part
                // of the stroke can be running off its right edge (the seed used to be clipped
                // there, authored for the old 0.6 ratio).
                expect(
                    inkInBand(c!, pageW + marginW * 0.85, pageW + marginW + 40).n,
                ).toBe(0)
                // and none of it spilled onto the page's own width
                expect(inkInBand(c!, 0, pageW - 2).n).toBe(0)
            },
            { timeout: 5000 },
        )
        const ground = rgbOf(getComputedStyle(marginEl).backgroundColor)
        const ratio = contrastRatio(
            luminance(...band.rgb),
            luminance(...ground),
        )
        await expect(ratio).toBeGreaterThan(4.5)

        // Bookmarks panel: closed by default, opens from the bar, lists the bookmark + outline.
        await expect(
            canvasElement.querySelector('[data-bookmark-id]'),
        ).toBeNull()
        await fireEvent.click(bookmarksBtn(canvasElement))

        // Adjacent-toggle gap (final review — two SELECTED toggles' accent borders were touching,
        // reading as one double-bordered box): SCRATCH (selected from the fixture) and BOOKMARKS
        // (just selected above) now sit side by side — assert real daylight between them.
        await waitFor(() => {
            const margin = canvas.getByLabelText(
                'Scratch paper',
            ) as HTMLButtonElement
            const bookmarks = bookmarksBtn(canvasElement)
            expect(pressedOf(margin)).toBe('true')
            expect(pressedOf(bookmarks)).toBe('true')
            const gap =
                bookmarks.getBoundingClientRect().left -
                margin.getBoundingClientRect().right
            expect(gap).toBeGreaterThan(4)
        })

        const row = (await waitFor(() => {
            const el = canvasElement.querySelector(
                '[data-bookmark-id="bm-seed"]',
            )
            expect(el?.textContent).toContain('Results')
            return el
        })) as HTMLElement
        const outlineRow = (title: string) =>
            Array.from(
                canvasElement.querySelectorAll<HTMLElement>(
                    '[role="treeitem"]',
                ),
            ).find(r => r.textContent?.includes(title))
        await waitFor(
            () => {
                expect(outlineRow('Part one')).toBeTruthy()
                expect(outlineRow('Section four')).toBeTruthy()
                expect(outlineRow('Part two')).toBeTruthy()
            },
            { timeout: 5000 },
        )

        const scrollEl = scrollElOf(canvasElement)!
        // Fix 3 finding 5: a jump lands `pad` px ABOVE a page's own top (PdfPages' page-frame
        // gutter, the resolved `--sp-6`), so the gutter stays visible instead of being scrolled
        // out of view — `expectedTop` mirrors `scrollTopForPage`'s own clamping.
        const pad = parseFloat(
            getComputedStyle(scrollEl).getPropertyValue('--sp-6'),
        )
        await expect(pad).toBeGreaterThan(0)
        const expectedTop = (page: number) => {
            const el = canvasElement.querySelector(
                `[data-pdf-page="${page}"]`,
            ) as HTMLElement
            return Math.max(
                0,
                Math.min(
                    el.offsetTop - pad,
                    scrollEl.scrollHeight - scrollEl.clientHeight,
                ),
            )
        }
        await waitFor(() => expect(scrollEl.scrollTop).toBe(0))

        // Clicking the bookmark scrolls to its page (index 2)…
        row.click()
        await waitFor(() => {
            expect(expectedTop(2)).toBeGreaterThan(100)
            expect(scrollEl.scrollTop).toBeCloseTo(expectedTop(2), 0)
        })
        // …and the outline jumps too: "Part two" is page index 1…
        outlineRow('Part two')!.click()
        await waitFor(() =>
            expect(scrollEl.scrollTop).toBeCloseTo(expectedTop(1), 0),
        )
        // …and back to "Part one" (index 0): page 0's own top IS `pad` (layoutPages starts the
        // stack there), so the pad-aware jump lands exactly at scrollTop 0 — flush, with the
        // gutter visible above the page because the page's CSS top already sits `pad` into the
        // scroll content.
        outlineRow('Part one')!.click()
        await waitFor(() =>
            expect(scrollEl.scrollTop).toBeCloseTo(expectedTop(0), 0),
        )

        // Back at the very top (scrollTop 0), which also leaves the story's shot on the page that
        // carries the measured highlight, the scratch paper and its ink: the first page sits `pad`
        // below the scroll box's top and `pad` in from its left — the desk shows above it rather
        // than the page butting against the frontmatter strip.
        scrollEl.scrollTop = 0
        await fireEvent.scroll(scrollEl)
        await waitFor(() => {
            expect(scrollEl.scrollTop).toBe(0)
            // Re-read: page 0's row left the visible window during the jumps and was remounted.
            const pr = canvasElement
                .querySelector('[data-pdf-page="0"]')!
                .getBoundingClientRect()
            const sr = scrollEl.getBoundingClientRect()
            expect(Math.abs(pr.top - sr.top - pad)).toBeLessThanOrEqual(1)
            expect(Math.abs(pr.left - sr.left - pad)).toBeLessThanOrEqual(1)
        })

        // Nothing above edited the sidecar, so the store wrote nothing.
        await expect(sidecarPuts.length).toBe(0)
    },
}

const ARTICLE_PDF_PATH = 'docs/article.pdf'

/** PDF dark mode keeps photos as they are: the page turns dark through the canvas filter, and the
 *  photo is repainted above it from the same raster, unfiltered, so its sky stays blue. The chart
 *  on white is paper, so it turns dark with the page. The moon puts everything back. */
export const PdfDarkModeKeepsPhotos: Story = {
    render: () => {
        setSettings('appearance', 'pdfDarkMode', false)
        setTransport(
            fakeTransport({
                files: {
                    [inkSidecarFor(ARTICLE_PDF_PATH)]: serializeDoc({ ...emptyDoc(), dark: true }),
                },
            }),
        )
        return (
            <div style={{ height: '100vh', width: '1000px' }}>
                <PreviewView
                    path={ARTICLE_PDF_PATH}
                    tagNames={NO_TAGS}
                    pdfLoad={async () => buildArticlePdf()}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const layer = () =>
            canvasElement.querySelector<HTMLCanvasElement>('[data-pdf-page="0"] [data-testid="pdf-photos"]')
        // the photo layer's pixel at a point given as fractions of the page
        const at = (fx: number, fy: number) => {
            const l = layer()!
            return Array.from(
                l.getContext('2d')!.getImageData(Math.round(fx * l.width), Math.round(fy * l.height), 1, 1).data,
            )
        }
        // letter page 612x792pt: photo at (72..372, 170..358), chart at (72..372, 400..563)
        const photoSky = [222 / 612, 190 / 792] as const
        const chartWhite = [300 / 612, 420 / 792] as const
        await waitFor(() => expect(layer()?.width ?? 0).toBeGreaterThan(0), { timeout: 8000 })
        await waitFor(() => {
            const [r, g, b, a] = at(...photoSky)
            expect(a).toBe(255)
            expect(b).toBeGreaterThan(r) // the photo's own blue sky, not its inverse
            void g
        })
        await expect(at(...chartWhite)[3]).toBe(0) // the chart stays under the dark filter
    },
}

/** The moon turns dark mode off: the photo layer empties and the page shows as printed. */
export const PdfDarkModePhotosOff: Story = {
    render: PdfDarkModeKeepsPhotos.render,
    play: async context => {
        await PdfDarkModeKeepsPhotos.play!(context)
        const { canvasElement } = context
        await userEvent.click(within(canvasElement).getByLabelText('dark pages'))
        await waitFor(() =>
            expect(
                canvasElement.querySelector<HTMLCanvasElement>('[data-pdf-page="0"] [data-testid="pdf-photos"]')!.width,
            ).toBe(0),
        )
    },
}

/** The SCRATCH toggle (the sidecar's `margin`) edits through the store: on writes the sidecar with `margin`, off writes it
 *  WITHOUT the key (setMarginRatio removes it rather than storing a zero), and the margin paper
 *  appears and goes with it. */
/** PDF dark mode, remembered PER FILE: the seeded sidecar holds `dark: true` while the
 *  `appearance.pdfDarkMode` default stays off, and the PDF still opens dark. Every page raster
 *  renders through `invert(1) hue-rotate(180deg)`, the highlight screens its colour so it reads as
 *  a tint behind white text, and the scratch strip keeps its own raised ground. Pressing the moon
 *  writes `dark: false` into this PDF's sidecar at once and puts the pages back. */
export const PdfDarkMode: Story = {
    render: () => {
        sidecarPuts = []
        seededLine = undefined
        setTransport(recordingTransport({}))
        setSettings('appearance', 'pdfDarkMode', false)
        return <SeededAnnotatedPreview width="1000px" dark />
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const pageCanvases = () =>
            canvasElement.querySelectorAll<HTMLCanvasElement>(
                `.${styles['preview-body']} [data-pdf-page] > canvas:not([data-testid="pdf-photos"])`,
            )
        await waitFor(() => expect(pageCanvases().length).toBeGreaterThan(0), {
            timeout: 8000,
        })
        const moon = canvas.getByLabelText('dark pages')
        await expect(pressedOf(moon)).toBe('true')
        for (const c of pageCanvases()) {
            await expect(getComputedStyle(c).filter).toContain('invert(1)')
        }
        await waitFor(
            () => {
                const rect = canvasElement.querySelector<HTMLElement>(
                    '[data-testid="highlight-rect"]',
                )
                expect(rect).not.toBeNull()
                expect(getComputedStyle(rect!).mixBlendMode).toBe('screen')
            },
            { timeout: 5000 },
        )
        // The strip is not a page: no filter reaches it.
        await waitFor(() => {
            const strip = canvasElement.querySelector<HTMLElement>('[data-pdf-margin="0"]')
            expect(strip).not.toBeNull()
            expect(getComputedStyle(strip!).filter).toBe('none')
        })

        await waitFor(() => expect((moon as HTMLButtonElement).disabled).toBe(false))
        await fireEvent.click(moon)
        await waitFor(() => expect(pressedOf(moon)).toBe('false'))
        // The choice is this file's: it lands in the PDF's own sidecar, not in `.settings` — and
        // at once, well inside the store's 600ms debounce, so quitting right after keeps it.
        await waitFor(() => expect(sidecarPuts.at(-1)?.dark).toBe(false), {
            timeout: 300,
        })
        for (const c of pageCanvases()) {
            await expect(getComputedStyle(c).filter).toBe('none')
        }
        await expect(
            getComputedStyle(
                canvasElement.querySelector<HTMLElement>('[data-testid="highlight-rect"]')!,
            ).mixBlendMode,
        ).toBe('multiply')
        await fireEvent.click(moon)
        await waitFor(() => expect(pressedOf(moon)).toBe('true'))
        await waitFor(() => expect(sidecarPuts.at(-1)?.dark).toBe(true), {
            timeout: 5000,
        })
    },
}

export const PdfMarginToggleSaves: Story = {
    render: () => {
        sidecarPuts = []
        setTransport(recordingTransport({}))
        return (
            <div style={{ height: '100vh', width: '900px' }}>
                <PreviewView
                    path={ANNOT_PDF_PATH}
                    tagNames={NO_TAGS}
                    pdfLoad={annotatedLoad}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(
            () => {
                expect(canvasElement.querySelectorAll('[data-pdf-page]').length).toBeGreaterThan(0)
                expect(readoutPageCount(canvasElement)).toBe(4)
            },
            { timeout: 5000 },
        )
        const marginBtn = canvas.getByLabelText(
            'Scratch paper',
        ) as HTMLButtonElement
        await waitFor(() => expect(marginBtn.disabled).toBe(false))
        await expect(pressedOf(marginBtn)).toBe('false')
        await expect(
            canvasElement.querySelectorAll('[data-pdf-margin]').length,
        ).toBe(0)

        // Labelled toggle, visible on-state (final review — `variant="selected"` on the old icon
        // button was a faint opacity change with no readable on-state): the OFF computed style
        // must differ from ON in colour AND block, not just opacity.
        const offStyle = getComputedStyle(marginBtn)
        const offColor = offStyle.color
        const offFill = offStyle.getPropertyValue('--btn-fill')

        await fireEvent.click(marginBtn)
        await waitFor(() => expect(pressedOf(marginBtn)).toBe('true'))
        const onStyle = getComputedStyle(marginBtn)
        // ink and block ease over --dur-fast, so wait for them to leave the off values
        await waitFor(() => expect(onStyle.color).not.toBe(offColor))
        await waitFor(() => expect(onStyle.getPropertyValue('--btn-fill')).not.toBe(offFill))
        await waitFor(
            () =>
                expect(canvasElement.querySelectorAll('[data-pdf-margin]').length).toBe(
                    canvasElement.querySelectorAll('[data-pdf-page]').length,
                ),
            { timeout: 3000 },
        )
        await waitFor(
            () => {
                expect(sidecarPuts.length).toBe(1)
                expect(sidecarPuts[0]!.margin).toEqual({
                    right: DEFAULT_MARGIN_RATIO,
                })
            },
            { timeout: 3000 },
        )

        await fireEvent.click(marginBtn)
        await waitFor(() => expect(pressedOf(marginBtn)).toBe('false'))
        await expect(
            canvasElement.querySelectorAll('[data-pdf-margin]').length,
        ).toBe(0)
        await waitFor(
            () => {
                expect(sidecarPuts.length).toBe(2)
                expect('margin' in sidecarPuts[1]!).toBe(false)
            },
            { timeout: 3000 },
        )
    },
}

/** Selects the whole text of `span` — the Selection a user's drag-select over it produces. */
function selectSpan(span: HTMLElement) {
    const range = document.createRange()
    range.selectNodeContents(span)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)
}

/** HIGHLIGHT is ONE-SHOT, through PreviewView's own wiring (the user: "highlighting should not be a
 *  mode. just press a button and highlight, then it turns off waiting for the next button click"):
 *    1. text selected FIRST, then HIGHLIGHT → highlighted at once, selection cleared, button off;
 *    2. nothing selected → HIGHLIGHT arms (selected); the next selection + pointerup highlights and
 *       the button turns itself off; pressing it while armed disarms;
 *    3. DRAW is a visible toggle, and DRAW on ⇒ highlight unarmed, arming ⇒ draw off. */
export const PdfHighlightOneShot: Story = {
    render: () => {
        sidecarPuts = []
        setTransport(recordingTransport({}))
        return (
            <div style={{ height: '100vh', width: '900px' }}>
                <PreviewView
                    path={ANNOT_PDF_PATH}
                    tagNames={NO_TAGS}
                    pdfLoad={annotatedLoad}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(
            () => {
                const spans = canvasElement.querySelectorAll<HTMLElement>(
                    '[data-pdf-page="0"] span',
                )
                expect(spans.length).toBeGreaterThanOrEqual(2)
                expect(spans[1]!.getBoundingClientRect().width).toBeGreaterThan(0)
            },
            { timeout: 5000 },
        )
        const hlBtn = canvas.getByLabelText('highlight') as HTMLButtonElement
        const drawBtn = canvas.getByLabelText('Draw') as HTMLButtonElement
        await waitFor(() => expect(hlBtn.disabled).toBe(false))
        await expect(drawBtn.disabled).toBe(false)
        const rects = () =>
            Array.from(
                canvasElement.querySelectorAll<HTMLElement>(
                    '[data-testid="highlight-rect"]',
                ),
            )
        const [first, second] = Array.from(
            canvasElement.querySelectorAll<HTMLElement>('[data-pdf-page="0"] span'),
        ) as [HTMLElement, HTMLElement]

        // 1 — selection exists, then press: highlighted with the selection's rects, cleared, off.
        const firstRect = first.getBoundingClientRect()
        selectSpan(first)
        await fireEvent.click(hlBtn)
        await expect(pressedOf(hlBtn)).toBe('false')
        await expect(window.getSelection()?.isCollapsed).toBe(true)
        await waitFor(() => {
            expect(rects().length).toBe(1)
            const r = rects()[0]!.getBoundingClientRect()
            expect(Math.abs(r.left - firstRect.left)).toBeLessThan(3)
            expect(Math.abs(r.width - firstRect.width)).toBeLessThan(3)
        })
        await waitFor(
            () =>
                expect(sidecarPuts.at(-1)?.pages[0]?.highlights?.[0]?.text).toBe(
                    first.textContent,
                ),
            { timeout: 3000 },
        )

        // 2 — nothing selected: the press ARMS…
        window.getSelection()?.removeAllRanges()
        await fireEvent.click(hlBtn)
        await expect(pressedOf(hlBtn)).toBe('true')
        // …a click on bare paper (no selection, no highlight under it) leaves it armed…
        const scrollEl = scrollElOf(canvasElement)!
        const pageRect = canvasElement
            .querySelector('[data-pdf-page="0"]')!
            .getBoundingClientRect()
        scrollEl.dispatchEvent(
            new PointerEvent('pointerup', {
                bubbles: true,
                clientX: pageRect.left + pageRect.width / 2,
                clientY: pageRect.top + pageRect.height * 0.8,
            }),
        )
        await expect(pressedOf(hlBtn)).toBe('true')
        // …then select + pointerup highlights and the button turns itself off.
        const secondRect = second.getBoundingClientRect()
        selectSpan(second)
        scrollEl.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
        await waitFor(() => expect(rects().length).toBe(2))
        await waitFor(() => expect(pressedOf(hlBtn)).toBe('false'))
        const painted = rects()
            .map(el => el.getBoundingClientRect())
            .find(r => Math.abs(r.top - secondRect.top) < 20)
        await expect(painted).toBeTruthy()
        await expect(Math.abs(painted!.left - secondRect.left)).toBeLessThan(3)

        // Pressing while armed disarms, without touching the doc.
        await fireEvent.click(hlBtn)
        await expect(pressedOf(hlBtn)).toBe('true')
        await fireEvent.click(hlBtn)
        await expect(pressedOf(hlBtn)).toBe('false')
        await expect(rects().length).toBe(2)

        // 3 — DRAW is the draw mode: on shows the live ink canvas and the ink toolbar.
        const inDraw = () => canvas.queryByLabelText('Undo') !== null
        await fireEvent.click(hlBtn) // arm first, so DRAW has something to disarm
        await expect(pressedOf(hlBtn)).toBe('true')
        await fireEvent.click(drawBtn)
        await expect(pressedOf(drawBtn)).toBe('true')
        await expect(pressedOf(hlBtn)).toBe('false')
        await waitFor(() => expect(inDraw()).toBe(true), { timeout: 3000 })
        // Arming highlight exits draw.
        await fireEvent.click(hlBtn)
        await expect(pressedOf(hlBtn)).toBe('true')
        await expect(pressedOf(drawBtn)).toBe('false')
        await waitFor(() => expect(inDraw()).toBe(false))
        // DRAW off again from its own button.
        await fireEvent.click(drawBtn)
        await expect(pressedOf(drawBtn)).toBe('true')
        await fireEvent.click(drawBtn)
        await expect(pressedOf(drawBtn)).toBe('false')
        await waitFor(() => expect(inDraw()).toBe(false))
        // …and the keybinding still drives the same state the button shows.
        const root = canvasElement.querySelector(
            `.${styles['preview-app']}`,
        ) as HTMLElement
        await expect(toggleDrawKey(root)).toBe(false)
        await waitFor(() => expect(pressedOf(drawBtn)).toBe('true'))
    },
}

/** The `highlight-text` key (Mod+Shift+H) is the HIGHLIGHT button pressed from the keyboard: with
 *  text selected it highlights that text and the button stays off; with nothing selected it arms
 *  the button, and pressed again it cancels. The button's tooltip names the key. Try it: select a
 *  line on the page and press Cmd+Shift+H. */
export const PdfHighlightKey: Story = {
    render: () => {
        sidecarPuts = []
        setTransport(recordingTransport({}))
        return (
            <div style={{ height: '100vh', width: '900px' }}>
                <PreviewView
                    path={ANNOT_PDF_PATH}
                    tagNames={NO_TAGS}
                    pdfLoad={annotatedLoad}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(
            () => {
                const spans = canvasElement.querySelectorAll<HTMLElement>(
                    '[data-pdf-page="0"] span',
                )
                expect(spans.length).toBeGreaterThanOrEqual(1)
                expect(spans[0]!.getBoundingClientRect().width).toBeGreaterThan(0)
            },
            { timeout: 5000 },
        )
        const hlBtn = canvas.getByLabelText('highlight') as HTMLButtonElement
        await waitFor(() => expect(hlBtn.disabled).toBe(false))
        await expect(hlBtn.getAttribute('data-tooltip-keybinding')).toBe('highlight-text')
        const root = canvasElement.querySelector(
            `.${styles['preview-app']}`,
        ) as HTMLElement
        const rects = () =>
            canvasElement.querySelectorAll('[data-testid="highlight-rect"]').length

        // Nothing selected: the key arms the button, and again cancels it.
        window.getSelection()?.removeAllRanges()
        await expect(highlightKey(root)).toBe(false)
        await expect(pressedOf(hlBtn)).toBe('true')
        await expect(highlightKey(root)).toBe(false)
        await expect(pressedOf(hlBtn)).toBe('false')
        await expect(rects()).toBe(0)

        // A selection on the page: the key highlights it at once and the button stays off.
        const first = canvasElement.querySelector<HTMLElement>('[data-pdf-page="0"] span')!
        selectSpan(first)
        await expect(highlightKey(root)).toBe(false)
        await waitFor(() => expect(rects()).toBe(1))
        await expect(pressedOf(hlBtn)).toBe('false')
        await waitFor(
            () =>
                expect(sidecarPuts.at(-1)?.pages[0]?.highlights?.[0]?.text).toBe(
                    first.textContent,
                ),
            { timeout: 3000 },
        )
    },
}

/** Highlight COLOURS, through PreviewView's own wiring: with text selected, right-clicking
 *  HIGHLIGHT opens its colour menu and picking green highlights the selection green at once
 *  (painted green, stored as green); highlight keeps green, so the next HIGHLIGHT press on another
 *  line is green too; re-highlighting the first line in pink replaces its green. */
export const PdfHighlightColors: Story = {
    render: () => {
        setHighlightColor('hl')
        return PdfHighlightOneShot.render!({} as never, {} as never)
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(
            () => {
                const spans = canvasElement.querySelectorAll<HTMLElement>(
                    '[data-pdf-page="0"] span',
                )
                expect(spans.length).toBeGreaterThanOrEqual(2)
                expect(spans[1]!.getBoundingClientRect().width).toBeGreaterThan(0)
            },
            { timeout: 5000 },
        )
        const hlBtn = canvas.getByLabelText('highlight') as HTMLButtonElement
        await waitFor(() => expect(hlBtn.disabled).toBe(false))
        const rects = () =>
            Array.from(
                canvasElement.querySelectorAll<HTMLElement>('[data-testid="highlight-rect"]'),
            )
        const [first, second] = Array.from(
            canvasElement.querySelectorAll<HTMLElement>('[data-pdf-page="0"] span'),
        ) as [HTMLElement, HTMLElement]
        const green = 'rgb(140, 233, 154)'
        const pick = async (name: string) => {
            const r = hlBtn.getBoundingClientRect()
            await fireEvent.contextMenu(hlBtn, { clientX: r.left + 4, clientY: r.bottom })
            const row = await waitFor(() => {
                const el = Array.from(
                    document.querySelectorAll<HTMLElement>('.bismuth-popover-row'),
                ).find(x => x.textContent?.includes(name))
                if (!el) throw new Error(`no ${name} row`)
                return el
            })
            await fireEvent.mouseDown(row)
            await fireEvent.click(row)
        }

        selectSpan(first)
        await pick('green')
        await waitFor(() => expect(rects().length).toBe(1))
        await expect(getComputedStyle(rects()[0]!).backgroundColor).toBe(green)
        await expect(pressedOf(hlBtn)).toBe('false')
        await waitFor(
            () => expect(sidecarPuts.at(-1)?.pages[0]?.highlights?.[0]?.c).toBe('#8CE99A'),
            { timeout: 3000 },
        )
        await expect(hlBtn.getAttribute('data-tooltip')).toContain('green')

        selectSpan(second)
        await fireEvent.click(hlBtn)
        await waitFor(() => expect(rects().length).toBe(2))
        for (const r of rects()) await expect(getComputedStyle(r).backgroundColor).toBe(green)

        // Re-highlighting the first line in pink replaces its green rather than stacking on it.
        selectSpan(first)
        await pick('pink')
        await waitFor(() =>
            expect(rects().map(r => getComputedStyle(r).backgroundColor).sort()).toEqual(
                [green, 'rgb(247, 131, 172)'].sort(),
            ),
        )
    },
}

/** Selects characters `start`..`end` of `span`'s text — a drag-select that starts or ends
 *  mid-line. */
function selectSpanPart(span: HTMLElement, start: number, end: number) {
    const text = span.firstChild as Text
    const range = document.createRange()
    range.setStart(text, start)
    range.setEnd(text, end)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)
}

/** Waits for page 1's text layer, highlights the first half of its first line through the bar's
 *  HIGHLIGHT button, and hands back what the extend stories need. */
async function highlightFirstHalf(canvasElement: HTMLElement) {
    const canvas = within(canvasElement)
    await waitFor(
        () => {
            const span = canvasElement.querySelector<HTMLElement>('[data-pdf-page="0"] span')
            expect(span).toBeTruthy()
            expect(span!.getBoundingClientRect().width).toBeGreaterThan(0)
        },
        { timeout: 5000 },
    )
    const hlBtn = canvas.getByLabelText('highlight') as HTMLButtonElement
    await waitFor(() => expect(hlBtn.disabled).toBe(false))
    const line = canvasElement.querySelector<HTMLElement>('[data-pdf-page="0"] span')!
    const len = (line.firstChild as Text).length
    const rects = () =>
        Array.from(
            canvasElement.querySelectorAll<HTMLElement>('[data-testid="highlight-rect"]'),
        )
    selectSpanPart(line, 0, Math.ceil(len / 2))
    await fireEvent.click(hlBtn)
    await waitFor(() => expect(rects().length).toBe(1))
    return { hlBtn, line, len, rects }
}

/** Highlighting a selection that overlaps an existing highlight EXTENDS it, through PreviewView's
 *  own wiring: half a line highlighted, then a selection from mid-highlight to the line's end plus
 *  HIGHLIGHT leaves ONE highlight, painted as one mark over the whole line, saved with the whole
 *  line's text — never a second translucent mark stacked on the shared words. */
export const PdfHighlightExtendsExisting: Story = {
    render: PdfHighlightOneShot.render,
    play: async ({ canvasElement }) => {
        const { hlBtn, line, len, rects } = await highlightFirstHalf(canvasElement)
        selectSpanPart(line, Math.floor(len / 4), len)
        await fireEvent.click(hlBtn)
        const lineRect = line.getBoundingClientRect()
        await waitFor(() => {
            expect(rects().length, 'one mark, not two stacked').toBe(1)
            const r = rects()[0]!.getBoundingClientRect()
            expect(Math.abs(r.left - lineRect.left)).toBeLessThan(3)
            expect(Math.abs(r.width - lineRect.width)).toBeLessThan(3)
        })
        await waitFor(
            () => {
                const saved = sidecarPuts.at(-1)?.pages[0]?.highlights ?? []
                expect(saved.length).toBe(1)
                expect(saved[0]!.text).toBe(line.textContent)
            },
            { timeout: 3000 },
        )
    },
}

/** For trying the extend by hand: a real PDF preview that opens with the first half of page 1's
 *  first line highlighted. Select from inside that highlight to the end of the line (or across
 *  both lines) and press HIGHLIGHT — the existing mark grows instead of a darker second one
 *  landing on top. */
export const PdfHighlightTryExtending: Story = {
    render: PdfHighlightOneShot.render,
    play: async ({ canvasElement }) => {
        await highlightFirstHalf(canvasElement)
        window.getSelection()?.removeAllRanges()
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

/** A highlight is removed without arming anything: the pointer over it turns into an X, a click
 *  removes the highlight, and the toast's `undo` puts it back. Click the yellow half line to try it. */
export const PdfHighlightClickRemoves: Story = {
    name: 'PDF highlight click removes',
    render: () => (
        <>
            {PdfHighlightOneShot.render!({} as never, {} as never)}
            <ToastHost />
        </>
    ),
    play: async ({ canvasElement }) => {
        const { rects } = await highlightFirstHalf(canvasElement)
        window.getSelection()?.removeAllRanges()
        hoverOver(rects()[0]!)
        await waitFor(() => expect(cursorIsX()).toBe(true))
        clickOn(rects()[0]!)
        await waitFor(() => expect(rects().length).toBe(0))
        await userEvent.click(await undoButton())
        await waitFor(() => expect(rects().length).toBe(1))
    },
}

/** Undo/redo for a highlight removal reaches OUTSIDE draw mode (final review — before this fix,
 *  `store.undo`/`redo` were bound only inside PageInk's own draw-mode keydown, so a highlight
 *  deleted by a plain click in highlight mode had NO way back short of entering draw mode — and
 *  even THAT stopped working the moment draw mode exited again, because PageInk reset the shared
 *  undo stack on every exit). Proves both halves: Mod+Z on the preview root restores a highlight
 *  removed by a highlight-mode click, and an entire draw-mode enter/exit cycle in between does not
 *  wipe the history that undo needs. */
export const PdfHighlightUndoOutsideDrawMode: Story = {
    render: () => {
        sidecarPuts = []
        setTransport(
            recordingTransport({
                [ANNOT_SIDECAR]: serializeDoc(annotatedDoc()),
            }),
        )
        return (
            <div style={{ height: '100vh', width: '900px' }}>
                <PreviewView
                    path={ANNOT_PDF_PATH}
                    tagNames={NO_TAGS}
                    pdfLoad={annotatedLoad}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const root = canvasElement.querySelector(
            `.${styles['preview-app']}`,
        ) as HTMLElement
        const rectCount = () =>
            canvasElement.querySelectorAll('[data-testid="highlight-rect"]')
                .length

        // The pre-seeded highlight (annotatedDoc's `hl-seed`) is painted before anything happens.
        // Waiting on COUNT alone is not enough: the rect element exists (and count===1) the moment
        // `painted()` first computes, but at a real, nonzero SIZE only once PdfPages has actually
        // measured the page it sits on — check the geometry, not just the element's presence.
        await waitFor(
            () => {
                const el = canvasElement.querySelector<HTMLElement>(
                    '[data-testid="highlight-rect"]',
                )
                expect(el).not.toBeNull()
                expect(el!.getBoundingClientRect().width).toBeGreaterThan(0)
            },
            { timeout: 5000 },
        )

        // Arm HIGHLIGHT (nothing is selected, so the press arms), then click the painted rect to
        // remove it — the same one-click deletion HighlightLayer.tsx's `handleClick` performs (a
        // click landing on a highlight with a collapsed selection removes it).
        const hlBtn = canvas.getByLabelText(
            'highlight',
        ) as HTMLButtonElement
        await waitFor(() => expect(hlBtn.disabled).toBe(false))
        await fireEvent.click(hlBtn)
        await expect(pressedOf(hlBtn)).toBe('true')

        const rect = canvasElement.querySelector(
            '[data-testid="highlight-rect"]',
        ) as HTMLElement
        const r = rect.getBoundingClientRect()
        await expect(r.width).toBeGreaterThan(0)
        await expect(r.height).toBeGreaterThan(0)
        const scrollEl = scrollElOf(canvasElement)
        await expect(scrollEl).not.toBeNull()
        // A collapsed selection (or none) is what routes the pointerup to `handleClick` rather
        // than `handleSelection` — force it explicitly rather than relying on nothing having
        // selected text yet.
        window.getSelection()?.removeAllRanges()
        scrollEl!.dispatchEvent(
            new PointerEvent('pointerup', {
                bubbles: true,
                clientX: r.left + r.width / 2,
                clientY: r.top + r.height / 2,
            }),
        )
        await waitFor(() => expect(rectCount()).toBe(0), { timeout: 5000 })
        // One-shot: removing a highlight is the edit that disarms, same as creating one.
        await waitFor(() => expect(pressedOf(hlBtn)).toBe('false'))
        await waitFor(
            () =>
                expect(sidecarPuts.at(-1)?.pages[0]?.highlights ?? []).toEqual(
                    [],
                ),
            { timeout: 3000 },
        )

        // A full draw-mode enter/exit cycle in between must not wipe the undo entry the removal
        // just pushed (PageInk.tsx no longer resets shared history on exit — only a path change
        // does, in createAnnotationStore.ts). PageInk's own ink Toolbar (Undo/Redo buttons) is
        // gated purely on `active()` with no exception for pre-existing strokes — unlike the
        // ink-canvas-live element, which this fixture's seeded MARGIN STROKE keeps mounted on
        // page 0 even outside draw mode (PageInk.tsx's `hasInkOn` exception) — so the Toolbar is
        // the fixture-independent signal of draw mode's own on/off state here.
        await expect(toggleDrawKey(root)).toBe(false) // enter draw mode
        await waitFor(() => expect(canvas.queryByLabelText('Undo')).not.toBeNull(), {
            timeout: 3000,
        })
        await expect(toggleDrawKey(root)).toBe(false) // exit draw mode
        await waitFor(() => expect(canvas.queryByLabelText('Undo')).toBeNull())

        // Mod+Z on the preview root — NOT inside draw mode — brings the highlight back.
        await expect(undoKey(root)).toBe(false)
        await waitFor(() => expect(rectCount()).toBe(1), { timeout: 5000 })
        await waitFor(
            () =>
                expect(sidecarPuts.at(-1)?.pages[0]?.highlights?.[0]?.id).toBe(
                    'hl-seed',
                ),
            { timeout: 3000 },
        )

        // And Mod+Shift+Z redoes the removal, proving the same outside-draw-mode path both ways.
        await expect(redoKey(root)).toBe(false)
        await waitFor(() => expect(rectCount()).toBe(0), { timeout: 5000 })
    },
}

/** One `ch` of `el`'s own font, in px. */
function chPx(el: HTMLElement): number {
    const probe = document.createElement('span')
    probe.textContent = '0'
    probe.style.cssText = 'position:absolute;visibility:hidden;white-space:pre'
    el.appendChild(probe)
    const w = probe.getBoundingClientRect().width
    probe.remove()
    return w
}

/** The PDF bar (preview/PreviewBar) at narrow panes, WITH the desktop app's native actions
 *  (`showNativeActions`). ONE ROW, ALWAYS: the bar is the only `[data-viewbar]` in the pane, 36px
 *  tall, and every painted control lies whole inside it, on one centre line, with no overlap. Only
 *  the FIT rule sheds controls (an element drops only when it does not fit; the rest sit behind
 *  `More controls`) — −, % and + plus the file actions first — while FIT, highlight draw scratch and bookmarks stay at every width tested.
 *  The gaps between controls are only the bar's two spacing tokens, and the filename keeps ≥ 6ch,
 *  ellipsized. The error state below shows its single action centred under the message. */
export const PdfViewBarNarrow: Story = {
    render: () => {
        setTransport(fakeTransport({}))
        return (
            <div
                style={{
                    display: 'flex',
                    'flex-direction': 'column',
                    gap: '12px',
                }}
            >
                <For each={[720, 380, 320]}>
                    {w => (
                        <div style={{ width: `${w}px`, height: '270px' }} data-testid={`narrow-${w}`}>
                            <PreviewView
                                path="docs/quarterly-reading-notes.pdf"
                                tagNames={NO_TAGS}
                                showNativeActions
                            />
                        </div>
                    )}
                </For>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const check = async (frame: HTMLElement, w: number) => {
            await waitFor(() => expect(bookmarksBtn(frame)).toBeInTheDocument())
            const bars = frame.querySelectorAll('[data-viewbar]')
            expect(bars.length, `${w}px: one bar, no second row`).toBe(1)
            const bar = bars[0] as HTMLElement
            // The fit rule measures after layout (a ResizeObserver): wait until the bar has settled
            // into the state its width calls for before measuring anything.
            await waitFor(() =>
                expect(
                    bar.querySelector('[data-testid="pdf-zoom-steps"]')!.hasAttribute('data-bar-hidden'),
                    `${w}px: fit settled`,
                ).toBe(w <= 520),
            )
            const b = bar.getBoundingClientRect()
            expect(b.width).toBeCloseTo(w, 0)
            expect(b.height, `${w}px: bar height`).toBeCloseTo(36, 0)

            const p = probeBar(bar)
            expect(
                p.strayGaps,
                `${w}px: box gaps ${JSON.stringify(p.gaps)}`,
            ).toEqual([])
            expect(p.outside, `${w}px: controls outside the bar`).toEqual([])
            expect(p.overlaps, `${w}px: overlapping controls`).toEqual([])
            expect(p.maxCentreOffset, `${w}px: one centre line`).toBeLessThanOrEqual(1)
            expect(p.frames, `${w}px: accent frames at rest`).toBe(0)

            // The filename: ellipsizing, at least 6ch of it visible.
            const title = bar.querySelector('[data-testid="crumb-title"]') as HTMLElement
            const tr = title.getBoundingClientRect()
            const ch = chPx(title)
            expect(
                tr.width,
                `${w}px: filename shows ${(tr.width / ch).toFixed(1)}ch, want ≥ 6`,
            ).toBeGreaterThanOrEqual(6 * ch)
            expect(getComputedStyle(title).textOverflow).toBe('ellipsis')

            // The FIT rule, not fixed breakpoints: an element drops only when it does not fit beside
            // the filename's 7ch, cumulatively level 4 (zoom steps, file actions) first. Measured in
            // this story (the PDF here never loads, so there is no page readout to drop): the full
            // trail, the view icons included, fits at 720px; level 4 is hidden at 520px and
            // below, and the switch (level 3) at 380px. A hidden element is behind [≡].
            const level4Hidden = w <= 520
            const hidden = (el: Element) => el.hasAttribute('data-bar-hidden')
            const steps = bar.querySelector('[data-testid="pdf-zoom-steps"]') as HTMLElement
            expect(hidden(steps), `${w}px: zoom steps hidden`).toBe(level4Hidden)
            expect(getComputedStyle(steps).display === 'none', `${w}px: zoom steps display`).toBe(
                level4Hidden,
            )
            for (const label of ['Open in default app', 'Reveal in file manager']) {
                const btn = within(bar).getByLabelText(label)
                expect(btn.getClientRects().length === 0, `${w}px: ${label} dropped`).toBe(
                    level4Hidden,
                )
            }
            expect(
                !!bar.querySelector('[data-bar-overflow]'),
                `${w}px: [≡] present exactly when something dropped`,
            ).toBe(level4Hidden)
            for (const label of ['Fit width', 'highlight', 'Draw', 'Scratch paper', 'bookmarks']) {
                expect(
                    within(bar).getByLabelText(label).getClientRects().length,
                    `${w}px: ${label} visible`,
                ).toBeGreaterThan(0)
            }

            // Daylight between the filename and the first control after it.
            const first = Math.min(
                ...barItems(bar).map(el => el.getBoundingClientRect().left),
            )
            expect(first - tr.right, `${w}px: gap after the filename`).toBeGreaterThanOrEqual(8)
        }

        const frames = Object.fromEntries(
            [720, 380, 320].map(w => [
                w,
                canvasElement.querySelector(`[data-testid="narrow-${w}"]`) as HTMLElement,
            ]),
        )
        await check(frames[720]!, 720)
        await check(frames[380]!, 380)
        await check(frames[320]!, 320)

        // Resizing both ways keeps one row and re-applies the ladder (900 wide, back to 380).
        const f = frames[380]!
        f.style.width = '900px'
        await waitFor(() =>
            expect(
                getComputedStyle(f.querySelector('[data-testid="pdf-zoom-steps"]')!).display,
            ).not.toBe('none'),
        )
        await check(f, 900)
        f.style.width = '380px'
        await waitFor(() =>
            expect(
                getComputedStyle(f.querySelector('[data-testid="pdf-zoom-steps"]')!).display,
            ).toBe('none'),
        )
        await check(f, 380)

        // The load-failure state under the bar: ONE "open in default app", centred under the
        // message.
        for (const w of [720, 320]) {
            const frame = frames[w]!
            const actions = Array.from(
                frame.querySelectorAll<HTMLElement>(`.${styles['preview-body']} button`),
            ).filter(x => x.textContent?.includes('open in default app'))
            expect(actions.length, `${w}px: error actions`).toBe(1)
            const msg = frame.querySelector(
                '[data-testid="ui-empty"]',
            ) as HTMLElement
            const mr = msg.getBoundingClientRect()
            const ar = actions[0]!.getBoundingClientRect()
            expect(ar.top, `${w}px: action under the message`).toBeGreaterThanOrEqual(mr.bottom)
            expect(
                Math.abs((ar.left + ar.right) / 2 - (mr.left + mr.right) / 2),
            ).toBeLessThanOrEqual(1)
        }
        // Each PreviewView focuses its root on mount, which scrolls the story frame to the last
        // pane — put the view back at the top so the shot shows all three bars.
        window.scrollTo(0, 0)
    },
}

/** The full-width PDF bar, loaded, as it ships: `N/M` by the name, then draw
 *  scratch · highlight · bookmarks · dark · `‹ 100% › fit` · transcribe · open / reveal · display,
 *  one distance between them all. At rest on a fresh PDF at 100% the bar paints
 *  NO accent frame (FIT is a one-shot, never selected); SCRATCH on paints exactly one. Then the
 *  readout: scrolling to page 3 reads `3/4`, and typing 2 + Enter scrolls back to page 2. */
export const PdfViewBarLayout: Story = {
    render: () => {
        sidecarPuts = []
        setTransport(recordingTransport({}))
        return (
            <div style={{ height: '100vh', width: '1100px' }}>
                <PreviewView
                    path={ANNOT_PDF_PATH}
                    tagNames={NO_TAGS}
                    pdfLoad={annotatedLoad}
                    showNativeActions
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const bar = canvasElement.querySelector('[data-viewbar]') as HTMLElement
        const readoutBtn = () =>
            canvasElement.querySelector(
                '[data-testid="page-readout"] button',
            ) as HTMLButtonElement | null
        await waitFor(() => expect(readoutBtn()?.textContent).toBe('1/4'), {
            timeout: 5000,
        })
        const drawBtn = canvas.getByLabelText('Draw') as HTMLButtonElement
        await waitFor(() => expect(drawBtn.disabled).toBe(false))

        // Boxes touch within a group and stand --sp-4 apart between groups, one annotate gap (draw/scratch), one glyph size, one icon box, zero frames at rest.
        const rest = probeBar(bar)
        expect(rest.strayGaps, `box gaps ${JSON.stringify(rest.gaps)}`).toEqual([])
        expect(rest.annotateGaps, `annotate within-group gaps in ${JSON.stringify(rest.gaps)}`).toBe(1)
        expect(rest.glyphSizes).toEqual(['12x12'])
        expect(rest.iconHeights, 'icon-only heights').toHaveLength(1)
        expect(rest.iconWidths.normal.length, 'normal icon widths').toBeLessThanOrEqual(1)
        expect(rest.iconWidths.toggle.length, 'toggle icon widths').toBeLessThanOrEqual(1)
        expect(rest.outside).toEqual([])
        expect(rest.frames, 'accent frames at rest').toBe(0)
        const fitBtn = canvas.getByLabelText('Fit width') as HTMLButtonElement
        await expect(pressedOf(fitBtn)).toBeNull() // a one-shot, never a toggle

        // Order: readout, this mode's own tools, marks, how the page looks, the file, display.
        const order = [
            readoutBtn()!,
            drawBtn,
            canvas.getByLabelText('Scratch paper'),
            canvas.getByLabelText('highlight'),
            bookmarksBtn(canvasElement),
            canvas.getByLabelText('dark pages'),
            canvas.getByLabelText('Zoom out'),
            canvas.getByLabelText('Zoom in'),
            fitBtn,
            canvas.getByLabelText('transcribe all'),
            canvas.getByLabelText('Open in default app'),
            canvas.getByLabelText('Reveal in file manager'),
            canvas.getByLabelText('display'),
        ].map(el => el.getBoundingClientRect())
        for (let i = 1; i < order.length; i++) {
            expect(order[i]!.left, `control ${i} after control ${i - 1}`).toBeGreaterThanOrEqual(
                order[i - 1]!.right,
            )
        }

        // Rest: no frame and full-contrast muted ink (not a disabled-looking dim).
        const restCs = getComputedStyle(drawBtn)
        expect(restCs.opacity).toBe('1')
        expect(rest.frames, 'accent frames at rest').toBe(0)

        // SCRATCH on: still zero accent frames (the button family draws none for a selected
        // state), one control now selected, and nothing moves.
        const scratchBtn = canvas.getByLabelText('Scratch paper') as HTMLButtonElement
        await fireEvent.click(scratchBtn)
        await waitFor(() => expect(pressedOf(scratchBtn)).toBe('true'))
        const on = probeBar(bar)
        expect(on.frames, 'accent frames, scratch on').toBe(0)
        expect(on.selectedCount, 'scratch on').toBe(1)
        expect(on.gaps).toEqual(rest.gaps)
        // put the fixture back (the store wrote a margin; turn it off again)
        await fireEvent.click(scratchBtn)
        await waitFor(() => expect(pressedOf(scratchBtn)).toBe('false'))

        // Readout: scroll to page 3 → 3/4.
        const scrollEl = scrollElOf(canvasElement)!
        await waitFor(() =>
            expect(scrollEl.scrollHeight).toBeGreaterThan(scrollEl.clientHeight + 200),
        )
        const page2 = await revealRow(canvasElement, 2)
        scrollEl.scrollTop = page2.offsetTop
        await fireEvent.scroll(scrollEl)
        await waitFor(() => expect(readoutBtn()?.textContent).toBe('3/4'))
        // Click → input; 2 + Enter → page index 1 at the top, readout follows (onCurrentPage → 1).
        await fireEvent.click(readoutBtn()!)
        const input = (await canvas.findByLabelText('Go to page (1–4)')) as HTMLInputElement
        await expect(input.value).toBe('3')
        input.value = '2'
        await fireEvent.keyDown(input, { key: 'Enter' })
        const page1 = await revealRow(canvasElement, 1)
        // The jump lands `pad` px above the page's own top (the page-frame gutter, PdfPages'
        // resolved `--sp-6`), not flush at its offsetTop.
        const pad = parseFloat(
            getComputedStyle(scrollEl).getPropertyValue('--sp-6'),
        )
        await expect(pad).toBeGreaterThan(0)
        await waitFor(() =>
            expect(scrollEl.scrollTop).toBeCloseTo(page1.offsetTop - pad, 0),
        )
        await waitFor(() => expect(readoutBtn()?.textContent).toBe('2/4'))
        // PageReadout re-focuses its own button after a commit (see PageReadout.tsx's `refocus`)
        // so the input can unmount without dropping focus out of the preview — but that leaves a
        // `:focus-visible` ring on `2/4` in this story's final shot, which reads as a painted
        // rest-state frame rather than the transient focus outline it actually is. Blur it so the
        // shot shows the bar's true idle state.
        await waitFor(() => expect(document.activeElement).toBe(readoutBtn()))
        readoutBtn()?.blur()
    },
}

// ── Remount restores the view (Task 3) ──────────────────────────────────────────────────────────
// Proves the actual bug this whole plan exists to fix, at the PreviewView level: a real unmount +
// remount (not just a parent-object churn, PdfSurvivesParentChurn's job above) must come back at
// the SAME zoom, panel state and scroll position instead of resetting to fit-width/closed/top.
// `pdfViewKey` (the Task 3 data seam on PreviewView) opts this story back into `previewViewMemory` —
// without it every `pdfLoad` story is deliberately memory-less (see `pdfMemoryKey`'s own comment),
// so there would be nothing here to restore.
function buildRemountTestPdf(): ArrayBuffer {
    const pdf = new jsPDF({ unit: 'pt', format: 'letter' })
    for (let i = 0; i < 10; i++) {
        if (i > 0) pdf.addPage('letter')
        pdf.setFontSize(32)
        pdf.text(`Page ${i + 1}`, 72, 100)
    }
    return pdf.output('arraybuffer')
}
let remountPdfBytes: ArrayBuffer | undefined
async function remountLoad(): Promise<ArrayBuffer> {
    remountPdfBytes ??= buildRemountTestPdf()
    return remountPdfBytes.slice(0)
}

const REMOUNT_PDF_PATH = 'story/remount-restores.pdf'
const REMOUNT_VIEW_KEY = 'story:remount-restores'

/** Whether `canvas` has any opaque, non-near-white pixel — a rendered glyph, not a blank page. */
function canvasHasInk(canvas: HTMLCanvasElement | null): boolean {
    if (!canvas || !canvas.width || !canvas.height) return false
    const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height)
    for (let i = 0; i < data.length; i += 16) {
        if ((data[i + 3] ?? 0) > 0 && (data[i] ?? 255) < 200) return true
    }
    return false
}

let setRemountMounted: ((v: boolean) => void) | undefined

export const PdfRemountRestoresView: Story = {
    render: () => {
        setTransport(fakeTransport({}))
        clearPreviewView(REMOUNT_VIEW_KEY)
        const [mounted, setMounted] = createSignal(true)
        setRemountMounted = setMounted
        return (
            <div style={{ height: '100vh' }}>
                <Show when={mounted()}>
                    <PreviewView
                        path={REMOUNT_PDF_PATH}
                        tagNames={NO_TAGS}
                        pdfLoad={remountLoad}
                        pdfViewKey={REMOUNT_VIEW_KEY}
                    />
                </Show>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)

        // 1. Wait for inked pages (fit-width, page 0's canvas rasterized).
        await waitFor(
            () => {
                expect(readoutPageCount(canvasElement)).toBe(10)
                expect(
                    canvasHasInk(
                        canvasElement.querySelector('[data-pdf-page="0"] canvas'),
                    ),
                ).toBe(true)
            },
            { timeout: 8000 },
        )
        const scrollEl = scrollElOf(canvasElement)!
        await expect(scrollEl).not.toBeNull()
        await waitFor(
            () =>
                expect(scrollEl.scrollHeight).toBeGreaterThan(
                    scrollEl.clientHeight + 200,
                ),
            { timeout: 5000 },
        )

        // Zoom `+` once (120%) and open the bookmarks panel.
        await zoomInOnceAndLand(canvasElement)
        await fireEvent.click(bookmarksBtn(canvasElement))
        await expect(pressedOf(bookmarksBtn(canvasElement))).toBe('true')

        // Zoom and the panel both reflow the page stack, but PdfPages only learns the new pane
        // width from its ResizeObserver a frame or more later. Recording before that measures a
        // layout about to change, so wait until two consecutive frames agree on both the scroll
        // element's width and page 5's row offset.
        await revealRow(canvasElement, 5)
        const nextFrame = () => new Promise<void>(r => requestAnimationFrame(() => r()))
        const page5Top = () =>
            (canvasElement.querySelector('[data-pdf-page="5"]') as HTMLElement | null)?.offsetTop
        await waitFor(
            async () => {
                const w0 = scrollEl.clientWidth
                const t0 = page5Top()
                await nextFrame()
                const w1 = scrollEl.clientWidth
                const t1 = page5Top()
                await nextFrame()
                expect(t0).toBeDefined()
                expect([w1, t1]).toEqual([w0, t0])
                expect([scrollEl.clientWidth, page5Top()]).toEqual([w1, t1])
            },
            { timeout: 5000 },
        )

        // 2. Scroll to a MID-page offset on page index 5 (1-based "page 6") — not the page's own
        // top, so a restore that merely remembered "page 5" and not the offset within it could
        // still be caught landing at the wrong scrollTop. Opening the bookmarks panel resizes the
        // scroll container (a fixed right-hand column), which the page stack's own ResizeObserver
        // only picks up a frame or two later — retry the scroll against a freshly-read `page5`
        // until the readout actually reflects it, instead of trusting one offset read right after
        // the click.
        const readoutBtn = () =>
            canvasElement.querySelector(
                '[data-testid="page-readout"] button',
            ) as HTMLButtonElement | null
        await waitFor(
            async () => {
                const page5 = canvasElement.querySelector(
                    '[data-pdf-page="5"]',
                ) as HTMLElement
                scrollEl.scrollTop = page5.offsetTop + 60
                await fireEvent.scroll(scrollEl)
                expect(readoutBtn()?.textContent).toBe('6/10')
            },
            { timeout: 5000 },
        )
        const recordedScrollTop = scrollEl.scrollTop
        const recordedZoomLabel = canvas.getByText('120%').textContent
        const recordedPanelOpen = pressedOf(bookmarksBtn(canvasElement))

        // 3. Unmount, wait one frame, remount.
        setRemountMounted!(false)
        await waitFor(() =>
            expect(
                canvasElement.querySelector('[data-pdf-page]'),
            ).toBeNull(),
        )
        await new Promise<void>(r => requestAnimationFrame(() => r()))
        setRemountMounted!(true)

        // 4. Assert, after the first inked page: zoom label text equal, panel present, the page
        // readout shows page 6 of 10, and scrollTop within 2px of the recorded value.
        await waitFor(
            () => {
                expect(readoutPageCount(canvasElement)).toBe(10)
                expect(
                    canvasHasInk(
                        canvasElement.querySelector('[data-pdf-page="5"] canvas') ??
                            canvasElement.querySelector('[data-pdf-page="0"] canvas'),
                    ),
                ).toBe(true)
            },
            { timeout: 8000 },
        )
        const newScrollEl = scrollElOf(canvasElement)!
        await expect(newScrollEl).not.toBeNull()
        await waitFor(() => expect(canvas.getByText('120%').textContent).toBe(recordedZoomLabel))
        await waitFor(() => expect(pressedOf(bookmarksBtn(canvasElement))).toBe(recordedPanelOpen))
        await waitFor(() => expect(readoutBtn()?.textContent).toBe('6/10'))
        await waitFor(() =>
            expect(
                Math.abs(newScrollEl.scrollTop - recordedScrollTop),
            ).toBeLessThanOrEqual(2),
        )
    },
}

const KEEP_PLACE_VIEW_KEY = 'story:PdfPanelAndScratchKeepPlace'

/** Task 1 acceptance, through the REAL PreviewView chrome rather than PdfPages in isolation:
 *  opening/closing the bookmarks panel and toggling scratch on/off both resize the page stack the
 *  way a real user's click does, and each one must leave the line under the middle of the PDF
 *  scroll element exactly where it was — same `annotatedLoad` real-PDF seam `PdfMarginToggleSaves`
 *  uses (so bookmarks/scratch are the actual wired controls, not stand-ins) plus the `pdfViewKey`
 *  memory seam `PdfRemountRestoresView` uses (so the reflow's corrected position, not the raw
 *  drifted pixel one, is what `loadPreviewView` would hand back on a tab return). */
export const PdfPanelAndScratchKeepPlace: Story = {
    render: () => {
        setTransport(fakeTransport({}))
        clearPreviewView(KEEP_PLACE_VIEW_KEY)
        return (
            <div style={{ height: '100vh', width: '900px' }}>
                <PreviewView
                    path={ANNOT_PDF_PATH}
                    tagNames={NO_TAGS}
                    pdfLoad={annotatedLoad}
                    pdfViewKey={KEEP_PLACE_VIEW_KEY}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(
            () => {
                expect(canvasElement.querySelectorAll('[data-pdf-page]').length).toBeGreaterThan(0)
                expect(readoutPageCount(canvasElement)).toBe(4)
            },
            { timeout: 5000 },
        )
        const scrollEl = scrollElOf(canvasElement)!
        await expect(scrollEl).not.toBeNull()
        await waitFor(
            () =>
                expect(scrollEl.scrollHeight).toBeGreaterThan(
                    scrollEl.clientHeight,
                ),
            { timeout: 5000 },
        )
        const pad = parseFloat(
            getComputedStyle(scrollEl).getPropertyValue('--sp-6'),
        )

        // Scroll mid-document (page 2's row), then force the scroll handler to run — a plain
        // property assignment fires no native `scroll` event, and without one landing PdfPages
        // never captures the anchor the reflow effect needs (see scrollIntoPageThree's comment in
        // PdfPages.stories.tsx for the same trap).
        const page2 = await revealRow(canvasElement, 2)
        scrollEl.scrollTop = page2.offsetTop + 40
        await fireEvent.scroll(scrollEl)
        await waitFor(() => expect(scrollEl.scrollTop).toBeGreaterThan(0))

        const boxesOf = () =>
            Array.from(
                canvasElement.querySelectorAll<HTMLElement>('[data-pdf-page]'),
            ).map(el => ({
                top: el.offsetTop,
                left: el.offsetLeft,
                w: el.offsetWidth,
                h: el.offsetHeight,
                marginW: 0,
            }))

        // Rows exist only for the visible window: `boxesOf()[0]` is the first MOUNTED page, so an
        // index from the anchor math is offset by that row's page index.
        const firstRow = () =>
            Number(canvasElement.querySelector('[data-pdf-page]')!.getAttribute('data-pdf-page'))
        const checkKeptPlace = async (action: () => Promise<void> | void) => {
            const before = anchorAt(
                boxesOf(),
                scrollEl.scrollTop,
                scrollEl.clientHeight,
            )
            const beforeIndex = before.index + firstRow()
            const wBefore = boxesOf()[0]!.w
            await action()
            await waitFor(() => expect(boxesOf()[0]!.w).not.toBe(wBefore), {
                timeout: 5000,
            })
            await waitFor(() => {
                const after = anchorAt(
                    boxesOf(),
                    scrollEl.scrollTop,
                    scrollEl.clientHeight,
                )
                expect(after.index + firstRow()).toBe(beforeIndex)
                expect(after.yFraction).toBeCloseTo(before.yFraction, 2)
                // `boxesOf()` reads INTEGER `offsetTop`/`offsetHeight` (PreviewView exposes no
                // onLayout seam to read the true float boxes through, unlike the PdfPages-only
                // reflow stories) — close to `positionAt`'s live float geometry to within a
                // fraction of a pixel, not exactly, so this compares at the anchor check's
                // rounding tolerance above (toBeCloseTo(_, 2), i.e. within 0.005), not float
                // precision.
                const expected = positionAt(boxesOf(), scrollEl.scrollTop, pad)
                const remembered =
                    loadPreviewView(KEEP_PLACE_VIEW_KEY)?.position
                expect(remembered).toBeDefined()
                expect(remembered!.index).toBe(expected.index + firstRow())
                expect(remembered!.yFraction).toBeCloseTo(expected.yFraction, 2)
            })
        }

        const bookmarks = bookmarksBtn(canvasElement)
        await waitFor(() => expect(bookmarks.disabled).toBe(false))
        await checkKeptPlace(async () => {
            await fireEvent.click(bookmarks)
            await waitFor(() => expect(pressedOf(bookmarks)).toBe('true'))
        })
        await checkKeptPlace(async () => {
            await fireEvent.click(bookmarks)
            await waitFor(() => expect(pressedOf(bookmarks)).toBe('false'))
        })

        const scratch = canvas.getByLabelText('Scratch paper') as HTMLButtonElement
        await waitFor(() => expect(scratch.disabled).toBe(false))
        await checkKeptPlace(async () => {
            await fireEvent.click(scratch)
            await waitFor(() => expect(pressedOf(scratch)).toBe('true'))
        })
        await checkKeptPlace(async () => {
            await fireEvent.click(scratch)
            await waitFor(() => expect(pressedOf(scratch)).toBe('false'))
        })
    },
}

// ── Leave a PDF and come back ───────────────────────────────────────────────────────────────────
// The user's report: "when i leave a pdf and come back, all the highlights are gone and i need to
// reopen everything". Leaving a PDF tab for a note unmounts PreviewView; coming back remounts it
// from PdfPages' session doc cache, which used to never report its page layout again — so every
// highlight (and ink stroke, and scratch note) stayed unpainted over a fully painted PDF.
//
// This story is the real round trip, through the real wiring: `[ pdf ]` / `[ note ]` mount and
// unmount PreviewView exactly the way a tab switch does, `pdfCacheKey` puts it on the cache path a
// returning tab takes, and the fake transport keeps every sidecar write in memory, so a highlight
// made here is really saved and really read back on return. Try it by hand: select text, press the
// highlight button, switch to the note, switch back. The play() below does the same once.
const RETURN_PDF_PATH = 'docs/leave-and-return.pdf'
const RETURN_CACHE_KEY = 'story:leave-and-return'

let setReturnTab: ((t: 'pdf' | 'note') => void) | undefined

export const PdfLeaveAndReturnKeepsHighlights: Story = {
    render: () => {
        setTransport(fakeTransport({}))
        const [tab, setTab] = createSignal<'pdf' | 'note'>('pdf')
        setReturnTab = setTab
        return (
            <div
                style={{
                    height: '100vh',
                    display: 'flex',
                    'flex-direction': 'column',
                }}
            >
                <div style={{ display: 'flex', gap: '8px', padding: '8px' }}>
                    <TextButton
                        variant={tab() === 'pdf' ? 'selected' : 'unselected'}
                        data-testid="return-tab-pdf"
                        onClick={() => setTab('pdf')}
                    >
                        pdf
                    </TextButton>
                    <TextButton
                        variant={tab() === 'note' ? 'selected' : 'unselected'}
                        data-testid="return-tab-note"
                        onClick={() => setTab('note')}
                    >
                        note
                    </TextButton>
                </div>
                <div style={{ flex: '1', 'min-height': '0' }}>
                    <Show
                        when={tab() === 'pdf'}
                        fallback={
                            <div style={{ padding: '16px' }} data-testid="return-note">
                                <Text tone="muted">
                                    a note // the pdf is unmounted while this is open
                                </Text>
                            </div>
                        }
                    >
                        <PreviewView
                            path={RETURN_PDF_PATH}
                            tagNames={NO_TAGS}
                            pdfLoad={annotatedLoad}
                            pdfCacheKey={RETURN_CACHE_KEY}
                        />
                    </Show>
                </div>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const rects = () =>
            canvasElement.querySelectorAll('[data-testid="highlight-rect"]').length
        const firstSpan = () =>
            canvasElement.querySelector<HTMLElement>('[data-pdf-page="0"] span')

        await waitFor(
            () => expect(firstSpan()?.getBoundingClientRect().width ?? 0).toBeGreaterThan(0),
            { timeout: 8000 },
        )
        const hlBtn = canvas.getByLabelText('highlight') as HTMLButtonElement
        await waitFor(() => expect(hlBtn.disabled).toBe(false))

        // Highlight the first line, the way a person does: select, then press.
        selectSpan(firstSpan()!)
        await fireEvent.click(hlBtn)
        await waitFor(() => expect(rects()).toBe(1))

        // Leave for the note: the PDF really unmounts.
        setReturnTab!('note')
        await waitFor(() => {
            expect(canvasElement.querySelector('[data-testid="return-note"]')).not.toBeNull()
            expect(canvasElement.querySelectorAll('[data-pdf-page]').length).toBe(0)
        })

        // Come back: the cached remount must paint the saved highlight again, on the live span.
        setReturnTab!('pdf')
        await waitFor(
            () => {
                expect(rects()).toBe(1)
                const r = canvasElement
                    .querySelector<HTMLElement>('[data-testid="highlight-rect"]')!
                    .getBoundingClientRect()
                const sr = firstSpan()!.getBoundingClientRect()
                expect(Math.abs(r.left - sr.left)).toBeLessThan(3)
                expect(Math.abs(r.width - sr.width)).toBeLessThan(3)
            },
            { timeout: 5000 },
        )
    },
}

const EDGES_VIEW_KEY = 'story:pdf-panel-edges'

/** Scratch on and the bookmarks column open, each with the sidebar's grab strip on its line: one
 *  on every visible page|scratch line (drag to move the line, click to hide scratch) and one on
 *  the column's left border (drag to resize it, writing `appearance.pdfBookmarksWidth`; click to
 *  hide it). Hover a line and its chevron springs out over the page. Draw mode removes the
 *  scratch strips so a stroke that starts on the line still draws. */
export const PdfPanelEdges: Story = {
    render: () => {
        setTransport(
            fakeTransport({
                files: {
                    [ANNOT_SIDECAR]: serializeDoc({
                        ...emptyDoc(),
                        margin: { right: DEFAULT_MARGIN_RATIO },
                    }),
                },
            }),
        )
        setSettings('appearance', 'pdfBookmarksWidth', 260)
        clearPreviewView(EDGES_VIEW_KEY)
        return (
            <div style={{ height: '100vh' }}>
                <PreviewView
                    path={ANNOT_PDF_PATH}
                    tagNames={NO_TAGS}
                    pdfLoad={annotatedLoad}
                    pdfViewKey={EDGES_VIEW_KEY}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const scratchEdges = () =>
            [...canvasElement.querySelectorAll<HTMLElement>('[aria-label="scratch edge"]')]
        const bookmarksEdge = () =>
            canvasElement.querySelector<HTMLElement>('[aria-label="bookmarks edge"]')
        await waitFor(() => expect(scratchEdges().length).toBeGreaterThan(0), {
            timeout: 8000,
        })
        // Each strip stands on its page's right edge — the line onto the scratch strip.
        for (const edge of scratchEdges()) {
            const slot = edge.parentElement!.getBoundingClientRect()
            await expect(Math.abs(edge.getBoundingClientRect().right - slot.left)).toBeLessThan(1)
            await expect(edge.querySelector('[data-edge-button]')).not.toBeNull()
        }
        const first = canvasElement.querySelector<HTMLElement>('[data-pdf-page="0"]')!
        await expect(
            Math.abs(
                scratchEdges()[0]!.getBoundingClientRect().right -
                    first.getBoundingClientRect().right,
            ),
        ).toBeLessThan(1)

        fireEvent.click(canvas.getByLabelText('bookmarks'))
        await waitFor(() => expect(bookmarksEdge()).not.toBeNull())
        const column = bookmarksEdge()!.nextElementSibling as HTMLElement
        await expect(column.getBoundingClientRect().width).toBe(260)
        await expect(
            Math.abs(
                bookmarksEdge()!.getBoundingClientRect().right -
                    column.getBoundingClientRect().left,
            ),
        ).toBeLessThan(1)

        // Draw mode: no scratch strips; leaving it brings them back.
        fireEvent.click(canvas.getByLabelText('Draw'))
        await waitFor(() => expect(scratchEdges().length).toBe(0))
        fireEvent.click(canvas.getByLabelText('Draw'))
        await waitFor(() => expect(scratchEdges().length).toBeGreaterThan(0))

        // The bookmarks line's chevron hides the column, the same as the bar's toggle.
        fireEvent.click(bookmarksEdge()!.querySelector('[data-edge-button] button')!)
        await waitFor(() => expect(bookmarksEdge()).toBeNull())
        await expect(pressedOf(canvas.getByLabelText('bookmarks') as HTMLButtonElement)).toBe(
            'false',
        )
    },
}

/** An image whose sidecar carries a scratch strip: one grab strip on the picture|scratch line.
 *  It only resizes — no chevron, no click action — because the bar has no scratch toggle for
 *  images to bring a hidden strip back. */
export const ImageScratchEdge: Story = {
    render: () => {
        setTransport(
            fakeTransport({
                files: {
                    [inkSidecarFor(MEASURED_IMAGE_PATH)]: serializeDoc({
                        ...measuredImageDoc(),
                        margin: { right: DEFAULT_MARGIN_RATIO },
                    }),
                },
            }),
        )
        return (
            <div style={{ width: '900px', height: '400px' }}>
                <PreviewView
                    path={MEASURED_IMAGE_PATH}
                    tagNames={NO_TAGS}
                    imageSrc={measuredPhotoPng}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const edge = () =>
            canvasElement.querySelector<HTMLElement>('[aria-label="scratch edge"]')
        await waitFor(() => expect(edge()).not.toBeNull(), { timeout: 5000 })
        const img = canvasElement.querySelector<HTMLElement>('[data-testid="preview-image"]')!
        await expect(
            Math.abs(edge()!.getBoundingClientRect().right - img.getBoundingClientRect().right),
        ).toBeLessThan(1)
        await expect(edge()!.querySelector('[data-edge-button]')).toBeNull()
    },
}

// ── Highlights saved INTO the PDF (annotation store → api.editPdfHighlights) ─────────────────────
// The fake transport's PDF routes run the same read-modify-write the server does, over the bytes a
// story seeds in `binaries`. `hlCalls` records each successful route call, so a story waits on the
// call itself (a deterministic seam) instead of a delay.

let pdfkitBytes: Uint8Array | undefined
async function pdfkitFixture(): Promise<Uint8Array> {
    pdfkitBytes ??= new Uint8Array(await (await fetch(pdfkitFixtureUrl)).arrayBuffer())
    return pdfkitBytes
}
async function pdfkitLoad(): Promise<ArrayBuffer> {
    return (await pdfkitFixture()).slice().buffer as ArrayBuffer
}
const PDFKIT_PATH = 'docs/pdfkit.pdf'
/** The highlight layer once the store has taken in the document's highlight report. */
const settledLayer = (root: HTMLElement) =>
    root.querySelector('[data-testid="highlight-layer"][data-highlights-settled]')
const hlRects = (root: HTMLElement) =>
    Array.from(
        root.querySelectorAll<HTMLElement>('[data-testid="highlight-rect"]'),
    )
const annotatedBinary = () => new Uint8Array(buildAnnotatedPdf())

/** A PDF a PDF editor wrote highlights into shows in Bismuth in its own colours: five
 *  highlights, one per text line, each painted in its own colour over the white page. */
export const PdfPreviewHighlightFromPreview: Story = {
    render: () => {
        sidecarPuts = []
        hlCalls = []
        setTransport(
            recordingTransport(
                {},
                { [PDFKIT_PATH]: new Uint8Array(pdfkitBytes ?? []) },
            ),
        )
        return (
            <div style={{ height: '100vh', width: '900px' }}>
                <Show when={pdfkitBytes} fallback={<Text>loading fixture</Text>}>
                    <PreviewView
                        path={PDFKIT_PATH}
                        tagNames={NO_TAGS}
                        pdfLoad={pdfkitLoad}
                    />
                </Show>
            </div>
        )
    },
    loaders: [async () => void (await pdfkitFixture())],
    play: async ({ canvasElement }) => {
        await waitFor(
            () => {
                const rects = hlRects(canvasElement)
                expect(rects.length).toBe(5)
                for (const r of rects) {
                    expect(r.getBoundingClientRect().width).toBeGreaterThan(0)
                }
            },
            { timeout: 8000 },
        )
        const colors = new Set(
            hlRects(canvasElement).map(r => getComputedStyle(r).backgroundColor),
        )
        await expect(colors.has('rgb(0, 255, 0)')).toBe(true)
        await expect(colors.has('rgb(219, 52, 242)')).toBe(true)
        await expect(colors.size).toBe(5)
        // One colour per line, so multiply over the white page leaves each its own.
        await expect(new Set(hlRects(canvasElement).map(r => r.getBoundingClientRect().top)).size).toBe(5)

    },
}

/** A click while HIGHLIGHT is armed removes a highlight another app wrote the way it removes a
 *  Bismuth one: one `/pdf/highlights` call, the edit names the clicked highlight's PDF id, and
 *  the file that edit leaves still holds the other four. */
export const PdfPreviewHighlightRemoveFromPreview: Story = {
    render: () => {
        sidecarPuts = []
        hlCalls = []
        setTransport(
            recordingTransport(
                {},
                { [PDFKIT_PATH]: new Uint8Array(pdfkitBytes ?? []) },
            ),
        )
        return (
            <div style={{ height: '100vh', width: '900px' }}>
                <Show when={pdfkitBytes} fallback={<Text>loading fixture</Text>}>
                    <PreviewView
                        path={PDFKIT_PATH}
                        tagNames={NO_TAGS}
                        pdfLoad={pdfkitLoad}
                    />
                </Show>
            </div>
        )
    },
    loaders: [async () => void (await pdfkitFixture())],
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(
            () => {
                const rects = hlRects(canvasElement)
                expect(rects.length).toBe(5)
                for (const r of rects) {
                    expect(r.getBoundingClientRect().width).toBeGreaterThan(0)
                }
            },
            { timeout: 8000 },
        )
        const hlBtn = canvas.getByLabelText('highlight') as HTMLButtonElement
        await waitFor(() => expect(hlBtn.disabled).toBe(false))
        await fireEvent.click(hlBtn)
        await expect(pressedOf(hlBtn)).toBe('true')
        // The purple one is on the last line.
        const purple = hlRects(canvasElement).find(
            r => getComputedStyle(r).backgroundColor === 'rgb(219, 52, 242)',
        )!
        const box = purple.getBoundingClientRect()
        window.getSelection()?.removeAllRanges()
        scrollElOf(canvasElement)!.dispatchEvent(
            new PointerEvent('pointerup', {
                bubbles: true,
                clientX: box.left + box.width / 2,
                clientY: box.top + box.height / 2,
            }),
        )
        await waitFor(() => expect(hlRects(canvasElement).length).toBe(4))
        await waitFor(() => expect(hlCalls.length).toBe(1), { timeout: 5000 })
        const call = hlCalls[0]!
        await expect(call.url).toBe('/pdf/highlights')
        const edits = call.body.edits as PdfHighlightEdits
        await expect(edits.add).toEqual([])
        const fixtureHl = (await readPdfHighlights(await pdfkitFixture())).pages[0]!
        const purpleHl = fixtureHl.find(h => h.c === '#db34f2')!
        await expect(edits.remove).toEqual([
            { page: 0, id: purpleHl.id },
        ])
        // The same edit applied to the same bytes leaves four highlights and not the purple one.
        const left = await readPdfHighlights(
            await applyPdfHighlightEdits(await pdfkitFixture(), edits),
        )
        await expect(left.pages[0]!.map(h => h.c).sort()).toEqual(
            ['#0091ff', '#00ff00', '#ff375f', '#ffff00'],
        )
        // Highlights live in the PDF: no sidecar was written for the removal.
        await expect(sidecarPuts.length).toBe(0)
    },
}

/** The migrate stories: a sidecar holding one highlight, the PDF without it, and a `pdfLoad`
 *  that hands pdf.js either the bytes from before the move or the ones the server holds after. */
function renderMigrate(after: boolean) {
    sidecarPuts = []
    hlCalls = []
    const before = annotatedBinary()
    setTransport(
        recordingTransport(
            { [ANNOT_SIDECAR]: serializeDoc(annotatedDoc()) },
            { [ANNOT_PDF_PATH]: before },
        ),
    )
    const load = async (): Promise<ArrayBuffer> => {
        if (!after) return before.slice().buffer as ArrayBuffer
        // The migrate route's answer is the seam: once it is recorded, `served` holds the move.
        await waitFor(() => expect(hlCalls.length).toBe(1), { timeout: 8000 })
        return served.get(ANNOT_PDF_PATH)!.slice().buffer as ArrayBuffer
    }
    return (
        <div style={{ height: '100vh', width: '900px' }}>
            <PreviewView path={ANNOT_PDF_PATH} tagNames={NO_TAGS} pdfLoad={load} />
        </div>
    )
}

/** A sidecar that still holds highlights is moved into the PDF when the PDF opens: they stay
 *  on screen, the migrate route reports them moved, and the sidecar is rewritten without a
 *  `highlights` key while its ink, margin and bookmarks stay. Nothing is written back afterwards.
 *  Here the document was read before the move, so its report holds none of them. */
export const PdfHighlightMigratesFromSidecar: Story = {
    render: () => renderMigrate(false),
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(hlCalls.length).toBe(1), { timeout: 8000 })
        await expect(hlCalls[0]!.url).toBe('/pdf/highlights/migrate')
        await expect(hlCalls[0]!.result.writable).toBe(true)
        await expect(hlCalls[0]!.result.moved).toBe(1)
        // The end state, read once the store has settled (the document's highlight report taken
        // in): exactly one highlight stays, in the multiply blend. The document here was read
        // before the move, so its report holds none; the store keeps the moved one.
        await waitFor(() => expect(settledLayer(canvasElement)).not.toBeNull(), {
            timeout: 8000,
        })
        await expect(hlRects(canvasElement).length).toBe(1)
        await expect(hlRects(canvasElement)[0]!.getBoundingClientRect().width).toBeGreaterThan(0)
        await expect(getComputedStyle(hlRects(canvasElement)[0]!).mixBlendMode).toBe('multiply')
        const { api } = await import('./api')
        const side = parseDoc(await api.read(ANNOT_SIDECAR))
        await expect(side.pages.some(p => p.highlights?.length)).toBe(false)
        await expect(side.pages[0]!.strokes.length).toBe(1)
        await expect(side.bookmarks?.length).toBe(1)
        await expect(side.margin).toEqual({ right: DEFAULT_MARGIN_RATIO })
        // The move is the only write: the store does not save anything back.
        await expect(sidecarPuts.length).toBe(0)
        await expect(hlCalls.length).toBe(1)
    },
}

/** The same move with the document read AFTER it: the report already holds the moved highlight
 *  (under the id the PDF gives its geometry), so the store shows it once, not twice. The sidecar's
 *  margin makes its page box differ from the PDF's, so the id only matches if the store re-boxes
 *  the sidecar rects the way the migrate route does. */
export const PdfHighlightMigratesFromSidecarLoadedAfter: Story = {
    render: () => renderMigrate(true),
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(hlCalls.length).toBe(1), { timeout: 8000 })
        await expect(hlCalls[0]!.result).toMatchObject({ moved: 1, writable: true })
        await waitFor(() => expect(settledLayer(canvasElement)).not.toBeNull(), {
            timeout: 8000,
        })
        const inPdf = await readPdfHighlights(served.get(ANNOT_PDF_PATH)!)
        await expect(inPdf.pages.flat().length).toBe(1)
        await expect(hlRects(canvasElement).length).toBe(1)
        await expect(hlRects(canvasElement)[0]!.getBoundingClientRect().width).toBeGreaterThan(0)
        await expect(sidecarPuts.length).toBe(0)
        await expect(hlCalls.length).toBe(1)
    },
}

/** A PDF Bismuth cannot rewrite (here AES-encrypted on the server side) keeps its highlights in
 *  the sidecar exactly as before: the migrate route says not writable, the highlight stays
 *  painted, removing it saves the sidecar and never touches the PDF, and no toast appears. */
export const PdfHighlightEncryptedStaysInSidecar: Story = {
    render: () => {
        sidecarPuts = []
        hlCalls = []
        setTransport(
            recordingTransport(
                { [ANNOT_SIDECAR]: serializeDoc(annotatedDoc()) },
                { [ANNOT_PDF_PATH]: new Uint8Array(encryptedBytes ?? []) },
            ),
        )
        return (
            <div style={{ height: '100vh', width: '900px' }}>
                <PreviewView
                    path={ANNOT_PDF_PATH}
                    tagNames={NO_TAGS}
                    pdfLoad={annotatedLoad}
                />
            </div>
        )
    },
    loaders: [
        async () => {
            encryptedBytes ??= new Uint8Array(
                await (await fetch(encryptedFixtureUrl)).arrayBuffer(),
            )
        },
    ],
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(() => expect(hlCalls.length).toBe(1), PAGE_WAIT)
        await expect(hlCalls[0]!.url).toBe('/pdf/highlights/migrate')
        await expect(hlCalls[0]!.result).toEqual({ moved: 0, writable: false })
        await waitFor(() => {
            expect(hlRects(canvasElement).length).toBe(1)
            expect(hlRects(canvasElement)[0]!.getBoundingClientRect().width).toBeGreaterThan(0)
        }, PAGE_WAIT)
        const hlBtn = canvas.getByLabelText('highlight') as HTMLButtonElement
        await waitFor(() => expect(hlBtn.disabled).toBe(false), PAGE_WAIT)
        await fireEvent.click(hlBtn)
        const box = hlRects(canvasElement)[0]!.getBoundingClientRect()
        window.getSelection()?.removeAllRanges()
        scrollElOf(canvasElement)!.dispatchEvent(
            new PointerEvent('pointerup', {
                bubbles: true,
                clientX: box.left + box.width / 2,
                clientY: box.top + box.height / 2,
            }),
        )
        await waitFor(() => expect(hlRects(canvasElement).length).toBe(0), PAGE_WAIT)
        // Saved to the sidecar, highlight list now empty; the PDF routes saw nothing more.
        await waitFor(
            () => expect(sidecarPuts.at(-1)?.pages[0]?.highlights ?? []).toEqual([]),
            PAGE_WAIT,
        )
        await expect(hlCalls.length).toBe(1)
        await expect(document.querySelector('[role="status"]')?.textContent ?? '').not.toMatch(
            /save/i,
        )
    },
}
let encryptedBytes: Uint8Array | undefined

/** Three edits inside the 600 ms debounce are ONE read-modify-write of the PDF, and an undo after
 *  that save writes a remove for the highlight the first save added, under the id the PDF knows it
 *  by (not the in-memory one). */
export const PdfHighlightSaveBatchesAndUndoes: Story = {
    render: () => {
        sidecarPuts = []
        hlCalls = []
        setTransport(
            recordingTransport({}, { [ANNOT_PDF_PATH]: annotatedBinary() }),
        )
        return (
            <div style={{ height: '100vh', width: '900px' }}>
                <PreviewView
                    path={ANNOT_PDF_PATH}
                    tagNames={NO_TAGS}
                    pdfLoad={annotatedLoad}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        const root = canvasElement.querySelector(`.${styles['preview-app']}`) as HTMLElement
        await waitFor(
            () => {
                const spans = canvasElement.querySelectorAll<HTMLElement>(
                    '[data-pdf-page="0"] span',
                )
                expect(spans.length).toBeGreaterThanOrEqual(2)
                expect(spans[1]!.getBoundingClientRect().width).toBeGreaterThan(0)
            },
            { timeout: 8000 },
        )
        const hlBtn = canvas.getByLabelText('highlight') as HTMLButtonElement
        await waitFor(() => expect(hlBtn.disabled).toBe(false))
        const [first, second] = Array.from(
            canvasElement.querySelectorAll<HTMLElement>('[data-pdf-page="0"] span'),
        ) as [HTMLElement, HTMLElement]
        // Edit 1 and 2: highlight each line. Edit 3: undo the second.
        selectSpan(first)
        await fireEvent.click(hlBtn)
        selectSpan(second)
        await fireEvent.click(hlBtn)
        await waitFor(() => expect(hlRects(canvasElement).length).toBe(2))
        await expect(undoKey(root)).toBe(false)
        await waitFor(() => expect(hlRects(canvasElement).length).toBe(1))
        await waitFor(() => expect(hlCalls.length).toBe(1), { timeout: 5000 })
        const edits = hlCalls[0]!.body.edits as PdfHighlightEdits
        await expect(edits.remove).toEqual([])
        await expect(edits.add.length).toBe(1)
        const added = edits.add[0]!.highlight
        // The id the PDF will know it by: its quads, hashed (US Letter, unrotated, origin zero).
        const pdfId = pdfHighlightId(
            0,
            rectsToQuads(added.rects, { view: [0, 0, 612, 792], rotate: 0 }),
            '#ffe14d',
        )
        // Nothing but the highlight changed, so the sidecar was never written.
        await expect(sidecarPuts.length).toBe(0)

        // Undo AFTER the save: the highlight leaves the PDF.
        await expect(undoKey(root)).toBe(false)
        await waitFor(() => expect(hlRects(canvasElement).length).toBe(0))
        await waitFor(() => expect(hlCalls.length).toBe(2), { timeout: 5000 })
        const undo = hlCalls[1]!.body.edits as PdfHighlightEdits
        await expect(undo.add).toEqual([])
        await expect(undo.remove).toEqual([{ page: 0, id: pdfId }])
        await expect(pdfId.startsWith('pdf-')).toBe(true)
    },
}

/** Pressing Draw drops a text selection made on the PDF's pages: the pen owns the page, so
 *  nothing stays highlighted under it. */
export const PdfDrawClearsSelection: Story = {
    render: () => {
        sidecarPuts = []
        setTransport(recordingTransport({}))
        return (
            <div style={{ height: '100vh', width: '900px' }}>
                <PreviewView
                    path={ANNOT_PDF_PATH}
                    tagNames={NO_TAGS}
                    pdfLoad={annotatedLoad}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(
            () => {
                const spans = canvasElement.querySelectorAll<HTMLElement>(
                    '[data-pdf-page="0"] span',
                )
                expect(spans.length).toBeGreaterThanOrEqual(1)
                expect(spans[0]!.getBoundingClientRect().width).toBeGreaterThan(0)
            },
            { timeout: 5000 },
        )
        const drawBtn = canvas.getByLabelText('Draw') as HTMLButtonElement
        await waitFor(() => expect(drawBtn.disabled).toBe(false))
        const span = canvasElement.querySelector<HTMLElement>(
            '[data-pdf-page="0"] span',
        )!
        selectSpan(span)
        await expect(window.getSelection()?.isCollapsed).toBe(false)

        await fireEvent.click(drawBtn)
        await waitFor(() => expect(pressedOf(drawBtn)).toBe('true'))
        await expect(window.getSelection()?.isCollapsed ?? true).toBe(true)
    },
}

let measuredSidecarPuts = 0
/** Leaving draw mode with the pen still down cancels that stroke. The image already holds ink, so
 *  its live canvas stays mounted after the exit and the pen's pointerup still reaches it — the
 *  case where a half-drawn stroke used to be saved after draw mode was off. */
export const ImageDrawExitCancelsStroke: Story = {
    render: () => {
        measuredSidecarPuts = 0
        const t = fakeTransport({
            files: {
                [inkSidecarFor(MEASURED_IMAGE_PATH)]: serializeDoc(
                    measuredImageDoc(),
                ),
            },
        })
        setTransport({
            ...t,
            writeFileChecked: async (path, contents, baseText) => {
                if (path === inkSidecarFor(MEASURED_IMAGE_PATH)) measuredSidecarPuts++
                return t.writeFileChecked(path, contents, baseText)
            },
        })
        return (
            <div style={{ width: '900px', height: '260px' }}>
                <PreviewView
                    path={MEASURED_IMAGE_PATH}
                    tagNames={NO_TAGS}
                    imageSrc={measuredPhotoPng}
                />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await canvas.findByAltText('measured.png')
        const drawBtn = canvas.getByLabelText('Draw') as HTMLButtonElement
        await waitFor(() => expect(drawBtn.disabled).toBe(false), {
            timeout: 5000,
        })
        await fireEvent.click(drawBtn)
        await waitFor(() => expect(pressedOf(drawBtn)).toBe('true'))
        const liveCanvas = () =>
            canvasElement.querySelector<HTMLCanvasElement>(
                '[data-testid="ink-page-0"] [data-testid="ink-canvas-live"]',
            )
        await waitFor(() =>
            expect(getComputedStyle(liveCanvas()!).pointerEvents).toBe('auto'),
        )
        const live = liveCanvas()!
        const r = live.getBoundingClientRect()
        const y = r.top + r.height * 0.5
        const send = (type: string, x: number) =>
            live.dispatchEvent(
                new PointerEvent(type, {
                    bubbles: true,
                    cancelable: true,
                    clientX: x,
                    clientY: y,
                    pointerId: 7,
                    pointerType: 'pen',
                    isPrimary: true,
                    pressure: 0.6,
                }),
            )
        send('pointerdown', r.left + r.width * 0.2)
        for (let i = 1; i <= 8; i++) {
            send('pointermove', r.left + r.width * (0.2 + i * 0.05))
        }

        await fireEvent.click(drawBtn)
        await waitFor(() => expect(pressedOf(drawBtn)).toBe('false'))
        await expect(live.isConnected).toBe(true) // the pointerup really has a target
        send('pointerup', r.left + r.width * 0.7)

        // Well past the save debounce: nothing was written.
        await new Promise(res => setTimeout(res, 1500))
        await expect(measuredSidecarPuts).toBe(0)
    },
}


// ── the reader's text and side by side modes, over a fake transcription seam ──
let fk!: FakeTranscription
const READER_PDF = 'docs/real.pdf'
const READER_IMAGE = 'docs/photo.png'
const readerText = (page: number) => `Page ${page}\nI went to the woods because I wished to live deliberately\nand see if I could not learn what it had to teach.`
/** A fake reader over `file`, `have` pages already transcribed, and the file's remembered mode. */
function readerSetup(file: string, mode: 'text' | 'side', have: number[], auto: boolean, extra: FakeOptions = {}) {
    fk = fakeTranscribe({ pageCount: () => (file === READER_PDF ? 6 : 1), text: (_f, p) => readerText(p), ...extra })
    for (const p of have) fk.texts.set(`${file}#${p}`, readerText(p))
    const restore = fk.install()
    const prior = (settings as { transcription?: unknown }).transcription
    ;(setSettings as (k: string, v: unknown) => void)('transcription', { auto, engine: 'auto', math: 'ask', provider: 'auto', model: '' })
    setTransport(fakeTransport({}))
    clearPreviewView(file)
    // the stories built on this keep testing the editable column: a saved `scroll` flow wins over the paged default
    savePreviewView(file, { readMode: mode, flow: mode === 'text' ? 'scroll' : undefined })
    const original = api.assetUrl
    const sixPages = URL.createObjectURL(new Blob([buildChurnTestPdf()], { type: 'application/pdf' }))
    api.assetUrl = (target: string) => (target === READER_PDF ? sixPages : target === READER_IMAGE ? bookPageUrl(1) : original(target))
    return () => {
        api.assetUrl = original
        restore()
        ;(setSettings as (k: string, v: unknown) => void)('transcription', prior)
    }
}
const reader = (file: string) => (
    <div data-testid="reader-pane" style={{ height: '100vh' }}>
        <PreviewView path={file} tagNames={NO_TAGS} transcription={fk.controller()} pdfLoad={file === READER_PDF ? () => Promise.resolve(buildChurnTestPdf()) : undefined} />
    </div>
)
const readerSections = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLElement>('[data-preview-book] [data-page-key]'))

/** The scrolled viewer has the bar's whole-file transcribe too: pick a reader, the run shows its progress and cancel here. */
export const PdfViewerTranscribeAll: Story = {
    name: 'Pdf viewer transcribe all',
    beforeEach: () => {
        const restore = readerSetup(READER_PDF, 'text', [], false)
        clearPreviewView(READER_PDF)
        return restore
    },
    render: () => reader(READER_PDF),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        // the button waits for the PDF's page count
        await waitFor(() => expect(canvas.getByRole('button', { name: 'transcribe all' })).toBeEnabled(), { timeout: 8000 })
        await userEvent.click(canvas.getByRole('button', { name: 'transcribe all' }))
        await userEvent.click(await within(document.body).findByText('transcribe all 6 pages with ai'))
        await waitFor(() => expect(fk.calls).toEqual([{ file: READER_PDF, engine: 'ai' }]))
        await waitFor(() => expect(canvasElement.querySelector('[data-transcribe-progress]')?.textContent).toContain('cancel'))
    },
}

/** Picking `text` from the scrolled PDF viewer opens the paged reader: heads and page numbers, no column of editors. */
export const PdfTextMode: Story = {
    name: 'Pdf text mode',
    beforeEach: () => {
        const restore = readerSetup(READER_PDF, 'text', [1, 2, 3, 4, 5, 6], false)
        clearPreviewView(READER_PDF)
        return restore
    },
    render: () => reader(READER_PDF),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(() => expect(canvasElement.querySelectorAll('[data-pdf-page]').length).toBeGreaterThanOrEqual(1), { timeout: 8000 })
        await pickRead(canvasElement, 'read as', 'text')
        await waitFor(() => expect(canvasElement.querySelector('[data-paged-book][data-paged-ready]')).not.toBeNull(), { timeout: 7000 })
        await expect(readerSections(canvasElement).length).toBe(0)
        await expect(canvas.queryByRole('button', { name: /markdown/i })).toBeNull()
        await expect(await readState(canvasElement, 'read as')).toBe('text')
        await expect(await readState(canvasElement, 'scroll or flip')).toBe('flip')
    },
}

/** A PDF in text mode with a saved `scroll` flow: one editable column with a divider per page, the reader in each divider. */
export const PdfTextScroll: Story = {
    name: 'Pdf text scroll',
    beforeEach: () => {
        const restore = readerSetup(READER_PDF, 'text', [1, 2, 3, 4, 5, 6], false)
        savePreviewView(READER_PDF, { readMode: 'text', flow: 'scroll' })
        return restore
    },
    render: () => reader(READER_PDF),
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(readerSections(canvasElement).length).toBe(6), { timeout: 8000 })
        await waitFor(() => expect(readerSections(canvasElement)[0].textContent).toContain('page 1'))
        await expect(readerSections(canvasElement)[0].querySelector('[data-page-status]')?.textContent).toBe('')
        await expect(await readState(canvasElement, 'scroll or flip')).toBe('scroll')
    },
}

/** A PDF side by side: each page's picture beside its text. */
export const PdfSideBySide: Story = {
    name: 'Pdf side by side',
    beforeEach: () => readerSetup(READER_PDF, 'side', [1, 2, 3, 4, 5, 6], false),
    render: () => reader(READER_PDF),
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.querySelectorAll('[data-side-by-side] [data-row-key]').length).toBe(6), { timeout: 8000 })
        await waitFor(() => expect(canvasElement.querySelector<HTMLCanvasElement>('[data-row-key] canvas')!.width).toBeGreaterThan(0), { timeout: 8000 })
        await waitFor(() => expect(canvasElement.textContent).toContain('1/6'))
    },
}

/** A PDF side by side: undo in a section undoes the typing, not an annotation of the PDF. */
export const PdfSideBySideUndo: Story = {
    name: 'Pdf side by side undo',
    beforeEach: () => readerSetup(READER_PDF, 'side', [1, 2, 3, 4, 5, 6], false),
    render: () => reader(READER_PDF),
    play: async ({ canvasElement }) => {
        const field = () => canvasElement.querySelector<HTMLElement>('[data-row-key] .cm-content')!
        await waitFor(() => expect(field().textContent).toContain('Page 1'), { timeout: 8000 })
        await userEvent.click(canvasElement.querySelector<HTMLElement>('[data-row-key] .cm-line')!)
        await userEvent.keyboard('{End}')
        document.execCommand('insertText', false, 'QQ')
        await waitFor(() => expect(field().textContent).toContain('QQ'))
        const mod = /Mac/.test(navigator.platform) ? 'Meta' : 'Control'
        await userEvent.keyboard(`{${mod}>}z{/${mod}}`)
        await waitFor(() => expect(field().textContent).not.toContain('QQ'))
        ;(document.activeElement as HTMLElement).blur()
    },
}

/** Transcribing a PDF: the readout counts the same pages as the bar, then `[ cancel ]` stops it. */
export const PdfTranscribing: Story = {
    name: 'Pdf transcribing',
    beforeEach: () => readerSetup(READER_PDF, 'text', [], true),
    render: () => reader(READER_PDF),
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(() => expect(shown(canvasElement)).toContain('1/6 // transcribing 1 of 6'), PAGE_WAIT)
        await fk.tick(2)
        await waitFor(() => expect(shown(canvasElement)).toContain('transcribing 2 of 6 // about 5 min left'), PAGE_WAIT)
        await userEvent.click(canvas.getByRole('button', { name: 'cancel' }))
        await waitFor(() => expect(toasts().some(t => t.message === 'stopped transcribing real.pdf')).toBe(true), PAGE_WAIT)
        await canvas.findByRole('button', { name: 'transcribe 5 pages' }, PAGE_WAIT)
    },
}

// An epub is always the book reader in text mode: no viewer under it, no ink, zoom or transcribe in the
// bar, and the companion's tag strip above the text. Its chapters are read from the transcript.
const READER_EPUB = 'docs/walden.epub'
const epubSetup = (flow?: 'flip' | 'scroll') => {
    const restore = readerSetup(READER_EPUB, 'text', Array.from({ length: 12 }, (_, i) => i + 1), false, { pageCount: () => 12 })
    clearPreviewView(READER_EPUB)
    if (flow) savePreviewView(READER_EPUB, { flow })
    return restore
}
const epubStory = () => (
    <div style={{ height: '100vh' }}>
        <PreviewView path={READER_EPUB} tagNames={NO_TAGS} transcription={fk.controller()} />
    </div>
)

/** An epub opens as text: the tag strip over the book reader, the bar with only what the reader hands it. */
export const Epub: Story = {
    name: 'Epub',
    beforeEach: () => epubSetup(),
    render: epubStory,
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await waitFor(() => expect(canvasElement.querySelector('[data-preview-book]')).not.toBeNull(), { timeout: 8000 })
        // no tags on the companion: no frontmatter strip above the reader
        await expect(canvasElement.querySelector('[data-companion-frontmatter]')).toBeNull()
        // no pdf viewer underneath, no ink, zoom or transcribe controls of its own
        await expect(canvasElement.querySelector('[data-testid="preview-body"] canvas')).toBeNull()
        await expect(canvas.queryByRole('button', { name: /draw/i })).toBeNull()
        // paged by default: a sheet of pages, and the bar rests quiet (the crumb at --faint)
        await waitFor(() => expect(canvasElement.querySelector('[data-paged-book][data-paged-ready]')).not.toBeNull(), { timeout: 7000 })
        await waitFor(() => expect(canvasElement.querySelector('[data-bar-quiet]')).not.toBeNull(), { timeout: 4000 })
        const probe = document.createElement('span')
        probe.style.color = 'var(--faint)'
        canvasElement.appendChild(probe)
        const faint = getComputedStyle(probe).color
        probe.remove()
        const stem = READER_EPUB.split('/').pop()!.replace(/\.[^.]+$/, '')
        const crumb = [...canvasElement.querySelectorAll<HTMLElement>('[data-bar-quiet] *')].find(e => e.children.length === 0 && e.textContent?.includes(stem))!
        await waitFor(() => expect(getComputedStyle(crumb).color).toBe(faint))
        // the find key is the reader's: an epub has no find bar of its own here
        const mac = /Mac|iPhone|iPad/.test(navigator.platform)
        const find = new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true })
        canvasElement.querySelector('[data-preview-book]')!.dispatchEvent(find)
        await expect(find.defaultPrevented).toBe(false)
    },
}

/** An epub with a saved `scroll` flow keeps the one long column of chapters. */
export const EpubScroll: Story = {
    name: 'Epub Scroll',
    beforeEach: () => epubSetup('scroll'),
    render: epubStory,
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.querySelector('[data-preview-book]')).not.toBeNull(), { timeout: 8000 })
        await waitFor(() => expect(readerSections(canvasElement).length).toBeGreaterThan(1), { timeout: 8000 })
        await expect(canvasElement.querySelector('[data-paged-book]')).toBeNull()
    },
}

/** An epub whose companion has tags: the tag strip shows above the reader (an untagged one shows none). */
export const EpubTagged: Story = {
    name: 'Epub tagged',
    beforeEach: () => {
        const restore = epubSetup()
        setTransport(fakeTransport({ files: { [`${READER_EPUB}.md`]: '---\ntags: [philosophy, nature]\ntranscribed: epub\n---\n' } }))
        return restore
    },
    render: epubStory,
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.querySelector('[data-companion-frontmatter]')).not.toBeNull(), { timeout: 8000 })
        await waitFor(() => expect(canvasElement.querySelector('[data-preview-book]')).not.toBeNull())
    },
}

/** An image read as text opens the paged reader: a sheet of pages, no column of editors, no divider. */
export const ImageTextMode: Story = {
    name: 'Image text mode',
    beforeEach: () => {
        const restore = readerSetup(READER_IMAGE, 'text', [1], false)
        savePreviewView(READER_IMAGE, { readMode: 'text', flow: 'flip' })
        return restore
    },
    render: () => reader(READER_IMAGE),
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.querySelector('[data-paged-book][data-paged-ready]')).not.toBeNull(), { timeout: 8000 })
        await expect(readerSections(canvasElement).length).toBe(0)
        await expect(canvasElement.querySelector('[data-page-status]')).toBeNull()
    },
}

/** An image in text mode with a saved `scroll` flow: one column, its text beneath, no divider. */
export const ImageTextScroll: Story = {
    name: 'Image text scroll',
    beforeEach: () => readerSetup(READER_IMAGE, 'text', [1], false),
    render: () => reader(READER_IMAGE),
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(readerSections(canvasElement).length).toBe(1), { timeout: 8000 })
        await waitFor(() => expect(readerSections(canvasElement)[0].textContent).toContain('I went to the woods'))
        await expect(readerSections(canvasElement)[0].querySelector('[data-page-status]')).toBeNull()
    },
}


// ── reader stories added in fix round 2d ──
const readerLines = (_file: string, page: number) => [
    { text: `Page ${page}`, x: 0.1, y: 0.1, w: 0.2, h: 0.04 },
    { text: 'I went to the woods because I wished to live deliberately', x: 0.1, y: 0.2, w: 0.7, h: 0.04 },
]
const readerBar = (root: HTMLElement) => within(root)
const ctxMenu = (el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }))
}
async function pickFirstLine(section: HTMLElement) {
    await userEvent.click(section.querySelector<HTMLElement>('.cm-line')!)
    await userEvent.keyboard('{Home}{Shift>}{End}{/Shift}')
}

/** Under a minute of work left reads `under a minute left`. */
export const PdfUnderAMinuteLeft: Story = {
    name: 'Pdf under a minute left',
    beforeEach: () => readerSetup(READER_PDF, 'text', [], true, { etaMs: () => 20_000 }),
    render: () => reader(READER_PDF),
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(shown(canvasElement)).toContain('transcribing 1 of 6'), { timeout: 8000 })
        await expect(canvasElement.textContent).not.toContain('left')
        await fk.tick(2)
        await waitFor(() => expect(shown(canvasElement)).toContain('transcribing 2 of 6 // under a minute left'))
    },
}

const [pdfMounted, setPdfMounted] = createSignal(true)
/** Unmount mid-run and mount again with a fresh controller over the same client: `transcribing 3 of 6` and a working `[ cancel ]` return without a second request. */
export const PdfRemountMidRun: Story = {
    name: 'Pdf remount mid run',
    beforeEach: () => {
        setPdfMounted(true)
        return readerSetup(READER_PDF, 'text', [], false)
    },
    render: () => {
        const first = fk.controller()
        let mounts = 0
        const Mount = () => {
            const ctl = mounts++ === 0 ? first : fk.controller()
            return (
                <div style={{ height: '100vh' }}>
                    <PreviewView path={READER_PDF} tagNames={NO_TAGS} transcription={ctl} pdfLoad={() => Promise.resolve(buildChurnTestPdf())} />
                </div>
            )
        }
        return <Show when={pdfMounted()}><Mount /></Show>
    },
    play: async ({ canvasElement }) => {
        const canvas = within(canvasElement)
        await userEvent.click(await canvas.findByRole('button', { name: 'transcribe 6 pages' }, { timeout: 3000 }))
        await waitFor(() => expect(shown(canvasElement)).toContain('transcribing 1 of 6'), { timeout: 8000 })
        await fk.tick(2)
        await waitFor(() => expect(shown(canvasElement)).not.toContain('transcribing 1 of 6'))
        const at = () => Number(/transcribing (\d+) of 6/.exec(canvasElement.textContent ?? '')?.[1] ?? 0)
        const mid = at()
        await expect(mid).toBeGreaterThan(1)
        const before = fk.calls.length
        setPdfMounted(false)
        await waitFor(() => expect(canvasElement.querySelector('[data-preview-book]')).toBeNull())
        setPdfMounted(true)
        // the adopting poll is itself one step of the fake's job, so the count is at least where it was
        await waitFor(() => expect(at()).toBeGreaterThanOrEqual(mid), { timeout: 8000 })
        await expect(fk.calls.length).toBe(before)
        await userEvent.click(within(canvasElement).getByRole('button', { name: 'cancel' }))
        await waitFor(() => expect(toasts().some(t => t.message === 'stopped transcribing real.pdf')).toBe(true))
        await waitFor(() => expect(shown(canvasElement)).not.toContain('transcribing'))
    },
}

/** One run over a PDF: the prompt's count grows, one choice is sent, and math pages found after it are not asked about again. */
export const PdfMathChoiceCoversLater: Story = {
    name: 'Pdf math choice covers later pages',
    beforeEach: () => readerSetup(READER_PDF, 'text', [], true, { mathKeys: [2, 3, 5].map(n => `${READER_PDF}#${n}`) }),
    render: () => reader(READER_PDF),
    play: async ({ canvasElement }) => {
        const body = within(document.body)
        await waitFor(() => expect(shown(canvasElement)).toContain('transcribing'), { timeout: 8000 })
        for (let i = 0; i < 8 && !body.queryByText('this page has math'); i++) await fk.tick()
        await body.findByText('this page has math')
        await fk.tick()
        await body.findByText('2 pages have math')
        await userEvent.click(body.getByRole('button', { name: /go fast/ }))
        await waitFor(() => expect(body.queryByText('2 pages have math')).toBeNull())
        await fk.tick(10)
        await waitFor(() => expect(shown(canvasElement)).not.toContain('transcribing'), { timeout: 8000 })
        await expect(body.queryByText(/have math|has math/)).toBeNull()
        await expect(fk.decisions).toEqual(['fast'])
    },
}

/** Side by side over a PDF: selecting text boxes the matching lines on that page's picture. */
export const PdfLocate: Story = {
    name: 'Pdf locate',
    beforeEach: () => readerSetup(READER_PDF, 'side', [1, 2, 3, 4, 5, 6], false, { lines: readerLines }),
    render: () => reader(READER_PDF),
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.querySelectorAll('[data-side-by-side] [data-row-key]').length).toBe(6), { timeout: 8000 })
        const row = canvasElement.querySelector<HTMLElement>('[data-row-key]')!
        await waitFor(() => expect(row.querySelector('.cm-content')?.textContent).toContain('Page 1'), { timeout: 8000 })
        await pickFirstLine(row)
        await waitFor(() => expect(row.querySelectorAll('[data-locate-box]').length).toBeGreaterThan(0), { timeout: 8000 })
    },
}

/** Right-click a section in text mode: the three read-again rows, no `edit text` or `transcribe again with ai`; a read-again row runs just that page. */
export const PdfPageMenu: Story = {
    name: 'Pdf page menu',
    beforeEach: () => readerSetup(READER_PDF, 'text', [1, 2, 3, 4, 5, 6], false),
    render: () => reader(READER_PDF),
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(readerSections(canvasElement).length).toBe(6), { timeout: 8000 })
        await waitFor(() => expect(readerSections(canvasElement)[1].textContent).toContain('page 2'))
        ctxMenu(readerSections(canvasElement)[1].querySelector<HTMLElement>('.cm-content')!)
        const body = within(document.body)
        const items = ['read again on-device', 'read again with the math reader', 'read again with ai']
        const nodes = await Promise.all(items.map(t => body.findByText(t)))
        for (let i = 1; i < nodes.length; i++) await expect(nodes[i - 1].compareDocumentPosition(nodes[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
        await expect(body.queryByText('edit text')).toBeNull()
        await expect(body.queryByText('transcribe again with ai')).toBeNull()
        await userEvent.click(nodes[2])
        await waitFor(() => expect(fk.calls.at(-1)).toMatchObject({ file: READER_PDF, pages: [2], engine: 'ai' }))
        await readerBar(canvasElement)
    },
}

/** Inside a pane: a right-click anywhere in a pane bubbles up to PaneLeaf, which opens the pane's
 *  own menu, and only one menu is open at a time (activeMenu.ts). The stand-in below does what
 *  PaneLeaf + App do — a real ContextMenu with the pane's rows — so the highlighter button has to
 *  claim its right-click for the colour menu to stay up. Right-click the button for colours, and
 *  anywhere else for the pane menu. */
export const PdfHighlightColorsInPane: Story = {
    render: () => {
        setHighlightColor('hl')
        sidecarPuts = []
        setTransport(recordingTransport({}))
        const [paneMenu, setPaneMenu] = createSignal<{ x: number; y: number } | null>(null)
        return (
            <div
                data-pane-leaf="leaf-1"
                style={{ height: '100vh', width: '900px' }}
                onContextMenu={e => {
                    e.preventDefault()
                    setPaneMenu({ x: e.clientX, y: e.clientY })
                }}
            >
                <PreviewView path={ANNOT_PDF_PATH} tagNames={NO_TAGS} pdfLoad={annotatedLoad} />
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
        const hlBtn = within(canvasElement).getByLabelText('highlight') as HTMLButtonElement
        await waitFor(() => expect(hlBtn.disabled).toBe(false), { timeout: 5000 })
        const rows = () =>
            Array.from(document.querySelectorAll<HTMLElement>('[data-popover-row]')).map(
                r => r.textContent ?? '',
            )
        const r = hlBtn.getBoundingClientRect()
        await fireEvent.contextMenu(hlBtn, { clientX: r.left + 4, clientY: r.bottom })
        await waitFor(() => expect(rows().some(t => t.includes('yellow'))).toBe(true))
        await expect(rows().some(t => t.includes('Split right'))).toBe(false)
        await expect(rows()).toHaveLength(5)

        // a right-click on the page is still the pane's
        const page = await waitFor(
            () => {
                const el = canvasElement.querySelector<HTMLElement>('[data-pdf-page="0"]')
                if (!el) throw new Error('no page 1')
                return el
            },
            { timeout: 5000 },
        )
        const pr = page.getBoundingClientRect()
        await fireEvent.contextMenu(page, { clientX: pr.left + 40, clientY: pr.top + 40 })
        await waitFor(() => expect(rows()).toEqual(['Split right', 'Close pane']))
        // left at rest: the menu closes
        await userEvent.keyboard('{Escape}')
        await waitFor(() => expect(rows()).toEqual([]))
    },
}

// ── page zoom past fit, in every way a PDF is read ──

const zoomStepsOf = (root: HTMLElement) => root.querySelector<HTMLElement>('[data-viewbar] [data-testid="pdf-zoom-steps"]')!
const zoomPct = (root: HTMLElement) => zoomStepsOf(root).textContent?.match(/\d+%/)?.[0]
async function zoomInTimes(root: HTMLElement, n: number) {
    for (let i = 0; i < n; i++) {
        const btn = within(zoomStepsOf(root)).getByLabelText('Zoom in')
        if ((btn as HTMLButtonElement).disabled) break
        await userEvent.click(btn)
        await new Promise(r => setTimeout(r, ZOOM_TWEEN_MS + 60))
    }
    for (let i = 0; i < 2; i++) await new Promise(r => requestAnimationFrame(r))
}

/** The scrolled viewer zooms to 800%, where `+` disables. */
export const PdfZoomsTo800: Story = {
    name: 'Pdf zooms to 800',
    render: () => {
        setTransport(fakeTransport({}))
        clearPreviewView('docs/zoom800.pdf')
        return (
            <div style={{ height: '100vh' }}>
                <PreviewView path="docs/zoom800.pdf" tagNames={NO_TAGS} pdfLoad={() => Promise.resolve(buildChurnTestPdf())} />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.querySelectorAll('[data-pdf-page]').length).toBeGreaterThan(0), { timeout: 8000 })
        await zoomInTimes(canvasElement, 20)
        await waitFor(() => expect(zoomPct(canvasElement)).toBe('800%'), { timeout: 4000 })
        await expect(within(zoomStepsOf(canvasElement)).getByLabelText('Zoom in')).toBeDisabled()
        await expect(within(zoomStepsOf(canvasElement)).getByLabelText('Zoom out')).not.toBeDisabled()
    },
}

/** The zoom a viewer was left at (250%) carries into flipped pages and side by side, and back. */
export const PdfReaderKeepsZoom: Story = {
    name: 'Pdf reader keeps zoom',
    beforeEach: () => {
        const restore = readerSetup(READER_PDF, 'text', [1, 2, 3, 4, 5, 6], false)
        clearPreviewView(READER_PDF)
        return restore
    },
    render: () => reader(READER_PDF),
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.querySelectorAll('[data-pdf-page]').length).toBeGreaterThan(0), { timeout: 8000 })
        await zoomInTimes(canvasElement, 5)
        await waitFor(() => expect(zoomPct(canvasElement)).toBe('249%'))
        await pickRead(canvasElement, 'scroll or flip', 'flip')
        await waitFor(() => expect(canvasElement.querySelector('[data-preview-book] [data-zoom-box]')).not.toBeNull(), { timeout: 8000 })
        await expect(zoomPct(canvasElement)).toBe('249%')
        const stage = canvasElement.querySelector<HTMLElement>('[data-page-scroll]')!
        await waitFor(() => expect(stage.scrollWidth).toBeGreaterThan(stage.clientWidth + 100))
        await pickRead(canvasElement, 'read as', 'side by side')
        await waitFor(() => expect(canvasElement.querySelector('[data-side-by-side]')).not.toBeNull(), { timeout: 8000 })
        await expect(zoomPct(canvasElement)).toBe('249%')
        await pickRead(canvasElement, 'scroll or flip', 'scroll')
        await pickRead(canvasElement, 'read as', 'pages')
        await waitFor(() => expect(canvasElement.querySelector('[data-preview-book]')).toBeNull())
        await expect(zoomPct(canvasElement)).toBe('249%')
    },
}

/** Where every painted control of the bar sits, by name, measured from the bar's right edge. */
const toolPlaces = (root: HTMLElement) => {
    const bar = root.querySelector<HTMLElement>('[data-viewbar]')!
    const right = bar.getBoundingClientRect().right
    const painted = [...bar.querySelectorAll<HTMLElement>('[data-testid="vb-trail"] button')].filter(b => b.getClientRects().length > 0)
    return new Map(painted.map(b => [b.getAttribute('aria-label') ?? b.textContent ?? '', Math.round(right - b.getBoundingClientRect().right)]))
}
/** Goes through every way of reading and checks that what two of them share never moves, in a pane of
 *  each of `widths`. `shared` names the tools every way has: on the bar of every way or, where a
 *  narrow pane has no room, of none. A PDF's page stays by the name throughout. */
async function toolbarHoldsStill(root: HTMLElement, shared: string[], widths = [1000]) {
    const pane = root.querySelector<HTMLElement>('[data-testid="reader-pane"]')!
    const first = new Map<number, Map<string, number>>()
    for (const view of ['pages', 'text', 'side by side']) {
        for (const flow of ['scroll', 'flip']) {
            await pickRead(root, 'read as', view)
            await pickRead(root, 'scroll or flip', flow)
            for (const width of widths) {
                pane.style.width = `${width}px`
                if (!first.has(width)) {
                    // nothing to compare the first way with, so its bar gets time to settle
                    await new Promise(r => setTimeout(r, 250))
                    first.set(width, toolPlaces(root))
                }
                await waitFor(() => {
                    const now = toolPlaces(root)
                    for (const name of shared) {
                        if (width >= 1000) expect(now.has(name), `${name} in ${view}, ${flow}`).toBe(true)
                        expect(now.get(name), `${name} at ${width}px in ${view}, ${flow}`).toBe(first.get(width)!.get(name))
                    }
                    if (!shared.includes('bookmarks')) return // an image has no pages to be on
                    const place = root.querySelector('[data-testid="vb-locus"] [data-bar-drop="1"]')
                    expect(place?.getClientRects().length, `the page at ${width}px in ${view}, ${flow}`).toBeGreaterThan(0)
                }, { timeout: 4000 })
            }
        }
    }
    pane.style.width = ''
}
const PDF_SHARED = ['highlight', 'bookmarks', 'dark pages', 'Zoom out', 'Zoom in', 'Fit width', 'transcribe all', 'display']

/** A PDF read every way there is: the tools the ways share stay where they are, and only what one of
 *  them has for itself comes and goes, at the run's left end. */
export const PdfToolbarHoldsStill: Story = {
    name: 'Pdf toolbar holds still',
    beforeEach: () => {
        const restore = readerSetup(READER_PDF, 'text', [1, 2, 3, 4, 5, 6], false)
        clearPreviewView(READER_PDF)
        return restore
    },
    render: () => reader(READER_PDF),
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.querySelectorAll('[data-pdf-page]').length).toBeGreaterThan(0), { timeout: 8000 })
        await toolbarHoldsStill(canvasElement, PDF_SHARED)
    },
}

/** The same in split panes: every way drops the same tools at the same width. */
export const PdfNarrowToolbarHoldsStill: Story = {
    name: 'Pdf narrow toolbar holds still',
    // one page of six has text, so the reader leads with `transcribe 5 pages`
    beforeEach: () => {
        const restore = readerSetup(READER_PDF, 'text', [1], false)
        clearPreviewView(READER_PDF)
        return restore
    },
    render: () => reader(READER_PDF),
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.querySelectorAll('[data-pdf-page]').length).toBeGreaterThan(0), { timeout: 8000 })
        await toolbarHoldsStill(canvasElement, PDF_SHARED, [600, 520, 480, 380])
    },
}

/** The same for an image, whose viewer has fewer tools than its reader. */
export const ImageToolbarHoldsStill: Story = {
    name: 'Image toolbar holds still',
    beforeEach: () => {
        const restore = readerSetup(READER_IMAGE, 'text', [1], false)
        clearPreviewView(READER_IMAGE)
        return restore
    },
    render: () => reader(READER_IMAGE),
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.querySelector('[data-viewbar]')).not.toBeNull(), { timeout: 8000 })
        await toolbarHoldsStill(canvasElement, ['Zoom out', 'Zoom in', 'Fit width', 'transcribe all', 'display'])
    },
}

/** An image zoomed while its text shows beside it opens at that zoom again. */
export const ImageSideKeepsZoom: Story = {
    name: 'Image side by side keeps its zoom',
    beforeEach: () => readerSetup(READER_IMAGE, 'side', [1], false),
    render: () => reader(READER_IMAGE),
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.querySelector('[data-side-by-side]')).not.toBeNull(), { timeout: 8000 })
        await zoomInTimes(canvasElement, 2)
        await waitFor(() => expect(zoomPct(canvasElement)).toBe('144%'))
        await waitFor(() => expect(loadPreviewView(READER_IMAGE)?.image?.zoom).toBeCloseTo(1.44, 2), { timeout: 3000 })
    },
}

/** A pdf in a pane registers its reader (page count, mode) for `app zoom` and the chat's context. */
export const PdfPaneRegisters: Story = {
    name: 'Pdf pane registers',
    beforeEach: () => {
        const restore = readerSetup(READER_PDF, 'text', [1, 2, 3, 4, 5, 6], false)
        clearPreviewView(READER_PDF)
        return restore
    },
    render: () => <div data-pane-leaf="story-leaf">{reader(READER_PDF)}</div>,
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.querySelectorAll('[data-pdf-page]').length).toBeGreaterThan(0), { timeout: 8000 })
        await waitFor(() => expect(previewPane('story-leaf')?.state().pageCount).toBeGreaterThan(0), { timeout: 8000 })
        const first = previewPane('story-leaf')!.state()
        await expect(first.kind).toBe('pdf')
        await expect(first.mode).toBe('scroll')
        await pickRead(canvasElement, 'scroll or flip', 'flip')
        await waitFor(() => expect(previewPane('story-leaf')?.state().mode).toBe('flip'), { timeout: 8000 })
        await pickRead(canvasElement, 'read as', 'side by side')
        await waitFor(() => expect(previewPane('story-leaf')?.state().mode).toBe('side by side'), { timeout: 8000 })
    },
}

/** An image in a pane registers its reader too, and zooming it moves the zoom. */
export const ImagePaneRegisters: Story = {
    name: 'Image pane registers',
    render: () => {
        setTransport(fakeTransport({}))
        return (
            <div data-pane-leaf="story-leaf" style={{ height: '100vh' }}>
                <PreviewView path="assets/photo.png" tagNames={NO_TAGS} imageSrc={photoPng} />
            </div>
        )
    },
    play: async () => {
        await waitFor(() => expect(previewPane('story-leaf')).toBeDefined(), { timeout: 8000 })
        const h = previewPane('story-leaf')!
        await expect(h.state()).toMatchObject({ kind: 'image', page: 1, pageCount: 1 })
        h.zoomTo(8)
        await waitFor(() => expect(h.state().zoom).toBe(8), { timeout: 4000 })
    },
}

/** A pane reuses one PreviewView when its leaf switches file, or keeps the file under a new leaf id,
 *  so registration follows the leaf. */
export const PaneSwitchReregisters: Story = {
    name: 'Pane switch reregisters',
    beforeEach: () => {
        const restore = readerSetup(READER_PDF, 'text', [1, 2, 3, 4, 5, 6], false)
        clearPreviewView(READER_PDF)
        return restore
    },
    render: () => {
        const [leaf, setLeaf] = createSignal('leaf-a')
        const [path, setPath] = createSignal(READER_PDF)
        ;(window as unknown as { __switchPane: () => void }).__switchPane = () =>
            batch(() => {
                setLeaf('leaf-b')
                setPath('assets/photo.png')
            })
        // the same file under a new leaf: nothing but the leaf id changes
        ;(window as unknown as { __renameLeaf: () => void }).__renameLeaf = () => setLeaf('leaf-c')
        return (
            <div data-pane-leaf={leaf()} style={{ height: '100vh' }}>
                <PreviewView
                    path={path()}
                    tagNames={NO_TAGS}
                    imageSrc={photoPng}
                    transcription={fk.controller()}
                    pdfLoad={path() === READER_PDF ? () => Promise.resolve(buildChurnTestPdf()) : undefined}
                />
            </div>
        )
    },
    play: async () => {
        await waitFor(() => expect(previewPane('leaf-a')?.state().kind).toBe('pdf'), { timeout: 8000 })
        ;(window as unknown as { __switchPane: () => void }).__switchPane()
        await waitFor(() => expect(previewPane('leaf-b')?.state().kind).toBe('image'), { timeout: 8000 })
        await expect(previewPane('leaf-a')).toBeUndefined()
        ;(window as unknown as { __renameLeaf: () => void }).__renameLeaf()
        await waitFor(() => expect(previewPane('leaf-c')?.state().kind).toBe('image'), { timeout: 8000 })
        await expect(previewPane('leaf-b')).toBeUndefined()
    },
}

/** A code file in a pane has no page to zoom, so it registers nothing. */
export const CodePaneRegistersNothing: Story = {
    name: 'Code pane registers nothing',
    render: () => {
        setTransport(fakeTransport({ files: { [CODE_PATH]: CODE_CONTENT } }))
        return (
            <div data-pane-leaf="story-leaf">
                <PreviewView path={CODE_PATH} tagNames={NO_TAGS} />
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        await waitFor(() => expect(canvasElement.querySelector('[data-pane-leaf]')?.textContent).toContain('greet'), { timeout: 8000 })
        await expect(previewPane('story-leaf')).toBeUndefined()
    },
}

/** A search hit on handwriting names a page of a PDF: it opens there over the place it was left at, one
 *  already open goes there, and one read as a book turns to it. */
const LANDING_PDF_PATH = 'story/opens-at-page.pdf'
const LANDING_VIEW_KEY = 'story:opens-at-page'
export const PdfOpensAtPage: Story = {
    render: () => {
        setTransport(fakeTransport({}))
        clearPreviewView(LANDING_VIEW_KEY)
        savePreviewView(LANDING_VIEW_KEY, { position: { index: 1, yFraction: 0.5, xFraction: 0 } })
        const [open, setOpen] = createSignal(false)
        openAtPage(LANDING_PDF_PATH, 6, () => void setOpen(true))
        return (
            <div style={{ height: '100vh' }}>
                <Show when={open()}>
                    <PreviewView path={LANDING_PDF_PATH} tagNames={NO_TAGS} pdfLoad={remountLoad} pdfViewKey={LANDING_VIEW_KEY} />
                </Show>
            </div>
        )
    },
    play: async ({ canvasElement }) => {
        const readout = () => canvasElement.querySelector('[data-testid="page-readout"] button')?.textContent
        await waitFor(() => expect(readout()).toBe('7/10'), { timeout: 8000 })
        openAtPage(LANDING_PDF_PATH, 3, () => {})
        await waitFor(() => expect(readout()).toBe('4/10'), { timeout: 5000 })
    },
}
