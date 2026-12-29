// app/src/drawing/DrawingPage.tsx
import { createMemo, createSignal, Index, onCleanup, Show } from 'solid-js'
import { clamp } from '../math'
import {
    emptyDoc,
    PAGE_W,
    PAGE_H,
    type ImageEl,
    type Page,
    type PaperBg,
} from '../../../core/src/drawing/model'
import { fitImage } from '../../../core/src/drawing/pageInk'
import createAnnotationStore from '../preview/createAnnotationStore'
import { registerSidecarFlush } from '../editorRegistry'
import { DrawingCanvas, type ToolState } from './DrawingCanvas'
import { Toolbar } from './Toolbar'
import IconTextButton from '../ui/IconTextButton'
import EmptyState, { Loading } from '../ui/EmptyState'
import TextButton from '../ui/TextButton'
import FilePicker from '../ui/FilePicker'
import { pushFailureToast } from '../ui/ToastHost'
import { isImageFile } from '../fileIntake'
import styles from './DrawingPage.module.css'
import { usePaneChrome } from '../ui/paneChrome'
import { recordError } from '../recordError'
import { onRevealPage, takePendingPage } from '../pendingPage'

// --- Image intake (import button / paste / drag-drop) ---------------------------------
// A placed image is stored as a self-contained `data:` URL inside the `.draw` so the file
// stays portable + headless-exportable. These helpers turn a File/blob into a centered,
// page-fit ImageEl in 816×1056 logical space (`fitImage` lives in core/src/drawing/pageInk.ts,
// shared with the in-place image/PDF ink that maps the same page box).

function blobToDataUrl(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const fr = new FileReader()
        fr.onload = () => resolve(fr.result as string)
        fr.onerror = () => reject(fr.error ?? new Error('read failed'))
        fr.readAsDataURL(blob)
    })
}
function decodeSize(src: string): Promise<{ w: number; h: number }> {
    return new Promise((resolve, reject) => {
        const img = new Image()
        img.onload = () =>
            resolve({
                w: img.naturalWidth || PAGE_W,
                h: img.naturalHeight || PAGE_H,
            })
        img.onerror = () => reject(new Error('decode failed'))
        img.src = src
    })
}
async function imageElFromSrc(
    src: string,
    maxScale = Infinity,
): Promise<ImageEl> {
    const { w, h } = await decodeSize(src)
    return { src, ...fitImage(w, h, maxScale) }
}

// size defaults to one of the 5 discrete toolbar levels so a button reads as active;
// smoothMode picks how the finished stroke is relaxed (default "smooth" — relax once on release).
const DEFAULT_TOOLS: ToolState = {
    tool: 'pen',
    color: 'fg',
    size: 5,
    smoothMode: 'smooth',
    holdToStraighten: true,
    holdDelayMs: 900,
}

// Transient zoom bounds (NOT persisted). Shared with the Toolbar so its disabled
// guards can't drift from the clamp here.
export const ZOOM_MIN = 0.25,
    ZOOM_MAX = 4

export function DrawingPage(props: { path: string }) {
    // The page is reused across a pane navigation: each file, and each retry, gets an editor of its
    // own, so a pending save can only land on the file its strokes were drawn on.
    const path = createMemo(() => props.path)
    const [attempt, setAttempt] = createSignal(0)
    const target = createMemo(() => ({ path: path(), attempt: attempt() }))
    return (
        <Show when={target()} keyed>
            {t => <DrawingEditor path={t.path} onRetry={() => setAttempt(n => n + 1)} />}
        </Show>
    )
}

