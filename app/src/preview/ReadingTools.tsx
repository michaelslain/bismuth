// app/src/preview/ReadingTools.tsx
// The tools of a file being read, in the one order every reading bar has: a PDF, an image or an epub
// in the preview tab, whichever way it is read, and a book base. Left to right:
//
//   own          what only this way of reading has: draw, scratch paper, find, contents, edit pages
//   highlight · bookmarks                  marks on the page
//   dark · ‹ 100% › fit                    how the page looks
//   transcribe · open · reveal             the whole file
//   display                                what shows and how it moves, always the last
//
// The run is anchored to the bar's right edge, so `own` sits at the LEFT end: whatever a mode adds
// or takes away there, every shared tool keeps its place. For the same reason a tool that does
// nothing in one mode (zoom in text) stays put, disabled, and its tooltip says why; only a tool the
// FILE can never use is left out.
//
// ONE DISTANCE: neighbouring controls sit ~16.5px apart, ink to ink, inside a group and between
// groups alike. A narrow bar drops a mode's worded command first (5), then the file actions and zoom
// steps (4), then dark and transcribe (3); `fit`, highlight, bookmarks and display never leave.
// Every way of reading a file is measured with room for the most icons any of them puts before
// dark (`.steady`), so they all drop the same tools at the same width.
import { children, createSignal, Show, type Component, type JSX } from 'solid-js'
import BarSettings, { type BarSettingsRow } from '../ui/BarSettings'
import IconButton from '../ui/IconButton'
import HighlightColorMenu from './HighlightColorMenu'
import PdfZoom from './PdfZoom'
import ToolGroup from './ToolGroup'
import { highlightTint } from './highlightColor'
import styles from './ReadingTools.module.css'

export type ReadingToolsProps = {
    /** ToolGroups only this way of reading has; they lead the run. */
    own?: JSX.Element
    highlight?: {
        armed: () => boolean
        /** A PDF_HIGHLIGHT_COLORS `c`; right-clicking the button opens the menu of them. */
        color: () => string
        ready: () => boolean
        title: () => string
        onPress: () => void
        onColor: (c: string) => void
    }
    bookmarks?: { open: () => boolean; onToggle: () => void }
    dark?: {
        on: () => boolean
        ready?: () => boolean
        /** Why it does nothing here; the button stays, disabled, and says so. */
        unavailable?: () => string | undefined
        onToggle: () => void
    }
    zoom?: {
        /** 1 = fit. */
        zoom: () => number
        atMin: () => boolean
        atMax: () => boolean
        /** Why it does nothing here; the controls stay, disabled, and say so. */
        unavailable?: () => string | undefined
        onZoomBy: (factor: number) => void
        onFit: () => void
    }
    /** The transcribe button. */
    transcribe?: JSX.Element
    /** Open in the default app / reveal in the file manager; absent in a browser. */
    onOpenExternal?: (reveal: boolean) => void
    /** The rows of the display panel; absent → no display button. */
    display?: BarSettingsRow[]
    displayDisabled?: boolean
    className?: string
}

const ReadingTools: Component<ReadingToolsProps> = props => {
    // resolved once: a prop holding JSX builds it anew on every read
    const own = children(() => props.own)
    const transcribe = children(() => props.transcribe)
    /** The highlight button's right-click menu of colours, at the cursor; null = closed. */
    const [colorMenu, setColorMenu] = createSignal<{ x: number; y: number } | null>(null)

    return (
        <div class={`${styles.run} ${props.className ?? ''}`} data-reading-tools>
            <div class={`${styles.marks} ${props.zoom ? styles.steady : ''}`}>
                {own()}
                <Show when={props.highlight}>
                    {highlight => (
                        <ToolGroup>
                            <IconButton
                                icon="Highlighter"
                                label="highlight"
                                keybinding="highlight-text"
                                tint={highlightTint(highlight().color())}
                                title={highlight().title()}
                                variant={highlight().armed() ? 'selected' : 'unselected'}
                                disabled={!highlight().ready()}
                                // Keep the text selection (and focus) where it is: the press highlights
                                // THAT selection.
                                onMouseDown={e => e.preventDefault()}
                                onClick={() => highlight().onPress()}
                                // The right-click is this button's own: bubbling on to PaneLeaf would
                                // open the pane menu, which closes this one (activeMenu.ts).
                                onContextMenu={(e: MouseEvent) => {
                                    e.preventDefault()
                                    e.stopPropagation()
                                    if (highlight().ready()) setColorMenu({ x: e.clientX, y: e.clientY })
                                }}
                            />
                            <Show when={colorMenu()}>
                                {m => (
                                    <HighlightColorMenu
                                        x={m().x}
                                        y={m().y}
                                        value={highlight().color()}
                                        onPick={c => highlight().onColor(c)}
                                        onClose={() => setColorMenu(null)}
                                    />
                                )}
                            </Show>
                        </ToolGroup>
                    )}
                </Show>
                <Show when={props.bookmarks}>
                    {bookmarks => (
                        <ToolGroup>
                            <IconButton
                                icon="Bookmark"
                                label="bookmarks"
                                title="bookmarks and outline"
                                variant={bookmarks().open() ? 'selected' : 'unselected'}
                                onClick={() => bookmarks().onToggle()}
                            />
                        </ToolGroup>
                    )}
                </Show>
            </div>
            <Show when={props.dark}>
                {dark => (
                    <ToolGroup className={styles.dark} data-bar-drop="3" data-bar-menu-label="dark pages">
                        <IconButton
                            icon="Moon"
                            label="dark pages"
                            title={dark().unavailable?.() ?? 'dark pages: invert the pages, keep their colours'}
                            variant={dark().on() ? 'selected' : 'unselected'}
                            disabled={!!dark().unavailable?.() || dark().ready?.() === false}
                            data-testid="preview-dark"
                            onClick={() => dark().onToggle()}
                        />
                    </ToolGroup>
                )}
            </Show>
            <Show when={props.zoom}>
                {zoom => (
                    <PdfZoom
                        wide
                        class={styles.zoom}
                        menuLabel="page zoom"
                        zoom={() => zoom().zoom()}
                        unavailable={zoom().unavailable?.()}
                        atMin={() => zoom().atMin()}
                        atMax={() => zoom().atMax()}
                        onZoomBy={f => zoom().onZoomBy(f)}
                        onFit={() => zoom().onFit()}
                    />
                )}
            </Show>
            <Show when={transcribe()}>
                <ToolGroup data-bar-drop="3" data-bar-menu-label="transcribe all">
                    {transcribe()}
                </ToolGroup>
            </Show>
            <Show when={props.onOpenExternal}>
                {/* The first thing to go: a file opens and reveals from the file tree too. */}
                <ToolGroup data-bar-drop="4" data-bar-menu-label="file" data-testid="preview-file-actions">
                    <IconButton
                        icon="ExternalLink"
                        bracketRoom
                        label="Open in default app"
                        onClick={() => props.onOpenExternal?.(false)}
                    />
                    <IconButton
                        icon="FolderOpen"
                        bracketRoom
                        label="Reveal in file manager"
                        onClick={() => props.onOpenExternal?.(true)}
                    />
                </ToolGroup>
            </Show>
            <Show when={props.display}>
                <ToolGroup className={styles.display}>
                    <BarSettings label="display" rows={props.display ?? []} disabled={props.displayDisabled} />
                </ToolGroup>
            </Show>
        </div>
    )
}

export default ReadingTools
