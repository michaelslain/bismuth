// app/src/preview/PreviewBar.tsx
// The preview tab's view bar while the file is shown by the viewer: a PDF or an image as pages, code,
// anything else. It fills the frame every way of reading shares (preview/PreviewFrame) and hands the
// shared tools to preview/ReadingTools, which owns their order; what is the viewer's own is `draw`
// and a PDF's `scratch paper`. The reader over the same file (bases/BookView) does the same with its
// own, so switching between them moves nothing they share.
//
// ONE THING MEANS ONE THING. Only a toggle that is ON renders `variant="selected"`. FIT is a one-shot
// command, never selected, and the `%` beside it already says whether the page is at fit width. A
// freshly opened PDF therefore has no control in its selected state at all.
import { type JSX, Show } from 'solid-js'
import ReadModeSwitch, { type ReadFlow, type ReadView } from '../bases/ReadModeSwitch'
import FlowToggle from '../bases/FlowToggle'
import MergeMethodToggle from '../bases/MergeMethodToggle'
import type { TranscribeProgressProps } from '../bases/TranscribeProgress'
import type { MergeMethod } from '../../../core/src/pdfMergePlan'
import IconButton from '../ui/IconButton'
import Label from '../ui/Label'
import PageReadout from './PageReadout'
import PreviewFrame from './PreviewFrame'
import ReadingPlace from './ReadingPlace'
import ReadingTools from './ReadingTools'
import ToolGroup from './ToolGroup'
import { PDF_HIGHLIGHT_COLORS } from '../../../core/src/theme/tokens'

export type PreviewBarProps = {
    kind: () => 'image' | 'pdf' | 'code' | 'external'
    name: () => string
    /** HEADER_ICON[kind()] */
    icon: () => string
    /** pdf reading position (readouts); omitted/count 0 → no readout */
    currentPage?: () => number
    pageCount?: () => number
    onGoToPage?: (index: number) => void
    /** pdf / image zoom (1 = fit) */
    zoom?: () => number
    onZoomBy?: (factor: number) => void
    onFit?: () => void
    /** The zoom is at the surface's smallest / largest: the matching step disables. */
    zoomAtMin?: () => boolean
    zoomAtMax?: () => boolean
    /** annotate (image: draw only; pdf: highlight, draw, scratch) */
    annotReady: () => boolean
    drawMode: () => boolean
    onToggleDraw: () => void
    highlightArmed?: () => boolean
    /** pressed with the text selection left where it is */
    onHighlight?: () => void
    /** pdf highlighter colour (a PDF_HIGHLIGHT_COLORS `c`); right-clicking HIGHLIGHT opens a menu
     *  of them, and a pick picks it, then presses highlight unless already armed */
    highlightColor?: () => string
    onHighlightColor?: (c: string) => void
    scratchOn?: () => boolean
    onToggleScratch?: () => void
    /** pdf dark mode, remembered per file in its sidecar (`appearance.pdfDarkMode` is the
     *  default); disabled with the annotate tools until the sidecar has loaded */
    darkOn?: () => boolean
    onToggleDark?: () => void
    /** pdf panel */
    panelOpen?: () => boolean
    onTogglePanel?: () => void
    /** the loaded image's natural pixel size; undefined = not loaded / failed / not an image */
    imageSize?: () => { w: number; h: number } | undefined
    /** image / pdf: the reader's two pickers, what it shows and scroll or flip; absent → no pickers */
    reading?: () => { view: ReadView; flow: ReadFlow }
    onReadView?: (view: ReadView) => void
    onReadFlow?: (flow: ReadFlow) => void
    /** pdf: what matches the pages when a newer version is merged in; absent → no row */
    mergeMethod?: () => MergeMethod
    onMergeMethod?: (method: MergeMethod) => void
    /** image / pdf: a running transcription, said after the page, and the button that starts one */
    transcription?: TranscribeProgressProps['transcription']
    transcribe?: JSX.Element
    /** native file actions; false → group absent */
    nativeActions: () => boolean
    onOpenExternal: (reveal: boolean) => void
    class?: string
}

