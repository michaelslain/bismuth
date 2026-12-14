// app/src/editor/Diagram.tsx — the ONLY importer of Diagram.module.css.
// A ```mermaid fence drawn as its diagram, or a ```vega-lite fence as its plot: the note editor's
// block widget (diagramBlock.ts) and
// rendered-markdown hosts (drawDiagrams.ts) both mount this. It redraws when the source or the
// theme changes. A diagram wider than its column shrinks to fit down to MIN_SCALE, then scrolls. Until the draw lands (the library loads on first use) a placeholder holds the
// diagram's space: the size it drew at last time (diagramSizes.ts), so nothing below it jumps, with
// three loading dots in it once the draw is slow; no border, and never the source. A source the
// library cannot read stays as code under one `<lang> // <why>` line.
import {
    createEffect,
    createResource,
    createSignal,
    Match,
    onCleanup,
    Switch,
    type Component,
} from 'solid-js'
import CodeBlock from '../ui/CodeBlock'
import ErrorText from '../ui/ErrorText'
import LoadingDots from '../ui/LoadingDots'
import { themeEpoch } from '../themeEpoch'
import { LABEL_GROUND_VAR, type DiagramInks, type DiagramLang } from './diagramInks'
import { renderDiagram, type DiagramResult } from './diagramRender'
import { diagramSize, rememberDiagramSize } from './diagramSizes'
import styles from './Diagram.module.css'

export type DiagramProps = {
    /** The fence's language: which library draws it. */
    lang: DiagramLang
    /** The fence's body. */
    source: string
    /** Draw in these inks instead of the live theme's (an export, a story). */
    inks?: DiagramInks
    /** Called each time the diagram (or its error) lands, so a host can re-measure its height. */
    onDrawn?: () => void
    class?: string
}

/** How long a draw may take before the loading dots show in its placeholder. */
const SLOW_MS = 300

/** The smallest a diagram shrinks to fit its column, as a share of its natural width. Past it the
 *  diagram keeps this size and its block scrolls sideways: a long left-to-right chain shrunk all
 *  the way to a narrow pane drew 14px tall, too small to read. */
export const MIN_SCALE = 0.75

/** The first painted background at or above `el`, or null. */
function groundUnder(el: HTMLElement): string | null {
    for (let n: HTMLElement | null = el; n; n = n.parentElement) {
        const bg = getComputedStyle(n).backgroundColor
        if (bg && bg !== 'transparent' && !/rgba\(.*,\s*0\)$/.test(bg)) return bg
    }
    return null
}

/** The placeholder's height for a diagram that has never drawn, so its size is unknown. */
const UNKNOWN_HEIGHT = 160

/** Once the SVG is in place (after the `innerHTML` binding): floor its width at MIN_SCALE of its
 *  natural width (the drawers write that as the SVG's `max-width`), remember its natural size for the
 *  next placeholder, and point its edge-label halo at the colour the diagram actually sits on. */
const settle = (el: HTMLElement, source: string) =>
    queueMicrotask(() => {
        const svg = el.querySelector('svg')
        const natural = parseFloat(svg?.style.maxWidth ?? '')
        if (svg && natural > 0) {
            svg.style.minWidth = `${Math.round(natural * MIN_SCALE)}px`
            const box = svg.viewBox.baseVal
            if (box && box.width > 0)
                rememberDiagramSize(source, { w: natural, h: (natural * box.height) / box.width })
        }
        const ground = groundUnder(el)
        if (ground) el.style.setProperty(LABEL_GROUND_VAR, ground)
    })

const Diagram: Component<DiagramProps> = props => {
    const [result] = createResource(
        () => ({ lang: props.lang, source: props.source, inks: props.inks, epoch: themeEpoch() }),
        (k): Promise<DiagramResult> => renderDiagram(k.lang, k.source, k.inks),
    )
    const [slow, setSlow] = createSignal(false)
    const timer = setTimeout(() => setSlow(true), SLOW_MS)
    onCleanup(() => clearTimeout(timer))
    const drawn = () => {
        const r = result.latest
        return r && 'svg' in r ? r.svg : null
    }
    const error = () => {
        const r = result.latest
        return r && 'error' in r ? r.error : null
    }
    createEffect(() => {
        if (result.latest) queueMicrotask(() => props.onDrawn?.())
    })
    // The space the diagram will take: its natural width (shrunk to the column as the SVG would be)
    // and its aspect, or a default height when it has never drawn.
    const placeholderStyle = () => {
        const size = diagramSize(props.source)
        return size
            ? { width: `${size.w}px`, 'aspect-ratio': `${size.w} / ${size.h}` }
            : { height: `${UNKNOWN_HEIGHT}px` }
    }
    return (
        <div class={`${styles.diagram} ${props.class ?? ''}`} data-diagram={props.lang}>
            <Switch>
                <Match when={drawn()}>
                    {svg => (
                        <div
                            class={styles.svg}
                            ref={el => settle(el, props.source)}
                            innerHTML={svg()}
                        />
                    )}
                </Match>
                <Match when={error()}>
                    {why => (
                        <>
                            <CodeBlock class={styles.source}>{props.source}</CodeBlock>
                            <ErrorText class={styles.error}>
                                {`${props.lang} // ${why()}`}
                            </ErrorText>
                        </>
                    )}
                </Match>
                <Match when={!result.latest}>
                    <div
                        class={styles.placeholder}
                        style={placeholderStyle()}
                        data-diagram-placeholder=""
                    >
                        {slow() && <LoadingDots label="drawing diagram" />}
                    </div>
                </Match>
            </Switch>
        </div>
    )
}

export default Diagram