function DrawingEditor(props: { path: string; onRetry: () => void }) {
    const path = props.path
    const [loadError, setLoadError] = createSignal('')
    // The annotation store owns the file: it flushes before a move or unload, retries a failed
    // save and merges what was written outside. It takes no edits, so writes nothing, until the
    // file has loaded: a doc built from a failed read would be saved over the real file.
    const store = createAnnotationStore(
        () => path,
        () => path,
        {
            fresh: emptyDoc,
            onLoadError: e => {
                recordError(`drawing: open ${path}`, e)
                setLoadError((e as Error).message || 'read failed')
            },
        },
    )
    // `<file>.<ext>.draw` is also the ink of `<file>.<ext>`, which a move carries along with it.
    if (/\.[^./]+\.draw$/.test(path)) {
        onCleanup(registerSidecarFlush(path.slice(0, -'.draw'.length), () => store.flush()))
    }
    const blank = emptyDoc()
    const doc = () => store.doc() ?? blank
    const editPage = (i: number, fn: (p: Page) => Page) =>
        store.edit(d => ({ ...d, pages: d.pages.map((p, k) => (k === i ? fn(p) : p)) }))
    const [tools, setToolsSig] = createSignal<ToolState>(DEFAULT_TOOLS)
    const setTools = (patch: Partial<ToolState>) =>
        setToolsSig(t => ({ ...t, ...patch }))

    // --- Image import: toolbar button (hidden file input), plus paste + drag-drop onto the
    // stage (mirrors Editor.tsx's attachment intake, filtered to images). Each image is placed
    // page-fit + centered, capped at natural size (no upscaling an import). Whole-doc undo covers
    // an insert (a placed image cannot be selected, moved or deleted on its own).
    let fileInput!: HTMLInputElement
    async function importOne(file: File, pageIndex: number) {
        try {
            const image = await imageElFromSrc(await blobToDataUrl(file), 1)
            editPage(pageIndex, p => ({ ...p, images: [...(p.images ?? []), image] }))
        } catch (e) {
            pushFailureToast(`Couldn't import image: ${(e as Error).message}`, e)
        }
    }
    const importFiles = (files: File[], pageIndex: number) => {
        for (const f of files) if (isImageFile(f)) void importOne(f, pageIndex)
    }
    const onPickFile = (files: FileList) => {
        importFiles([...files], 0)
    }
    // Which page an event landed on (drop), else page 0 (paste / toolbar button).
    const pageIndexFromTarget = (target: EventTarget | null): number => {
        const host = (target as HTMLElement | null)?.closest?.(
            '[data-page-index]',
        ) as HTMLElement | null
        const n = host ? Number(host.dataset.pageIndex) : 0
        return Number.isFinite(n) ? n : 0
    }
    const onDragOver = (e: DragEvent) => {
        const dt = e.dataTransfer
        if (dt?.types?.includes('Files') || dt?.items?.length)
            e.preventDefault()
    }
    const onDrop = (e: DragEvent) => {
        e.preventDefault() // never let the browser navigate to a dropped file
        const files = e.dataTransfer
            ? [...e.dataTransfer.files].filter(isImageFile)
            : []
        if (files.length) importFiles(files, pageIndexFromTarget(e.target))
    }
    const onPaste = (e: ClipboardEvent) => {
        const files: File[] = []
        for (const it of e.clipboardData?.items ?? []) {
            if (it.kind === 'file' && it.type.startsWith('image/')) {
                const f = it.getAsFile()
                if (f) files.push(f)
            }
        }
        if (files.length) {
            e.preventDefault()
            importFiles(files, 0)
        }
    }

    // Transient zoom (NOT persisted). Applied as a CSS WIDTH multiplier on a wrapper
    // around each page — DrawingCanvas.toLocal divides by getBoundingClientRect().width,
    // so pointer mapping stays correct at any zoom without touching the canvas code.
    // ZOOM_MIN/ZOOM_MAX are module-level (shared with the Toolbar's disabled guards).
    const [zoom, setZoom] = createSignal(1)
    const clampZoom = (z: number) => clamp(z, ZOOM_MIN, ZOOM_MAX)
    const zoomBy = (factor: number) => setZoom(z => clampZoom(z * factor))
    // Button presses step by a fixed 5% (wheel/pinch stays smooth/multiplicative).
    const zoomStep = (delta: number) =>
        setZoom(z => clampZoom(Math.round((z + delta) * 100) / 100))
    // The app is dark-only (appearance.theme selects a Bismuth color palette, not a
    // light/dark mode), so the drawing canvas always renders dark.
    const theme = (): 'dark' | 'light' => 'dark'

    // Cmd/Ctrl + wheel (and trackpad pinch, which the browser reports as a ctrlKey
    // wheel) zooms. Registered non-passive so we can preventDefault the browser's own
    // page zoom; plain scroll falls through untouched.
    const onWheel = (e: WheelEvent) => {
        if (!(e.ctrlKey || e.metaKey)) return
        e.preventDefault()
        zoomBy(Math.exp(-e.deltaY * 0.01))
    }
    // Focus the (tabindex=-1) stage on interaction so a subsequent Cmd/Ctrl+V paste targets it
    // (a plain <div> only receives `paste` while focused). Harmless to drawing — the live canvas
    // still gets the pointerdown + capture.
    const focusStage = (el: HTMLDivElement) => () =>
        el.focus({ preventScroll: true })
    // A search hit on handwriting opens the page it is written on, once the pages are laid out.
    let stage: HTMLDivElement | undefined
    const paneLeaf = usePaneChrome()?.leafId
    const showPage = (page: number) =>
        stage?.querySelector(`[data-page-index="${page}"]`)?.scrollIntoView({ block: 'start' })
    onCleanup(onRevealPage(() => (stage ? path : ''), () => paneLeaf?.(), showPage))
    const attachStage = (el: HTMLDivElement) => {
        stage = el
        const page = takePendingPage(path)
        if (page !== undefined) requestAnimationFrame(() => showPage(page))
        const onFocus = focusStage(el)
        el.addEventListener('wheel', onWheel, { passive: false })
        el.addEventListener('pointerdown', onFocus)
        el.addEventListener('dragover', onDragOver)
        el.addEventListener('drop', onDrop)
        el.addEventListener('paste', onPaste)
        onCleanup(() => {
            stage = undefined
            el.removeEventListener('wheel', onWheel)
            el.removeEventListener('pointerdown', onFocus)
            el.removeEventListener('dragover', onDragOver)
            el.removeEventListener('drop', onDrop)
            el.removeEventListener('paste', onPaste)
        })
    }

    return (
        <Show
            when={store.loadState() === 'ready'}
            fallback={
                <Show
                    when={store.loadState() === 'failed'}
                    fallback={<Loading>Loading drawing…</Loading>}
                >
                    {/* No canvas is mounted and the store refuses edits, so the file on disk stays
                        as it is until a read succeeds. */}
                    <div class={styles['draw-load-error']} role="alert">
                        <EmptyState title="couldn't open this drawing">
                            {`${path} did not load (${loadError()}). The file has not been touched and saving is off until it loads.`}
                        </EmptyState>
                        <TextButton onClick={() => props.onRetry()}>
                            retry
                        </TextButton>
                    </div>
                </Show>
            }
        >
            <div class={styles['draw-app']}>
                <Toolbar
                    tools={tools}
                    setTools={setTools}
                    bg={() => doc().paper.bg}
                    setBackground={(bg: PaperBg) =>
                        store.edit(d => ({ ...d, paper: { ...d.paper, bg } }))
                    }
                    onUndo={() => store.undo()}
                    onRedo={() => store.redo()}
                    zoom={zoom}
                    onZoomIn={() => zoomStep(0.05)}
                    onZoomOut={() => zoomStep(-0.05)}
                    onResetZoom={() => setZoom(1)}
                    onImportImage={() => fileInput.click()}
                />
                <div class={styles['draw-stage']} tabindex={-1} data-tab-home="" ref={attachStage}>
                    <Index each={doc().pages}>
                        {(_page, i) => (
                            <div
                                class={styles['draw-page-zoom']}
                                data-page-index={i}
                                style={{
                                    width: `${zoom() * 100}%`,
                                    'max-width': `${zoom() * 1400}px`,
                                }}
                            >
                                <DrawingCanvas
                                    doc={doc}
                                    pageIndex={i}
                                    tools={tools}
                                    theme={theme}
                                    onCommit={s =>
                                        editPage(i, p => ({ ...p, strokes: [...p.strokes, s] }))
                                    }
                                    onEraseStroke={idx =>
                                        editPage(i, p => ({ ...p, strokes: p.strokes.filter((_, k) => k !== idx) }))
                                    }
                                />
                            </div>
                        )}
                    </Index>
                    <IconTextButton icon="Plus" onClick={() =>
                            store.edit(d => ({ ...d, pages: [...d.pages, { strokes: [] }] }))
                        }>
                        add page
                    </IconTextButton>
                </div>
                {/* Hidden picker backing the toolbar's Import-image button. */}
                <FilePicker
                    ref={el => (fileInput = el)}
                    accept="image/*"
                    onPick={onPickFile}
                />
            </div>
        </Show>
    )
}