export default function PreviewBar(props: PreviewBarProps): JSX.Element {
    const pdf = () => props.kind() === 'pdf'
    const inkable = () => props.kind() === 'image' || pdf()
    const colorName = () => PDF_HIGHLIGHT_COLORS.find(h => h.c === (props.highlightColor?.() ?? 'hl'))?.name ?? 'yellow'

    return (
        <PreviewFrame
            className={props.class}
            icon={props.icon()}
            name={props.name()}
            place={
                <Show when={inkable()}>
                    <ReadingPlace
                        transcription={props.transcription}
                        menuLabel={pdf() ? 'page' : 'size'}
                        place={
                            <Show
                                when={pdf()}
                                fallback={
                                    <Show when={props.imageSize?.()}>
                                        {size => <Label tone="muted">{`${size().w} × ${size().h}`}</Label>}
                                    </Show>
                                }
                            >
                                <Show when={(props.pageCount?.() ?? 0) > 0}>
                                    <PageReadout
                                        current={() => props.currentPage?.() ?? 0}
                                        count={() => props.pageCount?.() ?? 0}
                                        onGo={i => props.onGoToPage?.(i)}
                                    />
                                </Show>
                            </Show>
                        }
                    />
                </Show>
            }
            tools={
                <ReadingTools
                    own={
                        <Show when={inkable()}>
                            <ToolGroup data-testid="preview-annotate">
                                <IconButton
                                    icon="Pencil"
                                    label="Draw"
                                    keybinding="toggle-draw-mode"
                                    variant={props.drawMode() ? 'selected' : 'unselected'}
                                    disabled={!props.annotReady()}
                                    onClick={() => props.onToggleDraw()}
                                />
                                <Show when={pdf()}>
                                    <IconButton
                                        icon="Notebook"
                                        label="Scratch paper"
                                        title="Scratch paper beside every page"
                                        variant={props.scratchOn?.() ? 'selected' : 'unselected'}
                                        disabled={!props.annotReady()}
                                        onClick={() => props.onToggleScratch?.()}
                                    />
                                </Show>
                            </ToolGroup>
                        </Show>
                    }
                    highlight={
                        pdf()
                            ? {
                                  armed: () => props.highlightArmed?.() ?? false,
                                  color: () => props.highlightColor?.() ?? 'hl',
                                  ready: () => props.annotReady(),
                                  title: () =>
                                      props.highlightArmed?.()
                                          ? `Select text to highlight it ${colorName()} (click to cancel, right-click for colours)`
                                          : `Highlight the selected text ${colorName()} (right-click for colours)`,
                                  onPress: () => props.onHighlight?.(),
                                  onColor: c => props.onHighlightColor?.(c),
                              }
                            : undefined
                    }
                    bookmarks={pdf() ? { open: () => props.panelOpen?.() ?? false, onToggle: () => props.onTogglePanel?.() } : undefined}
                    dark={
                        pdf()
                            ? {
                                  on: () => props.darkOn?.() ?? false,
                                  ready: () => props.annotReady(),
                                  onToggle: () => props.onToggleDark?.(),
                              }
                            : undefined
                    }
                    zoom={
                        inkable()
                            ? {
                                  zoom: () => props.zoom?.() ?? 1,
                                  atMin: () => props.zoomAtMin?.() ?? false,
                                  atMax: () => props.zoomAtMax?.() ?? false,
                                  onZoomBy: f => props.onZoomBy?.(f),
                                  onFit: () => props.onFit?.(),
                              }
                            : undefined
                    }
                    transcribe={props.transcribe}
                    onOpenExternal={props.nativeActions() ? reveal => props.onOpenExternal(reveal) : undefined}
                    display={inkable() && props.reading ? displayRows() : undefined}
                />
            }
        />
    )

    /** What the page shows and how it moves, set once like a reading app's layout: the same rows the
     *  reader's panel has. */
    function displayRows() {
        const reading = props.reading!
        return [
            {
                label: 'show',
                control: <ReadModeSwitch view={reading().view} onView={v => props.onReadView?.(v)} />,
            },
            {
                label: 'move by',
                control: <FlowToggle flow={reading().flow} onFlow={f => props.onReadFlow?.(f)} />,
            },
            ...(pdf() && props.mergeMethod
                ? [
                      {
                          label: 'merge by',
                          control: <MergeMethodToggle method={props.mergeMethod()} onMethod={m => props.onMergeMethod?.(m)} />,
                      },
                  ]
                : []),
        ]
    }
}
