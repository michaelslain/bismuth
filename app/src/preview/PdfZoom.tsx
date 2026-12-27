// app/src/preview/PdfZoom.tsx
// The preview zoom group `‹ 100% › fit`: shared by the preview tab's bar (preview/ReadingTools: a
// PDF, an image or a book) and the in-note PDF embed's header (editor/PdfEmbed), so every surface zooms the
// same way with the same controls (the steps are ui/ZoomSteps). Only the steps carry `data-bar-drop="4"` — inside a ViewBar they leave
// the bar only when it cannot hold them (reachable from its `[≡]` menu), while a pinch or
// ctrl/cmd+wheel still zooms and `fit` stays as the one-click way back. Outside a ViewBar the
// attribute does nothing.
import TextButton from '../ui/TextButton'
import ZoomSteps from '../ui/ZoomSteps'
import styles from './PdfZoom.module.css'

/** One zoom-step factor for the ‹ / › buttons. */
export const ZOOM_STEP = 1.2

export type PdfZoomProps = {
    /** Current zoom; 1 = fit width. */
    zoom: () => number
    onZoomBy: (factor: number) => void
    onFit: () => void
    /** The surrounding bar gives every icon unpainted bracket room (preview/ReadingTools): the
     *  controls here then sit one step further apart, so `‹` `100%` `›` `fit` keep the bar's
     *  glyph-to-glyph distance. Off (the in-note embed, export) keeps --bar-icon-gap. */
    wide?: boolean
    /** The surface is at its smallest / largest zoom: the step that cannot move disables. */
    atMin?: () => boolean
    atMax?: () => boolean
    /** Why zoom does nothing here: the controls keep their place, disabled, and say it. */
    unavailable?: string
    /** The row's name in a bar's `[≡]` menu; the zoom steps' own default is `zoom`. */
    menuLabel?: string
    class?: string
}

function PdfZoom(props: PdfZoomProps) {
    return (
        <div
            class={`${styles.group} ${props.wide ? styles.wide : ''} ${props.class ?? ''}`}
            data-testid="pdf-zoom-cluster"
        >
            <ZoomSteps
                zoom={props.zoom}
                wide={props.wide}
                menuLabel={props.menuLabel}
                unavailable={props.unavailable}
                zoomOutDisabled={props.atMin?.()}
                zoomInDisabled={props.atMax?.()}
                onZoomOut={() => props.onZoomBy(1 / ZOOM_STEP)}
                onZoomIn={() => props.onZoomBy(ZOOM_STEP)}
            />
            <TextButton
                quiet
                class={styles.fit}
                title={props.unavailable ?? 'Fit width'}
                disabled={!!props.unavailable}
                aria-label="Fit width"
                onClick={() => props.onFit()}
            >
                fit
            </TextButton>
        </div>
    )
}

export default PdfZoom
